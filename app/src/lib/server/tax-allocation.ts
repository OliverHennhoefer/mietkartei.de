import { and, eq, inArray, or } from 'drizzle-orm';
import { formatDate } from '../dates';
import { canSpread, isTaxCost } from '../domain/tax-allocation';
import { formatNumber } from '../format';
import type { SelfUseForm, TreatmentForm } from '../forms/tax';
import { auditEntry, type AuditContext } from './audit';
import type { Database } from './db';
import { runBatch } from './db/batch';
import { associationStatements, expenses, taxSelfUse, units } from './db/schema';
import { overlappingLease, termsOverlap } from './leases';
import { assertQuota } from './quotas';

function propertyUnits(db: Database, accountId: string, propertyId: string) {
	return db
		.select({ id: units.id })
		.from(units)
		.where(and(eq(units.accountId, accountId), eq(units.propertyId, propertyId)));
}

export async function saveSelfUse(
	db: Database,
	context: AuditContext,
	propertyId: string,
	input: SelfUseForm
): Promise<'saved' | 'missing' | 'overlap' | 'leased'> {
	const result = await saveSelfUsePeriod(db, context, propertyId, input);
	return typeof result === 'string' ? result : 'saved';
}

/** An edit can only keep dates from the same unit and property. */
export async function selfUsePeriod(
	db: Database,
	accountId: string,
	propertyId: string,
	unitId: string,
	id: string
) {
	const [row] = await db
		.select()
		.from(taxSelfUse)
		.where(
			and(
				eq(taxSelfUse.accountId, accountId),
				eq(taxSelfUse.id, id),
				eq(taxSelfUse.unitId, unitId),
				inArray(taxSelfUse.unitId, propertyUnits(db, accountId, propertyId))
			)
		);
	return row;
}

/** Return the actual saved id so clients can edit the period without inferring it from dates. */
export async function saveSelfUsePeriod(
	db: Database,
	context: AuditContext,
	propertyId: string,
	input: SelfUseForm
): Promise<{ id: string } | 'missing' | 'overlap' | 'leased'> {
	const { accountId } = context;
	const { id, ...period } = input;
	const [unit] = await db
		.select({ name: units.name })
		.from(units)
		.where(
			and(
				eq(units.accountId, accountId),
				eq(units.propertyId, propertyId),
				eq(units.id, input.unitId)
			)
		);
	if (!unit) return 'missing';
	const ofUnit = and(eq(taxSelfUse.accountId, accountId), eq(taxSelfUse.unitId, input.unitId));
	const existing = await db.select().from(taxSelfUse).where(ofUnit);
	if (id && !existing.some((row) => row.id === id)) return 'missing';
	if (existing.some((row) => row.id !== id && termsOverlap(row, period))) return 'overlap';
	if (await overlappingLease(db, accountId, { ...period, unitIds: [input.unitId] }))
		return 'leased';
	if (!id) await assertQuota(db, accountId, 'taxSelfUse');
	const key = id ?? crypto.randomUUID();
	const until = input.endDate ? ` bis ${formatDate(input.endDate)}` : '';
	await runBatch(db, [
		id
			? db
					.update(taxSelfUse)
					.set(period)
					.where(and(ofUnit, eq(taxSelfUse.id, id)))
			: db.insert(taxSelfUse).values({ ...period, id: key, accountId }),
		auditEntry(
			db,
			context,
			'tax_self_use',
			key,
			id ? 'update' : 'create',
			`Eigennutzung für ${unit.name} ab ${formatDate(input.startDate)}${until} gespeichert`
		)
	]);
	return { id: key };
}

export async function deleteSelfUse(
	db: Database,
	context: AuditContext,
	propertyId: string,
	id: string
): Promise<boolean> {
	const filter = and(
		eq(taxSelfUse.accountId, context.accountId),
		eq(taxSelfUse.id, id),
		inArray(taxSelfUse.unitId, propertyUnits(db, context.accountId, propertyId))
	);
	const [row] = await db
		.select({ start: taxSelfUse.startDate, name: units.name })
		.from(taxSelfUse)
		.innerJoin(units, eq(units.id, taxSelfUse.unitId))
		.where(filter);
	if (!row) return false;
	await runBatch(db, [
		db.delete(taxSelfUse).where(filter),
		auditEntry(
			db,
			context,
			'tax_self_use',
			id,
			'delete',
			`Eigennutzung für ${row.name} ab ${formatDate(row.start)} entfernt`
		)
	]);
	return true;
}

function withdrawalOfProperty(accountId: string, propertyId: string, id: string) {
	return and(
		eq(associationStatements.id, id),
		eq(associationStatements.accountId, accountId),
		eq(associationStatements.propertyId, propertyId)
	);
}

function expenseOfProperty(db: Database, accountId: string, propertyId: string, id: string) {
	return and(
		eq(expenses.id, id),
		eq(expenses.accountId, accountId),
		or(
			eq(expenses.propertyId, propertyId),
			inArray(expenses.unitId, propertyUnits(db, accountId, propertyId))
		)
	);
}

/** Load the treatment directly from its source for a partial edit in the payment year. */
export async function taxTreatment(
	db: Database,
	accountId: string,
	propertyId: string,
	source: Pick<TreatmentForm, 'kind' | 'id' | 'year'>
) {
	const { kind, id, year } = source;
	const [row] =
		kind === 'withdrawal'
			? await db
					.select({
						date: associationStatements.periodStart,
						rentalShare: associationStatements.taxRentalShare,
						maintenanceYears: associationStatements.maintenanceYears,
						maintenanceEndYear: associationStatements.maintenanceEndYear
					})
					.from(associationStatements)
					.where(withdrawalOfProperty(accountId, propertyId, id))
			: await db
					.select({
						date: expenses.date,
						rentalShare: expenses.taxRentalShare,
						maintenanceYears: expenses.maintenanceYears,
						maintenanceEndYear: expenses.maintenanceEndYear
					})
					.from(expenses)
					.where(expenseOfProperty(db, accountId, propertyId, id));
	return row?.date.startsWith(`${year}-`) ? row : undefined;
}

/** Resolve the original amount, year and category on the server, including unit-only bookings. */
export async function saveTreatment(
	db: Database,
	context: AuditContext,
	propertyId: string,
	input: TreatmentForm
): Promise<'saved' | 'missing' | 'ineligible'> {
	const { accountId } = context;
	const { id, kind, year, rentalShare, maintenanceYears, maintenanceEndYear } = input;
	const treatment = { taxRentalShare: rentalShare, maintenanceYears, maintenanceEndYear };
	const ratio = rentalShare === null ? 'automatisch' : `${formatNumber(rentalShare)} %`;
	const duration = maintenanceYears ? `${maintenanceYears} Jahre` : 'Sofortabzug';
	const end = maintenanceEndYear === null ? '' : `, Restabzug ${maintenanceEndYear}`;
	const log = auditEntry(
		db,
		context,
		kind === 'expense' ? 'expense' : 'association_statement',
		id,
		'update',
		`Anlage V ${year} · Vermietungsanteil ${ratio}, ${duration}${end}`
	);
	if (kind === 'withdrawal') {
		const filter = withdrawalOfProperty(accountId, propertyId, id);
		const [row] = await db.select().from(associationStatements).where(filter);
		if (!row || !row.periodStart.startsWith(`${year}-`)) return 'missing';
		if (row.reserveWithdrawal <= 0) return 'ineligible';
		await runBatch(db, [db.update(associationStatements).set(treatment).where(filter), log]);
	} else {
		const filter = expenseOfProperty(db, accountId, propertyId, id);
		const [row] = await db.select().from(expenses).where(filter);
		if (!row || !row.date.startsWith(`${year}-`)) return 'missing';
		if (!isTaxCost(row.category) || (maintenanceYears && !canSpread(row.category, row.amount)))
			return 'ineligible';
		await runBatch(db, [db.update(expenses).set(treatment).where(filter), log]);
	}
	return 'saved';
}
