import type Sqlite from 'better-sqlite3';
import { eq, sql } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { addDays } from '../dates';
import { scheduledRent, termsError, validAgreements, type Instalment } from '../domain/instalments';
import { accountRestoreSql } from './account-restore';
import { resetAccount } from './accounts';
import { arrearsEntries } from './arrears-notices';
import type { Database } from './db';
import {
	accounts,
	auditLog,
	instalmentAgreements,
	paymentReminders,
	payments,
	rentChanges
} from './db/schema';
import { deleteLease, leaseDeletion } from './deletion';
import { createSettlement, settlementLedgerState } from './deposit-settlements';
import { addDepositMovement } from './deposits';
import { exportJson, type ExportData } from './export';
import { recordAgreement } from './instalments';
import * as leaseLedgerModule from './lease-ledger';
import { leaseLedger, ledgerChanged } from './lease-ledger';
import { createPayment, deletePayment, listBalances, listLedger, postCharge } from './ledger';
import { createReminder, reminderLetter, reminderState } from './reminders';
import { restoreExport } from './restore';
import {
	contextA,
	contextB,
	integrityProblems,
	seedLease,
	seedUnit,
	testDatabase
} from './testing';

let db: Database;
let leaseId: string;
const start = '2026-01-10';
const terms: Instalment[] = [
	{ dueDate: '2026-01-20', amount: 30000 },
	{ dueDate: '2026-02-20', amount: 50000 }
];
function clock(date: string) {
	vi.setSystemTime(new Date(`${date}T12:00:00Z`));
}
beforeEach(async () => {
	vi.useFakeTimers({ toFake: ['Date'] });
	clock(start);
	db = await testDatabase();
	const { unitId } = await seedUnit(db, 'a');
	leaseId = await seedLease(db, 'a', unitId, { startDate: '2026-01-01', endDate: '2026-02-28' });
});
afterEach(() => {
	vi.restoreAllMocks();
	vi.useRealTimers();
});

const read = (date = start) => leaseLedger(db, 'a', leaseId, date);
const pay = (amount: number, date: string, rentPeriod?: string) =>
	createPayment(db, contextA, { leaseId, amount, date, rentPeriod, source: 'manual' });
async function offer(dates = terms, date = start) {
	const ledger = await read(date);
	return {
		confirmed: true,
		revision: ledger.revision,
		chargeId: ledger.at(date).candidate!.chargeId,
		terms: dates
	};
}
async function agree(dates = terms, date = start) {
	expect(
		await recordAgreement(db, contextA, leaseId, await offer(dates, date), date)
	).toBeUndefined();
}
async function end(date: string) {
	const { agreements, revision } = await read(date);
	expect(
		await recordAgreement(
			db,
			contextA,
			leaseId,
			{
				revision,
				confirmed: true,
				agreementId: agreements.find((row) => !row.endDate)!.id
			},
			date
		)
	).toBeUndefined();
}
const letter = (date: string, level: 1 | 2 | 3 = 2, createdOn = date) =>
	createReminder(
		db,
		contextA,
		leaseId,
		{ date, level, paymentDeadline: addDays(date, 14) },
		undefined,
		createdOn
	);

/** A letter, the overdue total and the age of the debt must describe the same date and amount. */
async function check(date: string, overdue: number, since: string | null, review = false) {
	clock(date);
	const state = await reminderState(db, 'a', leaseId, date);
	const [balance] = await listBalances(db, 'a', { asOf: date });
	expect(state.overdue).toBe(overdue);
	expect(state.items[0]?.dueDate ?? null).toBe(since);
	expect(!!state.instalmentReview).toBe(review);
	expect(balance).toMatchObject({ overdue, openSinceDate: since });
	expect(!!balance.instalmentReview).toBe(review);
	return { state, balance };
}

describe('agreed rent instalments', () => {
	it('changes dates only from agreement onward, never books money, and freezes old and new letters', async () => {
		const ledger = await listLedger(db, 'a', leaseId);
		await letter('2026-01-09');
		const [original] = await db.select().from(paymentReminders);
		await agree();
		expect(await listLedger(db, 'a', leaseId)).toEqual(ledger);
		expect(await db.select().from(payments)).toEqual([]);
		await check('2026-01-09', 80000, '2026-01-06');
		await check(start, 0, null);
		expect(await letter(start)).toMatchObject({ ok: false });
		expect(await letter('2026-01-09', 1, start)).toMatchObject({
			ok: false,
			message: expect.stringContaining('Ratenvereinbarung')
		});
		const first = await check('2026-01-20', 30000, '2026-01-20');
		expect(first.balance).toMatchObject({
			charged: 80000,
			paid: 0,
			balance: 80000,
			lastDue: { date: '2026-01-20', amount: 30000, open: 30000, rent: false }
		});
		expect((await check('2026-01-29', 30000, '2026-01-20')).state.interest.amount).toBe(0);
		expect(await arrearsEntries(db, 'a', 'https://example.org', '2026-01-29')).toMatchObject([
			{ title: 'Zahlung ausgeblieben', date: '2026-01-20' }
		]);
		for (const level of [2, 3] as const) {
			const result = await letter('2026-01-29', level);
			if (!result?.ok) throw new Error('letter failed');
			const [stored] = await db
				.select()
				.from(paymentReminders)
				.where(eq(paymentReminders.id, result.id));
			expect(stored.items).toEqual([
				['20.01.2026', 'Rate 1/2 · Miete Januar 2026', '300,00\u00a0€']
			]);
			expect(stored.letterText).not.toMatch(/Zinsen|Verzug|Kündigung|§/i);
			const frozen = await reminderLetter(db, 'a', leaseId, result.id);
			await pay(100, '2026-01-30');
			expect(await reminderLetter(db, 'a', leaseId, result.id)).toEqual(frozen);
		}
		expect(
			(await db.select().from(paymentReminders).where(eq(paymentReminders.id, original.id)))[0]
		).toEqual(original);
		await check('2026-02-05', 109800, '2026-01-20');
		await check('2026-02-20', 159800, '2026-01-20');
	});
	it('keeps the already paid part, including a designation, and reserves additional designated payments for the rates', async () => {
		await pay(10000, '2026-01-05', '2026-01');
		await pay(20000, '2026-01-06');
		const dates = [
			{ dueDate: start, amount: 20000 },
			{ dueDate: '2026-02-20', amount: 30000 }
		];
		await agree(dates);
		await check(start, 20000, start);
		await pay(49999, '2026-01-12', '2026-01');
		await check('2026-01-13', 0, null);
		// A designated advance must never release the 200 € undirected payment to February.
		await check('2026-02-10', 80000, '2026-02-04');
		await pay(80000, '2026-02-10', '2026-02');
		const { state } = await check('2026-02-20', 1, '2026-02-20');
		expect(state.items).toMatchObject([{ amount: 30000, open: 1 }]);
		await pay(1, '2026-02-21');
		await check('2026-03-01', 0, null);
	});
	it('applies FIFO and due credits, without spending a future designated rent or a reimbursed credit', async () => {
		await agree();
		await pay(80000, '2026-01-11', '2026-02');
		await pay(10000, '2026-01-12');
		await postCharge(db, contextA, {
			leaseId,
			period: '2026-01',
			kind: 'adjustment',
			dueDate: '2026-01-25',
			amount: -5000
		});
		await postCharge(db, contextA, {
			leaseId,
			period: '2026-01',
			kind: 'statement_balance',
			dueDate: '2026-01-29',
			referenceId: 'bill',
			amount: -654
		});
		await pay(-654, '2026-01-23');
		await check('2026-01-19', 0, null);
		await check('2026-01-24', 20000, '2026-01-20');
		await check('2026-01-25', 15000, '2026-01-20');
		await check('2026-02-10', 15000, '2026-01-20');
		await pay(18000, '2026-02-11');
		await check('2026-02-12', 0, null);
		await check('2026-02-20', 47000, '2026-02-20');
	});
	it('keeps ordinary debt ahead of later rates, including same-day rent, and charges no interest on rates', async () => {
		await agree([
			{ dueDate: '2026-02-04', amount: 10000 },
			{ dueDate: '2026-02-25', amount: 70000 }
		]);
		await pay(30000, '2026-01-16');
		const { state } = await check('2026-02-10', 60000, '2026-02-04');
		expect(state.items).toMatchObject([
			{ label: 'Miete Februar 2026', open: 50000 },
			{ label: 'Rate 1/2 · Miete Januar 2026', open: 10000 }
		]);
		expect(state.interest.amount).toBeGreaterThan(0);
		await pay(70000, '2026-02-12');
		await check('2026-02-26', 60000, '2026-02-25');
	});
	it('retains the original terms after an explicit end and permits a later agreement on a different month', async () => {
		await agree();
		await pay(15000, '2026-01-22');
		await end('2026-01-27');
		await check('2026-01-26', 15000, '2026-01-20');
		const after = await check('2026-01-27', 65000, '2026-01-20');
		expect(after.state.items).toMatchObject([
			{ open: 15000 },
			{ dueDate: '2026-01-27', open: 50000 }
		]);
		expect(after.balance.instalmentActive).toBeUndefined();
		expect((await check('2026-01-30', 65000, '2026-01-20')).state.interest.amount).toBe(0);
		expect(await letter('2026-01-22', 2, '2026-01-30')).toMatchObject({ ok: false });
		clock('2026-02-10');
		await agree(
			[
				{ dueDate: '2026-02-15', amount: 50000 },
				{ dueDate: '2026-03-15', amount: 30000 }
			],
			'2026-02-10'
		);
		await check('2026-02-09', 145000, '2026-01-20');
		await check('2026-02-10', 65000, '2026-01-20');
		const { agreements } = await read('2026-02-10');
		expect(agreements).toMatchObject([
			{ rentMonth: '2026-02', endDate: null },
			{ rentMonth: '2026-01', endDate: '2026-01-27', terms }
		]);
		const log = await db.select().from(auditLog).where(eq(auditLog.entityId, leaseId));
		expect(
			log.filter((row) => row.summary.includes('Ratenvereinbarung')).map((row) => row.action)
		).toEqual(['create', 'update', 'create']);
		expect((await leaseDeletion(db, 'a', leaseId)).blockers[0].text).toMatch(
			/2\sRatenvereinbarungen/
		);
		expect(await deleteLease(db, contextA, leaseId)).toBe('in-use');
	});
	it('treats a negative payment as unresolved, never demands a returned future advance and keeps subsequent rent', async () => {
		await agree();
		await pay(80000, '2026-01-12', '2026-01');
		await pay(-80000, '2026-01-13');
		await check('2026-01-14', 0, null, true);
		await check('2026-01-22', 30000, '2026-01-20', true);
		expect(await letter('2026-01-22')).toMatchObject({
			ok: false,
			message: expect.stringContaining('Prüfe')
		});
		expect(await arrearsEntries(db, 'a', 'https://example.org', '2026-01-22')).toEqual([]);
		await check('2026-02-12', 110000, '2026-01-20', true);
		await check('2026-02-21', 160000, '2026-01-20', true);
		await end('2026-02-22');
		const { state } = await check('2026-02-25', 160000, '2026-01-20');
		expect(state.items).toMatchObject([
			{ dueDate: '2026-01-20', instalment: true },
			{ dueDate: '2026-02-04' },
			{ dueDate: '2026-02-20', instalment: true }
		]);
	});
	it('withholds a corrected rent for review and releases the actual principal only upon explicit closure', async () => {
		await agree();
		await db.update(rentChanges).set({ baseRent: 50000 }).where(eq(rentChanges.leaseId, leaseId));
		await check('2026-01-27', 0, null, true);
		const { state } = await check('2026-02-06', 70000, '2026-02-04', true);
		expect(state.items).toMatchObject([{ label: 'Miete Februar 2026', open: 70000 }]);
		expect(await letter('2026-02-06')).toMatchObject({ ok: false });
		await end('2026-02-07');
		await check('2026-02-07', 140000, '2026-02-04');
		await check('2026-02-06', 70000, '2026-02-04', true);
	});
	it('flags a formerly covered share reopened by deleting a payment, including a pre-start designated payment masked by later FIFO', async () => {
		const id = await pay(20000, '2026-01-08');
		await agree([{ ...terms[0], amount: 10000 }, terms[1]]);
		await deletePayment(db, contextA, id!);
		await check('2026-01-11', 20000, '2026-01-06', true);
		expect(await letter('2026-01-11')).toMatchObject({ ok: false });

		await end('2026-01-12');
		// Deleting a designated payment recorded at signing must flag review even when a later
		// undirected payment covers the prior share in FIFO and leaves zero overdue.
		const febDesignated = await pay(30000, '2026-02-04', '2026-02');
		clock('2026-02-10');
		await agree(
			[
				{ dueDate: '2026-02-20', amount: 20000 },
				{ dueDate: '2026-03-20', amount: 30000 }
			],
			'2026-02-10'
		);
		await pay(110000, '2026-02-11');
		await deletePayment(db, contextA, febDesignated!);
		await check('2026-02-12', 0, null, true);
		expect(await letter('2026-02-12')).toMatchObject({ ok: false });
	});
	it('keeps a removed designation under review even when a later transfer names the same month', async () => {
		const original = await pay(30000, '2026-01-05', '2026-01');
		// Already entered, but not part of the coverage on the signing day.
		await pay(30000, '2026-01-15', '2026-01');
		await agree([
			{ ...terms[0], amount: 20000 },
			{ ...terms[1], amount: 30000 }
		]);
		await check('2026-01-31', 0, null);
		await deletePayment(db, contextA, original!);
		const { balance } = await check('2026-01-31', 20000, '2026-01-20', true);
		expect(balance.balance).toBe(50000);
		expect(await letter('2026-01-31')).toMatchObject({
			ok: false,
			message: expect.stringContaining('Ratenvereinbarung')
		});
		await pay(80000, '2026-02-04', '2026-02');
		await addDepositMovement(db, contextA, {
			leaseId,
			date: start,
			kind: 'received',
			amount: 180000
		});
		clock('2026-02-28');
		expect(
			await createSettlement(db, contextA, leaseId, {
				date: '2026-02-28',
				interest: 0,
				deductions: [],
				offsetArrears: true,
				shownArrears: 50000
			})
		).toMatchObject({ ok: false, message: expect.stringContaining('Ratenvereinbarung') });
	});
	it('does not count a transfer assigned after signing even if its booking date is earlier', async () => {
		const original = await pay(20000, '2026-01-05', '2026-01');
		await agree([{ ...terms[0], amount: 10000 }, terms[1]]);
		const [agreement] = (await read()).agreements;
		const later = await pay(20000, '2026-01-08', '2026-01');
		// Separate the database timestamps deterministically, even on a fast in-memory database.
		await db
			.update(payments)
			.set({ createdAt: new Date(agreement.createdAt.getTime() + 1) })
			.where(eq(payments.id, later!));
		await check('2026-01-21', 0, null);
		await deletePayment(db, contextA, original!);
		await check('2026-01-21', 10000, '2026-01-20', true);
	});
	it('ignores negative payments outside an agreement window and keeps a corrected later due date after closure', async () => {
		await pay(-5000, '2026-01-08');
		await agree();
		await check('2026-01-14', 5000, '2026-01-08', false);
		expect(
			scheduledRent(
				(await read()).agreements[0],
				{ id: 'other', dueDate: '2026-02-15', amount: 70000 },
				'2026-01-20'
			)
		).toMatchObject([{ dueDate: '2026-02-15', amount: 0, prior: true }]);
		await end('2026-01-20');
		expect(
			scheduledRent(
				(await read()).agreements[0],
				{ id: 'other', dueDate: '2026-02-15', amount: 70000 },
				'2026-01-20'
			)
		).toEqual([{ dueDate: '2026-02-15', amount: 70000, label: 'Nach Ratenvereinbarung' }]);
	});
	it('excludes future amounts from deposit offsets, blocks backdated or unresolved demands', async () => {
		await agree([
			{ dueDate: '2026-03-04', amount: 20000 },
			{ dueDate: '2026-03-29', amount: 60000 }
		]);
		await pay(80000, '2026-02-04', '2026-02');
		await addDepositMovement(db, contextA, {
			leaseId,
			date: start,
			kind: 'received',
			amount: 180000
		});
		clock('2026-03-20');
		expect(await settlementLedgerState(db, 'a', leaseId, '2026-03-10')).toEqual({
			arrears: 20000,
			instalmentReview: false,
			dateReview: false,
			backdatedAgreement: true
		});
		const input = { date: '2026-03-20', interest: 0, deductions: [], offsetArrears: true };
		expect(
			await createSettlement(db, contextA, leaseId, { ...input, date: '2026-03-10' })
		).toMatchObject({ ok: false });
		expect(
			await createSettlement(db, contextA, leaseId, { ...input, shownArrears: 20000 })
		).toMatchObject({ ok: true });
		await check('2026-03-22', 0, null);
		await check('2026-03-29', 60000, '2026-03-29');
	});
	it('blocks deposit settlement during instalmentReview even at zero overdue and distinguishes historical-only review', async () => {
		await agree([
			{ dueDate: '2026-03-25', amount: 20000 },
			{ dueDate: '2026-03-31', amount: 60000 }
		]);
		await pay(80000, '2026-02-04', '2026-02');
		await addDepositMovement(db, contextA, {
			leaseId,
			date: start,
			kind: 'received',
			amount: 180000
		});
		// A designated payment reversed on the same day leaves overdue at 0 while triggering instalmentReview.
		await pay(10000, '2026-03-10', '2026-01');
		await pay(-10000, '2026-03-10');
		clock('2026-03-20');
		expect(await settlementLedgerState(db, 'a', leaseId, '2026-03-20')).toEqual({
			arrears: 0,
			instalmentReview: true,
			dateReview: false,
			backdatedAgreement: false
		});
		expect(await settlementLedgerState(db, 'a', leaseId, '2026-03-10')).toEqual({
			arrears: 0,
			instalmentReview: true,
			dateReview: false,
			backdatedAgreement: true
		});
		for (const date of ['2026-03-20', '2026-03-10'] as const) {
			expect(
				await createSettlement(db, contextA, leaseId, {
					date,
					interest: 0,
					deductions: [],
					offsetArrears: false
				})
			).toMatchObject({ ok: false, message: expect.stringContaining('Prüfe') });
		}
		// Once resolved on 2026-03-15, today can settle while backdating to 2026-03-10 flags dateReview.
		await end('2026-03-15');
		expect(await settlementLedgerState(db, 'a', leaseId, '2026-03-20')).toEqual({
			arrears: 80000,
			instalmentReview: false,
			dateReview: false,
			backdatedAgreement: false
		});
		expect(await settlementLedgerState(db, 'a', leaseId, '2026-03-10')).toEqual({
			arrears: 0,
			instalmentReview: true,
			dateReview: true,
			backdatedAgreement: true
		});
		expect(
			await createSettlement(db, contextA, leaseId, {
				date: '2026-03-10',
				interest: 0,
				deductions: [],
				offsetArrears: false
			})
		).toMatchObject({ ok: false, message: expect.stringContaining('ungeklärt') });
	});
});

describe('agreement validation and atomicity', () => {
	it('checks dates, complete cents, sums and the restore history', async () => {
		for (const invalid of [
			null,
			[],
			[terms[0]],
			Array(7).fill(terms[0]),
			[terms[0], terms[0]],
			[terms[1], terms[0]],
			[terms[0], null],
			[{ dueDate: '2026-01-09', amount: 30000 }, terms[1]],
			[terms[0], { dueDate: '2026-02-30', amount: 50000 }],
			...[0, -1, 30000.5, 29999, 30001, Number.MAX_SAFE_INTEGER + 1].map((amount) => [
				{ ...terms[0], amount },
				terms[1]
			])
		]) {
			expect(termsError(invalid, start, 80000)).toBeTruthy();
		}
		expect(
			termsError(
				[
					{ dueDate: '2026-01-20', amount: Number.MAX_SAFE_INTEGER },
					{ dueDate: '2026-02-20', amount: 1 }
				],
				start,
				Number.MAX_SAFE_INTEGER
			)
		).toBeTruthy();
		const input = await offer();
		expect(await recordAgreement(db, contextA, leaseId, { ...input, confirmed: false })).toContain(
			'Bestätige'
		);
		expect(await recordAgreement(db, contextA, leaseId, { ...input, terms: [terms[0]] })).toContain(
			'Raten'
		);
		expect(await recordAgreement(db, contextA, leaseId, { ...input, chargeId: 'different' })).toBe(
			ledgerChanged
		);
		expect(await recordAgreement(db, contextB, leaseId, input)).toBe(ledgerChanged);
		await agree();
		const [row] = (await read()).agreements;
		expect(validAgreements([row])).toBe(true);
		expect(validAgreements([{ ...row, endDate: undefined }])).toBe(true);
		expect(
			validAgreements([
				{ ...row, endDate: start },
				{ ...row, id: 'second', chargeId: 'c2', rentMonth: '2026-02', endDate: null }
			])
		).toBe(true);
		expect(
			validAgreements([
				{ ...row, endDate: '2026-01-12' },
				{ ...row, id: 'second', startDate: '2026-01-15', endDate: null }
			])
		).toBe(false);
		expect(validAgreements([row], [{ id: row.chargeId, kind: 'rent', leaseId: 'other' }])).toBe(
			false
		);
		for (const patch of [
			{ amount: 80001 },
			{ endDate: '2026-01-01' },
			{ startDate: '2025-01-01' },
			{ designatedAtStart: 1 },
			{ rentMonth: '2026-13' },
			{ terms: [] }
		])
			expect(validAgreements([{ ...row, ...patch }])).toBe(false);
		expect(validAgreements([row, { ...row, rentMonth: '2026-02' }])).toBe(false);
		expect((await read()).at(start).candidate).toBeNull();
		expect(
			await recordAgreement(db, contextA, leaseId, { ...input, revision: (await read()).revision })
		).toBe(ledgerChanged);
		expect(
			await recordAgreement(db, contextA, leaseId, {
				confirmed: true,
				agreementId: 'missing',
				revision: (await read()).revision
			})
		).toBe(ledgerChanged);
		expect((await leaseLedger(db, 'b', leaseId, start)).agreements).toEqual([]);
	});
	it('guards concurrent saves, letters based on an old balance, double cancellation and concurrent writes', async () => {
		const input = await offer();
		const before = await read();
		const save = () => recordAgreement(db, contextA, leaseId, input);
		const result = await Promise.all([save(), save()]);
		expect(result).toContain(undefined);
		expect(result).toContain(ledgerChanged);
		const sentinel = () => db.update(accounts).set({ name: 'invalid' });
		expect(await before.commit([sentinel()])).toBe(false);
		expect(
			await createReminder(
				db,
				contextA,
				leaseId,
				{ date: start, level: 1, paymentDeadline: '2026-01-22' },
				{ key: '', reason: '', revision: input.revision }
			)
		).toMatchObject({ ok: false, message: ledgerChanged });
		const current = await read();
		const close = () =>
			recordAgreement(db, contextA, leaseId, {
				confirmed: true,
				revision: current.revision,
				agreementId: current.agreements[0].id
			});
		expect((await Promise.all([close(), close()])).filter((r) => r === undefined)).toHaveLength(1);
		expect(await current.commit([sentinel()])).toBe(false);
		expect((await db.select().from(accounts)).map((r) => r.name)).toEqual(['Konto A', 'Konto B']);
		await expect(
			(await read()).commit([db.insert(accounts).values({ id: 'a', name: 'duplicate' })])
		).rejects.toThrow();
		// A concurrent payment between reading the ledger and committing fails both letters and settlements.
		clock('2026-03-20');
		await addDepositMovement(db, contextA, {
			leaseId,
			date: start,
			kind: 'received',
			amount: 180000
		});
		const injectConcurrentPayment = () =>
			vi.spyOn(leaseLedgerModule, 'leaseLedger').mockImplementationOnce(async (...args) => {
				const snapshot = await leaseLedger(...args);
				await pay(100, '2026-03-20');
				return snapshot;
			});
		injectConcurrentPayment();
		expect(
			await createReminder(db, contextA, leaseId, {
				date: '2026-03-20',
				level: 1,
				paymentDeadline: '2026-04-03'
			})
		).toMatchObject({ ok: false, message: ledgerChanged });
		injectConcurrentPayment();
		expect(
			await createSettlement(db, contextA, leaseId, {
				date: '2026-03-20',
				interest: 0,
				deductions: [],
				offsetArrears: true
			})
		).toMatchObject({ ok: false, message: ledgerChanged });
	});
	it('checks a changed last payment across multiple D1-sized packets', async () => {
		await db.run(sql`with recursive nums(i) as (select 1 union all select i+1 from nums where i<1001)
   insert into payments(id, account_id, lease_id, date, amount)
   select 'p'||i, 'a', ${leaseId}, '2026-01-03', 1 from nums`);
		const ledger = await read();
		expect(await ledger.commit([])).toBe(true);
		await db.update(payments).set({ amount: 2 }).where(eq(payments.id, 'p1001'));
		expect(await ledger.commit([])).toBe(false);
	});
	it('detects changed input even when the totals do not change, also for future rent', async () => {
		const input = await offer();
		const paymentId = await pay(10000, start, '2026-02');
		expect(await recordAgreement(db, contextA, leaseId, input)).toBe(ledgerChanged);
		const guard = await read();
		await db.update(payments).set({ rentPeriod: '2026-01' }).where(eq(payments.id, paymentId!));
		expect(await guard.commit([])).toBe(false);
		await db.update(payments).set({ rentPeriod: '2026-02' }).where(eq(payments.id, paymentId!));
		expect(await guard.commit([])).toBe(true);
		await db.update(rentChanges).set({ baseRent: 65000 }).where(eq(rentChanges.leaseId, leaseId));
		expect(await guard.commit([])).toBe(false);
	});
	it('round-trips the snapshot with the same charge id via export and account backup, rejects malformed terms and reads older exports', async () => {
		await agree();
		let json = '';
		for await (const part of exportJson(db, 'a')) json += part;
		const data = JSON.parse(json) as ExportData;
		const table = data.tables.instalment_agreements;
		expect(table).toHaveLength(1);
		const target = await testDatabase();
		expect(await restoreExport(target, contextB, data)).toMatchObject({ ok: true });
		const restored = await leaseLedger(target, 'b', leaseId, start);
		expect(restored.agreements[0]).toMatchObject({
			accountId: 'b',
			chargeId: table[0].chargeId,
			terms
		});
		expect(restored.at('2026-01-20').items).toMatchObject([{ open: 30000 }]);
		const client = (database: Database) =>
			(database as unknown as { $client: Sqlite.Database }).$client;
		const backup = client(await testDatabase());
		const copy = accountRestoreSql(client(db), 'a');
		expect(copy.some((line) => line.startsWith('INSERT INTO "instalment_agreements"'))).toBe(true);
		backup.transaction(() => {
			for (const sql of copy) backup.exec(sql);
		})();
		expect(backup.prepare('select charge_id from instalment_agreements').pluck().get()).toBe(
			table[0].chargeId
		);
		backup.close();
		expect(await integrityProblems(target)).toEqual([]);
		table[0].terms = [];
		expect(await restoreExport(await testDatabase(), contextB, data)).toMatchObject({
			ok: false,
			reason: 'malformed'
		});
		delete data.tables.instalment_agreements;
		data.schema = '0107_meter_calibration';
		const old = await testDatabase();
		expect(await restoreExport(old, contextB, data)).toMatchObject({ ok: true });
		expect((await leaseLedger(old, 'b', leaseId, start)).at(start).items).toMatchObject([
			{ open: 80000 }
		]);
		await resetAccount(db, contextA);
		expect(await db.select().from(instalmentAgreements)).toEqual([]);
	});
});
