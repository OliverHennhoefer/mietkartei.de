import { and, eq, getTableColumns, getTableName, isNotNull, not, or, sql } from 'drizzle-orm';
import { getTableConfig, type SQLiteColumn, type SQLiteTable } from 'drizzle-orm/sqlite-core';
import { validAgreements } from '../domain/instalments';
import { parseIndexThreshold } from '../domain/index-rent';
import { monthlyInterest } from '../domain/loans';
import { addMonths, isIsoDate, isIsoMonth, MAX_YEAR, MIN_YEAR, today } from '../dates';
import { keyName } from '../domain/association-keys';
import { calibrationYearError } from '../domain/meter-calibration';
import { canSpread } from '../domain/tax-allocation';
import { cappingPercents } from '../domain/comparative-rent';
import { MAX_DOCUMENT_ITEMS, storedMimeType, validDocumentCategory } from '../domain/documents';
import { FULL_SHARE, MAX_OWNERS } from '../domain/ownership';
import { validDraft } from '../domain/receipt-draft';
import { auditEntry, type AuditContext } from './audit';
import {
	defaultCategories,
	defaultKeyNameFor,
	defaultKeys,
	defaultLandlordCategories
} from '../domain/operating-cost-defaults';
import type { Database } from './db';
import { chunk, rowsPerStatement, runBatch } from './db/batch';
import { orderParentsFirst } from './db/order';
import * as schema from './db/schema';
import {
	accounts,
	allocationKeys,
	costCategories,
	documents,
	leaseTenants,
	leases,
	properties,
	users
} from './db/schema';
import { indexDocumentBytes } from './document-text';
import { MAX_ACCOUNT_DOCUMENT_BYTES, MAX_ACCOUNT_DOCUMENTS, MAX_DOCUMENT_BYTES } from './documents';
import { EXPORT_FORMAT, EXPORT_VERSION, exportTables } from './export';
import { upgradesFor, type ExportTables } from './export-upgrades';
import { accountLimits, QUOTAS } from './quotas';
import { getStorage, storageKey, type Storage } from './storage';

// Restore (Export einspielen): fills an empty account with the export.json of another account,
// usually from another instance (moving from app.mietkartei.de to a self-hosted one or back).
// The rows keep their ids, take the account's id and point at the restoring owner where they
// pointed at the exported owner. The documents follow one request each (restoreDocument), so no
// request is larger than a document; the browser reads the ZIP and sends its parts.

/**
 * Rows that belong to people or sessions of the old instance, not to the landlord's data: users
 * and their memberships (the restoring owner and their own logins stay), pending e-mail changes,
 * invitations and calendar feeds (their tokens are for the old address).
 */
const skippedTables = new Set<SQLiteTable>([
	schema.users,
	schema.memberships,
	schema.emailChanges,
	schema.invitations,
	schema.calendarFeeds
]);

/** What is restored, parents before children, as exportTables lists them. */
const accountTables = exportTables.filter((table) => !skippedTables.has(table));
export const restoredTables: SQLiteTable[] = accountTables.flatMap((table) => {
	return table === leases ? [table, leaseTenants] : [table];
});

/** The account fields that describe the landlord; billing and trial stay with this instance. */
const accountFields = [
	'name',
	'landlordName',
	'street',
	'postalCode',
	'city',
	'iban',
	'bankName',
	'datevAdvisorNumber',
	'datevClientNumber',
	'operatingCostDefaultsSeeded'
] as const;

export type RestoreError =
	'not-empty' | 'invalid' | 'newer' | 'unknown' | 'malformed' | 'quota' | 'rejected';

export type RestoreResult =
	| { ok: true; rows: number; documents: number }
	| { ok: false; reason: Exclude<RestoreError, 'unknown' | 'malformed' | 'quota'> }
	/**
	 * `fields` names what this version has no place for (unknown) or what holds a value its column
	 * cannot take (malformed), as `table.field`.
	 */
	| { ok: false; reason: 'unknown' | 'malformed'; fields: string[] }
	/** `limits` names what there is more of than an account may hold, e.g. „Zahlungen“. */
	| { ok: false; reason: 'quota'; limits: string[] };

type Row = Record<string, unknown>;

/** The columns of a table that point at a user, by their key in the row. */
function userColumns(table: SQLiteTable): Set<string> {
	return new Set(
		getTableConfig(table)
			.foreignKeys.map((foreignKey) => foreignKey.reference())
			.filter((reference) => reference.foreignTable === users)
			.flatMap((reference) => reference.columns.map((column) => keyOf(table, column)))
	);
}

/**
 * One exported row as it is inserted here: only known columns, timestamps back to dates (JSON has
 * them as ISO strings), the account's id, users mapped, document keys for this account.
 */
function restoredRow(
	table: SQLiteTable,
	row: Row,
	accountId: string,
	mapUser: (id: unknown) => string | null
): Row {
	const columns = getTableColumns(table);
	const users = userColumns(table);
	const restored: Row = {};
	for (const [key, column] of Object.entries(columns)) {
		if (!(key in row)) continue;
		let value = row[key];
		if (key === 'accountId') value = accountId;
		else if (users.has(key)) value = mapUser(value);
		else if (column.columnType === 'SQLiteTimestamp' && value !== null) {
			value = new Date(value as string);
		}
		restored[key] = value;
	}
	if (table === documents) restored.storageKey = storageKey(accountId, String(row.id));
	return restored;
}

/**
 * The rows of a table that refers to itself (a reversal points at the charge it reverses) with
 * every referenced row before the rows that refer to it; other tables as they are.
 */
function parentsFirst(table: SQLiteTable, rows: Row[]): Row[] {
	const keys = getTableConfig(table)
		.foreignKeys.map((foreignKey) => foreignKey.reference())
		.filter((reference) => reference.foreignTable === table)
		.flatMap((reference) => reference.columns.map((column) => keyOf(table, column)));
	if (keys.length === 0) return rows;
	return orderParentsFirst(
		rows,
		(row) => row.id,
		(row) => keys.map((key) => row[key])
	);
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Whether every reference of the restored rows stays inside them: a crafted export must not link
 * its rows to rows of another account on this instance (users are mapped, the account is this
 * one). Document ids also name files, so they must be UUIDs, never a path.
 */
function referencesStayInside(restored: Map<SQLiteTable, Row[]>): boolean {
	for (const [table, rows] of restored) {
		for (const foreignKey of getTableConfig(table).foreignKeys) {
			const reference = foreignKey.reference();
			if (reference.foreignTable === users || reference.foreignTable === accounts) continue;
			const parents = restored.get(reference.foreignTable)!;
			for (const [index, column] of reference.columns.entries()) {
				const key = keyOf(table, column);
				const parentKey = keyOf(reference.foreignTable, reference.foreignColumns[index]);
				const allowed = new Set(parents.map((row) => row[parentKey]));
				for (const row of rows) {
					const value = row[key];
					if (value !== null && value !== undefined && !allowed.has(value)) return false;
				}
			}
		}
	}
	return restored.get(documents)!.every((row) => UUID.test(String(row.id)));
}

/** The key of a column in the rows of its table. */
function keyOf(table: SQLiteTable, column: unknown): string {
	const entry = Object.entries(getTableColumns(table)).find(
		([, candidate]) => candidate === column
	);
	if (!entry) throw new Error(`No column of ${getTableName(table)} matches the reference`);
	return entry[0];
}

function isRow(value: unknown): value is Row {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** The tables of an export.json, or undefined when it is not an export. */
function exportedTables(data: unknown): ExportTables | undefined {
	if (!isRow(data) || data.format !== EXPORT_FORMAT || data.version !== EXPORT_VERSION) {
		return undefined;
	}
	if (!isRow(data.tables)) return undefined;
	const tables: ExportTables = {};
	for (const [name, rows] of Object.entries(data.tables)) {
		if (!Array.isArray(rows) || !rows.every(isRow)) return undefined;
		tables[name] = rows;
	}
	return tables;
}

/** Tables of the export that are read but not restored, and the one row of the account. */
const readOnlyTables = new Set([getTableName(accounts), ...[...skippedTables].map(getTableName)]);

/**
 * What the upgraded export holds that this schema has no place for, as `table.field` (a whole
 * table as `table`). Restoring it would drop that silently, so the restore refuses instead.
 */
function unknownFields(tables: ExportTables): string[] {
	const known = new Map(restoredTables.map((table) => [getTableName(table), table]));
	const unknown: string[] = [];
	for (const [name, rows] of Object.entries(tables)) {
		if (readOnlyTables.has(name)) continue;
		const table = known.get(name);
		if (!table) {
			if (rows.length > 0) unknown.push(name);
			continue;
		}
		const columns = getTableColumns(table);
		const keys = new Set(rows.flatMap((row) => Object.keys(row)));
		for (const key of keys) if (!(key in columns)) unknown.push(`${name}.${key}`);
	}
	return unknown;
}

/** Whether a value fits its column as the app writes it. Null fits where the column allows it. */
function fits(key: string, column: SQLiteColumn, value: unknown): boolean {
	if (value === null) return !column.notNull;
	if (column === properties.cappingPercent || column === schema.rentChanges.cappingPercent)
		return cappingPercents.some((percent) => percent === value);
	if (key === 'taxRentalShare' || key === 'rentalShare') {
		return typeof value === 'number' && value >= 0 && value <= 100;
	}
	if (key === 'maintenanceYears') return typeof value === 'number' && [2, 3, 4, 5].includes(value);
	switch (column.columnType) {
		case 'SQLiteInteger':
			return Number.isSafeInteger(value);
		case 'SQLiteReal':
			return typeof value === 'number' && Number.isFinite(value);
		case 'SQLiteBoolean':
			return typeof value === 'boolean';
		case 'SQLiteTimestamp':
			return typeof value === 'string' && !Number.isNaN(Date.parse(value));
		case 'SQLiteTextJson':
			return typeof value === 'object';
		case 'SQLiteText':
			if (typeof value !== 'string') return false;
			if (column === documents.category) return validDocumentCategory(value);
			if (column === documents.contentHash) return /^[a-f0-9]{64}$/.test(value);
			if (column === documents.receiptDraft) return validDraft(value);
			if (column === documents.invoiceKey) {
				if (value.length > 650) return false;
				try {
					const parsed: unknown = JSON.parse(value);
					return (
						Array.isArray(parsed) &&
						parsed.length === 2 &&
						parsed.every(
							(part) => typeof part === 'string' && part.length > 0 && part.length <= 200
						)
					);
				} catch {
					return false;
				}
			}
			if (column.enumValues) return column.enumValues.includes(value);
			// Dates and months are ISO strings everywhere: a „31.12.2025“ would sort and compare wrong.
			if (key === 'date' || key === 'remindOn' || key.endsWith('Date')) return isIsoDate(value);
			if (key === 'month' || key.endsWith('Month')) return isIsoMonth(value);
	}
	return true;
}

/**
 * The fields of the restored rows that hold a value the app would never write, as `table.field`:
 * an export edited by hand or written by another program. SQLite would take most of them (a text
 * in an amount, an unknown kind), and the app would trip over them later. Account and user columns
 * are set by the restore itself.
 */
function malformedFields(tables: ExportTables): string[] {
	const malformed: string[] = [];
	const [exportedAccount] = tables.accounts ?? [];
	if (isRow(exportedAccount)) {
		const accountColumns = getTableColumns(accounts);
		for (const field of accountFields) {
			if (field in exportedAccount && !fits(field, accountColumns[field], exportedAccount[field])) {
				malformed.push(`accounts.${field}`);
			}
		}
	}
	for (const table of restoredTables) {
		const name = getTableName(table);
		const users = userColumns(table);
		for (const [key, column] of Object.entries(getTableColumns(table))) {
			if (key === 'accountId' || users.has(key)) continue;
			const rows = tables[name] ?? [];
			if (rows.some((row) => key in row && !fits(key, column, row[key]))) {
				malformed.push(`${name}.${key}`);
			}
		}
	}
	for (const row of tables.leases ?? []) {
		const threshold = row.indexThresholdPercent;
		if (
			threshold != null &&
			(row.rentModel !== 'indexed' ||
				row.kind !== 'residential' ||
				typeof threshold !== 'number' ||
				parseIndexThreshold(String(threshold)) !== threshold)
		)
			malformed.push('leases.indexThresholdPercent');
	}
	if (!validAgreements(tables.instalment_agreements ?? [], tables.rent_charges))
		malformed.push('instalment_agreements.terms');
	const date = today();
	for (const row of tables.meters ?? []) {
		if (calibrationYearError(row.calibrationYear, row.kind, row.unit, date))
			malformed.push('meters.calibrationYear');
		if (
			typeof row.calibrationYear === 'number' &&
			typeof row.calibrationDueDate === 'string' &&
			row.calibrationDueDate < `${row.calibrationYear}-01-01`
		)
			malformed.push('meters.calibrationDueDate');
	}
	for (const row of tables.association_statements ?? []) {
		if (
			typeof row.associationIncome === 'number' &&
			(row.associationIncome < 0 || row.associationIncome > 100_000_000_00)
		)
			malformed.push('association_statements.associationIncome');
	}
	for (const row of tables.association_statement_lines ?? []) {
		if (
			row.kind !== 'associationIncome' &&
			row.kind !== 'checkIncome' &&
			row.kind !== 'checkNetTotal'
		)
			continue;
		if (row.costItemId != null) malformed.push('association_statement_lines.costItemId');
		if (row.kind !== 'checkNetTotal' && typeof row.amount === 'number' && row.amount < 0)
			malformed.push('association_statement_lines.amount');
	}
	for (const row of tables.association_keys ?? []) {
		if (
			typeof row.name !== 'string' ||
			!row.name.trim() ||
			row.name.length > 50 ||
			row.nameKey !== keyName(row.name)
		)
			malformed.push('association_keys.name');
		if (typeof row.fromYear !== 'number' || row.fromYear < MIN_YEAR || row.fromYear > MAX_YEAR)
			malformed.push('association_keys.fromYear');
		if (typeof row.total !== 'number' || row.total <= 0 || row.total > 1_000_000_000)
			malformed.push('association_keys.total');
		else if (typeof row.share !== 'number' || row.share < 0 || row.share > row.total)
			malformed.push('association_keys.share');
	}
	const primary = new Map((tables.documents ?? []).map((row) => [row.id, row]));
	const propertiesByItem = new Map(
		(tables.cost_items ?? []).map((row) => [row.id, row.propertyId])
	);
	const counts = new Map<unknown, number>();
	for (const link of tables.document_cost_items ?? []) {
		const doc = primary.get(link.documentId);
		const property = propertiesByItem.get(link.costItemId);
		const count = (counts.get(link.documentId) ?? 1) + 1;
		if (
			!doc?.costItemId ||
			doc.costItemId === link.costItemId ||
			!property ||
			propertiesByItem.get(doc.costItemId) !== property ||
			(doc.propertyId && doc.propertyId !== property) ||
			count > MAX_DOCUMENT_ITEMS
		) {
			malformed.push('document_cost_items.costItemId');
			break;
		}
		counts.set(link.documentId, count);
	}
	const loansById = new Map((tables.loans ?? []).map((row) => [row.id, row]));
	const replacedLoanIds = new Set<unknown>();
	for (const row of tables.loans ?? []) {
		if (typeof row.principal !== 'number' || row.principal < 1 || row.principal > 100_000_000_00)
			malformed.push('loans.principal');
		if (typeof row.annualRate !== 'number' || row.annualRate < 0 || row.annualRate > 100)
			malformed.push('loans.annualRate');
		if (typeof row.leadMonths !== 'number' || row.leadMonths < 1 || row.leadMonths > 36)
			malformed.push('loans.leadMonths');
		if (
			typeof row.payment !== 'number' ||
			row.payment < 1 ||
			row.payment > 100_000_000_00 ||
			(typeof row.principal === 'number' &&
				typeof row.annualRate === 'number' &&
				row.payment < monthlyInterest(row.principal, row.annualRate))
		)
			malformed.push('loans.payment');
		if (
			typeof row.disbursementDate === 'string' &&
			isIsoDate(row.disbursementDate) &&
			typeof row.fixedUntilDate === 'string' &&
			(row.fixedUntilDate <= row.disbursementDate ||
				row.fixedUntilDate > addMonths(row.disbursementDate, 1200))
		)
			malformed.push('loans.fixedUntilDate');
		if (row.settledDate !== null && row.settledDate !== undefined) {
			if (
				typeof row.settledDate !== 'string' ||
				!isIsoDate(row.settledDate) ||
				(typeof row.disbursementDate === 'string' &&
					isIsoDate(row.disbursementDate) &&
					row.settledDate < row.disbursementDate)
			) {
				malformed.push('loans.settledDate');
			}
		}
		if (row.replacesLoanId !== null && row.replacesLoanId !== undefined) {
			const predecessor = loansById.get(row.replacesLoanId);
			if (
				typeof row.replacesLoanId !== 'string' ||
				row.replacesLoanId === row.id ||
				!predecessor ||
				predecessor.propertyId !== row.propertyId ||
				(predecessor.settledDate !== null && predecessor.settledDate !== undefined) ||
				replacedLoanIds.has(row.replacesLoanId) ||
				(typeof row.disbursementDate === 'string' &&
					typeof predecessor.disbursementDate === 'string' &&
					row.disbursementDate <= predecessor.disbursementDate)
			) {
				malformed.push('loans.replacesLoanId');
			} else {
				replacedLoanIds.add(row.replacesLoanId);
			}
		}
	}
	for (const row of tables.tax_self_use ?? []) {
		if (
			row.endDate !== null &&
			row.endDate !== undefined &&
			typeof row.startDate === 'string' &&
			typeof row.endDate === 'string' &&
			row.endDate < row.startDate
		) {
			malformed.push('tax_self_use.endDate');
			break;
		}
	}
	for (const [tableName, dateKey] of [
		['expenses', 'date'],
		['association_statements', 'periodStart']
	] as const) {
		for (const row of tables[tableName] ?? []) {
			const paidYear = typeof row[dateKey] === 'string' ? Number(row[dateKey].slice(0, 4)) : NaN;
			const endYear = row.maintenanceEndYear;
			const years = row.maintenanceYears;
			if (endYear !== null && endYear !== undefined) {
				if (
					years == null ||
					typeof years !== 'number' ||
					typeof endYear !== 'number' ||
					!Number.isInteger(paidYear) ||
					endYear < paidYear ||
					endYear >= paidYear + years - 1
				) {
					malformed.push(`${tableName}.maintenanceEndYear`);
				}
			}
			if (years !== null && years !== undefined) {
				const validSpread =
					tableName === 'expenses'
						? typeof row.category === 'string' &&
							typeof row.amount === 'number' &&
							canSpread(row.category, row.amount)
						: typeof row.reserveWithdrawal === 'number' &&
							canSpread('withdrawal', row.reserveWithdrawal);
				if (!validSpread || row.taxRentalShare === 0) {
					malformed.push(`${tableName}.maintenanceYears`);
				}
			}
		}
	}
	// The individual shares of a change are meaningful only as a complete set.
	const totals = new Map<string, { points: number; count: number }>();
	for (const { propertyId, fromYear, basisPoints } of tables.property_shares ?? []) {
		if (typeof fromYear !== 'number' || fromYear < 1900 || fromYear > 9999) {
			malformed.push('property_shares.fromYear');
			return [...new Set(malformed)];
		}
		if (typeof basisPoints !== 'number' || basisPoints <= 0 || basisPoints > FULL_SHARE) {
			malformed.push('property_shares.basisPoints');
			return [...new Set(malformed)];
		}
		const key = JSON.stringify([propertyId, fromYear]);
		const total = totals.get(key) ?? { points: 0, count: 0 };
		total.points += basisPoints;
		total.count++;
		totals.set(key, total);
	}
	if ([...totals.values()].some((total) => total.points !== FULL_SHARE || total.count > MAX_OWNERS))
		malformed.push('property_shares.basisPoints');
	return [...new Set(malformed)];
}

/**
 * What the export holds more of than an account may have (quotas.ts), by the label of the quota.
 * The account is empty before a restore, so its rows are all there will be.
 */
function exceededQuotas(tables: ExportTables): string[] {
	if (!accountLimits()) return [];
	// Only tables the restore writes: pending invitations or e-mail changes in an export stay out.
	const restored = new Set(restoredTables.map(getTableName));
	return Object.values(QUOTAS)
		.filter(({ table }) => restored.has(getTableName(table)))
		.filter(({ table, max }) => {
			const rows = tables[getTableName(table)] ?? [];
			// A full account may have gained its one legacy recipient during migration 0099.
			const legacy = table === schema.bankAccounts && rows.some((row) => row.fromProfile === true);
			return rows.length > max + (legacy ? 1 : 0);
		})
		.map(({ label }) => label);
}

// Visiting the operating costs page seeds these two tables. Compare the actual values, including
// the key assigned to each category, so a renamed or edited default is protected as well.
// JSON keeps the statement within D1's parameter limit, independently of the number of defaults.
const keyDefaults = defaultKeys.map((key) => [
	key.name,
	key.kind,
	key.meterKind,
	key.consumptionPercent,
	0,
	null
]);
const categoryDefaults = [...defaultCategories, ...defaultLandlordCategories].map((category) => [
	category.name,
	category.betrkvItem,
	Number(category.allocable),
	Number(category.consumptionBased),
	category.sortOrder,
	defaultKeyNameFor(category.name),
	null
]);

// Correlate with the outer accounts row. Every new restored table is protected by default.
// lease_tenants is covered by leases. Audit entries stay in place, even on an otherwise empty account.
const hasData = or(
	...accountFields
		.filter((field) => field !== 'name' && field !== 'operatingCostDefaultsSeeded')
		.map((field) => isNotNull(accounts[field])),
	...accountTables
		.filter(
			(table) => table !== schema.auditLog && table !== allocationKeys && table !== costCategories
		)
		.map((table) => sql`exists (select 1 from ${table} where ${table.accountId} = ${accounts.id})`),
	// A partial list also counts as an edit. Before first use both tables must be empty.
	sql`(select count(*) from ${allocationKeys} where ${allocationKeys.accountId} = ${accounts.id})
		<> case when ${accounts.operatingCostDefaultsSeeded} then ${keyDefaults.length} else 0 end`,
	sql`(select count(*) from ${costCategories} where ${costCategories.accountId} = ${accounts.id})
		<> case when ${accounts.operatingCostDefaultsSeeded} then ${categoryDefaults.length} else 0 end`,
	sql`exists (
		select json_array(${allocationKeys.name}, ${allocationKeys.kind}, ${allocationKeys.meterKind},
			${allocationKeys.consumptionPercent}, ${allocationKeys.heatedArea}, ${allocationKeys.propertyId})
		from ${allocationKeys} where ${allocationKeys.accountId} = ${accounts.id}
		except select value from json_each(${JSON.stringify(keyDefaults)})
	)`,
	sql`exists (
		select json_array(${costCategories.name}, ${costCategories.betrkvItem}, ${costCategories.allocable},
			${costCategories.consumptionBased}, ${costCategories.sortOrder}, ${allocationKeys.name},
			${costCategories.billingCircleId})
		from ${costCategories} left join ${allocationKeys} on ${allocationKeys.id} = ${costCategories.allocationKeyId}
		where ${costCategories.accountId} = ${accounts.id}
		except select value from json_each(${JSON.stringify(categoryDefaults)})
	)`
)!;

/** Only an empty account can receive an export. */
export async function canRestore(db: Database, accountId: string): Promise<boolean> {
	const [empty] = await db
		.select({ id: accounts.id })
		.from(accounts)
		.where(and(eq(accounts.id, accountId), not(hasData)));
	return !!empty;
}

/**
 * Restores export.json into an empty account. Only the standard cost defaults are replaced.
 * The entire batch succeeds or nothing changes. The files follow via restoreDocument.
 */
export async function restoreExport(
	db: Database,
	context: AuditContext,
	data: unknown
): Promise<RestoreResult> {
	const { accountId } = context;
	const tables = exportedTables(data);
	const [exportedAccount] = tables?.accounts ?? [];
	if (!tables || !isRow(exportedAccount)) return { ok: false, reason: 'invalid' };
	const schema = upgradesFor((data as Row).schema);
	if (!schema.ok) return { ok: false, reason: 'newer' };
	if (!(await canRestore(db, accountId))) return { ok: false, reason: 'not-empty' };
	for (const upgrade of schema.upgrades) upgrade(tables);
	const unknown = unknownFields(tables);
	if (unknown.length > 0) return { ok: false, reason: 'unknown', fields: unknown };
	const malformed = malformedFields(tables);
	if (malformed.length > 0) return { ok: false, reason: 'malformed', fields: malformed };
	const exceeded = exceededQuotas(tables);
	if (exceeded.length > 0) return { ok: false, reason: 'quota', limits: exceeded };

	const owners = new Set(
		(tables.memberships ?? [])
			.filter((membership) => isRow(membership) && membership.role === 'owner')
			.map((membership) => (membership as Row).userId)
	);
	// Managers of the old account do not exist here; what they did stays, without a name.
	const mapUser = (id: unknown) => (owners.has(id) ? context.userId : null);

	// Recheck inside the same SQLite transaction or D1 batch as the writes. If another request
	// saved data since canRestore, the duplicate primary key aborts the entire restore.
	const guard = db.insert(accounts).select(
		db
			.select()
			.from(accounts)
			.where(and(eq(accounts.id, accountId), hasData))
	);
	const statements: Parameters<typeof runBatch>[1] = [
		guard,
		db.delete(costCategories).where(eq(costCategories.accountId, accountId)),
		db.delete(allocationKeys).where(eq(allocationKeys.accountId, accountId))
	];

	// When a legacy export omits the flag, the target may need to seed the defaults again.
	const account: Row = { operatingCostDefaultsSeeded: false };
	for (const field of accountFields) {
		if (field in exportedAccount) account[field] = exportedAccount[field];
	}
	statements.push(db.update(accounts).set(account).where(eq(accounts.id, accountId)));

	const restored = new Map<SQLiteTable, Row[]>();
	for (const table of restoredTables) {
		const rows = (tables[getTableName(table)] ?? []).map((row) =>
			restoredRow(table, row, accountId, mapUser)
		);
		restored.set(table, parentsFirst(table, rows));
	}
	if (!referencesStayInside(restored)) return { ok: false, reason: 'invalid' };
	const restoredDocuments = restored.get(documents)!;
	if (restoredDocuments.some((row) => Number(row.size) <= 0)) {
		return { ok: false, reason: 'malformed', fields: ['documents.size'] };
	}
	const documentBytes = restoredDocuments.reduce((total, row) => total + Number(row.size), 0);
	if (!Number.isFinite(documentBytes))
		return { ok: false, reason: 'malformed', fields: ['documents.size'] };
	if (
		accountLimits() &&
		(restoredDocuments.length > MAX_ACCOUNT_DOCUMENTS || documentBytes > MAX_ACCOUNT_DOCUMENT_BYTES)
	) {
		return { ok: false, reason: 'quota', limits: ['Dokumente'] };
	}

	let restoredRows = 0;
	for (const [table, rows] of restored) {
		restoredRows += rows.length;
		for (const group of chunk(rows, rowsPerStatement(table))) {
			statements.push(db.insert(table).values(group as never));
		}
	}
	statements.push(auditEntry(db, context, 'account', accountId, 'import', 'Export eingespielt'));

	try {
		await runBatch(db, statements);
	} catch {
		if (!(await canRestore(db, accountId))) return { ok: false, reason: 'not-empty' };
		// Rows that do not fit this schema, or ids that exist already (the exported account is
		// still on this instance).
		return { ok: false, reason: 'rejected' };
	}
	return { ok: true, rows: restoredRows, documents: restoredDocuments.length };
}

/** The text of a gzip body (export.json as the page sends it), refused beyond `limit` bytes. */
export async function gunzipText(
	body: ReadableStream<Uint8Array<ArrayBuffer>>,
	limit: number
): Promise<string> {
	const reader = body.pipeThrough(new DecompressionStream('gzip')).getReader();
	const decoder = new TextDecoder();
	let text = '';
	let size = 0;
	for (;;) {
		const { done, value } = await reader.read();
		if (done) return text + decoder.decode();
		size += value.byteLength;
		if (size > limit) {
			await reader.cancel();
			throw new Error('export.json too large');
		}
		text += decoder.decode(value, { stream: true });
	}
}

export type DocumentRestoreError = 'unknown' | 'size' | 'exists';

/**
 * Stores the file of a restored document: the bytes must have the size its row records, and the
 * document must not have a file yet, so a restore cannot overwrite what is there.
 */
export async function restoreDocument(
	db: Database,
	accountId: string,
	documentId: string,
	bytes: Uint8Array,
	options?: { storage?: Storage }
): Promise<{ ok: true } | { ok: false; reason: DocumentRestoreError }> {
	const [document] = await db
		.select({ size: documents.size, mimeType: documents.mimeType, key: documents.storageKey })
		.from(documents)
		.where(and(eq(documents.id, documentId), eq(documents.accountId, accountId)));
	if (!document) return { ok: false, reason: 'unknown' };
	if (bytes.byteLength !== document.size || bytes.byteLength > MAX_DOCUMENT_BYTES) {
		return { ok: false, reason: 'size' };
	}
	const storage = options?.storage ?? (await getStorage());
	const existing = await storage.get(document.key);
	if (existing) {
		await existing.body.cancel();
		return { ok: false, reason: 'exists' };
	}
	// Verify magic bytes just like storeDocument() so inline serving never trusts an unverified
	// MIME type from export.json.
	const mimeType = storedMimeType(document.mimeType, bytes);
	await storage.put(document.key, bytes, mimeType);
	if (mimeType !== document.mimeType) {
		await db
			.update(documents)
			.set({ mimeType })
			.where(and(eq(documents.id, documentId), eq(documents.accountId, accountId)));
	}
	await indexDocumentBytes(db, accountId, documentId, bytes, mimeType);
	return { ok: true };
}
