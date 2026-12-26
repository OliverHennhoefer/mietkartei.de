import { and, desc, eq, gt, lte } from 'drizzle-orm';
import {
	suggestContraAccount,
	suggestLease,
	type SuggestionSource
} from '../../domain/bank-matching';
import type { Database } from '../db';
import { bankTransactions } from '../db/schema';
import { listLeases, type LeaseSummary } from '../leases';
import { listRules } from './rules';
import { leaseByIban, leaseHints } from './transactions';

export type RentSuggestion = {
	id: string;
	amount: number;
	bookingDate: string;
	counterpartName: string;
	purpose: string;
	source: SuggestionSource;
};

/**
 * Possible incoming payments for the ledger, without triggering a bank sync. As on /bank,
 * bound the work to the latest 200. Match against ALL leases before applying any page filter.
 */
export async function rentSuggestions(
	db: Database,
	accountId: string,
	today: string,
	leases?: readonly LeaseSummary[]
) {
	const byLease = new Map<string, RentSuggestion[]>();
	const t = bankTransactions;
	const rows = await db
		.select({
			id: t.id,
			amount: t.amount,
			bookingDate: t.bookingDate,
			counterpartName: t.counterpartName,
			counterpartIban: t.counterpartIban,
			purpose: t.purpose
		})
		.from(t)
		.where(
			and(
				eq(t.accountId, accountId),
				eq(t.status, 'unmatched'),
				gt(t.amount, 0),
				lte(t.bookingDate, today)
			)
		)
		.orderBy(desc(t.bookingDate), desc(t.createdAt), t.occurrence, t.id)
		.limit(200);
	if (!rows.length) return byLease;

	const [rules, byIban, allLeases] = await Promise.all([
		listRules(db, accountId),
		leaseByIban(db, accountId),
		leases ?? listLeases(db, accountId)
	]);
	const context = {
		rules,
		leaseByIban: byIban,
		leases: leaseHints(allLeases),
		uniqueTextMatch: true
	};
	for (const row of rows) {
		if (suggestContraAccount(row, rules)) continue;
		const match = suggestLease(row, context);
		if (!match) continue;
		const items = byLease.get(match.leaseId) ?? [];
		const { id, amount, bookingDate, counterpartName, purpose } = row;
		items.push({ id, amount, bookingDate, counterpartName, purpose, source: match.source });
		byLease.set(match.leaseId, items);
	}
	return byLease;
}
