import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { assignTransaction, undoAssignment } from '#lib/server/bank/transactions.ts';
import type { Database } from '#lib/server/db/index.ts';
import {
	bankAccounts,
	bankTransactions,
	contraAccounts,
	matchingRules,
	payments
} from '#lib/server/db/schema.ts';
import { getLease } from '#lib/server/leases.ts';
import {
	contextA,
	ownerA,
	routeEvent,
	seedLease,
	seedTenant,
	seedUnit,
	testDatabase
} from '#lib/server/testing.ts';
import { load as loadLedger } from '../vertraege/[id]/mietkonto/+page.server';
import { load } from './+page.server';

let db: Database;
let leaseId: string;
const day = '2026-03-10';
const transfer = {
	accountId: 'a',
	bankAccountId: 'bank-a',
	bookingDate: day,
	amount: 80000,
	counterpartName: 'Eva Schmidt'
};

async function lease(lastName: string, startDate = '2026-03-01') {
	const { unitId } = await seedUnit(db, 'a');
	const tenantId = await seedTenant(db, 'a', { lastName });
	return seedLease(db, 'a', unitId, { tenantIds: [tenantId], startDate });
}

beforeEach(async () => {
	vi.useFakeTimers({ toFake: ['Date'] });
	vi.setSystemTime(new Date(day + 'T12:00:00Z'));
	db = await testDatabase();
	leaseId = await lease('Schmidt');
	for (const accountId of ['a', 'b']) {
		await db.insert(bankAccounts).values({
			id: 'bank-' + accountId,
			accountId,
			name: 'Giro',
			iban: 'DE00',
			holder: 'Vermieter'
		});
	}
});

afterEach(() => {
	vi.useRealTimers();
});

function review(id = leaseId) {
	return load(routeEvent(db, { url: '/mietkonto?abgleich=' + id }));
}

it('only previews open incoming transfers of this account through today, without booking or remembering them', async () => {
	await db.insert(bankTransactions).values([
		{ ...transfer, fingerprint: 'one', amount: 50000, id: 'one', counterpartIban: 'DE123' },
		{ ...transfer, fingerprint: 'two', amount: 30000, id: 'two', bookingDate: '2026-03-09' },
		{ ...transfer, fingerprint: 'foreign', accountId: 'b', bankAccountId: 'bank-b' },
		{ ...transfer, fingerprint: 'ignored', status: 'ignored' },
		{ ...transfer, fingerprint: 'matched', status: 'matched' },
		{ ...transfer, fingerprint: 'tomorrow', bookingDate: '2026-03-11' },
		{ ...transfer, fingerprint: 'outgoing', amount: -80000 },
		{ ...transfer, fingerprint: 'unrelated', counterpartName: 'Stadtwerke' }
	]);
	expect(await review('unknown')).toMatchObject({ review: null });
	expect(await review()).toMatchObject({
		rows: [{ incoming: 2, balance: 80000, overdue: 80000 }],
		review: {
			row: { leaseId },
			payments: [
				{ id: 'one', amount: 50000, source: 'name' },
				{ id: 'two', amount: 30000, source: 'name' }
			]
		}
	});
	expect(JSON.stringify(await review())).not.toContain('DE123');
	expect(await db.select().from(payments)).toEqual([]);
	expect(await db.select().from(matchingRules)).toEqual([]);
	await db
		.insert(payments)
		.values({ accountId: 'a', leaseId, date: day, source: 'manual', amount: 80000 });
	expect(await review()).toMatchObject({ review: null, rows: [{ balance: 0, incoming: 0 }] });
});

it('keeps the reminder hint and the draft in sync when a transfer is booked and undone', async () => {
	const parent = { lease: await getLease(db, 'a', leaseId) };
	const ledger = () => loadLedger(routeEvent(db, { parent }));
	expect(await ledger()).toMatchObject({ incoming: false, balance: 80000 });
	await db.insert(bankTransactions).values({ ...transfer, id: 'one', fingerprint: 'one' });
	expect(await ledger()).toMatchObject({ incoming: true, reminders: { overdue: 80000 } });
	expect(await review()).toMatchObject({ review: { payments: [{ id: 'one', source: 'name' }] } });
	expect(
		await assignTransaction(db, contextA, 'one', {
			target: 'rent',
			parts: [{ leaseId, amount: 80000 }]
		})
	).toBe('assigned');
	expect(await ledger()).toMatchObject({ incoming: false, balance: 0, reminders: { overdue: 0 } });
	expect(await review()).toMatchObject({ review: null });
	expect(await undoAssignment(db, contextA, 'one')).toBe('undone');
	expect(await ledger()).toMatchObject({ incoming: true, balance: 80000 });
	expect(await review()).toMatchObject({ review: { payments: [{ id: 'one', source: 'rule' }] } });
});

it('skips ambiguous text even across filters, honors rules and excludes Gegenkonten', async () => {
	const future = await lease('Schmidt', '2027-01-01');
	await db.insert(bankTransactions).values([
		{ ...transfer, fingerprint: 'one', purpose: 'Miete', id: 'rent' },
		{ ...transfer, fingerprint: 'two', purpose: 'Privat' }
	]);
	expect(await review()).toMatchObject({ review: null, rows: [{ incoming: 0 }] });
	const [account] = await db
		.insert(contraAccounts)
		.values({ accountId: 'a', kind: 'private', name: 'Privat' })
		.returning();
	await db.insert(matchingRules).values([
		{ accountId: 'a', leaseId, field: 'purpose', pattern: 'Miete' },
		{ accountId: 'a', contraAccountId: account.id, field: 'purpose', pattern: 'Privat' }
	]);
	expect(await review()).toMatchObject({ review: { payments: [{ id: 'rent', source: 'rule' }] } });
	expect(await review(future)).toMatchObject({ review: null });
	expect(await load(routeEvent(db, { user: { ...ownerA, accountId: 'b' } }))).toMatchObject({
		rows: [],
		review: null
	});
});
