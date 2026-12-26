import { and, asc, desc, eq, gt, gte, lte } from 'drizzle-orm';
import { addDays, type IsoDate } from '../dates';
import { suggestContraAccount, suggestLease } from '../domain/bank-matching';
import type { OpenItem } from '../domain/reminders';
import { sha256Hex } from '../encoding';
import { bankDataDates } from './bank/accounts';
import { listRules } from './bank/rules';
import { leaseByIban, leaseHints } from './bank/transactions';
import type { Database } from './db';
import { bankTransactions } from './db/schema';
import { listLeases } from './leases';

// Include rent paid ahead of the month, but do not flag every earlier unassigned payment.
const ADVANCE_DAYS = 14;

/** The bank page's suggestions, plus exact amounts without a better suggestion. Read all
 * incoming rows in the window, including those beyond the first page of the bank inbox. */
async function possiblePayments(
	db: Database,
	accountId: string,
	leaseId: string,
	items: readonly OpenItem[],
	from: IsoDate,
	today: IsoDate
) {
	const rows = await db
		.select({
			id: bankTransactions.id,
			bookingDate: bankTransactions.bookingDate,
			amount: bankTransactions.amount,
			counterpartName: bankTransactions.counterpartName,
			counterpartIban: bankTransactions.counterpartIban,
			purpose: bankTransactions.purpose
		})
		.from(bankTransactions)
		.where(
			and(
				eq(bankTransactions.accountId, accountId),
				eq(bankTransactions.status, 'unmatched'),
				gt(bankTransactions.amount, 0),
				gte(bankTransactions.bookingDate, from),
				lte(bankTransactions.bookingDate, today)
			)
		)
		.orderBy(desc(bankTransactions.bookingDate), asc(bankTransactions.id));
	if (!rows.length) return [];

	const [rules, byIban, leases] = await Promise.all([
		listRules(db, accountId),
		leaseByIban(db, accountId),
		listLeases(db, accountId)
	]);
	const context = { rules, leaseByIban: byIban, leases: leaseHints(leases) };
	const amounts = new Set(items.map((item) => item.open));
	amounts.add(items.reduce((sum, item) => sum + item.open, 0));
	return rows.flatMap((row) => {
		// A Gegenkonto rule takes precedence over a name in the text or a familiar amount.
		if (suggestContraAccount(row, rules)) return [];
		const suggestion = suggestLease(row, context);
		if (suggestion ? suggestion.leaseId !== leaseId : !amounts.has(row.amount)) return [];
		// The IBAN helps with matching but does not belong in the form or in the letter.
		const { id, bookingDate, amount, counterpartName, purpose } = row;
		return [
			{
				id,
				bookingDate,
				amount,
				counterpartName,
				purpose,
				source: suggestion?.source ?? ('amount' as const)
			}
		];
	});
}

/** Check through today even for backdated letters. The review applies only to these open
 * items and these specific suggestions. It neither settles them nor ignores a bank transaction. */
export async function reminderBankReview(
	db: Database,
	accountId: string,
	leaseId: string,
	items: readonly OpenItem[],
	today: IsoDate
) {
	if (!items.length) return null;
	const accounts = await bankDataDates(db, accountId, today);
	if (!accounts.length) return null;
	const from = addDays(items[0].dueDate, -ADVANCE_DAYS);
	const matches = await possiblePayments(db, accountId, leaseId, items, from, today);
	const key = matches.length ? await sha256Hex(JSON.stringify([leaseId, items, matches])) : '';
	return { accounts, from, matches, key };
}

export type ReminderBankReview = Awaited<ReturnType<typeof reminderBankReview>>;
