import { and, eq, gt, inArray, gte, lte } from 'drizzle-orm';
import { firstOfMonth, lastOfMonth, monthOf } from '../../dates';
import { leaseTenantName } from '../../domain/addressee';
import { ruleMatches, suggestLease } from '../../domain/bank-matching';
import { trackedFrom } from '../../domain/charges';
import { namedRentPeriod } from '../../domain/rent-period';
import type { Database } from '../db';
import { selectInChunks } from '../db/batch';
import { payments } from '../db/schema';
import { leaseLabel, type LeaseSummary } from '../leases';
import { planPayments } from './contra-accounts';
import type { MatchingRule } from './rules';
import { leaseHints, type leasePaymentHistory, type reviewTransactions } from './transactions';

type Reviewed = Awaited<ReturnType<typeof reviewTransactions>>[number];

/** One incoming transfer, one unambiguous lease. Keep competing rules, shared payers,
 * deposits and possible manual duplicates in the individual review queue. */
export async function rentSuggestions(
	db: Database,
	accountId: string,
	rows: Reviewed[],
	leases: LeaseSummary[],
	rules: MatchingRule[],
	history: Awaited<ReturnType<typeof leasePaymentHistory>>
) {
	const byId = new Map(leases.map((lease) => [lease.id, lease]));
	const hints = leaseHints(leases);
	const payers = new Map<string, Set<string>>();
	function remember(iban: string | null, leaseId: string) {
		if (!iban) return;
		const ids = payers.get(iban) ?? new Set<string>();
		ids.add(leaseId);
		payers.set(iban, ids);
	}
	for (const payment of history.payments) remember(payment.iban, payment.leaseId);
	for (const [iban, leaseId] of history.leaseByIban) remember(iban, leaseId);
	for (const row of rows) {
		if (row.suggestion && row.amount > 0) remember(row.counterpartIban, row.suggestion.leaseId);
	}
	const candidates = rows.flatMap((transaction) => {
		const { suggestion, amount, purpose, bookingDate, counterpartIban } = transaction;
		if (
			!suggestion ||
			amount <= 0 ||
			transaction.contraSuggestion ||
			transaction.handEntries.length ||
			/kaution|mietsicherheit/i.test(purpose)
		)
			return [];
		const { leaseId, source } = suggestion;
		const lease = byId.get(leaseId);
		if (!lease || (counterpartIban && payers.get(counterpartIban)!.size > 1)) return [];
		if (rules.some((rule) => rule.leaseId !== leaseId && ruleMatches(rule, transaction))) return [];
		if (source === 'rule' || source === 'iban') {
			const named = suggestLease(transaction, { rules: [], leaseByIban: new Map(), leases: hints });
			if (named && named.leaseId !== leaseId) return [];
		}
		const rentPeriod = namedRentPeriod(purpose, bookingDate);
		const month = rentPeriod ?? monthOf(bookingDate);
		if (month < monthOf(trackedFrom(lease)) || (lease.endDate && month > monthOf(lease.endDate)))
			return [];
		return [{ transaction, leaseId, source, amount, date: bookingDate, rentPeriod, month, lease }];
	});
	if (!candidates.length) return [];
	const months = candidates.flatMap((row) => [row.month, monthOf(row.date)]).sort();
	const ids = [...new Set(candidates.map((row) => row.leaseId))];
	const manual = await selectInChunks(ids, (group) =>
		db
			.select({
				leaseId: payments.leaseId,
				date: payments.date,
				amount: payments.amount
			})
			.from(payments)
			.where(
				and(
					eq(payments.accountId, accountId),
					inArray(payments.leaseId, group),
					eq(payments.source, 'manual'),
					gt(payments.amount, 0),
					gte(payments.date, firstOfMonth(months[0])),
					lte(payments.date, lastOfMonth(months[months.length - 1]))
				)
			)
	);
	const manualKeys = new Set(
		manual.map((row) => JSON.stringify([row.leaseId, monthOf(row.date), row.amount]))
	);
	const eligible = candidates.filter(
		({ leaseId, amount, month, date }) =>
			![month, monthOf(date)].some((m) => manualKeys.has(JSON.stringify([leaseId, m, amount])))
	);
	const plans = await planPayments(db, accountId, eligible);
	return eligible.flatMap(
		({ transaction, leaseId, source, amount, date, rentPeriod, lease }, index) => {
			if (rentPeriod !== plans[index].rentPeriod) return [];
			const { id, bankAccountName, counterpartName, purpose, fingerprint } = transaction;
			const label = leaseLabel(lease);
			const tenants = leaseTenantName(lease.tenants);
			return [
				{
					key: JSON.stringify([
						id,
						fingerprint,
						leaseId,
						amount,
						date,
						rentPeriod,
						source,
						label,
						tenants
					]),
					leaseId,
					amount,
					label,
					tenants,
					bank: { id, bankAccountName, counterpartName, purpose, date, rentPeriod, source },
					booking: { transaction, leaseId, rentPeriod, parts: plans[index].parts }
				}
			];
		}
	);
}
