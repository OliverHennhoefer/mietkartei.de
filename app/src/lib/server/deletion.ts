import { and, asc, count, eq, exists, inArray, isNull, ne, or, sql, type SQL } from 'drizzle-orm';
import { formatDate } from '../dates';
import { personName, pluralize } from '../format';
import type { SQLiteColumn, SQLiteTable } from 'drizzle-orm/sqlite-core';
import { auditEntry, type AuditContext } from './audit';
import type { Database } from './db';
import { chunkIds, runBatch, selectInChunks } from './db/batch';
import { deleteWithDependents } from './db/dependents';
import {
	allocationKeyShares,
	costItemUnitAmounts,
	costItems,
	depositTransactions,
	documents,
	equipment,
	expenses,
	insurancePolicies,
	associationKeys,
	associationStatements,
	leaseTenants,
	leaseUnits,
	leases,
	loans,
	matchingRules,
	meterReadings,
	meters,
	operatingCostStatements,
	payments,
	instalmentAgreements,
	paymentReminders,
	properties,
	propertyShares,
	rentCharges,
	statementResults,
	tasks,
	taxSelfUse,
	tenants,
	units
} from './db/schema';
import { discardFiles } from './document-safety';
import { applicantAuditDeletesOnUnits, lettingsOnUnits } from './lettings';
import type { Storage } from './storage';

// What deleting a tenant, property, unit or lease takes along and what blocks it, and the deletes
// themselves. The pages show the same check before anyone clicks, and the delete runs it again,
// so a refusal never depends on the page. The rules:
// - Anything with history stays: a lease blocks its tenants, units and property; payments,
//   deposit movements, postings and approved statements block their lease (it is ended instead);
//   expenses block their unit and property, because they are money already spent.
// - What only exists for the deleted record goes with it (db/dependents.ts): units, meters with
//   readings, keys, circles, cost items and statement drafts of a property; charges, rules and
//   reminders of a lease.
// - Documents lose the link (cleared, db/dependents.ts); one left without any link would be found by
//   nobody, so it is deleted with its file. Tasks keep their text and lose the link.

export type DeletionLink = { href: string; label: string };

/** Why the record cannot be deleted, and where to go to change that. */
export type DeletionBlocker = { text: string; links: DeletionLink[] };

export type DeletionCheck = {
	blockers: DeletionBlocker[];
	/** What goes with the record, e.g. "3 Einheiten"; empty when nothing does. */
	removes: string[];
	/** What stays but loses its link, e.g. "2 Aufgaben verlieren die Verknüpfung". */
	unlinks: string[];
};

type DocumentLinkIds = {
	propertyIds?: string[];
	unitIds?: string[];
	leaseIds?: string[];
	tenantIds?: string[];
	costItemIds?: string[];
	expenseIds?: string[];
};

type OrphanedDocument = { id: string; name: string };

const documentLinkColumns = {
	propertyIds: documents.propertyId,
	unitIds: documents.unitId,
	leaseIds: documents.leaseId,
	tenantIds: documents.tenantId,
	costItemIds: documents.costItemId,
	expenseIds: documents.expenseId
} as const;

const documentLinkFields = {
	propertyIds: 'propertyId',
	unitIds: 'unitId',
	leaseIds: 'leaseId',
	tenantIds: 'tenantId',
	costItemIds: 'costItemId',
	expenseIds: 'expenseId'
} as const;

/** The documents linked to the deleted records whose every link points at a deleted record. */
async function orphanedDocuments(
	db: Database,
	accountId: string,
	deleted: DocumentLinkIds
): Promise<OrphanedDocument[]> {
	// One query per kind of link and group of ids, all side by side.
	const groups = await Promise.all(
		(Object.keys(documentLinkColumns) as (keyof DocumentLinkIds)[]).map((key) =>
			selectInChunks(deleted[key] ?? [], (ids) =>
				db
					.select()
					.from(documents)
					.where(and(eq(documents.accountId, accountId), inArray(documentLinkColumns[key], ids)))
			)
		)
	);
	const found = new Map(groups.flat().map((row) => [row.id, row]));
	const sets = Object.fromEntries(
		Object.entries(documentLinkFields).map(([key]) => [
			key,
			new Set(deleted[key as keyof DocumentLinkIds] ?? [])
		])
	) as Record<keyof DocumentLinkIds, Set<string>>;
	return [...found.values()]
		.filter(
			(row) =>
				// Tasks survive lease/property deletion (only their link is cleared), so photos
				// attached to a task stay attached to it and are never orphaned.
				row.taskId === null &&
				(Object.keys(documentLinkFields) as (keyof DocumentLinkIds)[]).every((key) => {
					const value = row[documentLinkFields[key]];
					return value === null || sets[key].has(value);
				})
		)
		.map((row) => ({ id: row.id, name: row.name }));
}

/**
 * Statements to discard and delete orphaned documents in the same batch as the parent deletion,
 * gated on every link column actually being null after deleteWithDependents cleared them.
 */
function deleteOrphanedDocumentStatements(
	db: Database,
	context: AuditContext,
	orphaned: readonly OrphanedDocument[]
) {
	const statements = [];
	for (const ids of chunkIds(orphaned.map((doc) => doc.id))) {
		const where = and(
			eq(documents.accountId, context.accountId),
			inArray(documents.id, ids),
			isNull(documents.propertyId),
			isNull(documents.unitId),
			isNull(documents.leaseId),
			isNull(documents.tenantId),
			isNull(documents.costItemId),
			isNull(documents.expenseId),
			isNull(documents.taskId),
			isNull(documents.handoverId),
			isNull(documents.equipmentId)
		);
		statements.push(discardFiles(db, where), ...deleteWithDependents(db, documents, where));
	}
	for (const doc of orphaned) {
		statements.push(
			auditEntry(db, context, 'document', doc.id, 'delete', `Dokument ${doc.name} gelöscht`)
		);
	}
	return statements;
}

async function countRows(
	db: Database,
	table: SQLiteTable,
	where: SQL | undefined
): Promise<number> {
	const [row] = await db.select({ value: count() }).from(table).where(where);
	return row.value;
}

/** Counts over a list of ids, in groups (D1 binds at most 100 parameters). */
async function countIn(
	db: Database,
	table: SQLiteTable,
	column: SQLiteColumn,
	ids: string[],
	extra?: SQL
): Promise<number> {
	const counts = await selectInChunks(ids, (group) =>
		db
			.select({ value: count() })
			.from(table)
			.where(and(inArray(column, group), extra))
	);
	return counts.reduce((total, row) => total + row.value, 0);
}

function leaseLink(row: {
	id: string;
	unitName: string;
	propertyName: string;
	startDate: string;
	endDate: string | null;
	tenantNames: string[];
}): DeletionLink {
	const period = row.endDate
		? `${formatDate(row.startDate)} bis ${formatDate(row.endDate)}`
		: `seit ${formatDate(row.startDate)}`;
	return {
		href: `/vertraege/${row.id}`,
		label: `${row.unitName} · ${row.propertyName}: ${row.tenantNames.length > 0 ? row.tenantNames.join(', ') : 'ohne Mieter'}, ${period}`
	};
}

/** The leases that use one of the units, as main or extra unit, with their labels. */
async function leasesOnUnits(
	db: Database,
	accountId: string,
	unitIds: string[]
): Promise<DeletionLink[]> {
	const [main, extra] = await Promise.all([
		selectInChunks(unitIds, (ids) =>
			db
				.select({ id: leases.id })
				.from(leases)
				.where(and(eq(leases.accountId, accountId), inArray(leases.unitId, ids)))
		),
		selectInChunks(unitIds, (ids) =>
			db
				.select({ id: leaseUnits.leaseId })
				.from(leaseUnits)
				.where(and(eq(leaseUnits.accountId, accountId), inArray(leaseUnits.unitId, ids)))
		)
	]);
	const leaseIds = new Set([...main, ...extra].map((row) => row.id));
	return leaseLinks(db, accountId, [...leaseIds]);
}

/** The leases as links to their pages, labelled with unit, property, tenants and period. */
export async function leaseLinks(
	db: Database,
	accountId: string,
	leaseIds: string[]
): Promise<DeletionLink[]> {
	return (await leaseRows(db, accountId, leaseIds)).map(leaseLink);
}

/** The leases with their unit and property names, latest start first. */
async function leaseRows(db: Database, accountId: string, leaseIds: string[]) {
	// The leases and their tenants are read side by side, one query per table and group.
	const [rows, tenantRows] = await Promise.all([
		selectInChunks(leaseIds, (ids) =>
			db
				.select({
					id: leases.id,
					unitName: units.name,
					propertyName: properties.name,
					startDate: leases.startDate,
					endDate: leases.endDate
				})
				.from(leases)
				.innerJoin(units, eq(units.id, leases.unitId))
				.innerJoin(properties, eq(properties.id, units.propertyId))
				.where(and(eq(leases.accountId, accountId), inArray(leases.id, ids)))
		),
		selectInChunks(leaseIds, (ids) =>
			db
				.select({
					leaseId: leaseTenants.leaseId,
					companyName: tenants.companyName,
					firstName: tenants.firstName,
					lastName: tenants.lastName
				})
				.from(leaseTenants)
				.innerJoin(tenants, eq(tenants.id, leaseTenants.tenantId))
				.where(and(eq(tenants.accountId, accountId), inArray(leaseTenants.leaseId, ids)))
				.orderBy(asc(tenants.lastName), asc(tenants.firstName))
		)
	]);
	const names = new Map<string, string[]>();
	for (const row of tenantRows) {
		names.set(row.leaseId, [...(names.get(row.leaseId) ?? []), personName(row)]);
	}
	rows.sort((a, b) => b.startDate.localeCompare(a.startDate));
	return rows.map((row) => ({ ...row, tenantNames: names.get(row.id) ?? [] }));
}

function documentsLine(orphaned: readonly OrphanedDocument[]): string[] {
	return orphaned.length === 0
		? []
		: [`${pluralize(orphaned.length, 'Dokument', 'Dokumente')} ohne andere Zuordnung`];
}

function line(value: number, singular: string, plural: string, suffix = ''): string[] {
	return value === 0 ? [] : [`${pluralize(value, singular, plural)}${suffix}`];
}

/** History removed with a unit, whether deleted alone or with the property. */
async function unitHistoryLines(
	db: Database,
	accountId: string,
	unitIds: string[]
): Promise<string[]> {
	const [counts, periods] = await Promise.all([
		lettingsOnUnits(db, accountId, unitIds),
		countIn(db, taxSelfUse, taxSelfUse.unitId, unitIds, eq(taxSelfUse.accountId, accountId))
	]);
	return [
		...line(
			counts.lettings,
			'Neuvermietung',
			'Neuvermietungen',
			counts.applicants
				? ` mit ${pluralize(counts.applicants, 'Mietinteressent', 'Mietinteressenten')}`
				: ''
		),
		...line(
			periods,
			'Zeitraum der Eigennutzung',
			'Zeiträume der Eigennutzung',
			' (dadurch können sich frühere Steuerübersichten ändern)'
		)
	];
}

// Tenants

async function checkTenantDeletion(
	db: Database,
	accountId: string,
	tenantId: string
): Promise<{ check: DeletionCheck; orphaned: OrphanedDocument[] }> {
	const [leaseRows, orphaned] = await Promise.all([
		db
			.select({ id: leaseTenants.leaseId })
			.from(leaseTenants)
			.innerJoin(leases, eq(leases.id, leaseTenants.leaseId))
			.where(and(eq(leases.accountId, accountId), eq(leaseTenants.tenantId, tenantId))),
		orphanedDocuments(db, accountId, { tenantIds: [tenantId] })
	]);
	const blockers: DeletionBlocker[] = [];
	if (leaseRows.length > 0) {
		blockers.push({
			text: `Der Mieter steht auf ${leaseRows.length === 1 ? 'einem Mietvertrag' : `${pluralize(leaseRows.length, 'Mietvertrag', 'Mietverträgen')}`}, auch beendete Verträge zählen: Sie sind die Historie mit Mietkonto und Kaution. Nimm den Mieter im Vertrag unter „Bearbeiten“ heraus, oder lösche einen Vertrag ohne Buchungen auf seiner Seite.`,
			links: await leaseLinks(
				db,
				accountId,
				leaseRows.map((row) => row.id)
			)
		});
	}
	return { check: { blockers, removes: documentsLine(orphaned), unlinks: [] }, orphaned };
}

export async function tenantDeletion(
	db: Database,
	accountId: string,
	tenantId: string
): Promise<DeletionCheck> {
	return (await checkTenantDeletion(db, accountId, tenantId)).check;
}

/** A tenant on a lease, ended ones too, stays; the leases keep the history. */
export async function deleteTenant(
	db: Database,
	context: AuditContext,
	tenantId: string,
	options?: { storage?: Storage }
): Promise<'deleted' | 'in-use' | 'missing'> {
	void options;
	const { accountId } = context;
	const [existing] = await db
		.select()
		.from(tenants)
		.where(and(eq(tenants.accountId, accountId), eq(tenants.id, tenantId)));
	if (!existing) return 'missing';
	const { check, orphaned } = await checkTenantDeletion(db, accountId, tenantId);
	if (check.blockers.length > 0) return 'in-use';
	await runBatch(db, [
		...deleteWithDependents(
			db,
			tenants,
			and(eq(tenants.accountId, accountId), eq(tenants.id, tenantId))
		),
		...deleteOrphanedDocumentStatements(db, context, orphaned),
		auditEntry(db, context, 'tenant', tenantId, 'delete', `Mieter ${personName(existing)} gelöscht`)
	]);
	return 'deleted';
}

// Properties and units

async function unitIdsOf(db: Database, accountId: string, propertyId: string): Promise<string[]> {
	const rows = await db
		.select({ id: units.id })
		.from(units)
		.where(and(eq(units.accountId, accountId), eq(units.propertyId, propertyId)))
		.orderBy(asc(units.name));
	return rows.map((row) => row.id);
}

async function costItemIdsOf(
	db: Database,
	accountId: string,
	propertyId: string
): Promise<string[]> {
	const rows = await db
		.select({ id: costItems.id })
		.from(costItems)
		.where(and(eq(costItems.accountId, accountId), eq(costItems.propertyId, propertyId)));
	return rows.map((row) => row.id);
}

function leasesBlocker(links: DeletionLink[], what: string): DeletionBlocker[] {
	if (links.length === 0) return [];
	return [
		{
			text: `Auf ${what} ${links.length === 1 ? 'liegt ein Mietvertrag' : `liegen ${pluralize(links.length, 'Mietvertrag', 'Mietverträge')}`}, auch beendete zählen: Sie bleiben mit Mietkonto und Kaution erhalten. Einen Vertrag ohne Buchungen kannst du auf seiner Seite löschen; laufende Verträge beendest du dort mit „Vertrag beenden“.`,
			links
		}
	];
}

function expensesBlocker(value: number, what: string): DeletionBlocker[] {
	if (value === 0) return [];
	return [
		{
			text: `Auf ${what} ${value === 1 ? 'ist eine Ausgabe' : `sind ${pluralize(value, 'Ausgabe', 'Ausgaben')}`} gebucht. Ausgaben sind bezahltes Geld und gehören in die Auswertung; lösche oder verschiebe sie zuerst.`,
			links: [{ href: '/auswertung/ausgaben', label: 'Ausgaben' }]
		}
	];
}

async function meterLines(db: Database, accountId: string, where: SQL): Promise<string[]> {
	const meterRows = await db
		.select({ id: meters.id })
		.from(meters)
		.where(and(eq(meters.accountId, accountId), where));
	const readings = await countIn(
		db,
		meterReadings,
		meterReadings.meterId,
		meterRows.map((row) => row.id)
	);
	return line(
		meterRows.length,
		'Zähler',
		'Zähler',
		readings > 0 ? ` mit ${pluralize(readings, 'Ablesung', 'Ablesungen')}` : ''
	);
}

async function checkPropertyDeletion(
	db: Database,
	accountId: string,
	propertyId: string
): Promise<{ check: DeletionCheck; unitIds: string[]; orphaned: OrphanedDocument[] }> {
	const unitIds = await unitIdsOf(db, accountId, propertyId);
	const costItemIds = await costItemIdsOf(db, accountId, propertyId);
	const ofProperty = (column: SQLiteColumn) => and(eq(column, propertyId));
	const [
		leaseList,
		expenseCount,
		statementCount,
		policyCount,
		loanCount,
		equipmentCount,
		associationCount,
		associationKeyCount,
		shareCount,
		taskCount,
		meterLine,
		orphaned,
		unitHistory
	] = await Promise.all([
		leasesOnUnits(db, accountId, unitIds),
		countRows(
			db,
			expenses,
			and(eq(expenses.accountId, accountId), eq(expenses.propertyId, propertyId))
		).then(
			async (direct) =>
				direct +
				(await countIn(db, expenses, expenses.unitId, unitIds, ne(expenses.propertyId, propertyId)))
		),
		countRows(
			db,
			operatingCostStatements,
			and(
				eq(operatingCostStatements.accountId, accountId),
				ofProperty(operatingCostStatements.propertyId)
			)
		),
		countRows(
			db,
			insurancePolicies,
			and(eq(insurancePolicies.accountId, accountId), ofProperty(insurancePolicies.propertyId))
		),
		countRows(db, loans, and(eq(loans.accountId, accountId), ofProperty(loans.propertyId))),
		countRows(
			db,
			equipment,
			and(eq(equipment.accountId, accountId), ofProperty(equipment.propertyId))
		),
		countRows(
			db,
			associationStatements,
			and(
				eq(associationStatements.accountId, accountId),
				ofProperty(associationStatements.propertyId)
			)
		),
		countRows(
			db,
			associationKeys,
			and(eq(associationKeys.accountId, accountId), ofProperty(associationKeys.propertyId))
		),
		countRows(
			db,
			propertyShares,
			and(eq(propertyShares.accountId, accountId), ofProperty(propertyShares.propertyId))
		),
		countRows(db, tasks, and(eq(tasks.accountId, accountId), ofProperty(tasks.propertyId))),
		meterLines(db, accountId, eq(meters.propertyId, propertyId)),
		orphanedDocuments(db, accountId, { propertyIds: [propertyId], unitIds, costItemIds }),
		unitHistoryLines(db, accountId, unitIds)
	]);
	return {
		check: {
			blockers: [
				...leasesBlocker(leaseList, 'den Einheiten des Objekts'),
				...expensesBlocker(expenseCount, 'das Objekt')
			],
			removes: [
				...line(unitIds.length, 'Einheit', 'Einheiten'),
				...unitHistory,
				...meterLine,
				...line(costItemIds.length, 'Beleg', 'Belege'),
				...line(
					statementCount,
					'Betriebskostenabrechnung',
					'Betriebskostenabrechnungen',
					' (Entwürfe)'
				),
				...line(policyCount, 'Versicherung', 'Versicherungen'),
				...line(loanCount, 'Darlehen', 'Darlehen'),
				...line(equipmentCount, 'Gerät', 'Geräte'),
				...line(associationCount, 'Hausgeldabrechnung', 'Hausgeldabrechnungen'),
				...line(associationKeyCount, 'WEG-Schlüssel', 'WEG-Schlüssel'),
				...(shareCount ? ['die Eigentumsanteile aller Jahre (die Profile bleiben erhalten)'] : []),
				...documentsLine(orphaned),
				'die Umlageschlüssel und Abrechnungskreise des Objekts'
			],
			unlinks: line(taskCount, 'Aufgabe bleibt', 'Aufgaben bleiben', ' ohne Verknüpfung')
		},
		unitIds,
		orphaned
	};
}

export async function propertyDeletion(
	db: Database,
	accountId: string,
	propertyId: string
): Promise<DeletionCheck> {
	return (await checkPropertyDeletion(db, accountId, propertyId)).check;
}

/**
 * Deletes the property with its units, meters, keys, circles, cost items and statement drafts
 * (db/dependents.ts), and the documents left without any link. Refused while a lease or an
 * expense is on it; see propertyDeletion.
 */
export async function deleteProperty(
	db: Database,
	context: AuditContext,
	propertyId: string,
	options?: { storage?: Storage }
): Promise<'deleted' | 'in-use' | 'missing'> {
	void options;
	const { accountId } = context;
	const [existing] = await db
		.select()
		.from(properties)
		.where(and(eq(properties.accountId, accountId), eq(properties.id, propertyId)));
	if (!existing) return 'missing';
	const { check, unitIds, orphaned } = await checkPropertyDeletion(db, accountId, propertyId);
	if (check.blockers.length > 0) return 'in-use';
	await runBatch(db, [
		...(await applicantAuditDeletesOnUnits(db, accountId, unitIds)),
		// A document can stay with a tenant after its cost item goes with the property.
		db
			.update(documents)
			.set({ invoiceKey: null, invoiceNumber: null })
			.where(
				and(
					eq(documents.accountId, accountId),
					inArray(
						documents.costItemId,
						db
							.select({ id: costItems.id })
							.from(costItems)
							.where(and(eq(costItems.accountId, accountId), eq(costItems.propertyId, propertyId)))
					)
				)
			),
		...deleteWithDependents(
			db,
			properties,
			and(eq(properties.accountId, accountId), eq(properties.id, propertyId))
		),
		...deleteOrphanedDocumentStatements(db, context, orphaned),
		auditEntry(db, context, 'property', propertyId, 'delete', `Objekt ${existing.name} gelöscht`)
	]);
	return 'deleted';
}

async function checkUnitDeletion(
	db: Database,
	accountId: string,
	unitId: string
): Promise<{ check: DeletionCheck; orphaned: OrphanedDocument[] }> {
	const [
		leaseList,
		expenseCount,
		directItems,
		shareCount,
		meterLine,
		orphaned,
		unitHistory,
		equipmentCount
	] = await Promise.all([
		leasesOnUnits(db, accountId, [unitId]),
		countRows(db, expenses, and(eq(expenses.accountId, accountId), eq(expenses.unitId, unitId))),
		db
			.selectDistinct({ id: costItems.id, description: costItems.description })
			.from(costItemUnitAmounts)
			.innerJoin(costItems, eq(costItems.id, costItemUnitAmounts.costItemId))
			.where(
				and(eq(costItemUnitAmounts.accountId, accountId), eq(costItemUnitAmounts.unitId, unitId))
			)
			.orderBy(asc(costItems.description)),
		countRows(
			db,
			allocationKeyShares,
			and(eq(allocationKeyShares.accountId, accountId), eq(allocationKeyShares.unitId, unitId))
		),
		meterLines(db, accountId, eq(meters.unitId, unitId)),
		orphanedDocuments(db, accountId, { unitIds: [unitId] }),
		unitHistoryLines(db, accountId, [unitId]),
		countRows(db, equipment, and(eq(equipment.accountId, accountId), eq(equipment.unitId, unitId)))
	]);
	const blockers = [
		...leasesBlocker(leaseList, 'der Einheit'),
		...expensesBlocker(expenseCount, 'die Einheit')
	];
	if (directItems.length > 0) {
		blockers.push({
			text: `${directItems.length === 1 ? 'Ein Beleg verteilt' : `${pluralize(directItems.length, 'Beleg', 'Belege')} verteilen`} Beträge direkt auf diese Einheit. Ohne die Einheit ginge die Summe nicht mehr auf; ändere zuerst die Verteilung.`,
			links: directItems.map((item) => ({
				href: `/betriebskosten/belege/${item.id}`,
				label: item.description
			}))
		});
	}
	return {
		check: {
			blockers,
			removes: [
				...unitHistory,
				...meterLine,
				...line(shareCount, 'Anteil in einem Umlageschlüssel', 'Anteile in Umlageschlüsseln'),
				...documentsLine(orphaned)
			],
			unlinks: line(equipmentCount, 'Gerät bleibt', 'Geräte bleiben', ' am Objekt')
		},
		orphaned
	};
}

export async function unitDeletion(
	db: Database,
	accountId: string,
	unitId: string
): Promise<DeletionCheck> {
	return (await checkUnitDeletion(db, accountId, unitId)).check;
}

/**
 * Deletes the unit with its meters, key shares and circle links (db/dependents.ts), and the
 * documents left without any link. Refused while a lease, an expense or a direct amount is on it.
 */
export async function deleteUnit(
	db: Database,
	context: AuditContext,
	unitId: string,
	options?: { storage?: Storage }
): Promise<'deleted' | 'in-use' | 'missing'> {
	void options;
	const { accountId } = context;
	const [existing] = await db
		.select({ name: units.name, propertyName: properties.name })
		.from(units)
		.innerJoin(properties, eq(properties.id, units.propertyId))
		.where(and(eq(units.accountId, accountId), eq(units.id, unitId)));
	if (!existing) return 'missing';
	const { check, orphaned } = await checkUnitDeletion(db, accountId, unitId);
	if (check.blockers.length > 0) return 'in-use';
	await runBatch(db, [
		...(await applicantAuditDeletesOnUnits(db, accountId, [unitId])),
		...deleteWithDependents(db, units, and(eq(units.accountId, accountId), eq(units.id, unitId))),
		...deleteOrphanedDocumentStatements(db, context, orphaned),
		auditEntry(
			db,
			context,
			'unit',
			unitId,
			'delete',
			`Einheit ${existing.name} in ${existing.propertyName} gelöscht`
		)
	]);
	return 'deleted';
}

// Leases

async function checkLeaseDeletion(
	db: Database,
	accountId: string,
	leaseId: string
): Promise<{ check: DeletionCheck; orphaned: OrphanedDocument[] }> {
	const ofLease = <T extends { accountId: SQLiteColumn; leaseId: SQLiteColumn }>(table: T) =>
		and(eq(table.accountId, accountId), eq(table.leaseId, leaseId));
	const [
		paid,
		deposit,
		posted,
		settled,
		reminded,
		agreements,
		rentRows,
		rules,
		taskCount,
		orphaned
	] = await Promise.all([
		countRows(db, payments, ofLease(payments)),
		countRows(db, depositTransactions, ofLease(depositTransactions)),
		countRows(db, rentCharges, and(ofLease(rentCharges), ne(rentCharges.kind, 'rent'))),
		countRows(db, statementResults, ofLease(statementResults)),
		countRows(db, paymentReminders, ofLease(paymentReminders)),
		countRows(db, instalmentAgreements, ofLease(instalmentAgreements)),
		countRows(db, rentCharges, and(ofLease(rentCharges), eq(rentCharges.kind, 'rent'))),
		countRows(db, matchingRules, ofLease(matchingRules)),
		countRows(db, tasks, and(eq(tasks.accountId, accountId), eq(tasks.leaseId, leaseId))),
		orphanedDocuments(db, accountId, { leaseIds: [leaseId] })
	]);
	const history = [
		...line(paid, 'Zahlung', 'Zahlungen'),
		...line(deposit, 'Kautionsbewegung', 'Kautionsbewegungen'),
		...line(posted, 'Buchung', 'Buchungen', ' außer der Monatsmiete'),
		...line(settled, 'Betriebskostenabrechnung', 'Betriebskostenabrechnungen'),
		...line(reminded, 'Mahnung', 'Mahnungen'),
		...line(agreements, 'Ratenvereinbarung', 'Ratenvereinbarungen')
	];
	const blockers: DeletionBlocker[] =
		history.length === 0
			? []
			: [
					{
						text: `Auf dem Vertrag ist schon gebucht: ${history.join(', ')}. Damit die Historie bleibt, wird er nicht gelöscht, sondern mit „Vertrag beenden“ beendet.`,
						links: []
					}
				];
	return {
		check: {
			blockers,
			removes: [
				...line(rentRows, 'Monatsmiete', 'Monatsmieten', ' im Mietkonto'),
				...line(rules, 'Regel', 'Regeln', ' für den Bankabgleich'),
				...documentsLine(orphaned)
			],
			unlinks: line(taskCount, 'Aufgabe bleibt', 'Aufgaben bleiben', ' ohne Verknüpfung')
		},
		orphaned
	};
}

export async function leaseDeletion(
	db: Database,
	accountId: string,
	leaseId: string
): Promise<DeletionCheck> {
	return (await checkLeaseDeletion(db, accountId, leaseId)).check;
}

/**
 * A batch statement that fails the whole batch when the lease has history (the blockers of
 * leaseDeletion): then it copies the lease onto its own primary key, which the key refuses. The
 * check before the batch is only a read, and the history would go with the lease (db/dependents.ts), so a
 * payment booked in between (a bank import, another tab) would be lost without it. It goes first
 * in the batch.
 */
function historyGuard(db: Database, accountId: string, leaseId: string) {
	const any = (table: SQLiteTable, where: SQL | undefined) =>
		exists(
			db
				.select({ one: sql`1` })
				.from(table)
				.where(where)
		);
	const ofLease = <T extends { accountId: SQLiteColumn; leaseId: SQLiteColumn }>(table: T) =>
		and(eq(table.accountId, accountId), eq(table.leaseId, leaseId));
	return db.insert(leases).select(
		db
			.select()
			.from(leases)
			.where(
				and(
					eq(leases.accountId, accountId),
					eq(leases.id, leaseId),
					or(
						any(payments, ofLease(payments)),
						any(depositTransactions, ofLease(depositTransactions)),
						any(rentCharges, and(ofLease(rentCharges), ne(rentCharges.kind, 'rent'))),
						any(statementResults, ofLease(statementResults)),
						any(paymentReminders, ofLease(paymentReminders)),
						any(instalmentAgreements, ofLease(instalmentAgreements))
					)
				)
			)
	);
}

/**
 * Deletes the lease with its rent and persons history, generated rent charges and matching rules
 * (db/dependents.ts), and the documents left without any link. A lease with history (payments,
 * deposit movements, postings, statements, reminders) is ended instead; see leaseDeletion.
 */
export async function deleteLease(
	db: Database,
	context: AuditContext,
	leaseId: string,
	options?: { storage?: Storage }
): Promise<'deleted' | 'in-use' | 'missing'> {
	void options;
	const { accountId } = context;
	const [existing] = await leaseRows(db, accountId, [leaseId]);
	if (!existing) return 'missing';
	const { check, orphaned } = await checkLeaseDeletion(db, accountId, leaseId);
	if (check.blockers.length > 0) return 'in-use';
	try {
		await runBatch(db, [
			historyGuard(db, accountId, leaseId),
			...deleteWithDependents(
				db,
				leases,
				and(eq(leases.accountId, accountId), eq(leases.id, leaseId))
			),
			...deleteOrphanedDocumentStatements(db, context, orphaned),
			auditEntry(
				db,
				context,
				'lease',
				leaseId,
				'delete',
				`Mietvertrag ${existing.unitName} · ${existing.propertyName} gelöscht`
			)
		]);
	} catch (cause) {
		if ((await leaseDeletion(db, accountId, leaseId)).blockers.length > 0) return 'in-use';
		throw cause;
	}
	return 'deleted';
}
