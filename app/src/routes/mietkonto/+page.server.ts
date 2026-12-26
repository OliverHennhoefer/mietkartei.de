import { fail } from '@sveltejs/kit';
import {
	getLease,
	leaseLabel,
	leasePlace,
	listLeases,
	type LeaseSummary
} from '#lib/server/leases.ts';
import { rentSuggestions } from '#lib/server/bank/rent-suggestions.ts';
import { today } from '#lib/dates.ts';
import { total } from '#lib/domain/rents.ts';
import { currentReminders } from '#lib/domain/reminders.ts';
import { createPayment, listBalances, listLedger } from '#lib/server/ledger.ts';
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
	openSince: string | null;
	lastPaymentDate: string | null;
	/** What "Miete ist da" books; null when the lease owes nothing or has ended. */
	rentReceived: number | null;
	/** The latest letter about the current Rückstand. */
	reminder: { level: ReminderLevel; date: string; paymentDeadline: string } | null;
};

export type LedgerFilter = 'active' | 'all' | 'arrears';

const statusOrder: Record<BalanceRow['status'], number> = {
	active: 0,
	upcoming: 1,
	ended: 2
};

const labelCollator = new Intl.Collator('de', { numeric: true, sensitivity: 'base' });

function filterOf(value: string | null): LedgerFilter {
	if (value === 'alle') return 'all';
	if (value === 'rueckstaende') return 'arrears';
	return 'active';
}

/** What "Miete ist da" books: the balance, at most the current monthly rent. */
function rentReceivedAmount(lease: LeaseSummary, balance: number): number | null {
	if (!lease.active || balance <= 0) return null;
	const rent = total(lease.currentRent);
	return rent > 0 ? Math.min(balance, rent) : null;
}

export const load: PageServerLoad = async ({ locals, url }) => {
	const accountId = requireAccount(locals);
	const filter = filterOf(url.searchParams.get('filter'));
	const [leases, balances, reminders] = await Promise.all([
		listLeases(locals.db, accountId),
		listBalances(locals.db, accountId),
		listRemindersByLease(locals.db, accountId)
	]);
	const balanceByLease = new Map(balances.map((balance) => [balance.leaseId, balance]));

	const rows: BalanceRow[] = leases.map((lease) => {
		const balance = balanceByLease.get(lease.id);
		const [reminder] = currentReminders(
			reminders.get(lease.id) ?? [],
			balance?.overdue ? balance.openSinceDate : null
		);
		const owed = balance?.balance ?? 0;
		return {
			leaseId: lease.id,
			label: leaseLabel(lease),
			place: leasePlace(lease),
			tenants: leaseTenantName(lease.tenants),
			status: lease.active ? 'active' : lease.upcoming ? 'upcoming' : 'ended',
			balance: owed,
			overdue: balance?.overdue ?? 0,
			openSince: balance?.openSince ?? null,
			lastPaymentDate: balance?.lastPaymentDate ?? null,
			rentReceived: rentReceivedAmount(lease, owed),
			reminder: reminder
				? { level: reminder.level, date: reminder.date, paymentDeadline: reminder.paymentDeadline }
				: null
		};
	});
	// Overdue leases stay at the top so no unpaid balance is buried; within settled leases,
	// active ones come first, then upcoming, then ended.
	rows.sort((a, b) => {
		const arrearsA = a.overdue > 0 ? 1 : 0;
		const arrearsB = b.overdue > 0 ? 1 : 0;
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
				? rows.filter((row) => row.overdue > 0)
				: rows;
	const otherArrearsCount = rows.filter((row) => row.status !== 'active' && row.overdue > 0).length;

	const date = today();
	const suggestions = filtered.some((row) => row.balance > 0 || row.overdue > 0)
		? await rentSuggestions(locals.db, accountId, date, leases)
		: undefined;
	const visible = filtered.map((row) => ({
		...row,
		incoming: row.balance > 0 || row.overdue > 0 ? (suggestions?.get(row.leaseId)?.length ?? 0) : 0
	}));
	const review = visible.find(
		(row) => row.incoming && row.leaseId === url.searchParams.get('abgleich')
	);
	return {
		leaseCount: rows.length,
		rows: visible,
		review:
			review && suggestions ? { row: review, payments: suggestions.get(review.leaseId)! } : null,
		filter,
		otherArrearsCount,
		today: date
	};
};

export const actions: Actions = {
	received: async ({ request, locals }) => {
		const accountId = requireAccount(locals);
		const leaseId = String((await request.formData()).get('leaseId') ?? '');
		const lease = await getLease(locals.db, accountId, leaseId);
		if (!lease) return fail(404, { message: 'Diesen Mietvertrag gibt es nicht.' });
		const { balance } = await listLedger(locals.db, accountId, leaseId);
		const amount = rentReceivedAmount(lease, balance);
		if (!amount) return fail(400, { message: 'Für diesen Mietvertrag ist nichts offen.' });
		await createPayment(locals.db, auditContext(locals), {
			leaseId,
			date: today(),
			amount,
			source: 'manual',
			note: null
		});
		return { received: { leaseId, label: leaseLabel(lease), amount } };
	}
};
