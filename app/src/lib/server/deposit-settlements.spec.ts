import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { MAX_DEDUCTIONS } from '../domain/deposit-settlement';
import type { Database } from './db';
import { bankAccounts, auditLog, payments, rentCharges } from './db/schema';
import {
	arrearsOn,
	createSettlement,
	deleteSettlement,
	getSettlement,
	settlementLetter,
	updateSettlementText
} from './deposit-settlements';
import { addDepositMovement, deleteDepositMovement, listDepositMovements } from './deposits';
import { createPayment, deletePayment, getEditableLine, lastPayment, listLedger } from './ledger';
import { contextA, contextB, seedLease, seedTenant, seedUnit, testDatabase } from './testing';

let db: Database;
let leaseId: string;

const input = {
	date: '2026-02-15',
	interest: 1200,
	deductions: [{ label: 'Reparatur der Badtür', amount: 30000 }],
	offsetArrears: true
};

beforeEach(async () => {
	db = await testDatabase();
	const { unitId } = await seedUnit(db, 'a');
	const tenantId = await seedTenant(db, 'a');
	// 800 € a month through 2025, deposit 1.800 €; eleven months paid, one owed.
	leaseId = await seedLease(db, 'a', unitId, {
		startDate: '2025-01-01',
		endDate: '2025-12-31',
		tenantIds: [tenantId]
	});
	await addDepositMovement(db, contextA, {
		leaseId,
		date: '2025-01-02',
		kind: 'received',
		amount: 180000
	});
	await createPayment(db, contextA, {
		leaseId,
		date: '2025-12-01',
		amount: 880000,
		source: 'manual',
		note: 'Mieten'
	});
	await db.insert(bankAccounts).values({
		id: 'r',
		accountId: 'a',
		iban: 'DE02120300000000202051',
		name: 'Bank',
		holder: 'Erika Muster'
	});
});

describe('createSettlement', () => {
	it('books interest, Einbehalte, the offset and the payout with its letter', async () => {
		expect(await listLedger(db, 'a', leaseId)).toMatchObject({ balance: 80000 });
		const created = await createSettlement(db, contextA, leaseId, input);
		expect(created).toMatchObject({ ok: true });

		expect(await getSettlement(db, 'a', leaseId)).toMatchObject({
			date: '2026-02-15',
			payout: 71200,
			remaining: 0
		});
		const movements = await listDepositMovements(db, 'a', leaseId);
		expect(movements.map((row) => [row.kind, row.amount, row.note])).toEqual([
			['received', 180000, null],
			['interest', 1200, 'Zinsen bis zur Kautionsabrechnung'],
			['withheld', -30000, 'Einbehalt: Reparatur der Badtür'],
			['withheld', -80000, 'Verrechnet mit dem Mietrückstand'],
			['returned', -71200, 'Auszahlung laut Kautionsabrechnung']
		]);
		expect(movements.reduce((sum, row) => sum + row.amount, 0)).toBe(0);
		// The arrears are paid from the deposit, which is no payment of the tenant's.
		expect(await listLedger(db, 'a', leaseId)).toMatchObject({ balance: 0 });
		expect(await lastPayment(db, 'a', leaseId)).toMatchObject({ amount: 880000 });

		const result = await settlementLetter(db, 'a', leaseId);
		expect(result?.letter.subject).toBe('Abrechnung der Mietsicherheit für EG links');
		expect(result?.filename).toMatch(/^Kautionsabrechnung .* 15\.02\.2026\.pdf$/);
		expect(result?.letter.blocks?.[2]).toMatchObject({
			table: { footer: ['Auszahlung an Sie', expect.stringContaining('712,00')] }
		});
		// Nothing left to pay, so no GiroCode.
		expect(result?.letter.blocks?.some((block) => 'giroCode' in block)).toBe(false);
		const audit = await db.select().from(auditLog).where(eq(auditLog.action, 'create'));
		expect(audit.map((entry) => entry.summary)).toContainEqual(
			expect.stringContaining('Kautionsabrechnung vom 15.02.2026 erstellt')
		);
	});

	it.each([2, MAX_DEDUCTIONS])('books all %i deductions and clears the deposit', async (count) => {
		const deductions = Array.from({ length: count }, (_, i) => ({
			label: `Schaden ${i + 1}`,
			amount: 10000
		}));
		const created = await createSettlement(db, contextA, leaseId, {
			date: input.date,
			interest: 0,
			offsetArrears: false,
			deductions
		});
		expect(created).toMatchObject({ ok: true });
		expect(await getSettlement(db, 'a', leaseId)).toMatchObject({ payout: 180000 - count * 10000 });

		const movements = await listDepositMovements(db, 'a', leaseId);
		const withheld = movements.filter((row) => row.kind === 'withheld');
		expect(withheld).toHaveLength(count);
		for (const { label, amount } of deductions) {
			expect(withheld).toContainEqual(
				expect.objectContaining({ note: `Einbehalt: ${label}`, amount: -amount })
			);
		}
		expect(movements.reduce((sum, row) => sum + row.amount, 0)).toBe(0);
	});

	it('does not store a payment recipient when the landlord declines the offset', async () => {
		expect(
			await createSettlement(db, contextA, leaseId, { ...input, offsetArrears: false })
		).toMatchObject({ ok: true });
		expect(await getSettlement(db, 'a', leaseId)).toMatchObject({
			remaining: 80000,
			paymentIban: null,
			paymentHolder: null
		});
	});

	it('adds a GiroCode for arrears the deposit does not cover', async () => {
		expect(
			await createSettlement(db, contextA, leaseId, {
				...input,
				deductions: [{ label: 'Neuer Bodenbelag', amount: 150000 }]
			})
		).toMatchObject({ ok: true });
		expect(await getSettlement(db, 'a', leaseId)).toMatchObject({ payout: 0, remaining: 48800 });
		const blocks = (await settlementLetter(db, 'a', leaseId))!.letter.blocks!;
		const code = blocks.flatMap((block) => ('giroCode' in block ? [block.giroCode] : []));
		expect(code).toHaveLength(1);
		expect(code[0].payload).toContain('\nDE02120300000000202051\nEUR488.00\n');
		expect(code[0].payload).toContain('Mietrückstand nach Kautionsabrechnung vom 15.02.2026');
	});

	it('offsets only what was due, not a Nachzahlung before its delivery', async () => {
		await db.insert(rentCharges).values({
			accountId: 'a',
			leaseId,
			period: '2025-12',
			dueDate: null,
			amount: 25000,
			kind: 'statement_balance'
		});
		expect(await arrearsOn(db, 'a', leaseId, '2026-02-15')).toBe(80000);
		expect(await createSettlement(db, contextA, leaseId, input)).toMatchObject({ ok: true });
		expect(await getSettlement(db, 'a', leaseId)).toMatchObject({ payout: 71200 });
	});

	it('refuses before the end, in the future, twice and above the deposit', async () => {
		let date = input.date;
		const refusal = (overrides: Partial<typeof input> & { shownArrears?: number }) =>
			createSettlement(db, contextA, leaseId, { ...input, date, ...overrides });
		expect(await refusal({ date: '2025-12-30' })).toMatchObject({
			ok: false,
			message: expect.stringContaining('ab dem Vertragsende am 31.12.2025')
		});
		expect(await refusal({ date: '2099-01-01' })).toMatchObject({
			message: 'Die Abrechnung kann nicht in der Zukunft liegen.'
		});
		await addDepositMovement(db, contextA, {
			leaseId,
			date: '2026-02-20',
			kind: 'interest',
			amount: 500
		});
		expect(await refusal({})).toMatchObject({
			message: 'Die Abrechnung kann nicht vor der letzten Kautionsbewegung am 20.02.2026 liegen.'
		});
		expect(await refusal({ date: '2026-02-20', shownArrears: 0 })).toEqual({
			ok: false,
			message: expect.stringContaining('Am 20.02.2026 beträgt der Mietrückstand 800,00'),
			arrears: 80000
		});
		date = '2026-02-20';
		expect(await refusal({ deductions: [{ label: 'Schaden', amount: 200000 }] })).toMatchObject({
			message: expect.stringContaining('übersteigen die Kaution')
		});
		expect(await refusal({})).toMatchObject({ ok: true });
		expect(await refusal({})).toMatchObject({ message: 'Die Kaution ist schon abgerechnet.' });
		expect(await createSettlement(db, contextB, leaseId, input)).toBeUndefined();

		const { unitId } = await seedUnit(db, 'a', { name: 'Wohnung 2' });
		const running = await seedLease(db, 'a', unitId);
		expect(await createSettlement(db, contextA, running, input)).toMatchObject({
			message: expect.stringContaining('wenn der Mietvertrag ein Ende hat')
		});
	});
});

describe('the bookings of a settlement', () => {
	it('stay as they are until the settlement is deleted with them', async () => {
		await createSettlement(db, contextA, leaseId, input);
		const movements = await listDepositMovements(db, 'a', leaseId);
		const booked = movements.find((row) => row.kind === 'returned')!;
		expect(await deleteDepositMovement(db, contextA, leaseId, booked.id)).toBe('from-settlement');
		const [offset] = await db.select().from(payments).where(eq(payments.source, 'deposit'));
		expect(await getEditableLine(db, 'a', leaseId, offset.id)).toBeUndefined();
		expect(await deletePayment(db, contextA, offset.id)).toBe('from-settlement');

		expect(await deleteSettlement(db, contextB, leaseId)).toBe(false);
		expect(await deleteSettlement(db, contextA, leaseId)).toBe(true);
		expect(await getSettlement(db, 'a', leaseId)).toBeUndefined();
		expect(await listDepositMovements(db, 'a', leaseId)).toHaveLength(1);
		expect(await listLedger(db, 'a', leaseId)).toMatchObject({ balance: 80000 });
		expect(await deleteSettlement(db, contextA, leaseId)).toBe(false);
	});
});

describe('updateSettlementText', () => {
	it('keeps the paragraphs before the table', async () => {
		expect(await updateSettlementText(db, contextA, leaseId, ['x'])).toBeUndefined();
		await createSettlement(db, contextA, leaseId, input);
		const text = (await getSettlement(db, 'a', leaseId))!.letterText.split('\n\n');
		expect(await updateSettlementText(db, contextA, leaseId, [text[0], ''])).toMatchObject({
			ok: false
		});
		expect(
			await updateSettlementText(db, contextA, leaseId, [...text, 'Mit Dank für die Mietzeit.'])
		).toMatchObject({ ok: true });
		expect((await getSettlement(db, 'a', leaseId))!.letterText).toContain('Dank für die Mietzeit');
		// Unchanged text writes nothing.
		const before = (await db.select().from(auditLog)).length;
		await updateSettlementText(db, contextA, leaseId, [...text, 'Mit Dank für die Mietzeit.']);
		expect(await db.select().from(auditLog)).toHaveLength(before);
	});
});
