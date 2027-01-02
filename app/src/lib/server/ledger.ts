import { and, desc, eq, gt, inArray, ne, sql } from 'drizzle-orm';
import type { BatchItem } from 'drizzle-orm/batch';
import {
	dayOf,
	firstOfMonth,
	formatDate,
	formatMonth,
	monthOf,
	today,
	type IsoDate,
	type IsoMonth
} from '../dates';
import {
	diffCharges,
	expectedRentCharges,
	trackedFrom,
	type ChargeTerm,
	type ExpectedCharge
} from '../domain/charges';
import {
	matchesRent,
	scheduledRent,
	splitDesignation,
	type InstalmentAgreement,
	type RentArrears
} from '../domain/instalments';
import { designatedRent } from '../domain/rent-period';
import { openItems, type DueCharge, type OpenItem } from '../domain/reminders';
import type { RentChange } from '../domain/rents';
import { reconcileStatementCredits } from '../domain/statement-payouts';
import { rentChargeKindLabels } from '../labels';
import { formatCents } from '../money';
import type { GermanState } from '../working-days';
import { auditEntry, type AuditContext } from './audit';
import type { Database } from './db';
import { chunk, chunkIds, rowsPerStatement, runBatch, selectInChunks } from './db/batch';
import { deleteWithDependents } from './db/dependents';
import {
	instalmentAgreements,
	leases,
	payments,
	properties,
	rentCharges,
	rentChanges,
	units,
	type PaymentSource,
	type RentChargeKind
} from './db/schema';
import { assertQuota } from './quotas';

// The rent ledger (Mietkonto): what a lease owes (rent_charges, Soll) against what was paid
// (payments, Ist). Monthly rent charges are derived from the lease term and the rent history and
// synced on demand by ensureCharges; everything else on the ledger is posted explicitly, by the
// landlord (adjustments, payments), by the banking feature (payments from bank transactions) or
// by the statement and CO₂ features through chargeEntry.

type Statement = BatchItem<'sqlite'>;

function groupByLease<T extends { leaseId: string }>(rows: readonly T[]): Map<string, T[]> {
	const groups = new Map<string, T[]>();
	for (const row of rows) {
		const group = groups.get(row.leaseId);
		if (group) group.push(row);
		else groups.set(row.leaseId, [row]);
	}
	return groups;
}

export type ChargeSync = { inserted: number; updated: number; removed: number };

/** A lease as the rent charges see it: its term, due day and state, and its rent history. */
export type ChargeLease = ChargeTerm & { id: string; changes: readonly RentChange[] };

// The same calculation as the ledger, limited to a single month and without a write.
export function rentChargeForMonth(lease: ChargeLease, period: IsoMonth): ExpectedCharge | null {
	const start = trackedFrom(lease);
	const first = firstOfMonth(period);
	return (
		expectedRentCharges(
			{ ...lease, ledgerStart: start > first ? start : first },
			lease.changes,
			period
		)[0] ?? null
	);
}

// The reads of the sync take the ids of the leases they are about, or none for every lease of the
// account. They do not depend on each other, so each caller runs them side by side.

function chargeLeaseRows(db: Database, accountId: string, leaseIds?: string[]) {
	return db
		.select({
			id: leases.id,
			startDate: leases.startDate,
			endDate: leases.endDate,
			ledgerStart: leases.ledgerStart,
			rentDueDay: leases.rentDueDay,
			state: properties.state
		})
		.from(leases)
		.innerJoin(units, eq(units.id, leases.unitId))
		.innerJoin(properties, eq(properties.id, units.propertyId))
		.where(
			and(eq(leases.accountId, accountId), leaseIds ? inArray(leases.id, leaseIds) : undefined)
		);
}

/** The approved rent history of the leases. */
function historyRows(db: Database, accountId: string, leaseIds?: string[]) {
	return db
		.select({
			leaseId: rentChanges.leaseId,
			validFrom: rentChanges.validFrom,
			baseRent: rentChanges.baseRent,
			parkingRent: rentChanges.parkingRent,
			operatingCostPrepayment: rentChanges.operatingCostPrepayment,
			heatingCostPrepayment: rentChanges.heatingCostPrepayment,
			status: rentChanges.status
		})
		.from(rentChanges)
		.where(
			and(
				eq(rentChanges.accountId, accountId),
				eq(rentChanges.status, 'approved'),
				leaseIds ? inArray(rentChanges.leaseId, leaseIds) : undefined
			)
		);
}

/** The columns of a `rent` charge the sync compares. */
const rentRowColumns = {
	id: rentCharges.id,
	leaseId: rentCharges.leaseId,
	period: rentCharges.period,
	dueDate: rentCharges.dueDate,
	baseRent: rentCharges.baseRent,
	parkingRent: rentCharges.parkingRent,
	operatingCostPrepayment: rentCharges.operatingCostPrepayment,
	heatingCostPrepayment: rentCharges.heatingCostPrepayment,
	amount: rentCharges.amount
};

/** The stored `rent` charges of the leases. */
function rentRows(db: Database, accountId: string, leaseIds: string[]) {
	return db
		.select(rentRowColumns)
		.from(rentCharges)
		.where(
			and(
				eq(rentCharges.accountId, accountId),
				inArray(rentCharges.leaseId, leaseIds),
				eq(rentCharges.kind, 'rent')
			)
		);
}

type RentRow = Awaited<ReturnType<typeof rentRows>>[number];

/** Runs a read for the leases, in chunks, or once for every lease of the account without ids. */
function forLeases<T>(
	leaseIds: readonly string[] | undefined,
	query: (ids?: string[]) => Promise<T[]>
): Promise<T[]> {
	return leaseIds ? selectInChunks(leaseIds, query) : query();
}

/** The charge view of the leases of the account (every one without ids), as stored. */
async function chargeView(
	db: Database,
	accountId: string,
	leaseIds: readonly string[] | undefined
): Promise<ChargeLease[]> {
	const [leaseRows, changeRows] = await Promise.all([
		forLeases(leaseIds, (ids) => chargeLeaseRows(db, accountId, ids)),
		forLeases(leaseIds, (ids) => historyRows(db, accountId, ids))
	]);
	const changesByLease: Map<string, RentChange[]> = groupByLease(changeRows);
	return leaseRows.map((lease) => ({ ...lease, changes: changesByLease.get(lease.id) ?? [] }));
}

/** The charge view of the given leases of the account, as stored. Two selects per 90 leases. */
export async function loadChargeLeases(
	db: Database,
	accountId: string,
	leaseIds: readonly string[]
): Promise<ChargeLease[]> {
	return chargeView(db, accountId, [...new Set(leaseIds)]);
}

/** The Bundesland of each unit's property, for the due dates of leases not stored yet. */
export async function unitStates(
	db: Database,
	accountId: string,
	unitIds: readonly string[]
): Promise<Map<string, GermanState | null>> {
	const rows = await selectInChunks([...new Set(unitIds)], (ids) =>
		db
			.select({ unitId: units.id, state: properties.state })
			.from(units)
			.innerJoin(properties, eq(properties.id, units.propertyId))
			.where(and(eq(units.accountId, accountId), inArray(units.id, ids)))
	);
	return new Map(rows.map((row) => [row.unitId, row.state]));
}

type SyncOptions = { untilMonth?: IsoMonth; otherCharges?: number };

/**
 * The statements that bring the `rent` charges of the given leases in line with their term and
 * rent history, up to `untilMonth`, for the caller's batch. The leases are passed as they will be
 * once that batch ran, so a command that changes a lease or its history commits the change and
 * the charges together, or neither; the quota is checked here, before anything is written. Rows
 * already stored beyond `untilMonth` stay as long as they are within the term, so a call with an
 * earlier horizon never deletes what a later one generated. `otherCharges` counts the rows of other
 * kinds the caller's batch inserts as well (an Anfangssaldo), so the quota check covers the whole
 * batch. Only leases of the account are touched, other kinds of charges never. Derived data, so
 * no audit entries.
 */
export async function chargeSyncStatements(
	db: Database,
	accountId: string,
	chargeLeases: readonly ChargeLease[],
	options: SyncOptions = {}
): Promise<{ statements: Statement[]; sync: ChargeSync }> {
	const otherCharges = options.otherCharges ?? 0;
	if (otherCharges > 0) await assertQuota(db, accountId, 'rentCharges', otherCharges);
	const stored = await selectInChunks(
		chargeLeases.map((lease) => lease.id),
		(ids) => rentRows(db, accountId, ids)
	);
	return syncStatementsFrom(db, accountId, chargeLeases, stored, options);
}

/**
 * chargeSyncStatements from the `rent` rows the caller read already (`stored`: every one of those
 * leases; rows of other leases are ignored), so the sync needs no read of its own. The quota is only
 * read when the sync inserts.
 */
async function syncStatementsFrom(
	db: Database,
	accountId: string,
	chargeLeases: readonly ChargeLease[],
	stored: readonly RentRow[],
	{ untilMonth = monthOf(today()), otherCharges = 0 }: SyncOptions = {}
): Promise<{ statements: Statement[]; sync: ChargeSync }> {
	// Rent charges always have a due date; only a statement's Nachzahlung waits for one.
	const chargesByLease = groupByLease(
		stored.map((row) => ({ ...row, dueDate: row.dueDate ?? '' }))
	);

	const inserts: (typeof rentCharges.$inferInsert)[] = [];
	const updates: (ExpectedCharge & { id: string })[] = [];
	const removals: string[] = [];
	for (const lease of chargeLeases) {
		const existing = chargesByLease.get(lease.id) ?? [];
		// Keep checking the months already generated, even past the requested horizon.
		const horizon = existing.reduce(
			(latest, row) => (row.period > latest ? row.period : latest),
			untilMonth
		);
		const expected = expectedRentCharges(lease, lease.changes, horizon);
		const diff = diffCharges(existing, expected);
		for (const charge of diff.insert) {
			inserts.push({
				id: crypto.randomUUID(),
				accountId,
				leaseId: lease.id,
				kind: 'rent',
				...charge
			});
		}
		updates.push(...diff.update);
		removals.push(...diff.remove);
	}

	if (inserts.length > 0) {
		await assertQuota(db, accountId, 'rentCharges', inserts.length + otherCharges);
	}
	const statements: Statement[] = [
		// Two requests may sync the same lease at once; the unique index lets the second one lose.
		...chunk(inserts, rowsPerStatement(rentCharges)).map((rows) =>
			db.insert(rentCharges).values(rows).onConflictDoNothing()
		),
		...updates.map((charge) =>
			db
				.update(rentCharges)
				.set({
					dueDate: charge.dueDate,
					baseRent: charge.baseRent,
					parkingRent: charge.parkingRent,
					operatingCostPrepayment: charge.operatingCostPrepayment,
					heatingCostPrepayment: charge.heatingCostPrepayment,
					amount: charge.amount
				})
				.where(and(eq(rentCharges.accountId, accountId), eq(rentCharges.id, charge.id)))
		),
		...chunkIds(removals).flatMap((ids) =>
			deleteWithDependents(
				db,
				rentCharges,
				and(
					eq(rentCharges.accountId, accountId),
					eq(rentCharges.kind, 'rent'),
					inArray(rentCharges.id, ids)
				)
			)
		)
	];
	return {
		statements,
		sync: { inserted: inserts.length, updated: updates.length, removed: removals.length }
	};
}

/**
 * chargeSyncStatements for one stored lease, with what the caller's batch changes in it (`pending`:
 * the term, the state of a new unit, the rent history). Nothing when the lease is not the account's.
 */
export async function leaseChargeStatements(
	db: Database,
	accountId: string,
	leaseId: string,
	pending: Partial<Omit<ChargeLease, 'id'>> = {}
): Promise<Statement[]> {
	const [[lease], stored] = await Promise.all([
		loadChargeLeases(db, accountId, [leaseId]),
		rentRows(db, accountId, [leaseId])
	]);
	if (!lease) return [];
	return (await syncStatementsFrom(db, accountId, [{ ...lease, ...pending }], stored)).statements;
}

/**
 * Brings the `rent` charges of the given stored leases in line with their term and rent history,
 * up to `untilMonth`; see chargeSyncStatements. A command that changes a lease or its history
 * builds those statements into its own batch instead.
 */
export async function ensureCharges(
	db: Database,
	accountId: string,
	leaseIds: string[],
	untilMonth: IsoMonth = monthOf(today())
): Promise<ChargeSync> {
	const requested = [...new Set(leaseIds)];
	const [chargeLeases, stored] = await Promise.all([
		loadChargeLeases(db, accountId, requested),
		selectInChunks(requested, (ids) => rentRows(db, accountId, ids))
	]);
	const { statements, sync } = await syncStatementsFrom(db, accountId, chargeLeases, stored, {
		untilMonth
	});
	await runBatch(db, statements);
	return sync;
}

async function ownsLease(db: Database, accountId: string, leaseId: string): Promise<boolean> {
	const rows = await db
		.select({ id: leases.id })
		.from(leases)
		.where(and(eq(leases.accountId, accountId), eq(leases.id, leaseId)));
	return rows.length > 0;
}

export type ChargeInput = {
	leaseId: string;
	/** Rent charges are derived; see ensureCharges. */
	kind: Exclude<RentChargeKind, 'rent'>;
	period: IsoMonth;
	/** Null while not due: a statement's Nachzahlung before the statement reached the tenant. */
	dueDate: IsoDate | null;
	/** Positive = the tenant owes, negative = a credit to the tenant. */
	amount: number;
	/** The statement or CO₂ split the charge comes from; posted once per lease (unique index). */
	referenceId?: string | null;
	/** The charge this one reverses, for a corrected or late delivered statement. */
	reversesChargeId?: string | null;
	note?: string | null;
};

function chargeSummary(
	charge: { kind: RentChargeKind; period: IsoMonth; amount: number },
	verb: string
): string {
	const what = `${rentChargeKindLabels[charge.kind]} ${formatMonth(charge.period)}`;
	return charge.amount < 0
		? `${what} als Gutschrift über ${formatCents(-charge.amount)} ${verb}`
		: `${what} über ${formatCents(charge.amount)} ${verb}`;
}

/**
 * The insert statement for a charge, with its id, so a feature can post the charge inside its
 * own runBatch together with the records it belongs to and its audit entry. The lease must
 * already be checked against the account.
 */
export function chargeEntry(
	db: Database,
	context: AuditContext,
	input: ChargeInput,
	id: string = crypto.randomUUID()
): { id: string; statement: Statement } {
	const statement = db.insert(rentCharges).values({
		id,
		accountId: context.accountId,
		leaseId: input.leaseId,
		period: input.period,
		dueDate: input.dueDate,
		amount: input.amount,
		kind: input.kind,
		referenceId: input.referenceId ?? null,
		reversesChargeId: input.reversesChargeId ?? null,
		note: input.note ?? null
	});
	return { id, statement };
}

/**
 * The insert of a charge with its audit entry, for a caller's batch (createLease posts the opening
 * balance with the new lease). The lease must already be checked against the account.
 */
export function chargeStatements(
	db: Database,
	context: AuditContext,
	id: string,
	input: ChargeInput
): BatchItem<'sqlite'>[] {
	return [
		chargeEntry(db, context, input, id).statement,
		auditEntry(db, context, 'lease', input.leaseId, 'post', chargeSummary(input, 'gebucht'))
	];
}

/** Posts a charge with its audit entry. Returns undefined when the lease is not in the account. */
export async function postCharge(
	db: Database,
	context: AuditContext,
	input: ChargeInput
): Promise<string | undefined> {
	await assertQuota(db, context.accountId, 'rentCharges');
	if (!(await ownsLease(db, context.accountId, input.leaseId))) return undefined;
	const id = crypto.randomUUID();
	await runBatch(db, chargeStatements(db, context, id, input));
	return id;
}

/**
 * Deletes a manual posting. Rent rows are derived and would come back with the next sync;
 * statement and CO₂ postings are reversed by the feature that posted them, never deleted.
 */
export async function deleteCharge(
	db: Database,
	context: AuditContext,
	chargeId: string
): Promise<boolean> {
	const [charge] = await db
		.select()
		.from(rentCharges)
		.where(and(eq(rentCharges.accountId, context.accountId), eq(rentCharges.id, chargeId)));
	if (!charge || charge.kind !== 'adjustment') return false;
	await runBatch(db, [
		...deleteWithDependents(
			db,
			rentCharges,
			and(eq(rentCharges.accountId, context.accountId), eq(rentCharges.id, chargeId))
		),
		auditEntry(db, context, 'lease', charge.leaseId, 'delete', chargeSummary(charge, 'gelöscht'))
	]);
	return true;
}

export type PaymentInput = {
	rentPeriod?: IsoMonth | null;
	leaseId: string;
	date: IsoDate;
	/** Positive = received from the tenant, negative = refunded. */
	amount: number;
	source: PaymentSource;
	/** The bank transaction the payment was assigned from. */
	bankTransactionId?: string | null;
	/** The Gegenkonto of kind rent, e.g. „8005 Mieten Rudolf“. */
	contraAccountId?: string | null;
	note?: string | null;
};

/** The insert statement for a payment, with its id, for the banking feature's batches. */
export function paymentEntry(
	db: Database,
	context: AuditContext,
	input: PaymentInput,
	id: string = crypto.randomUUID()
): { id: string; statement: Statement } {
	const statement = db.insert(payments).values({
		id,
		accountId: context.accountId,
		leaseId: input.leaseId,
		date: input.date,
		amount: input.amount,
		source: input.source,
		bankTransactionId: input.bankTransactionId ?? null,
		rentPeriod: input.rentPeriod ?? null,
		contraAccountId: input.contraAccountId ?? null,
		note: input.note ?? null
	});
	return { id, statement };
}

function paymentSummary(payment: { date: IsoDate; amount: number }, verb: string): string {
	const what = payment.amount < 0 ? 'Rückzahlung' : 'Zahlung';
	return `${what} ${formatCents(Math.abs(payment.amount))} vom ${formatDate(payment.date)} ${verb}`;
}

/**
 * Books a payment with its audit entry. Returns undefined when the lease is not in the account.
 * `id` is the new payment's id, chosen by an API caller to make a repeated call safe.
 */
export async function createPayment(
	db: Database,
	context: AuditContext,
	input: PaymentInput,
	id?: string
): Promise<string | undefined> {
	await assertQuota(db, context.accountId, 'payments');
	if (!(await ownsLease(db, context.accountId, input.leaseId))) return undefined;
	const entry = paymentEntry(db, context, input, id);
	await runBatch(db, [
		entry.statement,
		auditEntry(db, context, 'lease', input.leaseId, 'create', paymentSummary(input, 'gebucht'))
	]);
	return entry.id;
}

/** Recheck the balance inside the write batch. Two tabs can both have read the
 * same offer, even when a second month's rent would still be outstanding. */
export async function receiveRents(
	db: Database,
	context: AuditContext,
	rows: readonly { leaseId: string; amount: number; balance: number }[],
	date: IsoDate,
	asOf: IsoDate
) {
	await assertQuota(db, context.accountId, 'payments', rows.length);
	const checks = rows.map(({ leaseId, balance }) =>
		and(
			eq(leases.accountId, context.accountId),
			eq(leases.id, leaseId),
			sql`(
				(select coalesce(sum(amount), 0) from ${rentCharges} where lease_id = leases.id and account_id = leases.account_id)
				- (select coalesce(sum(amount), 0) from ${payments} where lease_id = leases.id and account_id = leases.account_id)
				<> ${balance}
				or exists (select 1 from ${instalmentAgreements} where lease_id = leases.id and account_id = leases.account_id
					and start_date <= ${asOf} and (end_date is null or end_date > ${asOf}))
			)`
		)
	);
	// As in leaseLedger, a changed row would copy its own primary key, rolling back all writes.
	const guards = checks.map((changed) =>
		db.insert(leases).select(db.select().from(leases).where(changed))
	);
	const entries = rows.flatMap(({ leaseId, amount }) => [
		paymentEntry(db, context, { leaseId, date, amount, source: 'manual' }).statement,
		auditEntry(db, context, 'lease', leaseId, 'create', paymentSummary({ date, amount }, 'gebucht'))
	]);
	try {
		await runBatch(db, [...guards, ...entries]);
		return true;
	} catch (cause) {
		for (const changed of checks) {
			const [row] = await db.select({ id: leases.id }).from(leases).where(changed);
			if (row) return false;
		}
		throw cause;
	}
}

/** A payment of the account, as the API answers for a booked one. */
export async function getPayment(
	db: Database,
	accountId: string,
	paymentId: string
): Promise<{ id: string; leaseId: string; date: IsoDate; amount: number } | undefined> {
	const [row] = await db
		.select({
			id: payments.id,
			leaseId: payments.leaseId,
			date: payments.date,
			amount: payments.amount
		})
		.from(payments)
		.where(and(eq(payments.accountId, accountId), eq(payments.id, paymentId)));
	return row;
}

/**
 * Deletes a payment of the account. One assigned from a bank transaction is undone by the banking
 * feature, which also resets the transaction; deleting it here would leave the transaction
 * marked as matched.
 */
export async function deletePayment(
	db: Database,
	context: AuditContext,
	paymentId: string
): Promise<'deleted' | 'from-bank' | 'from-settlement' | 'missing'> {
	const [payment] = await db
		.select()
		.from(payments)
		.where(and(eq(payments.accountId, context.accountId), eq(payments.id, paymentId)));
	if (!payment) return 'missing';
	if (payment.bankTransactionId) return 'from-bank';
	if (payment.settlementId) return 'from-settlement';
	await runBatch(db, [
		db
			.delete(payments)
			.where(and(eq(payments.accountId, context.accountId), eq(payments.id, paymentId))),
		auditEntry(db, context, 'lease', payment.leaseId, 'delete', paymentSummary(payment, 'gelöscht'))
	]);
	return 'deleted';
}

/** What the edit dialog of the ledger page changes: a manual payment or an adjustment. */
export type LedgerEdit = { date: IsoDate; amount: number; note: string | null };

/**
 * A line of the lease the landlord may change on the ledger page, a manual payment or an
 * adjustment, with what it holds; undefined for any other line.
 */
export async function getEditableLine(
	db: Database,
	accountId: string,
	leaseId: string,
	id: string
): Promise<(LedgerEdit & { kind: 'payment' | 'adjustment' }) | undefined> {
	const [payment] = await db
		.select()
		.from(payments)
		.where(
			and(eq(payments.accountId, accountId), eq(payments.leaseId, leaseId), eq(payments.id, id))
		);
	if (payment) {
		if (payment.bankTransactionId || payment.settlementId) return undefined;
		return { kind: 'payment', date: payment.date, amount: payment.amount, note: payment.note };
	}
	const [charge] = await db
		.select()
		.from(rentCharges)
		.where(
			and(
				eq(rentCharges.accountId, accountId),
				eq(rentCharges.leaseId, leaseId),
				eq(rentCharges.id, id)
			)
		);
	if (!charge || charge.kind !== 'adjustment') return undefined;
	const date = charge.dueDate ?? firstOfMonth(charge.period);
	return { kind: 'adjustment', date, amount: charge.amount, note: charge.note };
}

/** Changes a manual payment; one assigned from a bank transaction is changed there. */
export async function updatePayment(
	db: Database,
	context: AuditContext,
	paymentId: string,
	input: LedgerEdit
): Promise<'updated' | 'from-bank' | 'from-settlement' | 'missing'> {
	const ofAccount = and(eq(payments.accountId, context.accountId), eq(payments.id, paymentId));
	const [payment] = await db.select().from(payments).where(ofAccount);
	if (!payment) return 'missing';
	if (payment.bankTransactionId) return 'from-bank';
	if (payment.settlementId) return 'from-settlement';
	await runBatch(db, [
		db
			.update(payments)
			.set({ ...input, taxRentYear: null })
			.where(ofAccount),
		auditEntry(db, context, 'lease', payment.leaseId, 'update', paymentSummary(input, 'geändert'))
	]);
	return 'updated';
}

/** Changes a manual posting (Korrektur); false for any other charge. */
export async function updateAdjustment(
	db: Database,
	context: AuditContext,
	chargeId: string,
	input: LedgerEdit
): Promise<boolean> {
	const ofAccount = and(eq(rentCharges.accountId, context.accountId), eq(rentCharges.id, chargeId));
	const [charge] = await db.select().from(rentCharges).where(ofAccount);
	if (!charge || charge.kind !== 'adjustment') return false;
	const changed = {
		period: monthOf(input.date),
		dueDate: input.date,
		amount: input.amount,
		note: input.note
	};
	await runBatch(db, [
		db.update(rentCharges).set(changed).where(ofAccount),
		auditEntry(
			db,
			context,
			'lease',
			charge.leaseId,
			'update',
			chargeSummary({ ...charge, ...changed }, 'geändert')
		)
	]);
	return true;
}

type LedgerPosting = {
	/**
	 * A month's rent on the first of its month (the start of the charges in the first month), like
	 * a Sollstellung in bookkeeping; other charges on their due date (the day they were posted while
	 * they are not due), or on the payout date for a statement credit paid early. A payment
	 * stands on its date.
	 */
	date: IsoDate;
	id: string;
	/** "Miete April 2025", the kind of posting with its note, or the payment's note. */
	label: string;
	/** Charges as stored (positive = owed), payments as stored (positive = received). */
	amount: number;
} & (
	| {
			kind: 'charge';
			chargeKind: RentChargeKind;
			period: IsoMonth;
			dueDate: IsoDate | null;
			referenceId: string | null;
			reversesChargeId: string | null;
	  }
	| {
			kind: 'payment';
			source: PaymentSource;
			bankTransactionId: string | null;
			rentPeriod: IsoMonth | null;
			contraAccountId: string | null;
			settlementId: string | null;
	  }
);

export type LedgerLine = LedgerPosting & {
	/** Charges minus payments up to this line; positive = Rückstand, negative = Guthaben. */
	balance: number;
};

export type Ledger = {
	lines: LedgerLine[];
	/** Sums of the lines returned. */
	charged: number;
	paid: number;
	/** The balance at the end of the window: what was carried over plus charged minus paid. */
	balance: number;
};

export function chargeLabel(charge: {
	kind: RentChargeKind;
	period: IsoMonth;
	note: string | null;
}) {
	const label = `${rentChargeKindLabels[charge.kind]} ${formatMonth(charge.period)}`;
	return charge.note ? `${label}: ${charge.note}` : label;
}

function paymentLabel(payment: { amount: number; note: string | null }) {
	return payment.note || (payment.amount < 0 ? 'Rückzahlung' : 'Zahlung');
}

type LedgerEntry = LedgerPosting & { createdAt: Date };

/** Oldest first; a charge and a payment on the same day show the charge first. */
function compareEntries(a: LedgerEntry, b: LedgerEntry): number {
	if (a.date !== b.date) return a.date < b.date ? -1 : 1;
	if (a.kind !== b.kind) return a.kind === 'charge' ? -1 : 1;
	return a.createdAt.getTime() - b.createdAt.getTime() || a.id.localeCompare(b.id);
}

/**
 * The ledger of one lease, charges and payments interleaved with a running balance. With a
 * window, lines before `from` are left out but still count towards the balance, so the balance
 * shown is always the real one on that day.
 */
export async function listLedger(
	db: Database,
	accountId: string,
	leaseId: string,
	options: { from?: IsoDate; to?: IsoDate } = {}
): Promise<Ledger> {
	const readCharges = () =>
		db
			.select()
			.from(rentCharges)
			.where(and(eq(rentCharges.accountId, accountId), eq(rentCharges.leaseId, leaseId)));
	// The rent charges are synced (ensureCharges) from the same reads as the ledger, and only read
	// again when the sync changed a row.
	const [[lease], storedCharges, paymentRows] = await Promise.all([
		loadChargeLeases(db, accountId, [leaseId]),
		readCharges(),
		db
			.select()
			.from(payments)
			.where(and(eq(payments.accountId, accountId), eq(payments.leaseId, leaseId)))
	]);
	let chargeRows = storedCharges;
	if (lease) {
		const rent = storedCharges.filter((row) => row.kind === 'rent');
		const { statements } = await syncStatementsFrom(db, accountId, [lease], rent);
		if (statements.length > 0) {
			await runBatch(db, statements);
			chargeRows = await readCharges();
		}
	}
	const chargesStart = lease ? trackedFrom(lease) : undefined;
	const { payouts } = reconcileStatementCredits(chargeRows, paymentRows);
	/** The day a charge stands on the ledger; see LedgerLine.date. */
	const chargeDate = (row: (typeof chargeRows)[number]): IsoDate => {
		if (row.kind !== 'rent') return payouts.get(row)?.date ?? row.dueDate ?? dayOf(row.createdAt);
		const first = firstOfMonth(row.period);
		return chargesStart && chargesStart > first ? chargesStart : first;
	};
	const entries: LedgerEntry[] = [
		...chargeRows.map((row) => ({
			date: chargeDate(row),
			kind: 'charge' as const,
			chargeKind: row.kind,
			period: row.period,
			dueDate: row.dueDate,
			referenceId: row.referenceId,
			reversesChargeId: row.reversesChargeId,
			id: row.id,
			label: chargeLabel(row),
			amount: row.amount,
			createdAt: row.createdAt
		})),
		...paymentRows.map((row) => ({
			date: row.date,
			kind: 'payment' as const,
			source: row.source,
			bankTransactionId: row.bankTransactionId,
			rentPeriod: row.rentPeriod,
			contraAccountId: row.contraAccountId,
			settlementId: row.settlementId,
			id: row.id,
			label: paymentLabel(row),
			amount: row.amount,
			createdAt: row.createdAt
		}))
	].sort(compareEntries);

	const lines: LedgerLine[] = [];
	let balance = 0;
	let charged = 0;
	let paid = 0;
	for (const entry of entries) {
		if (options.to && entry.date > options.to) break;
		balance += entry.kind === 'charge' ? entry.amount : -entry.amount;
		if (options.from && entry.date < options.from) continue;
		if (entry.kind === 'charge') charged += entry.amount;
		else paid += entry.amount;
		const { createdAt, ...line } = entry;
		void createdAt;
		lines.push({ ...line, balance });
	}
	return { lines, charged, paid, balance };
}

export type LeaseBalance = {
	/** Only present while the agreement applies or the provisional arrears need review. */
	instalmentActive?: true;
	instalmentReview?: true;
	leaseId: string;
	charged: number;
	paid: number;
	/** charged − paid, including charges not due yet; positive = owed, negative = Guthaben. */
	balance: number;
	/**
	 * The Rückstand: charges due by `asOf` minus the payments made by `asOf`, at least 0. A month's
	 * rent before its due day, a correction dated later, a Nachzahlung before it is due (30 days
	 * after the statement reached the tenant), a CO₂ credit before its date and a payment dated
	 * later do not count yet.
	 */
	overdue: number;
	/** The last day by `asOf` money came in, null when nothing was paid by then. */
	lastPaymentDate: IsoDate | null;
	/**
	 * The month (of the due date) of the oldest due charge the payments do not cover: payments and
	 * due credits pay the oldest due charges first. Null when nothing is overdue.
	 */
	openSince: IsoMonth | null;
	/** The due date of that charge, null when nothing is overdue. */
	openSinceDate: IsoDate | null;
	/**
	 * The newest charge due by `asOf` (no credit, no refund): its due date, amount and whether it
	 * is a month's rent, with the amount still open on that date. Null when nothing was due yet.
	 */
	lastDue: { date: IsoDate; amount: number; rent: boolean; open: number } | null;
};

type BalanceCharge = Pick<
	typeof rentCharges.$inferSelect,
	'id' | 'kind' | 'amount' | 'dueDate' | 'referenceId' | 'reversesChargeId'
>;
type BalancePayment = {
	rentPeriod?: IsoMonth | null;
	date: IsoDate;
	createdAt: Date;
	amount: number;
	note?: string | null;
};

/** The newest positive charge due by `asOf`, excluding refunds. */
function lastDueCharge(
	charges: readonly (OrdinaryAllocation | ScheduledAllocation)[],
	asOf: IsoDate
): LeaseBalance['lastDue'] {
	let last: LeaseBalance['lastDue'] = null;
	for (const charge of charges) {
		const amount = charge.source ? charge.source.amount : charge.faceAmount;
		const rent = charge.source?.kind === 'rent';
		if (amount <= 0 || !charge.dueDate || charge.dueDate > asOf) continue;
		if (!last || charge.dueDate > last.date) {
			last = { open: 0, date: charge.dueDate, amount, rent };
		} else if (charge.dueDate === last.date) {
			last = {
				open: 0,
				date: last.date,
				amount: last.amount + amount,
				rent: last.rent && rent
			};
		}
	}
	return last;
}

type LedgerCharge = BalanceCharge & { label?: string; period?: IsoMonth };
type OrdinaryAllocation = DueCharge & {
	source: LedgerCharge;
	instalment?: undefined;
	faceAmount?: undefined;
	prior?: undefined;
};
type ScheduledAllocation = DueCharge & {
	source?: undefined;
	instalment: true;
	faceAmount: number;
	prior?: boolean;
};
type RefundAllocation = DueCharge & {
	source?: undefined;
	instalment?: true;
	faceAmount?: undefined;
	prior?: undefined;
};
type Allocation = OrdinaryAllocation | ScheduledAllocation | RefundAllocation;

/**
 * A negative entry cannot identify the payment it reverses. For a conservative projection,
 * reopen at most the designated instalments on their original dates. Keep these dates
 * after explicit closure too, so no refund silently starts accruing retroactive interest.
 * A statement payout has already been reconciled and is never a reversal here.
 */
function instalmentRefunds(
	agreements: readonly InstalmentAgreement[],
	payments: readonly BalancePayment[],
	reserved: ReadonlyMap<string, number>,
	asOf: IsoDate
) {
	const returned = new Map<string, number>();
	const held = new Map<BalancePayment, number>();
	if (agreements.length)
		for (const payment of payments) {
			if (payment.date > asOf || payment.amount >= 0) continue;
			const agreement = agreements.find(
				(row) => row.startDate <= payment.date && (!row.endDate || payment.date < row.endDate)
			);
			if (!agreement) continue;
			const { rentMonth } = agreement;
			const { scheduled } = splitDesignation(agreement, reserved.get(rentMonth) ?? 0);
			const previous = returned.get(rentMonth) ?? 0;
			const amount = Math.min(-payment.amount, scheduled - previous);
			held.set(payment, amount);
			returned.set(rentMonth, previous + amount);
		}
	return { returned, held };
}

/**
 * One lease's open items both for the overview and for letters. An early payout settles
 * its own credit. Keep both out of FIFO so an unpaid rent keeps its amount and due date.
 * The overview needs no labels and can skip reading the notes of the whole account.
 */
export function ledgerOpenItems(
	charges: readonly LedgerCharge[],
	payments: readonly BalancePayment[],
	asOf: IsoDate,
	lease?: ChargeLease,
	agreements: readonly InstalmentAgreement[] = []
) {
	const remaining = reconcileStatementCredits(charges, payments);
	const { reserved, total } = designatedRent(remaining.charges, remaining.payments, asOf, lease);
	const started = agreements.filter((row) => row.startDate <= asOf);
	const active = started.find((row) => !row.endDate || row.endDate > asOf);
	const byMonth = new Map(started.map((row) => [row.rentMonth, row]));
	let review =
		!!active &&
		!matchesRent(
			active,
			remaining.charges.find((row) => row.kind === 'rent' && row.period === active.rentMonth)
		);
	const chargeDue: (OrdinaryAllocation | ScheduledAllocation)[] = [];
	const scheduled: ScheduledAllocation[] = [];
	const { returned, held } = instalmentRefunds(started, remaining.payments, reserved, asOf);
	if (active && returned.has(active.rentMonth)) review = true;
	for (const charge of remaining.charges) {
		const { kind, period, amount, dueDate, label = '' } = charge;
		const month = kind === 'rent' ? period : undefined;
		const agreement = month && byMonth.get(month);
		let designated = month ? (reserved.get(month) ?? 0) : 0;
		if (!agreement) {
			chargeDue.push({ label, dueDate, amount: amount - designated, source: charge });
			continue;
		}
		const credits = splitDesignation(agreement, designated);
		designated -= returned.get(agreement.rentMonth) ?? 0;
		for (const part of scheduledRent(agreement, charge, asOf)) {
			if (part.amount === 0) continue;
			const applied = Math.min(part.prior ? credits.prior : designated, part.amount);
			designated -= applied;
			// The covered part retains its original priority even on a day with several debts.
			const target = part.prior ? chargeDue : scheduled;
			target.push({
				label: `${part.label} · ${label}`,
				dueDate: part.dueDate,
				amount: part.amount - applied,
				faceAmount: part.amount,
				prior: part.prior && agreement === active,
				instalment: true
			});
		}
	}
	// On the same day ordinary rent precedes an instalment. Keep gross figures for lastDue,
	// including a charge fully covered by a designated payment. A refund is never a rent charge.
	chargeDue.push(...scheduled);
	const lastDue = lastDueCharge(chargeDue, asOf);
	const due: Allocation[] = [...chargeDue];
	let received = 0;
	let stillDesignatedAtStart = 0;
	let lastPaymentDate: IsoDate | null = null;
	for (const payment of remaining.payments) {
		if (payment.date > asOf) continue;
		if (payment.amount < 0) {
			const amount = -payment.amount - (held.get(payment) ?? 0);
			due.push({
				label: payment.note || 'Rückzahlung',
				dueDate: payment.date,
				amount,
				...(held.has(payment) && { instalment: true as const })
			});
		} else if (payment.amount > 0) {
			received += payment.amount;
			// A later transfer or a backdated assignment can pay instalments, but cannot
			// replace a payment that covered part of the rent when the agreement was recorded.
			if (
				active &&
				payment.rentPeriod === active.rentMonth &&
				payment.date <= active.startDate &&
				payment.createdAt <= active.createdAt
			)
				stillDesignatedAtStart += payment.amount;
			if (!lastPaymentDate || payment.date > lastPaymentDate) lastPaymentDate = payment.date;
		}
	}
	const allocated = openItems(due, received - total, asOf);
	// A late change has reopened a part assumed to be covered on the signing day.
	if (
		active &&
		(stillDesignatedAtStart < active.designatedAtStart || allocated.some((row) => row.prior))
	)
		review = true;
	const items: OpenItem[] = allocated.map(
		({ label, dueDate, open, amount, faceAmount, instalment }) => ({
			label,
			dueDate,
			open,
			amount: faceAmount ?? amount,
			...(instalment && { instalment })
		})
	);
	if (lastDue)
		lastDue.open = items.reduce(
			(sum, item) => sum + (item.dueDate === lastDue.date ? item.open : 0),
			0
		);
	// The earliest eligible month's whole outstanding amount. Use the actual charge id, never
	// the formatted label or a client-supplied sum, and never schedule the same month twice.
	const eligible =
		!active &&
		allocated.find(
			(row) =>
				row.source?.kind === 'rent' && row.source.period && row.open >= 2 && row.dueDate < asOf
		);
	const candidate: RentArrears | null =
		eligible && eligible.source?.period
			? {
					chargeId: eligible.source.id,
					rentMonth: eligible.source.period,
					chargeDueDate: eligible.dueDate,
					chargeAmount: eligible.source.amount,
					designatedAtStart: reserved.get(eligible.source.period) ?? 0,
					amount: eligible.open
				}
			: null;
	return {
		items,
		lastPaymentDate,
		lastDue,
		candidate,
		...(active && { instalmentActive: true as const }),
		...(review && { instalmentReview: true as const })
	};
}

/**
 * The balance of every lease of the account, largest balance first. Charges are synced up to
 * `untilMonth` (default: the current month) before the sums are taken; `asOf` (default: today)
 * decides which charges are due and which payments are made for `overdue`, `openSince` and
 * `lastPaymentDate`. `leaseIds` narrows it to those leases (the tenant page).
 */
export async function listBalances(
	db: Database,
	accountId: string,
	options: {
		untilMonth?: IsoMonth;
		asOf?: IsoDate;
		leaseIds?: readonly string[];
		strictAsOf?: boolean;
	} = {}
): Promise<LeaseBalance[]> {
	const asOf = options.asOf ?? today();
	const requested = options.leaseIds && [...new Set(options.leaseIds)];
	const chargesOf = (ids?: string[]) =>
		db
			.select({
				...rentRowColumns,
				kind: rentCharges.kind,
				referenceId: rentCharges.referenceId,
				reversesChargeId: rentCharges.reversesChargeId
			})
			.from(rentCharges)
			.where(
				and(
					eq(rentCharges.accountId, accountId),
					ids ? inArray(rentCharges.leaseId, ids) : undefined
				)
			);
	// The leases, their charges and payments in one round. The rent charges are synced
	// (ensureCharges) from these rows and only read again when the sync changed a row.
	const [chargeLeases, storedCharges, paymentRows, agreements] = await Promise.all([
		chargeView(db, accountId, requested),
		forLeases(requested, chargesOf),
		forLeases(requested, (ids) =>
			db
				.select({
					leaseId: payments.leaseId,
					date: payments.date,
					createdAt: payments.createdAt,
					amount: payments.amount,
					rentPeriod: payments.rentPeriod
				})
				.from(payments)
				.where(
					and(eq(payments.accountId, accountId), ids ? inArray(payments.leaseId, ids) : undefined)
				)
		),
		forLeases(requested, (ids) =>
			db
				.select()
				.from(instalmentAgreements)
				.where(
					and(
						eq(instalmentAgreements.accountId, accountId),
						ids ? inArray(instalmentAgreements.leaseId, ids) : undefined
					)
				)
		)
	]);
	const rent = storedCharges.filter((row) => row.kind === 'rent');
	const { statements } = await syncStatementsFrom(db, accountId, chargeLeases, rent, {
		untilMonth: options.untilMonth ?? (options.strictAsOf ? monthOf(asOf) : undefined)
	});
	let chargeRows = storedCharges;
	if (statements.length > 0) {
		await runBatch(db, statements);
		chargeRows = await forLeases(requested, chargesOf);
	}
	const chargesByLease = groupByLease(chargeRows);
	const paymentsByLease = groupByLease(paymentRows);
	const agreementsByLease = groupByLease(agreements);
	const balances = chargeLeases.map((lease): LeaseBalance => {
		const leaseId = lease.id;
		const allCharges = chargesByLease.get(leaseId) ?? [];
		const allPayments = paymentsByLease.get(leaseId) ?? [];
		const charges = options.strictAsOf
			? allCharges.filter((charge) => charge.dueDate !== null && charge.dueDate <= asOf)
			: allCharges;
		const payments = options.strictAsOf
			? allPayments.filter((payment) => payment.date <= asOf)
			: allPayments;
		const { items, lastPaymentDate, lastDue, instalmentActive, instalmentReview } = ledgerOpenItems(
			charges,
			payments,
			asOf,
			lease,
			agreementsByLease.get(leaseId)
		);
		const openSinceDate = items[0]?.dueDate ?? null;
		// The overall balance counts every booking (up to asOf when strictAsOf is set).
		const paid = payments.reduce((sum, payment) => sum + payment.amount, 0);
		const charged = charges.reduce((sum, charge) => sum + charge.amount, 0);
		return {
			leaseId,
			charged,
			paid,
			balance: charged - paid,
			...(instalmentActive && { instalmentActive }),
			...(instalmentReview && { instalmentReview }),
			overdue: items.reduce((sum, item) => sum + item.open, 0),
			openSince: openSinceDate ? monthOf(openSinceDate) : null,
			openSinceDate,
			lastDue,
			lastPaymentDate
		};
	});
	return balances.sort((a, b) => b.balance - a.balance || a.leaseId.localeCompare(b.leaseId));
}

export type LedgerLineDetail =
	| { kind: 'charge'; chargeKind: RentChargeKind }
	| { kind: 'payment'; source: PaymentSource; bankTransactionId: string | null };

/**
 * What stands behind each ledger line, by line id: the kind of a charge, the source of a payment.
 * The delete action checks this without computing the full ledger or syncing charges.
 */
export async function listLedgerLineDetails(
	db: Database,
	accountId: string,
	leaseId: string
): Promise<Record<string, LedgerLineDetail>> {
	const [chargeRows, paymentRows] = await Promise.all([
		db
			.select({ id: rentCharges.id, kind: rentCharges.kind })
			.from(rentCharges)
			.where(and(eq(rentCharges.accountId, accountId), eq(rentCharges.leaseId, leaseId))),
		db
			.select({
				id: payments.id,
				source: payments.source,
				bankTransactionId: payments.bankTransactionId
			})
			.from(payments)
			.where(and(eq(payments.accountId, accountId), eq(payments.leaseId, leaseId)))
	]);
	const details: Record<string, LedgerLineDetail> = {};
	for (const row of chargeRows) details[row.id] = { kind: 'charge', chargeKind: row.kind };
	for (const row of paymentRows) {
		details[row.id] = {
			kind: 'payment',
			source: row.source,
			bankTransactionId: row.bankTransactionId
		};
	}
	return details;
}

/** The latest payment received on a lease, for "Wie letzte Zahlung" on the payment form. */
export type LastPayment = { date: IsoDate; amount: number; note: string | null };

/** The latest incoming payment of the lease (by date, then entry), refunds left out. One select. */
export async function lastPayment(
	db: Database,
	accountId: string,
	leaseId: string
): Promise<LastPayment | undefined> {
	const [row] = await db
		.select({
			date: payments.date,
			// The parts of one transfer share a bank id. Manual payments stay separate.
			amount: sql<number>`sum(${payments.amount}) over (partition by coalesce(${payments.bankTransactionId}, ${payments.id}))`,
			note: payments.note,
			source: payments.source
		})
		.from(payments)
		.where(
			and(
				eq(payments.accountId, accountId),
				eq(payments.leaseId, leaseId),
				gt(payments.amount, 0),
				ne(payments.source, 'deposit')
			)
		)
		.orderBy(desc(payments.date), desc(payments.createdAt))
		.limit(1);
	if (!row) return undefined;
	// The note of a bank payment is the transfer's purpose ("Miete Oktober"), not one to repeat.
	return { date: row.date, amount: row.amount, note: row.source === 'manual' ? row.note : null };
}
