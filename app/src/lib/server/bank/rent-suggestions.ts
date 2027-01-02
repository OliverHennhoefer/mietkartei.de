import { and, eq, gt, inArray, gte, lte } from 'drizzle-orm';
import { firstOfMonth, lastOfMonth, monthOf } from '../../dates';
import { leaseTenantName } from '../../domain/addressee';
import { ruleMatches, suggestLease, type LeaseHints } from '../../domain/bank-matching';
import { trackedFrom } from '../../domain/charges';
import { namedRentPeriod } from '../../domain/rent-period';
import type { Database } from '../db';
import { selectInChunks } from '../db/batch';
import { bankTransactions, payments } from '../db/schema';
import { leaseLabel, type LeaseSummary } from '../leases';
import { withRentKeys } from '../rent-selection';
import { planPayments } from './contra-accounts';
import type { MatchingRule } from './rules';
import { leaseHints, type leasePaymentHistory, type reviewTransactions } from './transactions';

type Reviewed = Awaited<ReturnType<typeof reviewTransactions>>[number];
type History = Awaited<ReturnType<typeof leasePaymentHistory>>;

// The individual review also suggests partial matches. For a batch, require whole
// words and check the unit independently, even if a name or IBAN already won.
function words(value: string) {
	return value
		.normalize()
		.toLowerCase()
		.replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ')
		.trim();
}

function textCheck(hints: LeaseHints[]) {
	// Different properties can have the same unit label, and tenants can share a surname.
	function index(field: 'lastNames' | 'unitNames') {
		const ids = new Map<string, Set<string>>();
		for (const lease of hints) {
			for (const name of lease[field]) {
				const phrase = words(name);
				if (phrase.length < 3) continue;
				const targets = ids.get(phrase) ?? new Set<string>();
				targets.add(lease.id);
				ids.set(phrase, targets);
			}
		}
		return ids;
	}
	const names = index('lastNames');
	const units = index('unitNames');
	return (
		row: Pick<Reviewed, 'counterpartName' | 'purpose'>,
		{ leaseId, source }: NonNullable<Reviewed['suggestion']>
	) => {
		const text = ' ' + words(row.counterpartName) + ' | ' + words(row.purpose) + ' ';
		function agrees(phrases: Map<string, Set<string>>, required: boolean) {
			let found = false;
			for (const [phrase, targets] of phrases) {
				if (!text.includes(' ' + phrase + ' ')) continue;
				if (!targets.has(leaseId)) return false;
				found = true;
			}
			return found || !required;
		}
		return agrees(names, source === 'name') && agrees(units, source === 'unit');
	};
}

// A filter must not resolve a shared payer. Only look up senders from the
// current page, across all of the landlord's receiving accounts and pages.
async function openFromSenders(db: Database, accountId: string, rows: Reviewed[]) {
	const ibans = new Set(
		rows.flatMap((row) => (row.suggestion && row.counterpartIban ? [row.counterpartIban] : []))
	);
	return selectInChunks([...ibans], (group) =>
		db
			.select({
				counterpartIban: bankTransactions.counterpartIban,
				counterpartName: bankTransactions.counterpartName,
				purpose: bankTransactions.purpose,
				amount: bankTransactions.amount
			})
			.from(bankTransactions)
			.where(
				and(
					eq(bankTransactions.accountId, accountId),
					eq(bankTransactions.status, 'unmatched'),
					gt(bankTransactions.amount, 0),
					inArray(bankTransactions.counterpartIban, group)
				)
			)
	);
}

/** One incoming transfer, one unambiguous lease. Keep competing rules, shared payers,
 * deposits and possible manual duplicates in the individual review queue. */
export async function rentSuggestions(
	db: Database,
	accountId: string,
	rows: Reviewed[],
	leases: LeaseSummary[],
	rules: MatchingRule[],
	history: History
) {
	const byId = new Map(leases.map((lease) => [lease.id, lease]));
	const hints = leaseHints(leases);
	const agrees = textCheck(hints);
	const targets = new Map(history.leaseByIban);
	const shared = new Set<string>();
	function remember(iban: string | null, leaseId: string) {
		if (!iban) return;
		if (targets.has(iban) && targets.get(iban) !== leaseId) shared.add(iban);
		targets.set(iban, leaseId);
	}
	for (const payment of history.payments) remember(payment.iban, payment.leaseId);
	for (const row of await openFromSenders(db, accountId, rows)) {
		const suggestion = suggestLease(row, {
			rules,
			leaseByIban: history.leaseByIban,
			leases: hints
		});
		if (!suggestion || !row.counterpartIban) continue;
		remember(row.counterpartIban, suggestion.leaseId);
		if (!agrees(row, suggestion)) shared.add(row.counterpartIban);
	}

	const candidates = rows.flatMap((transaction) => {
		const { suggestion, amount, purpose, bookingDate, counterpartIban } = transaction;
		if (
			!suggestion ||
			amount <= 0 ||
			transaction.contraSuggestion ||
			transaction.handEntries.length ||
			/kaution|mietsicherheit|erstattung|r(?:ü|ue)ckzahlung/i.test(purpose)
		)
			return [];
		const { leaseId, source } = suggestion;
		const lease = byId.get(leaseId);
		if (
			!lease ||
			(counterpartIban && shared.has(counterpartIban)) ||
			!agrees(transaction, suggestion)
		)
			return [];
		if (rules.some((rule) => rule.leaseId !== leaseId && ruleMatches(rule, transaction))) return [];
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
	const offers = eligible.flatMap(
		({ transaction, leaseId, source, amount, date, rentPeriod, lease }, index) => {
			if (rentPeriod !== plans[index].rentPeriod) return [];
			const { id, bankAccountName, counterpartName, purpose, fingerprint } = transaction;
			const label = leaseLabel(lease);
			const tenants = leaseTenantName(lease.tenants);
			return [
				{
					snapshot: [
						id,
						fingerprint,
						leaseId,
						amount,
						date,
						rentPeriod,
						source,
						label,
						tenants,
						plans[index].parts
					],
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
	return withRentKeys(offers);
}
