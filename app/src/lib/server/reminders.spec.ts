import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { formatCents } from '../money';
import type { Database } from './db';
import { accounts, auditLog, bankAccounts, bankTransactions, paymentReminders } from './db/schema';
import type { LetterBlock } from '../domain/letters';
import { assignTransaction, ignoreTransaction, undoAssignment } from './bank/transactions';
import { createPayment, listBalances, postCharge } from './ledger';
import {
	createReminder,
	deleteReminder,
	listRemindersByLease,
	reminderLetter,
	reminderState,
	updateReminderText
} from './reminders';
import { contextA, contextB, seedLease, seedUnit, testDatabase } from './testing';

let db: Database;
let leaseId: string;

// 800 € a month from 2025-01-01, due 06.01., 05.02., 05.03.; paid January and 300 € of February.
beforeEach(async () => {
	db = await testDatabase();
	const { unitId } = await seedUnit(db, 'a');
	leaseId = await seedLease(db, 'a', unitId);
	for (const [date, amount] of [
		['2025-01-06', 80000],
		['2025-02-10', 30000]
	] as const) {
		await createPayment(db, contextA, { leaseId, date, amount, source: 'manual' });
	}
});

const input = { level: 1 as const, date: '2025-03-10', paymentDeadline: '2025-03-24' };

describe('reminderState', () => {
	it('lists what is open on the day and suggests a Zahlungserinnerung first', async () => {
		const state = await reminderState(db, 'a', leaseId, '2025-03-10');
		expect(state.items.map((item) => [item.label, item.open])).toEqual([
			['Miete Februar 2025', 50000],
			['Miete März 2025', 80000]
		]);
		expect(state.overdue).toBe(130000);
		expect(state.suggestedLevel).toBe(1);
		// 7,27 % (Basiszinssatz 2,27 % plus 5 points): 500 € for 33 days and 800 € for 5 days.
		expect(state.interest.amount).toBe(408);
		expect(state.baseRates.latest).toEqual({ validFrom: '2026-07-01', rate: 152 });
	});

	it('suggests the next level after a letter about the same Rückstand', async () => {
		await createReminder(db, contextA, leaseId, input);
		const state = await reminderState(db, 'a', leaseId, '2025-03-20');
		expect(state.current).toHaveLength(1);
		expect(state.suggestedLevel).toBe(2);
	});

	it('forgets letters about arrears paid since', async () => {
		await createReminder(db, contextA, leaseId, input);
		await createPayment(db, contextA, {
			leaseId,
			date: '2025-03-20',
			amount: 130000,
			source: 'manual'
		});
		const state = await reminderState(db, 'a', leaseId, '2025-04-10');
		expect(state.items.map((item) => item.label)).toEqual(['Miete April 2025']);
		expect(state.reminders).toHaveLength(1);
		expect(state.current).toEqual([]);
		expect(state.suggestedLevel).toBe(1);
	});
});

describe('createReminder', () => {
	it('stores the items and the text as of the letter date, with an audit entry', async () => {
		const result = await createReminder(db, contextA, leaseId, input);
		expect(result?.ok).toBe(true);
		const [row] = await db.select().from(paymentReminders);
		expect(row).toMatchObject({ leaseId, level: 1, amount: 130000, date: '2025-03-10' });
		expect(row.items).toHaveLength(2);
		expect(row.letterText).toContain('bis zum 24.03.2025');
		const audit = await db.select().from(auditLog).where(eq(auditLog.entityId, leaseId));
		expect(audit.map((entry) => entry.summary)).toContain(
			`Zahlungserinnerung vom 10.03.2025 über ${formatCents(130000)} erstellt`
		);
	});

	it('names the previous letter in a Mahnung', async () => {
		await createReminder(db, contextA, leaseId, input);
		await createReminder(db, contextA, leaseId, {
			level: 2,
			date: '2025-03-28',
			paymentDeadline: '2025-04-04'
		});
		const [mahnung] = await db.select().from(paymentReminders).where(eq(paymentReminders.level, 2));
		expect(mahnung.letterText).toContain('obwohl wir Sie am 10.03.2025 daran erinnert haben');
		expect(mahnung.letterText).toMatch(
			/Bis zum 28\.03\.2025 sind darauf Verzugszinsen von [\d,.]+\s€ aufgelaufen/
		);
	});

	it('refuses a letter when nothing is overdue and a deadline before the letter', async () => {
		expect(
			await createReminder(db, contextA, leaseId, {
				...input,
				date: '2025-01-10',
				paymentDeadline: '2025-01-24'
			})
		).toEqual({ ok: false, message: 'Am 10.01.2025 ist auf diesem Mietkonto nichts überfällig.' });
		expect(
			await createReminder(db, contextA, leaseId, { ...input, paymentDeadline: '2025-03-10' })
		).toMatchObject({ ok: false });
		expect(await db.select().from(paymentReminders)).toEqual([]);
	});

	it('refuses a letter dated in the future', async () => {
		expect(
			await createReminder(db, contextA, leaseId, {
				...input,
				date: '2099-01-10',
				paymentDeadline: '2099-01-24'
			})
		).toEqual({ ok: false, message: 'Das Schreiben kann nicht in die Zukunft datiert werden.' });
	});

	it('counts a refund as owed again, like the Rückstand of the ledger', async () => {
		await createPayment(db, contextA, {
			leaseId,
			date: '2025-03-07',
			amount: -10000,
			source: 'manual'
		});
		const state = await reminderState(db, 'a', leaseId, '2025-03-10');
		expect(state.overdue).toBe(140000);
		expect(state.items.map((item) => item.label)).toContain('Rückzahlung');
	});

	it('does not write to a lease of another account', async () => {
		expect(await createReminder(db, contextB, leaseId, input)).toBeUndefined();
	});
});

describe('the letters of a lease', () => {
	it('render as a letter with the open items table, only for the own account', async () => {
		const result = await createReminder(db, contextA, leaseId, input);
		if (!result?.ok) throw new Error('setup failed');
		const pdf = await reminderLetter(db, 'a', leaseId, result.id);
		expect(pdf?.filename).toBe('Zahlungserinnerung EG links 10.03.2025.pdf');
		expect(pdf?.letter.subject).toBe('Zahlungserinnerung zum Mietkonto EG links');
		const table = pdf?.letter.blocks?.find((block) => 'table' in block);
		expect(table && 'table' in table ? table.table.footer : undefined).toEqual([
			'',
			'Summe',
			formatCents(130000)
		]);
		expect(await reminderLetter(db, 'b', leaseId, result.id)).toBeUndefined();
		// Without the landlord's IBAN there is nothing to scan.
		expect(pdf?.letter.blocks?.some((block) => 'giroCode' in block)).toBe(false);
	});

	it('adds a GiroCode for the open amount when the landlord has an IBAN', async () => {
		await db.update(accounts).set({ iban: 'DE02120300000000202051' }).where(eq(accounts.id, 'a'));
		const result = await createReminder(db, contextA, leaseId, input);
		if (!result?.ok) throw new Error('setup failed');
		const blocks = (await reminderLetter(db, 'a', leaseId, result.id))!.letter.blocks!;
		const last = blocks.at(-1);
		expect(last && 'giroCode' in last ? last.giroCode.payload : undefined).toContain(
			'\nDE02120300000000202051\nEUR1300.00\n\n\nMietrückstand Zahlungserinnerung vom 10.03.2025, EG links'
		);

		// A new IBAN in the profile does not change the account of a letter already written.
		await db.update(accounts).set({ iban: 'DE63100500006600099110' }).where(eq(accounts.id, 'a'));
		const later = (await reminderLetter(db, 'a', leaseId, result.id))!.letter.blocks!;
		expect(later.some((block) => 'giroCode' in block)).toBe(false);
	});

	it('take an edited text, keeping the table after the second paragraph', async () => {
		const result = await createReminder(db, contextA, leaseId, input);
		if (!result?.ok) throw new Error('setup failed');
		const before = (await reminderLetter(db, 'a', leaseId, result.id))!.letter.blocks!;
		const paragraphs = before.flatMap((block) => ('paragraph' in block ? [block.paragraph] : []));
		const edited = [...paragraphs.slice(0, -1), 'Wie besprochen gern in zwei Raten.', ''];

		expect(await updateReminderText(db, contextA, leaseId, result.id, edited)).toMatchObject({
			ok: true
		});
		const after = (await reminderLetter(db, 'a', leaseId, result.id))!.letter.blocks!;
		const kind = (block: LetterBlock) =>
			'table' in block
				? 'table'
				: 'giroCode' in block
					? 'giroCode'
					: 'qrCode' in block
						? 'qrCode'
						: block.paragraph;
		expect(after.filter((block) => !('giroCode' in block)).map(kind)).toEqual([
			paragraphs[0],
			paragraphs[1],
			'table',
			...paragraphs.slice(2, -1),
			'Wie besprochen gern in zwei Raten.'
		]);
		const [entry] = await db.select().from(auditLog).where(eq(auditLog.action, 'update'));
		expect(entry.summary).toBe(
			`Text: Zahlungserinnerung vom 10.03.2025 über ${formatCents(130000)} geändert`
		);

		// The salutation and the paragraph before the table cannot go; another account cannot write.
		expect(
			await updateReminderText(db, contextA, leaseId, result.id, ['', ...paragraphs.slice(1)])
		).toMatchObject({ ok: false });
		expect(await updateReminderText(db, contextB, leaseId, result.id, paragraphs)).toBeUndefined();
	});

	it('are listed by lease and deleted with an audit entry', async () => {
		const result = await createReminder(db, contextA, leaseId, input);
		if (!result?.ok) throw new Error('setup failed');
		expect((await listRemindersByLease(db, 'a')).get(leaseId)).toHaveLength(1);
		expect((await listRemindersByLease(db, 'b')).size).toBe(0);
		// A Mahnung after the Zahlungserinnerung joins it under the same lease.
		const dunning = await createReminder(db, contextA, leaseId, {
			level: 2,
			date: '2025-03-10',
			paymentDeadline: '2025-03-31'
		});
		if (!dunning?.ok) throw new Error('setup failed');
		expect(
			(await listRemindersByLease(db, 'a'))
				.get(leaseId)
				?.map((row) => row.id)
				.sort()
		).toEqual([dunning.id, result.id].sort());
		await deleteReminder(db, contextA, leaseId, dunning.id);
		expect(await deleteReminder(db, contextB, leaseId, result.id)).toBe(false);
		expect(await deleteReminder(db, contextA, leaseId, result.id)).toBe(true);
		expect(await db.select().from(paymentReminders)).toEqual([]);
	});
});

describe('payment checks before a letter', () => {
	it('keeps unpaid rent and interest intact when a statement credit is paid early', async () => {
		const credit = {
			leaseId,
			kind: 'statement_balance' as const,
			period: '2024-12',
			amount: -654,
			dueDate: '2025-03-31'
		};
		const id = await postCharge(db, contextA, credit);
		const before = await reminderState(db, 'a', leaseId, input.date);
		await createPayment(db, contextA, {
			leaseId,
			amount: -654,
			date: '2025-03-09',
			source: 'manual'
		});
		for (const date of ['2025-03-10', '2025-03-31']) {
			const state = await reminderState(db, 'a', leaseId, date);
			expect(state.items).toEqual(before.items);
			expect((await listBalances(db, 'a', { asOf: date }))[0]).toMatchObject({
				overdue: 130000,
				openSinceDate: '2025-02-05'
			});
		}
		expect((await reminderState(db, 'a', leaseId, input.date)).interest).toEqual(before.interest);

		// A second payout has no credit left. Reversing the statement removes the first match too.
		await createPayment(db, contextA, {
			leaseId,
			amount: -654,
			date: input.date,
			source: 'manual'
		});
		expect((await reminderState(db, 'a', leaseId, input.date)).overdue).toBe(130654);
		await postCharge(db, contextA, { ...credit, amount: 654, reversesChargeId: id! });
		expect((await reminderState(db, 'a', leaseId, input.date)).overdue).toBe(131308);
	});

	it('does not use an unrelated or not yet approved credit or a future payment', async () => {
		const credit = { leaseId, period: '2025-03', dueDate: '2025-03-31', amount: -654 };
		await postCharge(db, contextA, { ...credit, kind: 'adjustment' });
		await postCharge(db, contextA, { ...credit, kind: 'statement_balance', amount: -655 });
		await postCharge(db, contextA, { ...credit, kind: 'statement_balance', dueDate: '2025-04-15' });
		await createPayment(db, contextA, {
			leaseId,
			date: '2025-03-01',
			amount: -654,
			source: 'manual'
		});
		await createPayment(db, contextA, {
			leaseId,
			date: '2025-03-11',
			amount: 130654,
			source: 'manual'
		});
		const state = await reminderState(db, 'a', leaseId, input.date);
		expect(state.overdue).toBe(130654);
		expect(state.items).toContainEqual(
			expect.objectContaining({ label: 'Rückzahlung', open: 654 })
		);
		expect(await createReminder(db, contextA, leaseId, input)).toMatchObject({
			ok: false,
			message: expect.stringContaining('verringert')
		});
	});

	it('rechecks open transfers at submit, including after the letter date, and uses the remainder after assignment', async () => {
		const day = '2025-03-12';
		const current = { ...input, date: day };
		const [bank] = await db
			.insert(bankAccounts)
			.values({ accountId: 'a', name: 'Miete', holder: 'Anna', iban: 'DE02120300000000202051' })
			.returning();
		const [other] = await db
			.insert(bankAccounts)
			.values({ accountId: 'b', name: 'Miete', holder: 'Anna', iban: bank.iban })
			.returning();
		const row = {
			accountId: 'a',
			bankAccountId: bank.id,
			bookingDate: day,
			amount: 50000,
			purpose: 'Miete EG links'
		};
		await db.insert(bankTransactions).values([
			{ ...row, fingerprint: 'other', bankAccountId: other.id, accountId: 'b' },
			{ ...row, fingerprint: 'tomorrow', bookingDate: '2025-03-13' },
			{ ...row, fingerprint: 'old', bookingDate: '2025-01-01' },
			{ ...row, fingerprint: 'debit', amount: -50000 },
			{ ...row, fingerprint: 'ignored', status: 'ignored' },
			{ ...row, fingerprint: 'unrelated', purpose: 'Zinsen' }
		]);
		expect((await reminderState(db, 'a', leaseId, day)).pendingPayments).toEqual([]);
		const [incoming] = await db
			.insert(bankTransactions)
			.values({ ...row, fingerprint: 'part' })
			.returning();
		for (const level of [1, 2, 3] as const) {
			expect(await createReminder(db, contextA, leaseId, { ...input, level }, day)).toMatchObject({
				ok: false,
				message: expect.stringContaining('Bank')
			});
		}
		expect(await db.select().from(paymentReminders)).toHaveLength(0);
		expect(await reminderState(db, 'a', leaseId, day)).toMatchObject({
			overdue: 130000,
			pendingPayments: [{ transactionId: incoming.id, amount: 50000, source: 'unit' }]
		});
		expect(
			await assignTransaction(db, contextA, incoming.id, {
				target: 'rent',
				parts: [{ leaseId, amount: 50000 }]
			})
		).toBe('assigned');
		expect(await createReminder(db, contextA, leaseId, input, day)).toMatchObject({
			ok: false,
			message: expect.stringContaining('verringert')
		});
		expect(await createReminder(db, contextA, leaseId, current, day)).toMatchObject({ ok: true });
		expect(await db.select().from(paymentReminders)).toMatchObject([{ amount: 80000 }]);
		await undoAssignment(db, contextA, incoming.id);
		expect(await createReminder(db, contextA, leaseId, current, day)).toMatchObject({ ok: false });
		await ignoreTransaction(db, contextA, incoming.id);
		expect(await reminderState(db, 'a', leaseId, day)).toMatchObject({
			overdue: 130000,
			pendingPayments: []
		});
	});
});
