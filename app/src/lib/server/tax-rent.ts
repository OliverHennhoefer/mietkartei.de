import { and, between, eq, gt, or } from 'drizzle-orm';
import { formatDate, today } from '../dates';
import { namedRentPeriod } from '../domain/rent-period';
import { formatCents } from '../money';
import { auditEntry, type AuditContext } from './audit';
import type { Database } from './db';
import { runBatch } from './db/batch';
import { leases, payments, units } from './db/schema';
import { loadChargeLeases, rentChargeForMonth } from './ledger';

/** January rent can be received in the preceding ten days. The due date
 * must also be within the window. An overdue December rent normally isn't.
 * Offer a review in both years, without assuming that matching amounts alone
 * establish economic attribution or changing the underlying payment. */
export async function reviewJanuaryRent(
	db: Database,
	accountId: string,
	propertyId: string,
	year: number
) {
	const december = (y: number) => between(payments.date, `${y}-12-22`, `${y}-12-31`);
	const rows = await db
		.select({
			id: payments.id,
			leaseId: payments.leaseId,
			unit: units.name,
			date: payments.date,
			amount: payments.amount,
			bankId: payments.bankTransactionId,
			period: payments.rentPeriod,
			note: payments.note,
			taxYear: payments.taxRentYear
		})
		.from(payments)
		.innerJoin(leases, eq(leases.id, payments.leaseId))
		.innerJoin(units, eq(units.id, leases.unitId))
		.where(
			and(
				eq(payments.accountId, accountId),
				eq(leases.accountId, accountId),
				eq(units.accountId, accountId),
				eq(units.propertyId, propertyId),
				gt(payments.amount, 0),
				or(december(year - 1), december(year))
			)
		)
		.orderBy(payments.date, payments.id);
	if (!rows.length) return [];
	const terms = await loadChargeLeases(
		db,
		accountId,
		rows.map((row) => row.leaseId)
	);
	const contracts = new Map(terms.map((term) => [term.id, term]));
	// Rent and prepayments on different Gegenkonten are one incoming transfer.
	const groups = new Map<string, (typeof rows)[number]>();
	for (const row of rows) {
		const key = row.bankId ? `bank:${row.leaseId}:${row.bankId}` : `payment:${row.id}`;
		const group = groups.get(key);
		if (group) group.amount += row.amount;
		else groups.set(key, row);
	}
	return [...groups.values()].flatMap((row) => {
		const january = Number(row.date.slice(0, 4)) + 1;
		const period = `${january}-01`;
		const term = contracts.get(row.leaseId);
		const charge = term && rentChargeForMonth(term, period);
		const named = row.period ?? namedRentPeriod(row.note ?? '', row.date);
		const confirmed = row.taxYear === january;
		if (
			!confirmed &&
			(!charge ||
				charge.dueDate > `${january}-01-10` ||
				// Confirmation moves an entire transfer. An excess may settle older rent.
				row.amount > charge.amount ||
				(named ? named !== period : charge.amount !== row.amount))
		)
			return [];
		return [
			{
				id: row.id,
				leaseId: row.leaseId,
				unit: row.unit,
				date: row.date,
				amount: row.amount,
				january,
				due: charge?.dueDate ?? null,
				confirmed,
				bankId: row.bankId
			}
		];
	});
}

/** Recheck the property, payment, contract and due date on submit. Always
 * allow undo, including after a subsequent change of the lease terms. */
export async function setJanuaryTaxYear(
	db: Database,
	context: AuditContext,
	propertyId: string,
	paymentId: string,
	january: number,
	confirm: boolean
) {
	if (!Number.isInteger(january) || january < 1901 || january > Number(today().slice(0, 4)) + 1)
		return false;
	const { accountId } = context;
	const rows = await reviewJanuaryRent(db, accountId, propertyId, january);
	const row = rows.find((entry) => entry.id === paymentId && entry.january === january);
	if (!row || row.confirmed === confirm) return false;
	const year = confirm ? january : january - 1;
	await runBatch(db, [
		db
			.update(payments)
			.set({ taxRentYear: confirm ? january : null })
			.where(
				and(
					eq(payments.accountId, accountId),
					eq(payments.leaseId, row.leaseId),
					row.bankId ? eq(payments.bankTransactionId, row.bankId) : eq(payments.id, row.id)
				)
			),
		auditEntry(
			db,
			context,
			'lease',
			row.leaseId,
			'update',
			`Miete ${formatCents(row.amount)} vom ${formatDate(row.date)} dem Steuerjahr ${year} zugeordnet (§ 11 EStG)`
		)
	]);
	return true;
}
