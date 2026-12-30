import { error, fail } from '@sveltejs/kit';
import { stringValues } from '#lib/forms/fields.ts';
import {
	suggestContraAccount,
	suggestLease,
	type SuggestionSource
} from '#lib/domain/bank-matching.ts';
import { parseAssignment, type AssignmentFields } from '#lib/forms/bank.ts';
import { parseOtherBooking } from '#lib/forms/contra-accounts.ts';
import { parseExpenseAssignment } from '#lib/forms/expenses.ts';
import type { FieldErrors } from '#lib/forms/fields.ts';
import { listBankAccounts } from '#lib/server/bank/accounts.ts';
import {
	contraAccountLabel,
	listContraAccounts,
	openGuthaben
} from '#lib/server/bank/contra-accounts.ts';
import { costItemSuggestions } from '#lib/server/bank/cost-item-suggestions.ts';
import { handEntriesFor } from '#lib/server/bank/hand-entries.ts';
import { listRules } from '#lib/server/bank/rules.ts';
import { syncDue } from '#lib/server/bank/sync.ts';
import { apiReadOnly } from '#lib/server/billing.ts';
import {
	assignExpense,
	assignOther,
	assignTransaction,
	countUnmatched,
	expenseByCounterpart,
	expensePreset,
	getTransaction,
	ignoreTransaction,
	leaseByIban,
	leaseHints,
	leaseOptions,
	listAssignments,
	listTransactions,
	matchHandEntry,
	reopenTransaction,
	undoAssignment,
	type Assignment
} from '#lib/server/bank/transactions.ts';
import { bankTransactionStatuses, type BankTransactionStatus } from '#lib/server/db/schema.ts';
import { scopeOptions } from '#lib/server/expenses.ts';
import { serviceProviderOptions } from '#lib/server/service-providers.ts';
import { listLeases } from '#lib/server/leases.ts';
import { today } from '#lib/dates.ts';
import { auditContext, requireAccount } from '#lib/server/session.ts';
import type { Actions, PageServerLoad } from './$types';

// Umsätze: the review list. A fixed number of queries whatever the page shows: the bank
// accounts, the transactions, the open count, the leases (with units and tenants), the rules,
// the earlier assignments by IBAN, the earlier expenses by counterpart, the properties and units
// for the expense select, the Gegenkonten, the open statement Guthaben (for outgoing payouts),
// and the bookings of the listed rows.

export type StatusFilter = BankTransactionStatus | 'all';

export type Suggestion = { leaseId: string; source: SuggestionSource };

function statusOf(value: string | null): StatusFilter {
	return value === 'all' || (bankTransactionStatuses as readonly string[]).includes(value ?? '')
		? (value as StatusFilter)
		: 'unmatched';
}

export const load: PageServerLoad = async ({ locals, url }) => {
	const accountId = requireAccount(locals);
	// ?umsatz= shows the one transaction a payment or deposit movement links to, whatever its
	// status, so its assignment can be undone without searching the list.
	const transactionId = url.searchParams.get('umsatz') || null;
	const status = transactionId ? 'all' : statusOf(url.searchParams.get('status'));
	const bankAccountId = transactionId ? null : url.searchParams.get('konto') || null;
	// The Bankabruf fetches what is new before the list is read, at most every six hours.
	if (!(await apiReadOnly(locals.db, accountId))) await syncDue(locals.db, auditContext(locals));

	const [
		bankAccounts,
		listed,
		openCount,
		leases,
		rules,
		byIban,
		scopes,
		presets,
		serviceProviders,
		contraAccounts,
		guthaben
	] = await Promise.all([
		listBankAccounts(locals.db, accountId),
		listTransactions(locals.db, accountId, { status, bankAccountId, transactionId }),
		countUnmatched(locals.db, accountId),
		listLeases(locals.db, accountId),
		listRules(locals.db, accountId),
		leaseByIban(locals.db, accountId),
		scopeOptions(locals.db, accountId),
		expenseByCounterpart(locals.db, accountId),
		serviceProviderOptions(locals.db, accountId),
		listContraAccounts(locals.db, accountId),
		openGuthaben(locals.db, accountId, today())
	]);
	const [assignments, handEntries, suggestedItems] = await Promise.all([
		listAssignments(
			locals.db,
			accountId,
			listed.rows.map((row) => row.id)
		),
		handEntriesFor(
			locals.db,
			accountId,
			listed.rows.filter((row) => row.status === 'unmatched')
		),
		costItemSuggestions(
			locals.db,
			accountId,
			listed.rows.filter((row) => row.status === 'unmatched')
		)
	]);
	const hints = leaseHints(leases);
	const transactions = listed.rows.map((row) => ({
		...row,
		suggestion:
			row.status === 'unmatched'
				? (suggestLease(row, { rules, leaseByIban: byIban, leases: hints, guthaben }) ?? null)
				: null,
		contraSuggestion:
			row.status === 'unmatched' ? (suggestContraAccount(row, rules) ?? null) : null,
		expensePreset: row.status === 'unmatched' ? (expensePreset(row, presets) ?? null) : null,
		assignments: (assignments.get(row.id) ?? []) as Assignment[],
		/** Expenses entered by hand this transaction may be, to match instead of booking twice. */
		handEntries: handEntries.get(row.id) ?? [],
		/** Open Belege the money may pay, for the expense form. */
		costItemSuggestions: suggestedItems.get(row.id) ?? []
	}));
	// Back from creating a Gegenkonto or Dienstleister for the one row of ?umsatz=: the form it was
	// created from (?buchen=), with the new entry chosen.
	const asked = url.searchParams.get('buchen');
	const mode = (['rent', 'expense', 'other'] as const).find((value) => value === asked) ?? null;
	const preset = transactionId
		? {
				transactionId,
				mode,
				contraAccountId: contraAccounts.some(
					(account) => account.id === url.searchParams.get('gegenkonto')
				)
					? url.searchParams.get('gegenkonto')
					: null,
				serviceProviderId: serviceProviders.some(
					(provider) => provider.id === url.searchParams.get('dienstleister')
				)
					? url.searchParams.get('dienstleister')
					: null
			}
		: null;
	return {
		status,
		bankAccountId,
		transactionId,
		preset,
		bankAccounts,
		transactions,
		more: listed.more,
		openCount,
		leases: leaseOptions(leases),
		// Booking as a deposit only makes sense once some lease has one agreed.
		depositAgreed: leases.some((lease) => lease.securityDeposit > 0),
		scopes,
		serviceProviders,
		// The Gegenkonten a transaction is booked to by hand; rent and deposits take theirs from the
		// lease's property.
		contraAccounts: contraAccounts.map((account) => ({
			id: account.id,
			label: contraAccountLabel(account),
			kind: account.kind,
			expenseCategory: account.expenseCategory,
			propertyId: account.propertyId
		}))
	};
};

function notFound(): never {
	error(404, 'Diesen Umsatz gibt es nicht.');
}

const assignMessages = {
	'not-open': 'Dieser Umsatz ist nicht mehr offen.',
	'unknown-lease': 'Diesen Mietvertrag gibt es nicht.',
	'unknown-period':
		'Für diesen Mietmonat gibt es keine Sollstellung. Prüfe den Monat oder lasse ihn leer.',
	'amount-mismatch': 'Die Beträge ergeben nicht den Betrag des Umsatzes.'
} as const;

export const actions: Actions = {
	assign: async ({ request, locals }) => {
		const accountId = requireAccount(locals);
		const form = await request.formData();
		const id = String(form.get('id') ?? '');
		const transaction = await getTransaction(locals.db, accountId, id);
		if (!transaction) notFound();
		const result = parseAssignment(form, transaction.amount);
		if (!result.ok) return fail(400, { id, errors: result.errors, values: result.values });
		const outcome = await assignTransaction(locals.db, auditContext(locals), id, result.data);
		if (outcome === 'missing') notFound();
		if (outcome !== 'assigned') {
			const errors: FieldErrors<AssignmentFields> = { leaseId: assignMessages[outcome] };
			return fail(400, { id, errors, values: stringValues(form) });
		}
		return { assigned: id };
	},

	expense: async ({ request, locals }) => {
		const form = await request.formData();
		const id = String(form.get('id') ?? '');
		const result = parseExpenseAssignment(form);
		if (!result.ok) {
			return fail(400, { id, expenseErrors: result.errors, values: result.values });
		}
		const outcome = await assignExpense(locals.db, auditContext(locals), id, result.data);
		if (outcome === 'missing') notFound();
		if (outcome === 'unknown-contra-account') {
			return fail(400, {
				id,
				expenseErrors: { contraAccountId: 'Dieses Gegenkonto gibt es nicht.' },
				values: result.values
			});
		}
		if (outcome === 'unknown-cost-item') {
			return fail(400, {
				id,
				expenseErrors: { costItemId: 'Dieser Beleg gehört zu einem anderen Objekt.' },
				values: result.values
			});
		}
		if (outcome === 'ambiguous-scope') {
			return fail(400, {
				id,
				expenseErrors: {
					scope:
						'Die Gegenkonten gehören zu verschiedenen Objekten. Wähle ein Objekt oder eine Einheit für alle Teile.'
				},
				values: result.values
			});
		}
		if (outcome === 'split-too-large') {
			return fail(400, {
				id,
				expenseErrors: {
					split1Amount: 'Die weiteren Teile müssen zusammen kleiner als der Umsatz sein.'
				},
				values: result.values
			});
		}
		if (outcome === 'unknown-service-provider') {
			return fail(400, {
				id,
				expenseErrors: { serviceProviderId: 'Diesen Dienstleister gibt es nicht.' },
				values: result.values
			});
		}
		if (outcome !== 'assigned') {
			const message =
				outcome === 'not-open'
					? 'Dieser Umsatz ist nicht mehr offen.'
					: 'Diese Zuordnung gibt es nicht.';
			return fail(400, { id, expenseErrors: { scope: message }, values: result.values });
		}
		return { assigned: id };
	},

	other: async ({ request, locals }) => {
		const form = await request.formData();
		const id = String(form.get('id') ?? '');
		const result = parseOtherBooking(form);
		if (!result.ok) return fail(400, { id, otherErrors: result.errors, values: result.values });
		const outcome = await assignOther(locals.db, auditContext(locals), id, result.data);
		if (outcome === 'missing') notFound();
		if (outcome !== 'assigned') {
			const otherErrors =
				outcome === 'not-open'
					? { kind: 'Dieser Umsatz ist nicht mehr offen.' }
					: outcome === 'unknown-property'
						? { propertyId: 'Dieses Objekt gibt es nicht.' }
						: { contraAccountId: 'Dieses Gegenkonto gibt es nicht.' };
			return fail(400, { id, otherErrors, values: result.values });
		}
		return { assigned: id };
	},

	match: async ({ request, locals }) => {
		const form = await request.formData();
		const id = String(form.get('id') ?? '');
		const expenseId = String(form.get('expenseId') ?? '');
		const outcome = await matchHandEntry(locals.db, auditContext(locals), id, expenseId);
		if (outcome === 'missing') notFound();
		if (outcome !== 'matched') {
			const message =
				outcome === 'not-open'
					? 'Dieser Umsatz ist nicht mehr offen.'
					: 'Diese Ausgabe passt nicht mehr zum Umsatz.';
			return fail(400, { id, message });
		}
		return { assigned: id };
	},

	ignore: async ({ request, locals }) => {
		const id = String((await request.formData()).get('id') ?? '');
		const outcome = await ignoreTransaction(locals.db, auditContext(locals), id);
		if (outcome === 'missing') notFound();
		if (outcome === 'not-open') return fail(400, { id, message: 'Dieser Umsatz ist nicht offen.' });
		return { ignored: id };
	},

	undo: async ({ request, locals }) => {
		const id = String((await request.formData()).get('id') ?? '');
		const outcome = await undoAssignment(locals.db, auditContext(locals), id);
		if (outcome === 'missing') notFound();
		if (outcome === 'not-matched') {
			return fail(400, { id, message: 'Dieser Umsatz ist nicht zugeordnet.' });
		}
		return { undone: id };
	},

	reopen: async ({ request, locals }) => {
		const id = String((await request.formData()).get('id') ?? '');
		const outcome = await reopenTransaction(locals.db, auditContext(locals), id);
		if (outcome === 'missing') notFound();
		if (outcome === 'not-ignored') {
			return fail(400, { id, message: 'Dieser Umsatz ist nicht ignoriert.' });
		}
		return { reopened: id };
	}
};
