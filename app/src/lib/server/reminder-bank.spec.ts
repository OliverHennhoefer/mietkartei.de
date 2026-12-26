import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { assignTransaction, undoAssignment } from './bank/transactions';
import type { Database } from './db';
import {
	auditLog,
	bankAccounts,
	bankConnections,
	bankTransactions,
	contraAccounts,
	matchingRules,
	paymentReminders
} from './db/schema';
import { createPayment } from './ledger';
import { reminderBankReview } from './reminder-bank';
import { createReminder, reminderState } from './reminders';
import { contextA, seedLease, seedTenant, seedUnit, testDatabase } from './testing';

const today = '2026-03-10';
const letter = { level: 1 as const, date: today, paymentDeadline: '2026-03-24' };
const iban = 'DE02120300000000202051';
let db: Database;
let leaseId: string;

beforeEach(async () => {
	vi.useFakeTimers({ toFake: ['Date'] });
	vi.setSystemTime(new Date('2026-03-10T10:00:00Z'));
	db = await testDatabase();
	const { unitId } = await seedUnit(db, 'a', { name: 'EG links' });
	const tenant = await seedTenant(db, 'a', { lastName: 'Schmidt' });
	leaseId = await seedLease(db, 'a', unitId, {
		startDate: '2026-03-01',
		baseRent: 79000,
		tenantIds: [tenant]
	});
});

afterEach(() => vi.useRealTimers());

async function account(id = 'rent', accountId = 'a') {
	await db.insert(bankAccounts).values({ id, accountId, name: id, iban: id, holder: 'Erika' });
}

async function transaction(changes: Partial<typeof bankTransactions.$inferInsert> = {}) {
	const id = crypto.randomUUID();
	await db.insert(bankTransactions).values({
		id,
		accountId: 'a',
		bankAccountId: 'rent',
		amount: 99000,
		bookingDate: today,
		fingerprint: id,
		...changes
	});
	return id;
}

async function review(id = leaseId, asOf = today) {
	const { items } = await reminderState(db, 'a', id, asOf);
	return reminderBankReview(db, 'a', id, items, asOf);
}

async function assign(id: string, amount: number, target: 'deposit' | 'rent' = 'rent') {
	expect(await assignTransaction(db, contextA, id, { target, parts: [{ leaseId, amount }] })).toBe(
		'assigned'
	);
}

describe('bank review before a reminder', () => {
	it('leaves manual ledgers alone and distinguishes missing, stale and synced bank accounts', async () => {
		expect(await review()).toBeNull();
		await account();
		await account('other');
		await transaction({ bookingDate: '2026-03-01', amount: -100 });
		await transaction({ bookingDate: '2026-03-11' });
		expect((await review())?.accounts).toMatchObject([
			{ id: 'other', until: null },
			{ id: 'rent', until: '2026-03-01' }
		]);
		await db.insert(bankConnections).values({
			accountId: 'a',
			bankAccountId: 'other',
			aspspName: 'Test',
			aspspCountry: 'DE',
			lastSyncedAt: new Date('2026-03-09T23:30:00Z')
		});
		expect((await review())?.accounts[0].until).toBe(today);
		expect(await createReminder(db, contextA, leaseId, letter)).toMatchObject({ ok: true });
	});

	it('recognizes a known IBAN, settles a payment once and checks it again after undo', async () => {
		await account();
		const previous = await transaction({
			counterpartIban: iban,
			amount: 45000,
			bookingDate: '2026-03-01'
		});
		await assign(previous, 45000, 'deposit');
		const id = await transaction({ counterpartIban: iban });
		const before = await review();
		expect(before?.matches).toMatchObject([{ id, source: 'iban' }]);
		expect(JSON.stringify(before)).not.toContain(iban);
		for (const level of [1, 2, 3] as const) {
			expect(await createReminder(db, contextA, leaseId, { ...letter, level })).toMatchObject({
				ok: false
			});
		}
		await assign(id, 99000);
		expect(await review()).toBeNull();
		expect(await createReminder(db, contextA, leaseId, letter)).toMatchObject({ ok: false });
		expect(await undoAssignment(db, contextA, id)).toBe('undone');
		expect((await review())?.matches).toMatchObject([{ id }]);
		expect(await db.select().from(paymentReminders)).toHaveLength(0);
	});

	it('checks a recurring split transfer for both the flat and the garage', async () => {
		await account();
		const { unitId } = await seedUnit(db, 'a', { name: 'Garage 19' });
		const garage = await seedLease(db, 'a', unitId, {
			startDate: '2026-03-01',
			baseRent: 5000,
			operatingCostPrepayment: 0,
			heatingCostPrepayment: 0
		});
		const transfer = { counterpartIban: iban, amount: 104000, purpose: 'EG links und Garage 19' };
		const previous = await transaction(transfer);
		const parts = [
			{ leaseId, amount: 99000 },
			{ leaseId: garage, amount: 5000 }
		];
		expect(await assignTransaction(db, contextA, previous, { target: 'rent', parts })).toBe(
			'assigned'
		);

		vi.setSystemTime(new Date('2026-04-10T10:00:00Z'));
		const id = await transaction({ ...transfer, bookingDate: '2026-04-01' });
		const april = { ...letter, date: '2026-04-10', paymentDeadline: '2026-04-24' };
		for (const target of [leaseId, garage]) {
			expect((await review(target, april.date))?.matches).toMatchObject([{ id, source: 'iban' }]);
			expect(await createReminder(db, contextA, target, april)).toMatchObject({ ok: false });
		}
	});

	it('recognizes repeat payments from a shared payer despite a downgraded rule for another lease', async () => {
		await account();
		const other = await seedLease(db, 'a', (await seedUnit(db, 'a')).unitId);
		const payer = { counterpartIban: iban, counterpartName: 'Jobcenter' };
		const previous = await transaction({ ...payer, amount: 80000 });
		expect(
			await assignTransaction(db, contextA, previous, {
				target: 'rent',
				parts: [{ leaseId: other, amount: 80000 }]
			})
		).toBe('assigned');
		await assign(await transaction(payer), 99000);
		expect(await db.select().from(matchingRules)).toMatchObject([
			{ leaseId: other, confirmed: false }
		]);

		vi.setSystemTime(new Date('2026-04-10T10:00:00Z'));
		const april = { ...payer, bookingDate: '2026-04-01' };
		await transaction({ ...april, amount: 80000 });
		const id = await transaction({ ...april, purpose: 'Miete Schmidt EG links' });
		expect((await review(leaseId, '2026-04-10'))?.matches).toMatchObject([{ id, source: 'iban' }]);
		await db.update(matchingRules).set({ confirmed: true }).where(eq(matchingRules.leaseId, other));
		expect((await review(leaseId, '2026-04-10'))?.matches).toEqual([]);
	});

	it('uses the unit in the transfer when two leases have the same tenant name', async () => {
		await account();
		const { unitId } = await seedUnit(db, 'a', { name: 'OG rechts' });
		const tenant = await seedTenant(db, 'a', { lastName: 'Schmidt' });
		const other = await seedLease(db, 'a', unitId, {
			startDate: '2026-03-02',
			tenantIds: [tenant]
		});
		const id = await transaction({ counterpartName: 'A. Schmidt', purpose: 'Miete EG links' });
		expect((await review())?.matches).toMatchObject([{ id, source: 'unit' }]);
		expect(await createReminder(db, contextA, leaseId, letter)).toMatchObject({ ok: false });
		expect(await createReminder(db, contextA, other, letter)).toMatchObject({ ok: true });
	});

	it('matches part payments and recalculates the remaining amount after assignment', async () => {
		await account();
		const id = await transaction({ amount: 60000, counterpartName: 'A. Schmidt' });
		const rest = await transaction({ amount: 39000 });
		expect((await review())?.matches).toMatchObject([{ id, source: 'name' }]);
		await assign(id, 60000);
		expect((await reminderState(db, 'a', leaseId)).overdue).toBe(39000);
		expect((await review())?.matches).toMatchObject([{ id: rest, source: 'amount' }]);
	});

	it('keeps both equal payments open and records a reason only for the reviewed letter', async () => {
		await account();
		await transaction();
		await transaction();
		const { key, matches } = (await review())!;
		expect(matches.map((row) => row.source)).toEqual(['amount', 'amount']);
		const reason = 'Beide Eingänge gehören zur Kaution.';
		for (const invalid of ['   ', 'x'.repeat(241)]) {
			expect(
				await createReminder(db, contextA, leaseId, letter, { key, reason: invalid })
			).toMatchObject({ ok: false });
		}
		expect(await createReminder(db, contextA, leaseId, letter, { key, reason })).toMatchObject({
			ok: true
		});
		const [written] = await db.select().from(paymentReminders);
		expect(written.amount).toBe(99000);
		expect(written.letterText).not.toContain(reason);
		const entries = await db.select().from(auditLog).where(eq(auditLog.entityId, leaseId));
		expect(entries.some((entry) => entry.summary.includes(reason))).toBe(true);
		expect((await review())?.matches).toHaveLength(2);
		expect(await createReminder(db, contextA, leaseId, { ...letter, level: 2 })).toMatchObject({
			ok: false
		});
	});

	it('rejects a stale review after a new booking or a changed debt, even for an earlier letter date', async () => {
		await account();
		await transaction({ amount: 12345, purpose: 'EG links' });
		const reason = 'Nebensache';
		const first = (await review())!;
		expect(first.matches[0].source).toBe('unit');
		await transaction();
		expect(
			await createReminder(
				db,
				contextA,
				leaseId,
				{ ...letter, date: '2026-03-08' },
				{ key: first.key, reason }
			)
		).toMatchObject({ ok: false });
		const second = (await review())!;
		await createPayment(db, contextA, { leaseId, amount: 60000, date: today, source: 'manual' });
		expect(
			await createReminder(db, contextA, leaseId, letter, { key: second.key, reason })
		).toMatchObject({ ok: false });
		expect(await db.select().from(paymentReminders)).toHaveLength(0);
	});

	it('respects rules, the date window, transaction status and account boundaries', async () => {
		await account();
		await account('foreign', 'b');
		const other = await seedLease(db, 'a', (await seedUnit(db, 'a')).unitId);
		await db
			.insert(contraAccounts)
			.values({ id: 'savings', accountId: 'a', kind: 'private', name: 'Privat' });
		await db.insert(matchingRules).values([
			{ accountId: 'a', contraAccountId: 'savings', field: 'purpose', pattern: 'Sparbuch' },
			{ accountId: 'a', leaseId: other, field: 'purpose', pattern: 'Anderer Vertrag' },
			{ accountId: 'a', leaseId, field: 'purpose', pattern: 'Dauerauftrag' }
		]);
		await transaction({ accountId: 'b', bankAccountId: 'foreign' });
		await transaction({ amount: -99000, counterpartName: 'Schmidt' });
		await transaction({ bookingDate: '2026-02-17' });
		await transaction({ bookingDate: '2026-03-11' });
		await transaction({ status: 'ignored' });
		await transaction({ status: 'matched' });
		await transaction({ purpose: 'Sparbuch Schmidt' });
		await transaction({ purpose: 'Anderer Vertrag' });
		const id = await transaction({
			bookingDate: '2026-02-18',
			amount: 20000,
			purpose: 'Dauerauftrag'
		});
		expect((await review())?.matches).toMatchObject([{ id, source: 'rule' }]);
	});
});
