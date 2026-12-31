import { isHttpError } from '@sveltejs/kit';
import { asc, eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { dayOf } from '../dates';
import { formatCents } from '../money';
import { auditEntry } from './audit';
import type { Database } from './db';
import { runBatch } from './db/batch';
import { createBankAccount } from './bank/accounts';
import {
	auditLog,
	bankTransactions,
	leases,
	payments,
	properties,
	rentCharges,
	rentChanges
} from './db/schema';
import {
	chargeEntry,
	createPayment,
	deleteCharge,
	deletePayment,
	ensureCharges,
	lastPayment,
	listBalances,
	listLedger,
	paymentEntry,
	postCharge
} from './ledger';
import { QUOTAS } from './quotas';
import {
	contextA,
	contextB,
	createLeaseWithoutCharges,
	leaseInput,
	seedUnit,
	testDatabase
} from './testing';

let db: Database;
let unitId: string;
let leaseId: string;
let foreignLeaseId: string;

beforeEach(async () => {
	db = await testDatabase();
	({ unitId } = await seedUnit(db, 'a'));
	const { unitId: foreignUnit } = await seedUnit(db, 'b');
	// 600 € + 150 € + 50 € from 2025-01-01, due on the third working day (Neujahr skipped).
	const own = await createLeaseWithoutCharges(db, contextA, leaseInput(unitId));
	const foreign = await createLeaseWithoutCharges(db, contextB, leaseInput(foreignUnit));
	if (!own.ok || !foreign.ok) throw new Error('setup failed');
	leaseId = own.id;
	foreignLeaseId = foreign.id;
});

/** The rent rows of a lease in month order: [period, amount, dueDate]. */
async function rentRows(id: string) {
	return db
		.select()
		.from(rentCharges)
		.where(eq(rentCharges.leaseId, id))
		.orderBy(asc(rentCharges.period), asc(rentCharges.kind));
}

const adjustment = {
	kind: 'adjustment' as const,
	period: '2025-05',
	dueDate: '2025-05-05',
	amount: -5000,
	note: 'Mietminderung Heizung'
};

describe('ensureCharges', () => {
	it('stops generating charges at the quota of the account', async () => {
		const max = QUOTAS.rentCharges.max;
		QUOTAS.rentCharges.max = 3;
		try {
			const refusal = await ensureCharges(db, 'a', [leaseId], '2025-04').catch((e) => e);
			expect(isHttpError(refusal, 409)).toBe(true);
			expect(await rentRows(leaseId)).toHaveLength(0);
		} finally {
			QUOTAS.rentCharges.max = max;
		}
	});

	it('skips the holidays of the Bundesland of the property and moves due dates when it changes', async () => {
		await ensureCharges(db, 'a', [leaseId], '2025-01');
		expect((await rentRows(leaseId)).map((row) => row.dueDate)).toEqual(['2025-01-06']);
		// Heilige Drei Könige on Mon 6 January is a holiday in Bavaria.
		await db.update(properties).set({ state: 'BY' }).where(eq(properties.accountId, 'a'));
		expect(await ensureCharges(db, 'a', [leaseId], '2025-01')).toMatchObject({ updated: 1 });
		expect((await rentRows(leaseId)).map((row) => row.dueDate)).toEqual(['2025-01-07']);
	});

	it('inserts one rent charge per month up to untilMonth, and nothing twice', async () => {
		expect(await ensureCharges(db, 'a', [leaseId], '2025-04')).toEqual({
			inserted: 4,
			updated: 0,
			removed: 0
		});
		const rows = await rentRows(leaseId);
		expect(rows.map((row) => [row.period, row.amount, row.dueDate, row.kind])).toEqual([
			['2025-01', 80000, '2025-01-06', 'rent'],
			['2025-02', 80000, '2025-02-05', 'rent'],
			['2025-03', 80000, '2025-03-05', 'rent'],
			['2025-04', 80000, '2025-04-03', 'rent']
		]);
		expect(rows[0]).toMatchObject({
			accountId: 'a',
			baseRent: 60000,
			operatingCostPrepayment: 15000,
			heatingCostPrepayment: 5000
		});

		expect(await ensureCharges(db, 'a', [leaseId, leaseId], '2025-04')).toEqual({
			inserted: 0,
			updated: 0,
			removed: 0
		});
		expect((await rentRows(leaseId)).map((row) => row.id)).toEqual(rows.map((row) => row.id));
		// Derived data: no audit lines beyond the lease creation.
		expect(await db.select().from(auditLog).where(eq(auditLog.accountId, 'a'))).toHaveLength(1);
	});

	it('updates the months after a backdated rent change and keeps their ids', async () => {
		await ensureCharges(db, 'a', [leaseId], '2025-04');
		const before = await rentRows(leaseId);
		await db.insert(rentChanges).values({
			accountId: 'a',
			leaseId,
			validFrom: '2025-02-01',
			baseRent: 65000,
			operatingCostPrepayment: 15000,
			heatingCostPrepayment: 5000,
			reason: 'manual',
			status: 'approved'
		});

		expect(await ensureCharges(db, 'a', [leaseId], '2025-04')).toEqual({
			inserted: 0,
			updated: 3,
			removed: 0
		});
		const after = await rentRows(leaseId);
		expect(after.map((row) => [row.period, row.baseRent, row.amount])).toEqual([
			['2025-01', 60000, 80000],
			['2025-02', 65000, 85000],
			['2025-03', 65000, 85000],
			['2025-04', 65000, 85000]
		]);
		expect(after.map((row) => row.id)).toEqual(before.map((row) => row.id));
	});

	it('removes the rent rows after a new end date but leaves other postings alone', async () => {
		await ensureCharges(db, 'a', [leaseId], '2025-06');
		const posted = await postCharge(db, contextA, { leaseId, ...adjustment });
		await db.update(leases).set({ endDate: '2025-03-15' }).where(eq(leases.id, leaseId));

		expect(await ensureCharges(db, 'a', [leaseId], '2025-06')).toEqual({
			inserted: 0,
			updated: 1,
			removed: 3
		});
		// March: 15 of 31 days: 600 × 15/31 = 290,32; 150 × 15/31 = 72,58; 50 × 15/31 = 24,19.
		expect((await rentRows(leaseId)).map((row) => [row.period, row.kind, row.amount])).toEqual([
			['2025-01', 'rent', 80000],
			['2025-02', 'rent', 80000],
			['2025-03', 'rent', 38709],
			['2025-05', 'adjustment', -5000]
		]);
		const [kept] = await db.select().from(rentCharges).where(eq(rentCharges.id, posted!));
		expect(kept).toMatchObject({ kind: 'adjustment', note: 'Mietminderung Heizung' });
	});

	it('keeps rows within the term that lie beyond a shorter horizon', async () => {
		await ensureCharges(db, 'a', [leaseId], '2025-06');
		expect(await ensureCharges(db, 'a', [leaseId], '2025-02')).toEqual({
			inserted: 0,
			updated: 0,
			removed: 0
		});
		expect(await rentRows(leaseId)).toHaveLength(6);
	});

	it('starts at the ledger start of a lease entered late', async () => {
		const late = await createLeaseWithoutCharges(
			db,
			contextA,
			leaseInput((await seedUnit(db, 'a', { name: 'OG' })).unitId, {
				startDate: '2015-04-01',
				ledgerStart: '2025-03-01'
			})
		);
		if (!late.ok) throw new Error('setup failed');
		expect(await ensureCharges(db, 'a', [late.id], '2025-04')).toEqual({
			inserted: 2,
			updated: 0,
			removed: 0
		});
		expect((await rentRows(late.id)).map((row) => [row.period, row.amount])).toEqual([
			['2025-03', 80000],
			['2025-04', 80000]
		]);
	});

	it('changes nothing for leases of another account', async () => {
		expect(await ensureCharges(db, 'a', [foreignLeaseId], '2025-03')).toEqual({
			inserted: 0,
			updated: 0,
			removed: 0
		});
		expect(await rentRows(foreignLeaseId)).toEqual([]);
		// The lease itself is fine; only the account was wrong.
		expect(await ensureCharges(db, 'b', [foreignLeaseId], '2025-03')).toMatchObject({
			inserted: 3
		});
		expect(await ensureCharges(db, 'a', [], '2025-03')).toEqual({
			inserted: 0,
			updated: 0,
			removed: 0
		});
	});
});

describe('postCharge and deleteCharge', () => {
	it('posts an adjustment with an audit line and deletes it again', async () => {
		const id = await postCharge(db, contextA, { leaseId, ...adjustment });
		expect(id).toBeDefined();
		const [row] = await db.select().from(rentCharges).where(eq(rentCharges.id, id!));
		expect(row).toMatchObject({
			accountId: 'a',
			leaseId,
			kind: 'adjustment',
			period: '2025-05',
			dueDate: '2025-05-05',
			amount: -5000,
			baseRent: 0,
			referenceId: null,
			reversesChargeId: null,
			note: 'Mietminderung Heizung'
		});

		expect(await deleteCharge(db, contextA, id!)).toBe(true);
		expect(await db.select().from(rentCharges)).toEqual([]);
		const audit = await db.select().from(auditLog).where(eq(auditLog.entityId, leaseId));
		expect(audit.map((entry) => [entry.action, entry.summary])).toEqual([
			['create', 'Mietvertrag angelegt'],
			['post', `Korrektur Mai 2025 als Gutschrift über ${formatCents(5000)} gebucht`],
			['delete', `Korrektur Mai 2025 als Gutschrift über ${formatCents(5000)} gelöscht`]
		]);
	});

	it('refuses a lease or a charge of another account', async () => {
		expect(await postCharge(db, contextA, { leaseId: foreignLeaseId, ...adjustment })).toBe(
			undefined
		);
		expect(await db.select().from(rentCharges)).toEqual([]);

		const foreign = await postCharge(db, contextB, { leaseId: foreignLeaseId, ...adjustment });
		expect(await deleteCharge(db, contextA, foreign!)).toBe(false);
		expect(await db.select().from(rentCharges)).toHaveLength(1);
		expect(await db.select().from(auditLog).where(eq(auditLog.accountId, 'a'))).toHaveLength(1);
	});

	it('never deletes rent rows or statement postings', async () => {
		await ensureCharges(db, 'a', [leaseId], '2025-01');
		const [rent] = await rentRows(leaseId);
		const statement = await postCharge(db, contextA, {
			leaseId,
			kind: 'statement_balance',
			period: '2025-06',
			dueDate: '2025-06-30',
			amount: 12345,
			referenceId: 'statement-1'
		});
		expect(await deleteCharge(db, contextA, rent.id)).toBe(false);
		expect(await deleteCharge(db, contextA, statement!)).toBe(false);
		expect(await rentRows(leaseId)).toHaveLength(2);
	});

	it('rejects a second posting with the same reference and leaves nothing behind', async () => {
		const input = {
			leaseId,
			kind: 'statement_balance' as const,
			period: '2025-06',
			dueDate: null,
			amount: 12345,
			referenceId: 'statement-1'
		};
		const first = await postCharge(db, contextA, input);
		const duplicate = chargeEntry(db, contextA, input);
		await expect(
			runBatch(db, [
				duplicate.statement,
				auditEntry(db, contextA, 'lease', leaseId, 'post', 'Doppelt gebucht')
			])
		).rejects.toThrow();

		const rows = await db
			.select()
			.from(rentCharges)
			.where(eq(rentCharges.referenceId, 'statement-1'));
		expect(rows.map((row) => row.id)).toEqual([first]);
		const audit = await db.select().from(auditLog).where(eq(auditLog.action, 'post'));
		expect(audit).toHaveLength(1);

		// A reversal of that posting may carry the same reference, but only one.
		const reversal = { ...input, amount: -12345, reversesChargeId: first };
		await runBatch(db, [chargeEntry(db, contextA, reversal).statement]);
		expect(await rentRows(leaseId)).toHaveLength(2);
		await expect(runBatch(db, [chargeEntry(db, contextA, reversal).statement])).rejects.toThrow();
	});
});

describe('createPayment and deletePayment', () => {
	const payment = { leaseId: '', date: '2025-04-03', amount: 65000, source: 'manual' as const };

	it('books a payment with an audit line and deletes it again', async () => {
		const id = await createPayment(db, contextA, { ...payment, leaseId, note: 'Überweisung' });
		expect(id).toBeDefined();
		const [row] = await db.select().from(payments).where(eq(payments.id, id!));
		expect(row).toMatchObject({
			accountId: 'a',
			leaseId,
			date: '2025-04-03',
			amount: 65000,
			source: 'manual',
			bankTransactionId: null,
			note: 'Überweisung'
		});

		expect(await deletePayment(db, contextA, id!)).toBe('deleted');
		expect(await db.select().from(payments)).toEqual([]);
		const audit = await db.select().from(auditLog).where(eq(auditLog.entityId, leaseId));
		expect(audit.map((entry) => [entry.action, entry.summary])).toEqual([
			['create', 'Mietvertrag angelegt'],
			['create', `Zahlung ${formatCents(65000)} vom 03.04.2025 gebucht`],
			['delete', `Zahlung ${formatCents(65000)} vom 03.04.2025 gelöscht`]
		]);
	});

	it('calls a negative amount a refund', async () => {
		await createPayment(db, contextA, { ...payment, leaseId, amount: -2500 });
		const audit = await db.select().from(auditLog).where(eq(auditLog.action, 'create'));
		expect(audit.at(-1)?.summary).toBe(`Rückzahlung ${formatCents(2500)} vom 03.04.2025 gebucht`);
	});

	it('leaves a payment from a bank transaction to the bank page', async () => {
		const created = await createBankAccount(db, contextA, {
			name: 'Mietkonto',
			iban: 'DE02120300000000202051',
			bic: null,
			holder: 'Erika Vermieter'
		});
		if (!created.ok) throw new Error('setup failed');
		const [transaction] = await db
			.insert(bankTransactions)
			.values({
				accountId: 'a',
				bankAccountId: created.id,
				bookingDate: '2025-04-03',
				amount: 65000,
				fingerprint: 'f'
			})
			.returning({ id: bankTransactions.id });
		const entry = paymentEntry(db, contextA, {
			...payment,
			leaseId,
			source: 'bank',
			bankTransactionId: transaction.id
		});
		await runBatch(db, [entry.statement]);
		expect(await deletePayment(db, contextA, entry.id)).toBe('from-bank');
		expect(await db.select().from(payments)).toHaveLength(1);
	});

	it('builds a statement for the banking feature to run in its own batch', async () => {
		const entry = paymentEntry(db, contextA, { ...payment, leaseId, source: 'bank' });
		await runBatch(db, [entry.statement]);
		const rows = await db.select().from(payments).where(eq(payments.id, entry.id));
		expect(rows).toHaveLength(1);
		expect(rows[0]).toMatchObject({ accountId: 'a', leaseId, source: 'bank', amount: 65000 });
	});

	it('refuses a lease or a payment of another account', async () => {
		expect(await createPayment(db, contextA, { ...payment, leaseId: foreignLeaseId })).toBe(
			undefined
		);
		expect(await db.select().from(payments)).toEqual([]);

		const foreign = await createPayment(db, contextB, { ...payment, leaseId: foreignLeaseId });
		expect(await deletePayment(db, contextA, foreign!)).toBe('missing');
		expect(await db.select().from(payments)).toHaveLength(1);
		expect(await db.select().from(auditLog).where(eq(auditLog.accountId, 'a'))).toHaveLength(1);
	});
});

describe('lastPayment', () => {
	it('finds the latest incoming payment, with the note of a manual one only', async () => {
		expect(await lastPayment(db, 'a', leaseId)).toBeUndefined();
		const base = { leaseId, source: 'manual' as const };
		await createPayment(db, contextA, { ...base, date: '2025-02-03', amount: 80000, note: 'bar' });
		await createPayment(db, contextA, {
			...base,
			date: '2025-03-03',
			amount: 85000,
			note: 'Überweisung'
		});
		await createPayment(db, contextA, {
			...base,
			date: '2025-03-10',
			amount: -2500,
			note: 'Rückzahlung'
		});
		expect(await lastPayment(db, 'a', leaseId)).toEqual({
			date: '2025-03-03',
			amount: 85000,
			note: 'Überweisung'
		});
		await db.update(payments).set({ source: 'bank' }).where(eq(payments.note, 'Überweisung'));
		expect((await lastPayment(db, 'a', leaseId))?.note).toBeNull();
		expect(await lastPayment(db, 'b', leaseId)).toBeUndefined();
	});
});

describe('listLedger', () => {
	let endedLeaseId: string;

	beforeEach(async () => {
		// Ends in March, so the sync up to the current month stops there whatever today is.
		const ended = await createLeaseWithoutCharges(
			db,
			contextA,
			leaseInput((await seedUnit(db, 'a', { name: 'OG' })).unitId, { endDate: '2025-03-31' })
		);
		if (!ended.ok) throw new Error('setup failed');
		endedLeaseId = ended.id;
		const pay = (date: string, amount: number, note: string | null = null) =>
			createPayment(db, contextA, { leaseId: endedLeaseId, date, amount, source: 'manual', note });
		await pay('2025-03-05', 100000, 'Nachzahlung');
		await pay('2025-01-03', 80000);
		await pay('2025-02-10', 50000);
		await pay('2025-03-20', -10000);
	});

	it('interleaves charges and payments with a running balance, rent on the first of its month', async () => {
		// January's rent is due on Monday 06.01. (Neujahr) but stands on 01.01., before the payment
		// of 03.01., so the payment ahead of the due day shows no Guthaben.
		const ledger = await listLedger(db, 'a', endedLeaseId);
		expect(
			ledger.lines.map((line) => [line.date, line.kind, line.label, line.amount, line.balance])
		).toEqual([
			['2025-01-01', 'charge', 'Miete Januar 2025', 80000, 80000],
			['2025-01-03', 'payment', 'Zahlung', 80000, 0],
			['2025-02-01', 'charge', 'Miete Februar 2025', 80000, 80000],
			['2025-02-10', 'payment', 'Zahlung', 50000, 30000],
			['2025-03-01', 'charge', 'Miete März 2025', 80000, 110000],
			['2025-03-05', 'payment', 'Nachzahlung', 100000, 10000],
			// A refund to the tenant raises the balance again.
			['2025-03-20', 'payment', 'Rückzahlung', -10000, 20000]
		]);
		expect(ledger).toMatchObject({ charged: 240000, paid: 220000, balance: 20000 });
	});

	it('keeps payments of the same day in the order they were booked', async () => {
		await createPayment(db, contextA, {
			leaseId: endedLeaseId,
			date: '2025-02-10',
			amount: 1000,
			source: 'manual',
			note: 'Rest'
		});
		// createdAt has millisecond resolution; spread the two bookings so the order is defined.
		const sameDay = await db.select().from(payments).where(eq(payments.date, '2025-02-10'));
		expect(sameDay).toHaveLength(2);
		const base = Date.now();
		for (const payment of sameDay) {
			const offset = payment.note === 'Rest' ? 1000 : 0;
			await db
				.update(payments)
				.set({ createdAt: new Date(base + offset) })
				.where(eq(payments.id, payment.id));
		}
		const labels = (await listLedger(db, 'a', endedLeaseId)).lines
			.filter((line) => line.date === '2025-02-10')
			.map((line) => line.label);
		expect(labels).toEqual(['Zahlung', 'Rest']);
	});

	it('limits the lines to a window and carries the balance over', async () => {
		const ledger = await listLedger(db, 'a', endedLeaseId, {
			from: '2025-02-01',
			to: '2025-02-28'
		});
		expect(ledger.lines.map((line) => [line.date, line.kind, line.balance])).toEqual([
			['2025-02-01', 'charge', 80000],
			['2025-02-10', 'payment', 30000]
		]);
		expect(ledger).toMatchObject({ charged: 80000, paid: 50000, balance: 30000 });
	});

	it('labels other postings by kind and note', async () => {
		await postCharge(db, contextA, { leaseId: endedLeaseId, ...adjustment, period: '2025-03' });
		const ledger = await listLedger(db, 'a', endedLeaseId, { from: '2025-05-01' });
		expect(ledger.lines.map((line) => [line.label, line.amount, line.balance])).toEqual([
			['Korrektur März 2025: Mietminderung Heizung', -5000, 15000]
		]);
	});

	it('puts the first rent of a lease starting mid-month on its start day', async () => {
		const { unitId: other } = await seedUnit(db, 'a', { name: 'OG' });
		const lease = await createLeaseWithoutCharges(
			db,
			contextA,
			leaseInput(other, { startDate: '2025-01-15', endDate: '2025-02-28' })
		);
		if (!lease.ok) throw new Error('setup failed');
		const ledger = await listLedger(db, 'a', lease.id);
		expect(ledger.lines.map((line) => [line.date, line.label])).toEqual([
			['2025-01-15', 'Miete Januar 2025'],
			['2025-02-01', 'Miete Februar 2025']
		]);
	});

	it('dates a posting that is not due yet on the day it was posted', async () => {
		const id = await postCharge(db, contextA, {
			leaseId: endedLeaseId,
			kind: 'statement_balance',
			period: '2025-03',
			dueDate: null,
			amount: 20000,
			referenceId: 'statement-2025',
			note: 'Betriebskostenabrechnung 2025'
		});
		const [row] = await db.select().from(rentCharges).where(eq(rentCharges.id, id!));
		const ledger = await listLedger(db, 'a', endedLeaseId, { from: '2025-04-01' });
		expect(ledger.lines.map((line) => [line.date, line.label, line.amount])).toEqual([
			[
				dayOf(row.createdAt),
				'Betriebskostenabrechnung März 2025: Betriebskostenabrechnung 2025',
				20000
			]
		]);
	});

	it('shows nothing for a lease of another account and generates no charges for it', async () => {
		expect(await listLedger(db, 'a', foreignLeaseId)).toEqual({
			lines: [],
			charged: 0,
			paid: 0,
			balance: 0
		});
		expect(await rentRows(foreignLeaseId)).toEqual([]);
	});
});

describe('listBalances', () => {
	it('carries December arrears across Berlin midnight and charges January only once', async ({
		onTestFinished
	}) => {
		vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-31T22:59:59Z') });
		onTestFinished(() => {
			vi.useRealTimers();
		});
		const rent = 800_00;
		await createPayment(db, contextA, {
			leaseId,
			date: '2026-12-31',
			amount: 23 * rent,
			source: 'manual'
		});
		expect(await listBalances(db, 'a')).toMatchObject([
			{ balance: rent, overdue: rent, openSince: '2026-12' }
		]);

		vi.setSystemTime(new Date('2026-12-31T23:00:00Z'));
		expect(await listBalances(db, 'a')).toMatchObject([
			{ balance: 2 * rent, overdue: rent, openSince: '2026-12' }
		]);
		await createPayment(db, contextA, {
			leaseId,
			date: '2027-01-01',
			amount: rent,
			source: 'manual'
		});
		expect(await listBalances(db, 'a')).toMatchObject([{ balance: rent, overdue: 0 }]);
		const rows = await rentRows(leaseId);
		expect(rows).toHaveLength(25);
		expect(rows.at(-1)).toMatchObject({ period: '2027-01', dueDate: '2027-01-06' });
	});

	it('reports balance, last payment and the first open month of every lease, arrears first', async () => {
		// Lease 1: three months, 1.300 € paid of 2.400 €: January is covered, February not.
		await db.update(leases).set({ endDate: '2025-03-31' }).where(eq(leases.id, leaseId));
		await createPayment(db, contextA, {
			leaseId,
			date: '2025-01-03',
			amount: 80000,
			source: 'manual'
		});
		await createPayment(db, contextA, {
			leaseId,
			date: '2025-02-10',
			amount: 50000,
			source: 'manual'
		});
		// Lease 2: two months, nothing paid.
		const unpaid = await createLeaseWithoutCharges(
			db,
			contextA,
			leaseInput((await seedUnit(db, 'a', { name: 'OG' })).unitId, { endDate: '2025-02-28' })
		);
		// Lease 3: one month, overpaid.
		const overpaid = await createLeaseWithoutCharges(
			db,
			contextA,
			leaseInput((await seedUnit(db, 'a', { name: 'OG' })).unitId, { endDate: '2025-01-31' })
		);
		if (!unpaid.ok || !overpaid.ok) throw new Error('setup failed');
		await createPayment(db, contextA, {
			leaseId: overpaid.id,
			date: '2025-01-02',
			amount: 100000,
			source: 'manual'
		});
		await createPayment(db, contextB, {
			leaseId: foreignLeaseId,
			date: '2025-01-02',
			amount: 100000,
			source: 'manual'
		});

		expect(await listBalances(db, 'a', { untilMonth: '2025-03' })).toEqual([
			{
				leaseId: unpaid.id,
				charged: 160000,
				paid: 0,
				balance: 160000,
				overdue: 160000,
				lastPaymentDate: null,
				openSince: '2025-01',
				openSinceDate: '2025-01-06',
				lastDue: { date: '2025-02-05', amount: 80000, rent: true, open: 80000 }
			},
			{
				leaseId,
				charged: 240000,
				paid: 130000,
				balance: 110000,
				overdue: 110000,
				lastPaymentDate: '2025-02-10',
				openSince: '2025-02',
				openSinceDate: '2025-02-05',
				lastDue: { date: '2025-03-05', amount: 80000, rent: true, open: 80000 }
			},
			{
				leaseId: overpaid.id,
				charged: 80000,
				paid: 100000,
				balance: -20000,
				overdue: 0,
				lastPaymentDate: '2025-01-02',
				openSince: null,
				openSinceDate: null,
				lastDue: { date: '2025-01-06', amount: 80000, rent: true, open: 0 }
			}
		]);
		expect(await rentRows(foreignLeaseId)).toEqual([]);
	});

	/** Pays every month's 800 € rent of `months` in full on the 10th. */
	async function payRents(id: string, months: string[]) {
		for (const month of months) {
			await createPayment(db, contextA, {
				leaseId: id,
				date: `${month}-10`,
				amount: 80000,
				source: 'manual'
			});
		}
	}

	const months2025 = Array.from(
		{ length: 12 },
		(_, index) => `2025-${String(index + 1).padStart(2, '0')}`
	);

	it('reference scenario: EG of Lindenstraße 4 pays 11 of 12 rents, Teilzahlung in December', async () => {
		// EG: 600 + 150 + 50 = 800 € a month all year 2025. Paid January to November in full and
		// 500 € in December. Charged 12 × 800 = 9.600 €, paid 11 × 800 + 500 = 9.300 €, so
		// 300 € are open, all of them from December (FIFO).
		const { unitId: eg } = await seedUnit(db, 'a', { name: 'EG' });
		const lease = await createLeaseWithoutCharges(db, contextA, leaseInput(eg));
		if (!lease.ok) throw new Error('setup failed');
		await payRents(lease.id, months2025.slice(0, 11));
		await createPayment(db, contextA, {
			leaseId: lease.id,
			date: '2025-12-10',
			amount: 50000,
			source: 'manual',
			note: 'Teilzahlung'
		});

		const balances = await listBalances(db, 'a', { untilMonth: '2025-12', asOf: '2025-12-31' });
		expect(balances.find((row) => row.leaseId === lease.id)).toEqual({
			leaseId: lease.id,
			charged: 960000,
			paid: 930000,
			balance: 30000,
			overdue: 30000,
			lastPaymentDate: '2025-12-10',
			openSince: '2025-12',
			openSinceDate: '2025-12-03',
			lastDue: { date: '2025-12-03', amount: 80000, rent: true, open: 30000 }
		});

		const ledger = await listLedger(db, 'a', lease.id, { to: '2025-12-31' });
		expect(ledger).toMatchObject({ charged: 960000, paid: 930000, balance: 30000 });
		expect(ledger.lines).toHaveLength(24);
		// December: the rent (on 01.12., due 03.12.) brings the balance to 800 €, the Teilzahlung
		// to 300 €.
		expect(ledger.lines.slice(-2).map((line) => [line.date, line.label, line.balance])).toEqual([
			['2025-12-01', 'Miete Dezember 2025', 80000],
			['2025-12-10', 'Teilzahlung', 30000]
		]);
	});

	it('counts a posting as Rückstand only from its due date', async () => {
		// A correction of 200 € for period 2025-12 is due on 01.04.2026. Every rent from January
		// 2025 to March 2026 is paid.
		await payRents(leaseId, [...months2025, '2026-01', '2026-02', '2026-03']);
		await postCharge(db, contextA, {
			leaseId,
			kind: 'adjustment',
			period: '2025-12',
			dueDate: '2026-04-01',
			amount: 20000,
			note: 'Nachberechnung'
		});

		// On 20.03.2026: 15 × 800 + 200 = 12.200 € charged, 15 × 800 = 12.000 € paid. The 200 € are
		// owed but not due: no Rückstand, nothing open (not "offen seit Dezember 2025").
		const [march] = (
			await listBalances(db, 'a', { untilMonth: '2026-03', asOf: '2026-03-20' })
		).filter((row) => row.leaseId === leaseId);
		expect(march).toMatchObject({
			charged: 1220000,
			paid: 1200000,
			balance: 20000,
			overdue: 0,
			openSince: null
		});

		// On 02.04.2026 the correction is due, April's rent not yet: it is due on Tuesday 07.04.,
		// after Karfreitag and Ostermontag. 200 € overdue since April 2026, the month it fell due.
		const [april] = (
			await listBalances(db, 'a', { untilMonth: '2026-04', asOf: '2026-04-02' })
		).filter((row) => row.leaseId === leaseId);
		expect(april).toMatchObject({
			charged: 1300000,
			paid: 1200000,
			balance: 100000,
			overdue: 20000,
			openSince: '2026-04'
		});
		const [easter] = (
			await listBalances(db, 'a', { untilMonth: '2026-04', asOf: '2026-04-06' })
		).filter((row) => row.leaseId === leaseId);
		expect(easter).toMatchObject({ overdue: 20000 });
		const [due] = (
			await listBalances(db, 'a', { untilMonth: '2026-04', asOf: '2026-04-07' })
		).filter((row) => row.leaseId === leaseId);
		expect(due).toMatchObject({ overdue: 100000 });
	});

	it('never counts a Nachzahlung as Rückstand before its due date is known', async () => {
		// A statement's Nachzahlung of 200 € is due 30 days after the statement reached the
		// tenant. Every rent of 2025 is paid; the delivery date is not recorded yet.
		await db.update(leases).set({ endDate: '2025-12-31' }).where(eq(leases.id, leaseId));
		await payRents(leaseId, months2025);
		const id = await postCharge(db, contextA, {
			leaseId,
			kind: 'statement_balance',
			period: '2025-12',
			dueDate: null,
			amount: 20000,
			referenceId: 'statement-2025'
		});
		const balanceOn = async (asOf: string) =>
			(await listBalances(db, 'a', { untilMonth: '2025-12', asOf })).find(
				(row) => row.leaseId === leaseId
			);
		// Owed, but not due however late it is.
		expect(await balanceOn('2027-01-01')).toMatchObject({
			balance: 20000,
			overdue: 0,
			openSince: null
		});
		// Delivered on 02.03.2026: due on 01.04.2026.
		await db.update(rentCharges).set({ dueDate: '2026-04-01' }).where(eq(rentCharges.id, id!));
		expect(await balanceOn('2026-03-31')).toMatchObject({ overdue: 0 });
		expect(await balanceOn('2026-04-01')).toMatchObject({ overdue: 20000, openSince: '2026-04' });
	});

	it('dates a Rückstand from a refund once the rent it follows was paid', async () => {
		// January 2025: rent 800 € due 06.01., paid on 12.01.; 100 € refunded on 20.01.
		await db.update(leases).set({ endDate: '2025-01-31' }).where(eq(leases.id, leaseId));
		await createPayment(db, contextA, {
			leaseId,
			date: '2025-01-12',
			amount: 80000,
			source: 'manual'
		});
		await createPayment(db, contextA, {
			leaseId,
			date: '2025-01-20',
			amount: -10000,
			source: 'manual'
		});
		const [balance] = await listBalances(db, 'a', { untilMonth: '2025-01', asOf: '2025-01-31' });
		expect(balance).toMatchObject({
			overdue: 10000,
			openSince: '2025-01',
			openSinceDate: '2025-01-20',
			lastPaymentDate: '2025-01-12'
		});
	});

	it('counts the rent of the month only from its due day', async () => {
		// January 2025: Neujahr does not count, so the rent is due on Monday 06.01. Paid nothing.
		// On Friday 03.01. it is owed but not due.
		await db.update(leases).set({ endDate: '2025-01-31' }).where(eq(leases.id, leaseId));
		const before = await listBalances(db, 'a', { untilMonth: '2025-01', asOf: '2025-01-03' });
		expect(before.find((row) => row.leaseId === leaseId)).toMatchObject({
			balance: 80000,
			overdue: 0,
			openSince: null
		});
		const after = await listBalances(db, 'a', { untilMonth: '2025-01', asOf: '2025-01-06' });
		expect(after.find((row) => row.leaseId === leaseId)).toMatchObject({
			balance: 80000,
			overdue: 80000,
			openSince: '2025-01'
		});
	});

	it('does not let a payment dated after asOf settle what is overdue on asOf', async () => {
		// January and February 2025, nothing paid by 28.02.; 2.000 € arrive on 10.03. The balance
		// counts the payment (a Guthaben of 400 €), the Rückstand on 28.02. does not.
		await db.update(leases).set({ endDate: '2025-02-28' }).where(eq(leases.id, leaseId));
		await createPayment(db, contextA, {
			leaseId,
			date: '2025-03-10',
			amount: 200000,
			source: 'manual'
		});
		const balances = await listBalances(db, 'a', { untilMonth: '2025-02', asOf: '2025-02-28' });
		expect(balances.find((row) => row.leaseId === leaseId)).toEqual({
			leaseId,
			charged: 160000,
			paid: 200000,
			balance: -40000,
			overdue: 160000,
			lastPaymentDate: null,
			openSince: '2025-01',
			openSinceDate: '2025-01-06',
			lastDue: { date: '2025-02-05', amount: 80000, rent: true, open: 80000 }
		});
	});

	it('moves "offen seit" on when a credit settles the oldest open charge', async () => {
		// January: rent 800 € (due 06.01.) paid; a correction of +300 € due 20.01. not paid.
		// February: a credit of −300 € (due 01.02.) and the rent of 800 € (due 05.02.), not paid.
		// The credit settles January's 300 €, so February's rent is the oldest open charge:
		// overdue = 800 + 300 − 300 + 800 − 800 = 800 €, open since February.
		await db.update(leases).set({ endDate: '2025-02-28' }).where(eq(leases.id, leaseId));
		await payRents(leaseId, ['2025-01']);
		await postCharge(db, contextA, {
			leaseId,
			kind: 'adjustment',
			period: '2025-01',
			dueDate: '2025-01-20',
			amount: 30000,
			note: 'Nachberechnung'
		});
		await postCharge(db, contextA, {
			leaseId,
			kind: 'adjustment',
			period: '2025-02',
			dueDate: '2025-02-01',
			amount: -30000,
			note: 'Gutschrift'
		});
		const balances = await listBalances(db, 'a', { untilMonth: '2025-02', asOf: '2025-02-28' });
		expect(balances.find((row) => row.leaseId === leaseId)).toMatchObject({
			charged: 160000,
			paid: 80000,
			balance: 80000,
			overdue: 80000,
			openSince: '2025-02'
		});
	});
});
