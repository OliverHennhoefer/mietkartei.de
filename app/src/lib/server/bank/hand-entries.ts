import { and, eq, gte, inArray, isNull, lte } from 'drizzle-orm';
import { addDays, daysBetween } from '../../dates';
import type { Database } from '../db';
import { selectInChunks } from '../db/batch';
import { bankTransactions, expenses } from '../db/schema';
import { scopeLabels } from '../expenses';

// Expenses entered by hand that a bank transaction may turn out to be: a landlord who records a
// Beleg with „Bezahlt am …“ or an Ausgabe and imports the account statement later would
// otherwise count the money twice. A transaction of the same amount within MATCH_DAYS of the
// entry is offered to be matched with it; matching keeps the entry and its links (Beleg,
// Dienstleister, receipts) and only adds the bank transaction. A confirmed rule does not book
// such a transaction on import either, so the landlord decides.

/** How far the date typed by hand may be from the booking date. */
export const MATCH_DAYS = 45;

export type HandEntry = {
	id: string;
	date: string;
	amount: number;
	description: string;
	scopeLabel: string;
};

type BankTransaction = typeof bankTransactions.$inferSelect;
type TransactionRef = Pick<BankTransaction, 'id' | 'bookingDate' | 'amount'>;

/** The expense a transaction would book: money out is a positive expense. */
export const expenseAmount = (transaction: Pick<BankTransaction, 'amount'>) => -transaction.amount;

/**
 * The hand entries each transaction may be, by transaction id, nearest date first. One query per
 * 90 distinct amounts, besides the labels.
 */
export async function handEntriesFor(
	db: Database,
	accountId: string,
	transactions: readonly TransactionRef[]
): Promise<Map<string, HandEntry[]>> {
	const result = new Map<string, HandEntry[]>();
	if (transactions.length === 0) return result;
	const dates = transactions.map((transaction) => transaction.bookingDate).sort();
	const amounts = [...new Set(transactions.map(expenseAmount))];
	const [rows, label] = await Promise.all([
		selectInChunks(amounts, (group) =>
			db
				.select({
					id: expenses.id,
					date: expenses.date,
					amount: expenses.amount,
					description: expenses.description,
					propertyId: expenses.propertyId,
					unitId: expenses.unitId
				})
				.from(expenses)
				.where(
					and(
						eq(expenses.accountId, accountId),
						isNull(expenses.bankTransactionId),
						inArray(expenses.amount, group),
						gte(expenses.date, addDays(dates[0], -MATCH_DAYS)),
						lte(expenses.date, addDays(dates[dates.length - 1], MATCH_DAYS))
					)
				)
		),
		scopeLabels(db, accountId)
	]);
	for (const transaction of transactions) {
		const matches = rows
			.filter(
				(row) =>
					row.amount === expenseAmount(transaction) &&
					Math.abs(daysBetween(row.date, transaction.bookingDate)) <= MATCH_DAYS
			)
			.sort(
				(a, b) =>
					Math.abs(daysBetween(a.date, transaction.bookingDate)) -
					Math.abs(daysBetween(b.date, transaction.bookingDate))
			)
			.map((row) => ({
				id: row.id,
				date: row.date,
				amount: row.amount,
				description: row.description,
				scopeLabel: label(row)
			}));
		if (matches.length > 0) result.set(transaction.id, matches);
	}
	return result;
}
