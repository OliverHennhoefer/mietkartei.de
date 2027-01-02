import { fail } from '@sveltejs/kit';
import {
	getLease,
	leaseLabel,
	leasePlace,
	listLeases,
	type LeaseSummary
} from '#lib/server/leases.ts';
import { addDays, isIsoDate, today } from '#lib/dates.ts';
import { total } from '#lib/domain/rents.ts';
import { currentReminders } from '#lib/domain/reminders.ts';
import { listBalances, receiveRents } from '#lib/server/ledger.ts';
import { selectedRent, selectionChanged, withRentKeys } from '#lib/server/rent-selection.ts';
import { ADVANCE_DAYS, pendingPaymentsByLease } from '#lib/server/reminder-bank.ts';
import { listRemindersByLease } from '#lib/server/reminders.ts';
import type { ReminderLevel } from '#lib/server/db/schema.ts';
import { auditContext, requireAccount } from '#lib/server/session.ts';
import { leaseTenantName } from '#lib/domain/addressee.ts';
import type { Actions, PageServerLoad } from './$types';

// Every lease of the account with its balance. listBalances syncs the rent charges of all leases
// up to the current month first, so the arrears are current when the page opens. Rückstand is
// what is overdue today; a balance from charges not due yet (this month's rent before its due
// day, a correction dated later) is shown but not counted as Rückstand.
//
// "Miete ist da" books what a running lease owes, at most one month's rent, as a manual payment
// dated today: one click per tenant for a landlord who checks the bank account by hand.

export type BalanceRow = {
	leaseId: string;
	label: string;
	/** The label in two lines: the unit, under it the property (null when the unit names it). */
	place: { unit: string; property: string | null };
	tenants: string;
	status: 'active' | 'upcoming' | 'ended';
	balance: number;
	overdue: number;
	instalmentActive: boolean;
	instalmentReview: boolean;
	paymentPending: boolean;
	paymentReviewHref: string | null;
	openSince: string | null;
	lastPaymentDate: string | null;
	/** What "Miete ist da" books; null when the lease owes nothing, has ended or awaits bank review. */
	rentReceived: number | null;
	/** The latest letter about the current Rückstand. */
	reminder: { level: ReminderLevel; date: string; paymentDeadline: string } | null;
};

export type LedgerFilter = 'active' | 'all' | 'arrears' | 'open';

const statusOrder: Record<BalanceRow['status'], number> = {
	active: 0,
	upcoming: 1,
	ended: 2
};

const labelCollator = new Intl.Collator('de', { numeric: true, sensitivity: 'base' });

function filterOf(value: string | null): LedgerFilter {
	if (value === 'alle') return 'all';
	if (value === 'rueckstaende') return 'arrears';
	if (value === 'offen') return 'open';
	return 'active';
}

/** What "Miete ist da" books: the balance, at most the current monthly rent. */
function rentReceivedAmount(lease: LeaseSummary, balance: number): number | null {
	if (!lease.active || balance <= 0) return null;
	const rent = total(lease.currentRent);
	return rent > 0 ? Math.min(balance, rent) : null;
}

function offerFor({ leaseId, balance, rentReceived, lastPaymentDate, label, tenants }: BalanceRow) {
	if (!rentReceived) return [];
	const snapshot = [leaseId, balance, rentReceived, lastPaymentDate, label, tenants];
	return [{ snapshot, leaseId, balance, amount: rentReceived, label, tenants }];
}

export const load: PageServerLoad = ({ locals, url }) => {
	const filter = filterOf(url.searchParams.get('filter'));
	return overview(locals, filter === 'open' && locals.user?.role === 'viewer' ? 'active' : filter);
};

async function overview(locals: App.Locals, filter: LedgerFilter) {
	const accountId = requireAccount(locals);
	const date = today();
	const [leases, balances, reminders] = await Promise.all([
		listLeases(locals.db, accountId),
		listBalances(locals.db, accountId, { asOf: date }),
		listRemindersByLease(locals.db, accountId)
	]);
	const pending = await pendingPaymentsByLease(
		locals.db,
		accountId,
		balances
			.filter((balance) => balance.balance > 0 || balance.overdue > 0)
			.map((balance) => ({
				leaseId: balance.leaseId,
				from: addDays(balance.openSinceDate ?? date, -ADVANCE_DAYS)
			})),
		date,
		leases
	);
	const balanceByLease = new Map(balances.map((balance) => [balance.leaseId, balance]));

	const rows: BalanceRow[] = leases.map((lease) => {
		const balance = balanceByLease.get(lease.id);
		const [reminder] = currentReminders(
			reminders.get(lease.id) ?? [],
			balance?.overdue ? balance.openSinceDate : null
		);
		const owed = balance?.balance ?? 0;
		const matches = pending.get(lease.id) ?? [];
		const paymentPending = matches.length > 0;
		const paymentReviewHref = paymentPending
			? matches.length === 1
				? `/bank?umsatz=${encodeURIComponent(matches[0].transactionId)}&buchen=rent`
				: '/bank'
			: null;
		return {
			leaseId: lease.id,
			label: leaseLabel(lease),
			place: leasePlace(lease),
			tenants: leaseTenantName(lease.tenants),
			status: lease.active ? 'active' : lease.upcoming ? 'upcoming' : 'ended',
			balance: owed,
			overdue: balance?.overdue ?? 0,
			instalmentActive: !!balance?.instalmentActive,
			instalmentReview: !!balance?.instalmentReview,
			paymentPending,
			paymentReviewHref,
			openSince: balance?.openSince ?? null,
			lastPaymentDate: balance?.lastPaymentDate ?? null,
			rentReceived:
				paymentPending || balance?.instalmentActive ? null : rentReceivedAmount(lease, owed),
			reminder: reminder
				? { level: reminder.level, date: reminder.date, paymentDeadline: reminder.paymentDeadline }
				: null
		};
	});
	// Overdue leases stay at the top so no unpaid balance is buried; within settled leases,
	// active ones come first, then upcoming, then ended.
	rows.sort((a, b) => {
		const arrearsA = a.overdue > 0 || a.instalmentReview ? 1 : 0;
		const arrearsB = b.overdue > 0 || b.instalmentReview ? 1 : 0;
		return (
			arrearsB - arrearsA ||
			statusOrder[a.status] - statusOrder[b.status] ||
			labelCollator.compare(a.label, b.label) ||
			labelCollator.compare(a.tenants, b.tenants)
		);
	});

	const filtered =
		filter === 'active'
			? rows.filter((row) => row.status === 'active')
			: filter === 'arrears'
				? rows.filter((row) => row.overdue > 0 || row.instalmentReview)
				: rows;
	const otherArrears = rows.filter(
		(row) => row.status !== 'active' && (row.overdue > 0 || row.instalmentReview)
	);

	return {
		leaseCount: rows.length,
		rows: filter === 'open' ? [] : filtered,
		offers: filter === 'open' ? await withRentKeys(rows.flatMap(offerFor)) : [],
		filter,
		otherArrearsCount: otherArrears.length,
		otherHasReview: otherArrears.some((row) => row.instalmentReview),
		hasReview: rows.some((row) => row.instalmentReview),
		today: date
	};
}

export const actions: Actions = {
	receiveSelected: async ({ request, locals }) => {
		const form = await request.formData();
		const date = String(form.get('date') ?? '');
		if (!isIsoDate(date) || date > today())
			return fail(400, { message: 'Wähle ein gültiges Zahlungsdatum bis einschließlich heute.' });
		const current = await overview(locals, 'open');
		const selection = selectedRent(form, current.offers);
		if (!selection) return selectionChanged();
		const { selected, count, amount } = selection;
		const booked = await receiveRents(
			locals.db,
			auditContext(locals),
			selected,
			date,
			current.today
		);
		if (!booked) return selectionChanged();
		return { booked: { count, amount, date } };
	},
	received: async ({ request, locals }) => {
		const accountId = requireAccount(locals);
		const leaseId = String((await request.formData()).get('leaseId') ?? '');
		const lease = await getLease(locals.db, accountId, leaseId);
		if (!lease) return fail(404, { message: 'Diesen Mietvertrag gibt es nicht.' });
		const date = today();
		const balances = await listBalances(locals.db, accountId, { leaseIds: [leaseId], asOf: date });
		if (balances[0]?.instalmentActive)
			return fail(400, {
				message:
					'Für diesen Vertrag gibt es eine Ratenvereinbarung. Buche den tatsächlichen Eingang im Mietkonto.'
			});
		const amount = rentReceivedAmount(lease, balances[0]?.balance ?? 0);
		if (!amount) return fail(400, { message: 'Für diesen Mietvertrag ist nichts offen.' });
		const pending = await pendingPaymentsByLease(
			locals.db,
			accountId,
			[{ leaseId, from: addDays(balances[0]?.openSinceDate ?? date, -ADVANCE_DAYS) }],
			date
		);
		if (pending.has(leaseId)) {
			return fail(400, {
				message:
					'Prüfe zuerst die offenen Eingänge unter Bank, damit du die Miete nicht doppelt buchst.'
			});
		}
		const booked = await receiveRents(
			locals.db,
			auditContext(locals),
			[{ leaseId, amount, balance: balances[0].balance }],
			date,
			date
		);
		if (!booked) return selectionChanged();
		return { received: { leaseId, label: leaseLabel(lease), amount } };
	}
};
