import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { addDays, today } from '#lib/dates.ts';
import { listRules } from '#lib/server/bank/rules.ts';
import {
	assignTransaction,
	ignoreTransaction,
	undoAssignment
} from '#lib/server/bank/transactions.ts';
import type { Database } from '#lib/server/db/index.ts';
import {
	auditLog,
	bankAccounts,
	bankTransactions,
	contraAccounts,
	matchingRules,
	payments
} from '#lib/server/db/schema.ts';
import { createPayment, receiveRents } from '#lib/server/ledger.ts';
import {
	contextA,
	outcome,
	ownerA,
	routeEvent,
	seedLease,
	seedTenant,
	seedUnit,
	testDatabase
} from '#lib/server/testing.ts';
import { actions as bank, load as bankPage } from './bank/+page.server';
import { actions as ledger, load as ledgerPage } from './mietkonto/+page.server';

const bankUrl = '/bank?status=vorschlaege';
const ledgerUrl = '/mietkonto?filter=offen';
const date = '2026-03-02';
let db: Database;
let first: string;
let second: string;

async function lease(lastName: string, accountId = 'a', startDate = '2026-03-01') {
	const { unitId } = await seedUnit(db, accountId, { name: lastName });
	const tenantId = await seedTenant(db, accountId, { lastName });
	return seedLease(db, accountId, unitId, { tenantIds: [tenantId], startDate });
}

async function transfer(
	counterpartName: string,
	changes: Partial<typeof bankTransactions.$inferInsert> = {}
) {
	const id = crypto.randomUUID();
	await db.insert(bankTransactions).values({
		id,
		accountId: 'a',
		bankAccountId: 'bank',
		bookingDate: date,
		amount: 80000,
		counterpartName,
		fingerprint: id,
		purpose: 'Miete März 2026',
		...changes
	});
	return id;
}

type Offer = { key: string; leaseId: string; amount: number; balance: number };
async function offers(url: string) {
	const load = url === ledgerUrl ? ledgerPage : bankPage;
	const data = (await load(routeEvent(db, { url }))) as { offers: Offer[] };
	return data.offers;
}
async function submit(url: string, selected: Offer[], when = date) {
	const action = url === ledgerUrl ? ledger.receiveSelected : bank.assignSelected;
	const form = { selection: selected.map((row) => row.key), date: when };
	return outcome(() => action(routeEvent(db, { url, form })));
}

beforeEach(async () => {
	vi.useFakeTimers({ toFake: ['Date'] });
	vi.setSystemTime(new Date('2026-03-15T12:00Z'));
	db = await testDatabase();
	first = await lease('Lindner');
	second = await lease('Krüger');
	for (const id of ['bank', 'other']) {
		await db
			.insert(bankAccounts)
			.values({ id, name: id, holder: 'Erika', accountId: 'a', iban: id });
	}
	return () => {
		vi.useRealTimers();
	};
});

describe('receiving selected rents', () => {
	it('books just the selected payments, capped at the balance and one month, with a shared date and individual audits', async () => {
		const older = await lease('Alt', 'a', '2026-01-01');
		await lease('Fremd', 'b');
		await createPayment(db, contextA, { leaseId: first, source: 'manual', date, amount: 12000 });
		const rows = await offers(ledgerUrl);
		expect(rows).toHaveLength(3);
		const selection = rows.filter((row) => row.leaseId !== second);
		const when = '2026-03-04';
		expect(await submit(ledgerUrl, selection, when)).toEqual({
			data: { booked: { count: 2, amount: 148000, date: when } }
		});
		const booked = await db.select().from(payments).where(eq(payments.date, when));
		expect(booked).toMatchObject([
			{ leaseId: older, amount: 80000, source: 'manual' },
			{ leaseId: first, amount: 68000, source: 'manual' }
		]);
		const logs = await db.select().from(auditLog);
		expect(logs.filter((entry) => entry.summary.includes('04.03.2026'))).toHaveLength(2);
		// Still owes two rents: an old form must not book the next one.
		expect(await submit(ledgerUrl, [selection[0]])).toMatchObject({ fail: 409 });
		expect(await db.select().from(payments)).toHaveLength(3);
	});

	it('rejects invalid dates, unknown or repeated keys and a newly imported payment without booking the other row', async () => {
		const rows = await offers(ledgerUrl);
		for (const when of ['2026-02-31', addDays(today(), 1)]) {
			expect(await submit(ledgerUrl, rows, when)).toMatchObject({ fail: 400 });
		}
		for (const invalid of [[], [rows[0], rows[0]], [rows[0], { ...rows[1], key: 'other' }]]) {
			expect(await submit(ledgerUrl, invalid)).toMatchObject({ fail: 409 });
		}
		await transfer('Lindner');
		expect(await offers(ledgerUrl)).toMatchObject([{ leaseId: second }]);
		expect(await submit(ledgerUrl, rows)).toMatchObject({ fail: 409 });
		expect(await db.select().from(payments)).toHaveLength(0);
	});

	it('rolls back the batch when a balance changes after the review', async () => {
		const rows = await offers(ledgerUrl);
		await createPayment(db, contextA, { leaseId: first, source: 'manual', date, amount: 1 });
		expect(await receiveRents(db, contextA, rows, date, today())).toBe(false);
		expect(await db.select().from(payments)).toHaveLength(1);
	});
});

describe('assigning selected rent suggestions', () => {
	it('honours the account filter and booking dates, applies the rent split and leaves other transactions and rules alone', async () => {
		const id = await transfer('Lindner');
		await transfer('Krüger', { bookingDate: '2026-03-03', purpose: 'Miete', amount: 69000 });
		await transfer('Lindner', { bankAccountId: 'other', bookingDate: '2026-03-04' });
		await db
			.insert(contraAccounts)
			.values({ accountId: 'a', number: '8006', name: 'Nebenkosten', kind: 'operating_costs' });
		const url = bankUrl + '&konto=bank';
		const rows = await offers(url);
		expect(rows).toHaveLength(2);
		expect(await submit(bankUrl + '&konto=other', rows)).toMatchObject({ fail: 409 });
		expect(await submit(url, rows)).toEqual({ data: { booked: { count: 2, amount: 149000 } } });
		expect(await submit(url, rows)).toMatchObject({ fail: 409 });
		const booked = await db.select().from(payments);
		const rent = booked.filter((p) => p.leaseId === first);
		expect(rent).toHaveLength(2);
		expect(rent.map((p) => p.amount).sort()).toEqual([20000, 60000]);
		for (const part of rent)
			expect(part).toMatchObject({
				source: 'bank',
				date,
				rentPeriod: '2026-03',
				bankTransactionId: id
			});
		expect(booked.find((p) => p.leaseId === second)).toMatchObject({
			date: '2026-03-03',
			rentPeriod: null
		});
		expect(await listRules(db, 'a')).toEqual([]);
		expect(await offers(bankUrl)).toHaveLength(1);
		expect(await undoAssignment(db, contextA, id)).toBe('undone');
		expect(await offers(bankUrl)).toHaveLength(2);
	});

	it('keeps deposits, non-rent and out-of-term transfers in individual review', async () => {
		await transfer('Lindner', { purpose: 'Mietkaution' });
		await transfer('Lindner', { purpose: 'Erstattung Strom', amount: 926 });
		await transfer('Krüger', { purpose: 'Rückzahlung Darlehen' });
		await transfer('Krüger', { purpose: 'Miete Februar 2026' });
		await transfer('Unbekannt');
		await transfer('Lindner', { amount: -80000 });
		expect(await offers(bankUrl)).toEqual([]);
	});

	it('excludes a possible manual duplicate', async () => {
		await transfer('Lindner');
		await createPayment(db, contextA, { leaseId: first, date, amount: 80000, source: 'manual' });
		expect(await offers(bankUrl)).toEqual([]);
	});

	it('requires whole names and units and checks the unit even when the surname is unique', async () => {
		await lease('Mayer');
		const { unitId } = await seedUnit(db, 'a', { name: 'Wohnung 12' });
		const other = await seedLease(db, 'a', unitId, {
			tenantIds: [await seedTenant(db, 'a', { lastName: 'Fuchs' })],
			startDate: '2026-03-01'
		});
		await transfer('Stadtwerke Mayerhausen GmbH', { purpose: 'Erstattung Strom', amount: 926 });
		await transfer('Mayerhausen');
		await transfer('Lindner', { purpose: 'Miete Wohnung 12' });
		await transfer('Unbekannt', { purpose: 'Miete Wohnung 123' });
		expect(await offers(bankUrl)).toEqual([]);
		await transfer('Unbekannt', { purpose: 'Miete Wohnung 12, März' });
		await transfer('KRÜGER, Erika');
		expect((await offers(bankUrl)).map((row) => row.leaseId).sort()).toEqual(
			[second, other].sort()
		);
	});

	it('accepts a repeated unit label when the tenant identifies one of the leases', async () => {
		for (const lastName of ['Mayer', 'Fuchs']) {
			const { unitId } = await seedUnit(db, 'a', { name: 'EG links', propertyName: lastName });
			await seedLease(db, 'a', unitId, {
				tenantIds: [await seedTenant(db, 'a', { lastName })],
				startDate: '2026-03-01'
			});
		}
		await transfer('Mayer', { purpose: 'Miete EG links' });
		await transfer('Unbekannt', { purpose: 'Miete EG links' });
		expect(await offers(bankUrl)).toMatchObject([{ tenants: 'Erika Mayer' }]);
	});

	it('blocks shared senders across bank accounts and rechecks them before posting', async () => {
		const url = bankUrl + '&konto=bank';
		await transfer('Lindner', { counterpartIban: 'shared' });
		const rows = await offers(url);
		expect(rows).toMatchObject([{ leaseId: first }]);
		const id = await transfer('Krüger', { counterpartIban: 'shared', bankAccountId: 'other' });
		expect(await offers(bankUrl)).toEqual([]);
		expect(await offers(url)).toEqual([]);
		expect(await offers(bankUrl + '&konto=other')).toEqual([]);
		expect(await submit(url, rows)).toMatchObject({ fail: 409 });
		expect(await db.select().from(payments)).toHaveLength(0);
		await ignoreTransaction(db, contextA, id);
		expect(await offers(url)).toEqual(rows);
	});

	it('checks the sender on both sides of a page boundary without blocking repeated rent', async () => {
		await transfer('Lindner', { counterpartIban: 'shared', bookingDate: '2026-03-01' });
		await transfer('Krüger', { counterpartIban: 'shared', bookingDate: '2026-03-03' });
		for (let i = 0; i < 199; i++) await transfer('Andere', { amount: -1 });
		expect(await offers(bankUrl)).toEqual([]);
		expect(await offers(bankUrl + '&seite=2')).toEqual([]);
		await transfer('Lindner', { counterpartIban: 'same', bookingDate: '2026-03-04' });
		await transfer('Lindner', { counterpartIban: 'same', bookingDate: '2026-03-05' });
		expect(await offers(bankUrl)).toMatchObject([{ leaseId: first }, { leaseId: first }]);
	});

	it('checks conflicting names even when a known IBAN would suggest the same lease', async () => {
		const id = await transfer('Lindner', { counterpartIban: 'known' });
		await assignTransaction(db, contextA, id, {
			target: 'rent',
			parts: [{ leaseId: first, amount: 80000 }]
		});
		await transfer('Lindner', { counterpartIban: 'known' });
		expect(await offers(bankUrl)).toMatchObject([{ leaseId: first }]);
		await transfer('Krüger', { counterpartIban: 'known', bankAccountId: 'other' });
		expect(await offers(bankUrl + '&konto=bank')).toEqual([]);
	});

	it('ignores the same sender in a different landlord account', async () => {
		await db.insert(bankAccounts).values({
			id: 'foreign',
			accountId: 'b',
			name: 'Fremd',
			holder: 'Klaus',
			iban: 'foreign'
		});
		await transfer('Krüger', { accountId: 'b', bankAccountId: 'foreign', counterpartIban: 'same' });
		await transfer('Lindner', { counterpartIban: 'same' });
		expect(await offers(bankUrl)).toMatchObject([{ leaseId: first }]);
	});

	it('rejects a stale accounting split even when the total has not changed', async () => {
		await transfer('Lindner');
		const rows = await offers(bankUrl);
		await db.insert(contraAccounts).values({
			accountId: 'a',
			number: '8006',
			name: 'Nebenkosten',
			kind: 'operating_costs'
		});
		expect(await submit(bankUrl, rows)).toMatchObject({ fail: 409 });
		expect(await db.select().from(payments)).toHaveLength(0);
	});

	it('rejects a changed target, conflicts between rules and a stale row as one selection', async () => {
		const id = await transfer('Lindner');
		await transfer('Krüger');
		const rows = await offers(bankUrl);
		await db
			.insert(matchingRules)
			.values({ accountId: 'a', field: 'counterpartName', pattern: 'Lindner', leaseId: second });
		expect(await offers(bankUrl)).toMatchObject([{ leaseId: second }]);
		await db
			.insert(matchingRules)
			.values({ accountId: 'a', field: 'counterpartName', pattern: 'Lindner', leaseId: first });
		expect(await submit(bankUrl, rows)).toMatchObject({ fail: 409 });
		await ignoreTransaction(db, contextA, id);
		expect(await submit(bankUrl, rows)).toMatchObject({ fail: 409 });
		expect(await db.select().from(payments)).toHaveLength(0);
	});

	it('leaves a known shared payer to individual review even when the last IBAN match preselects one lease', async () => {
		const id = await transfer('Jobcenter', { counterpartIban: 'shared' });
		await assignTransaction(db, contextA, id, {
			target: 'rent',
			parts: [
				{ leaseId: first, amount: 30000 },
				{ leaseId: second, amount: 50000 }
			]
		});
		await transfer('Jobcenter', { counterpartIban: 'shared' });
		expect(await offers(bankUrl)).toEqual([]);
	});

	it('only lets one of two concurrent confirmations post', async () => {
		await transfer('Lindner');
		await transfer('Krüger');
		const rows = await offers(bankUrl);
		const results = await Promise.all([submit(bankUrl, rows), submit(bankUrl, rows)]);
		expect(results.filter((result) => 'fail' in result)).toHaveLength(1);
		expect(await db.select().from(payments)).toHaveLength(2);
	});

	it('does not offer either bulk form to viewers', async () => {
		const user = { ...ownerA, role: 'viewer' as const };
		expect(await bankPage(routeEvent(db, { url: bankUrl, user }))).toMatchObject({
			status: 'unmatched',
			offers: []
		});
		expect(await ledgerPage(routeEvent(db, { url: ledgerUrl, user }))).toMatchObject({
			filter: 'active',
			offers: []
		});
		expect(await bankPage(routeEvent(db, { url: bankUrl + '&seite=2' }))).toMatchObject({
			page: 2,
			offers: []
		});
	});
});
