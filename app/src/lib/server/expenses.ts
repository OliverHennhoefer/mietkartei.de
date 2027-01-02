import { and, asc, desc, eq, gte, isNull, lte, min, notExists, sql } from 'drizzle-orm';
import { formatDate } from '../dates';
import { canSpread, taxTreatmentOnEdit } from '../domain/tax-allocation';
import { PORTFOLIO_SCOPE } from '../expense-scope';
import { scopeValue, type ExpenseInput, type ExpenseScope } from '../forms/expenses';
import { expenseCategoryLabels } from '../labels';
import { formatCents } from '../money';
import { auditEntry, type AuditContext } from './audit';
import type { Database, ListPage } from './db';
import { runBatch } from './db/batch';
import { deleteWithDependents } from './db/dependents';
import {
	associationStatements,
	documents,
	expenses,
	properties,
	serviceProviders,
	units
} from './db/schema';
import { assertQuota } from './quotas';

// Ausgaben: money the landlord paid out, for a unit, a property or the portfolio as a whole.
// Entered here by hand, or assigned from a bank transaction by the banking module (which also
// deletes them again on undo). Each may name the Dienstleister who was paid; without one it counts
// as "unbekannt". The analysis reads them; nothing else depends on them.

export type Expense = typeof expenses.$inferSelect;

export type ExpenseRow = Expense & {
	/** "EG links · Haus", "Haus" or "Gesamter Bestand". */
	scopeLabel: string;
	/** The name of the Dienstleister; null when unknown. */
	serviceProviderName: string | null;
};

/** Whether the Dienstleister, when one is named, belongs to the account. */
export async function knownServiceProvider(
	db: Database,
	accountId: string,
	serviceProviderId: string | null | undefined
): Promise<boolean> {
	if (!serviceProviderId) return true;
	const [row] = await db
		.select({ id: serviceProviders.id })
		.from(serviceProviders)
		.where(
			and(eq(serviceProviders.accountId, accountId), eq(serviceProviders.id, serviceProviderId))
		);
	return Boolean(row);
}

/** The names of the account's Dienstleister by id; one query. */
export async function serviceProviderNames(
	db: Database,
	accountId: string
): Promise<Map<string, string>> {
	const rows = await db
		.select({ id: serviceProviders.id, name: serviceProviders.name })
		.from(serviceProviders)
		.where(eq(serviceProviders.accountId, accountId));
	return new Map(rows.map((row) => [row.id, row.name]));
}

/** The property and unit columns of a scope, checked against the account. */
export type ResolvedScope = { propertyId: string | null; unitId: string | null };

export async function resolveScope(
	db: Database,
	accountId: string,
	scope: ExpenseScope
): Promise<ResolvedScope | undefined> {
	if (scope.kind === 'portfolio') return { propertyId: null, unitId: null };
	if (scope.kind === 'property') {
		const [row] = await db
			.select({ id: properties.id })
			.from(properties)
			.where(and(eq(properties.accountId, accountId), eq(properties.id, scope.id)));
		return row ? { propertyId: row.id, unitId: null } : undefined;
	}
	const [row] = await db
		.select({ id: units.id, propertyId: units.propertyId })
		.from(units)
		.where(and(eq(units.accountId, accountId), eq(units.id, scope.id)));
	return row ? { propertyId: row.propertyId, unitId: row.id } : undefined;
}

/** The labels of every property and unit of the account; two queries. */
export async function scopeLabels(
	db: Database,
	accountId: string
): Promise<(row: ResolvedScope) => string> {
	const [propertyRows, unitRows] = await Promise.all([
		db
			.select({ id: properties.id, name: properties.name })
			.from(properties)
			.where(eq(properties.accountId, accountId)),
		db.select({ id: units.id, name: units.name }).from(units).where(eq(units.accountId, accountId))
	]);
	const propertyName = new Map(propertyRows.map((row) => [row.id, row.name]));
	const unitName = new Map(unitRows.map((row) => [row.id, row.name]));
	return (row) => {
		const property = row.propertyId ? propertyName.get(row.propertyId) : undefined;
		const unit = row.unitId ? unitName.get(row.unitId) : undefined;
		if (unit && property) return `${unit} · ${property}`;
		return property ?? 'Gesamter Bestand';
	};
}

/** The sentence of the audit log: "Ausgabe 120,00 € vom 03.05.2026 (Instandhaltung …)" or "Erstattung …". */
export function expenseSummary(expense: {
	amount: number;
	date: string;
	category: Expense['category'];
}): string {
	const kind = expense.amount < 0 ? 'Erstattung' : 'Ausgabe';
	return `${kind} ${formatCents(Math.abs(expense.amount))} vom ${formatDate(expense.date)} (${expenseCategoryLabels[expense.category]})`;
}

/** Newest first. Parts of one split on the same day stay in booking order. */
export async function listExpenses(
	db: Database,
	accountId: string,
	range: {
		from?: string;
		to?: string;
		id?: string;
		propertyId?: string;
		unitId?: string;
		costItemId?: string;
		category?: Expense['category'];
		page?: ListPage;
	} = {}
): Promise<ExpenseRow[]> {
	const query = db
		.select()
		.from(expenses)
		.where(
			and(
				eq(expenses.accountId, accountId),
				range.from ? gte(expenses.date, range.from) : undefined,
				range.to ? lte(expenses.date, range.to) : undefined,
				range.propertyId ? eq(expenses.propertyId, range.propertyId) : undefined,
				range.unitId ? eq(expenses.unitId, range.unitId) : undefined,
				range.costItemId ? eq(expenses.costItemId, range.costItemId) : undefined,
				range.category ? eq(expenses.category, range.category) : undefined,
				range.id ? eq(expenses.id, range.id) : undefined
			)
		)
		.orderBy(desc(expenses.date), desc(expenses.createdAt), asc(sql`"expenses"."rowid"`));
	const rows = await (range.page ? query.limit(range.page.limit).offset(range.page.offset) : query);
	if (rows.length === 0) return [];
	const [label, names] = await Promise.all([
		scopeLabels(db, accountId),
		serviceProviderNames(db, accountId)
	]);
	return rows.map((row) => ({
		...row,
		scopeLabel: label(row),
		serviceProviderName: (row.serviceProviderId && names.get(row.serviceProviderId)) || null
	}));
}

export async function createExpense(
	db: Database,
	context: AuditContext,
	input: ExpenseInput,
	id: string = crypto.randomUUID()
): Promise<
	{ ok: true; id: string } | { ok: false; reason: 'unknown-scope' | 'unknown-service-provider' }
> {
	const { accountId } = context;
	const scope = await resolveScope(db, accountId, input.scope);
	if (!scope) return { ok: false, reason: 'unknown-scope' };
	if (!(await knownServiceProvider(db, accountId, input.serviceProviderId))) {
		return { ok: false, reason: 'unknown-service-provider' };
	}
	await assertQuota(db, accountId, 'expenses');
	const row = {
		id,
		accountId,
		...scope,
		date: input.date,
		amount: input.amount,
		category: input.category,
		description: input.description,
		serviceProviderId: input.serviceProviderId ?? null
	};
	await runBatch(db, [
		db.insert(expenses).values(row),
		auditEntry(db, context, 'expense', id, 'create', `${expenseSummary(row)} erfasst`)
	]);
	return { ok: true, id };
}

/** Changes a manual expense; one from a bank transaction is changed on the bank page instead. */
export async function updateExpense(
	db: Database,
	context: AuditContext,
	expenseId: string,
	input: ExpenseInput
): Promise<'updated' | 'missing' | 'from-bank' | 'unknown-scope' | 'unknown-service-provider'> {
	const { accountId } = context;
	const ofAccount = and(eq(expenses.accountId, accountId), eq(expenses.id, expenseId));
	const [existing] = await db.select().from(expenses).where(ofAccount);
	if (!existing) return 'missing';
	if (existing.bankTransactionId) return 'from-bank';
	const scope = await resolveScope(db, accountId, input.scope);
	if (!scope) return 'unknown-scope';
	if (!(await knownServiceProvider(db, accountId, input.serviceProviderId))) {
		return 'unknown-service-provider';
	}
	const row = {
		...scope,
		date: input.date,
		amount: input.amount,
		category: input.category,
		description: input.description,
		serviceProviderId: input.serviceProviderId,
		...taxTreatmentOnEdit(
			existing.date,
			input.date,
			scope.propertyId !== existing.propertyId ||
				scope.unitId !== existing.unitId ||
				input.category !== existing.category
		),
		...(!canSpread(input.category, input.amount)
			? { maintenanceYears: null, maintenanceEndYear: null }
			: {}),
		// A Beleg is paid by expenses of its own property only.
		...(scope.propertyId !== existing.propertyId ? { costItemId: null } : {})
	};
	await runBatch(db, [
		db.update(expenses).set(row).where(ofAccount),
		// Receipts filed where the expense was move along; links set on purpose elsewhere stay, and
		// so does a receipt that is also a Beleg of the Betriebskosten or the original PDF of a WEG
		// statement, which belong to their property.
		db
			.update(documents)
			.set({ propertyId: scope.propertyId, unitId: scope.unitId })
			.where(
				and(
					eq(documents.accountId, accountId),
					eq(documents.expenseId, expenseId),
					isNull(documents.costItemId),
					notExists(
						db
							.select({ one: sql`1` })
							.from(associationStatements)
							.where(
								and(
									eq(associationStatements.accountId, accountId),
									eq(associationStatements.documentId, documents.id)
								)
							)
					),
					sql`${documents.propertyId} is ${existing.propertyId}`,
					sql`${documents.unitId} is ${existing.unitId}`
				)
			),
		auditEntry(db, context, 'expense', expenseId, 'update', `${expenseSummary(row)} geändert`)
	]);
	return 'updated';
}

/** Deletes a manual expense; one from a bank transaction is undone on the bank page instead. */
export async function deleteExpense(
	db: Database,
	context: AuditContext,
	expenseId: string
): Promise<'deleted' | 'missing' | 'from-bank'> {
	const { accountId } = context;
	const [existing] = await db
		.select()
		.from(expenses)
		.where(and(eq(expenses.accountId, accountId), eq(expenses.id, expenseId)));
	if (!existing) return 'missing';
	if (existing.bankTransactionId) return 'from-bank';
	await runBatch(db, [
		// Its receipts stay as documents, without the link.
		...deleteWithDependents(
			db,
			expenses,
			and(eq(expenses.accountId, accountId), eq(expenses.id, expenseId))
		),
		auditEntry(db, context, 'expense', expenseId, 'delete', `${expenseSummary(existing)} gelöscht`)
	]);
	return 'deleted';
}

export type ScopeGroup = { id: string; label: string; options: { value: string; label: string }[] };

/** The entries of the scope select: one group per property, the whole property first. */
export async function scopeOptions(db: Database, accountId: string): Promise<ScopeGroup[]> {
	const [propertyRows, unitRows] = await Promise.all([
		db
			.select({ id: properties.id, name: properties.name, archivedAt: properties.archivedAt })
			.from(properties)
			.where(eq(properties.accountId, accountId))
			.orderBy(properties.name),
		db
			.select({ id: units.id, name: units.name, propertyId: units.propertyId })
			.from(units)
			.where(eq(units.accountId, accountId))
			.orderBy(units.name)
	]);
	// Archived (sold) properties come last: bills for them can still arrive after the sale.
	const ordered = [
		...propertyRows.filter((property) => !property.archivedAt),
		...propertyRows.filter((property) => property.archivedAt)
	];
	return ordered.map((property) => ({
		id: property.id,
		label: property.archivedAt ? `${property.name} (archiviert)` : property.name,
		options: [
			{ value: scopeValue('property', property.id), label: `${property.name} (ganzes Objekt)` },
			...unitRows
				.filter((unit) => unit.propertyId === property.id)
				.map((unit) => ({ value: scopeValue('unit', unit.id), label: unit.name }))
		]
	}));
}

/** An earlier description with the category, scope and Dienstleister it was booked with last. */
export type ExpenseSuggestion = {
	description: string;
	category: Expense['category'];
	scope: string;
	/** '' when unknown. */
	serviceProviderId: string;
};

/** How many descriptions the suggestion list offers at most. */
const SUGGESTIONS = 200;

/**
 * The distinct descriptions of the account, most recent first, each with the category, scope and
 * Dienstleister of its latest expense: picking one again fills them in. One query.
 */
export async function expenseSuggestions(
	db: Database,
	accountId: string
): Promise<ExpenseSuggestion[]> {
	const rows = await db
		.select({
			description: expenses.description,
			category: expenses.category,
			propertyId: expenses.propertyId,
			unitId: expenses.unitId,
			serviceProviderId: expenses.serviceProviderId
		})
		.from(expenses)
		.where(eq(expenses.accountId, accountId))
		.orderBy(desc(expenses.date), desc(expenses.createdAt));
	const result = new Map<string, ExpenseSuggestion>();
	for (const row of rows) {
		if (result.size >= SUGGESTIONS) break;
		if (result.has(row.description)) continue;
		result.set(row.description, {
			description: row.description,
			category: row.category,
			scope: expenseScopeValue(row),
			serviceProviderId: row.serviceProviderId ?? ''
		});
	}
	return [...result.values()];
}

/** The scope select's value of an expense: its unit, else its property, else the portfolio (''). */
export function expenseScopeValue(row: {
	propertyId: string | null;
	unitId: string | null;
}): string {
	if (row.unitId) return scopeValue('unit', row.unitId);
	return row.propertyId ? scopeValue('property', row.propertyId) : PORTFOLIO_SCOPE;
}

/** The year of the earliest expense, null without any; for the year select. */
export async function firstExpenseYear(db: Database, accountId: string): Promise<number | null> {
	const [row] = await db
		.select({ date: min(expenses.date) })
		.from(expenses)
		.where(eq(expenses.accountId, accountId));
	return row?.date ? Number(row.date.slice(0, 4)) : null;
}
