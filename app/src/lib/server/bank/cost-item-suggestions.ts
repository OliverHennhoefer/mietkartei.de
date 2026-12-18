import { and, eq, gte, lte, sql } from 'drizzle-orm';
import { addMonths } from '../../dates';
import type { Database } from '../db';
import { bankTransactions, costItems } from '../db/schema';
import { paidByCostItem } from '../operating-costs/cost-item-payments';

// Belege an outgoing bank transaction may pay: one still open whose open amount is exactly the
// transaction's (a Nachzahlung, a single invoice), or whose supplier the counterpart names (the
// next Abschlag to the same Versorger). Only Belege from 18 months before to six months after the
// booking date count, the window the Beleg page offers its payments in. At most MAX_SUGGESTIONS,
// exact amounts first.

const MAX_SUGGESTIONS = 3;

type BankTransaction = typeof bankTransactions.$inferSelect;

export type CostItemSuggestion = {
	id: string;
	description: string;
	propertyId: string;
	/** What is still unpaid of the Beleg. */
	open: number;
	/** The open amount is the transaction's. */
	exact: boolean;
	periodEnd: string;
};

/** Lower-case words of at least four letters, so "GASAG AG" and "Stadtwerke" can meet. */
function words(text: string): string[] {
	return text
		.toLowerCase()
		.split(/[^\p{L}\p{N}]+/u)
		.filter((word) => word.length >= 4);
}

export async function costItemSuggestions(
	db: Database,
	accountId: string,
	transactions: readonly Pick<
		BankTransaction,
		'id' | 'bookingDate' | 'amount' | 'counterpartName'
	>[]
): Promise<Map<string, CostItemSuggestion[]>> {
	const result = new Map<string, CostItemSuggestion[]>();
	const outgoing = transactions.filter((transaction) => transaction.amount < 0);
	if (outgoing.length === 0) return result;
	const dates = outgoing.map((transaction) => transaction.bookingDate).sort();
	const items = await db
		.select({
			id: costItems.id,
			description: costItems.description,
			supplier: costItems.supplier,
			propertyId: costItems.propertyId,
			amount: costItems.amount,
			periodStart: costItems.periodStart,
			periodEnd: costItems.periodEnd
		})
		.from(costItems)
		.where(
			and(
				eq(costItems.accountId, accountId),
				gte(costItems.periodEnd, addMonths(dates[0], -18)),
				lte(costItems.periodStart, addMonths(dates[dates.length - 1], 6)),
				sql`${costItems.amount} > 0`
			)
		);
	if (items.length === 0) return result;
	const paid = await paidByCostItem(
		db,
		accountId,
		items.map((item) => item.id)
	);
	const open = items
		.map((item) => ({
			...item,
			open: item.amount - (paid.get(item.id) ?? 0),
			supplierWords: words(item.supplier ?? '')
		}))
		.filter((item) => item.open > 0);
	for (const transaction of outgoing) {
		const amount = -transaction.amount;
		const counterpart = new Set(words(transaction.counterpartName));
		const fitting = open
			.filter(
				(item) =>
					addMonths(item.periodStart, -6) <= transaction.bookingDate &&
					transaction.bookingDate <= addMonths(item.periodEnd, 18)
			)
			.flatMap((item) => {
				const exact = item.open === amount;
				const named = item.supplierWords.some((word) => counterpart.has(word));
				return exact || named
					? [
							{
								id: item.id,
								description: item.description,
								propertyId: item.propertyId,
								open: item.open,
								exact,
								periodEnd: item.periodEnd
							}
						]
					: [];
			})
			.sort((a, b) => Number(b.exact) - Number(a.exact) || b.periodEnd.localeCompare(a.periodEnd))
			.slice(0, MAX_SUGGESTIONS);
		if (fitting.length > 0) result.set(transaction.id, fitting);
	}
	return result;
}
