import { and, desc, eq, gt, gte, lte } from 'drizzle-orm';
import { addDays, type IsoDate } from '../../dates';
import {
	suggestContraAccount,
	suggestLease,
	type SuggestionSource
} from '../../domain/bank-matching';
import type { Database } from '../db';
import { bankTransactions } from '../db/schema';
import { listLeases, type LeaseSummary } from '../leases';
import type { LeaseBalance } from '../ledger';
import { listRules } from './rules';
import { leaseByIban, leaseHints } from './transactions';

export type PendingPayment = {
	transactionId: string;
	bookingDate: IsoDate;
	amount: number;
	source: SuggestionSource;
};

// Rent can arrive before it falls due, including in the preceding month.
const ADVANCE_DAYS = 31;

/**
 * Positive, still unassigned bookings the bank page would suggest for a lease in arrears.
 * Check the whole period, independent of the bank page's filters and pagination. A suggestion
 * is a reason to check a transaction, never a payment on the ledger.
 */
export async function pendingPaymentsByLease(
	db: Database,
	accountId: string,
	balances: readonly Pick<LeaseBalance, 'leaseId' | 'openSinceDate'>[],
	asOf: IsoDate,
	leases?: readonly LeaseSummary[]
): Promise<Map<string, PendingPayment[]>> {
	const result = new Map<string, PendingPayment[]>();
	const since = new Map<string, IsoDate>();
	let earliest = asOf;
	for (const { leaseId, openSinceDate } of balances) {
		if (!openSinceDate) continue;
		const from = addDays(openSinceDate, -ADVANCE_DAYS);
		since.set(leaseId, from);
		if (from < earliest) earliest = from;
	}
	if (!since.size) return result;

	const rows = await db
		.select({
			id: bankTransactions.id,
			bookingDate: bankTransactions.bookingDate,
			amount: bankTransactions.amount,
			counterpartIban: bankTransactions.counterpartIban,
			counterpartName: bankTransactions.counterpartName,
			purpose: bankTransactions.purpose
		})
		.from(bankTransactions)
		.where(
			and(
				eq(bankTransactions.accountId, accountId),
				eq(bankTransactions.status, 'unmatched'),
				gt(bankTransactions.amount, 0),
				gte(bankTransactions.bookingDate, earliest),
				lte(bankTransactions.bookingDate, asOf)
			)
		)
		.orderBy(desc(bankTransactions.bookingDate), bankTransactions.id);
	if (!rows.length) return result;

	const [rules, byIban, all] = await Promise.all([
		listRules(db, accountId),
		leaseByIban(db, accountId),
		leases ?? listLeases(db, accountId)
	]);
	const context = { rules, leaseByIban: byIban, leases: leaseHints(all) };
	for (const row of rows) {
		if (suggestContraAccount(row, rules)) continue;
		const suggestion = suggestLease(row, context);
		if (!suggestion) continue;
		const { leaseId, source } = suggestion;
		const from = since.get(leaseId);
		if (!from || row.bookingDate < from) continue;
		const pending = result.get(leaseId) ?? [];
		pending.push({
			transactionId: row.id,
			bookingDate: row.bookingDate,
			amount: row.amount,
			source
		});
		result.set(leaseId, pending);
	}
	return result;
}
