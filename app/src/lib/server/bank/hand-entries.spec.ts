import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { parseBankFile } from '../../domain/bank-matching';
import type { Database } from '../db';
import { bankTransactions, expenses } from '../db/schema';
import { createExpense } from '../expenses';
import { costItemPayments, recordPayment } from '../operating-costs';
import {
	contextA,
	contextB,
	integrityProblems,
	seedCostItem,
	seedUnit,
	testDatabase
} from '../testing';
import { createBankAccount } from './accounts';
import { createContraAccount } from './contra-accounts';
import { handEntriesFor } from './hand-entries';
import { commitImport, previewImport } from './imports';
import { createRule } from './rules';
import { listTransactions, matchHandEntry, undoAssignment } from './transactions';

// The Grundsteuer for the fourth quarter, 210 €, paid on 15 October 2026 and entered by hand on
// the 14th before the account statement was imported.
const statement = (lines: string[]) =>
	[
		'Auftragskonto;Buchungstag;Valutadatum;Buchungstext;Verwendungszweck;Glaeubiger ID;Mandatsreferenz;Kundenreferenz (End-to-End);Sammlerreferenz;Lastschrift Ursprungsbetrag;Auslagenersatz Ruecklastschrift;Beguenstigter/Zahlungspflichtiger;Kontonummer/IBAN;BIC (SWIFT-Code);Betrag;Waehrung;Info',
		...lines
	].join('\n');
const tax = `DE02120300000000202051;15.10.26;15.10.26;X;Grundsteuer Q4;;;;;;;Stadtkasse;DE89370400440532013000;INGDDEFFXXX;-210,00;EUR;Umsatz gebucht`;

let db: Database;
let propertyId: string;
let bankAccountId: string;

beforeEach(async () => {
	db = await testDatabase();
	({ propertyId } = await seedUnit(db, 'a'));
	const bank = await createBankAccount(db, contextA, {
		name: 'Mietkonto',
		iban: 'DE02120300000000202051',
		bic: null,
		holder: 'Oliver'
	});
	if (!bank.ok) throw new Error('setup failed');
	bankAccountId = bank.id;
});

function results(...lines: string[]) {
	const parsed = parseBankFile(statement(lines));
	if (!parsed) throw new Error('no table');
	return parsed.results;
}

async function handEntry(date = '2026-10-14', amount = 210_00) {
	const created = await createExpense(db, contextA, {
		date,
		amount,
		category: 'operating_costs',
		description: 'Grundsteuer Q4',
		scope: { kind: 'property', id: propertyId },
		serviceProviderId: null
	});
	if (!created.ok) throw new Error(created.reason);
	return created.id;
}

async function openTransaction() {
	const [transaction] = (await listTransactions(db, 'a', { status: 'unmatched' })).rows;
	return transaction;
}

describe('hand entries', () => {
	it('offers an expense of the same amount within 45 days, nearest first, of this account only', async () => {
		const near = await handEntry('2026-10-14');
		await handEntry('2026-11-20');
		await handEntry('2026-12-15');
		await handEntry('2026-10-15', 210_01);
		await db.insert(expenses).values({
			accountId: 'b',
			date: '2026-10-15',
			amount: 210_00,
			category: 'operating_costs',
			description: 'fremd'
		});
		await commitImport(db, contextA, bankAccountId, 'umsatz.csv', results(tax));
		const transaction = await openTransaction();
		const entries = (await handEntriesFor(db, 'a', [transaction])).get(transaction.id);
		expect(entries?.map((entry) => [entry.id === near, entry.date])).toEqual([
			[true, '2026-10-14'],
			[false, '2026-11-20']
		]);
		expect(entries?.[0]).toMatchObject({ description: 'Grundsteuer Q4', scopeLabel: 'Haus' });
	});

	it('finds the entry of a transaction beyond the first 90 amounts of a long statement', async () => {
		const entry = await handEntry('2026-10-14', 300_00);
		const transactions = Array.from({ length: 120 }, (_, index) => ({
			id: `tx-${index}`,
			bookingDate: '2026-10-15',
			amount: -(200_01 + index * 100)
		}));
		// The 100th amount is 300,00 €.
		transactions[99].amount = -300_00;
		const entries = await handEntriesFor(db, 'a', transactions);
		expect(entries.get('tx-99')?.map((row) => row.id)).toEqual([entry]);
	});

	it('matches the transaction with the entry, keeps its Beleg, and undoing keeps the entry', async () => {
		const costItemId = await seedCostItem(db, 'a', propertyId, { amount: 840_00 });
		const recorded = await recordPayment(db, contextA, costItemId, {
			date: '2026-10-14',
			amount: 210_00
		});
		if (!recorded.ok) throw new Error('setup failed');
		await commitImport(db, contextA, bankAccountId, 'umsatz.csv', results(tax));
		const transaction = await openTransaction();

		expect(await matchHandEntry(db, contextB, transaction.id, recorded.id)).toBe('missing');
		const wrong = await handEntry('2026-10-15', 99_00);
		expect(await matchHandEntry(db, contextA, transaction.id, wrong)).toBe('unknown-expense');
		expect(await matchHandEntry(db, contextA, transaction.id, recorded.id)).toBe('matched');
		expect(await matchHandEntry(db, contextA, transaction.id, recorded.id)).toBe('not-open');

		const [matched] = await db.select().from(expenses).where(eq(expenses.id, recorded.id));
		expect(matched).toMatchObject({
			bankTransactionId: transaction.id,
			enteredByHand: true,
			date: '2026-10-15',
			costItemId
		});
		const [row] = await db
			.select({ status: bankTransactions.status })
			.from(bankTransactions)
			.where(eq(bankTransactions.id, transaction.id));
		expect(row.status).toBe('matched');
		expect((await costItemPayments(db, 'a', { id: costItemId, amount: 840_00 })).payments).toEqual([
			expect.objectContaining({ id: recorded.id, fromBank: true })
		]);
		expect(await integrityProblems(db)).toEqual([]);

		expect(await undoAssignment(db, contextA, transaction.id)).toBe('undone');
		const [kept] = await db.select().from(expenses).where(eq(expenses.id, recorded.id));
		expect(kept).toMatchObject({ bankTransactionId: null, enteredByHand: false, costItemId });
		expect(await integrityProblems(db)).toEqual([]);
	});

	const treatment = { taxRentalShare: 60, maintenanceYears: 3, maintenanceEndYear: 2026 };
	it.each([
		['2025-12-31', treatment],
		['2026-01-02', { taxRentalShare: null, maintenanceYears: null, maintenanceEndYear: null }]
	] as const)(
		'keeps the tax choice only within the payment year when matched on %s',
		async (bookingDate, expected) => {
			const [repair] = await db
				.insert(expenses)
				.values({
					accountId: 'a',
					propertyId,
					date: '2025-12-30',
					amount: 9_000_00,
					category: 'maintenance',
					description: 'Dach',
					...treatment
				})
				.returning();
			const [transaction] = await db
				.insert(bankTransactions)
				.values({
					accountId: 'a',
					bankAccountId,
					bookingDate,
					amount: -repair.amount,
					fingerprint: 'roof'
				})
				.returning();

			expect(await matchHandEntry(db, contextA, transaction.id, repair.id)).toBe('matched');
			const [matched] = await db.select().from(expenses).where(eq(expenses.id, repair.id));
			expect(matched).toMatchObject({ date: bookingDate, ...expected });
		}
	);

	it('leaves a rule hit open on import when it may already be entered by hand', async () => {
		const account = await createContraAccount(db, contextA, {
			number: '4401',
			name: 'Grundsteuer',
			kind: 'expense',
			expenseCategory: 'operating_costs',
			propertyId
		});
		if (!account.ok) throw new Error('setup failed');
		await createRule(db, contextA, {
			name: 'Grundsteuer',
			leaseId: null,
			contraAccountId: account.id,
			field: 'counterpartName',
			pattern: 'Stadtkasse',
			direction: 'outgoing',
			confirmed: true
		});
		const ruled = await previewImport(db, 'a', bankAccountId, results(tax));
		expect(ruled?.rows[0]).toMatchObject({ status: 'rule' });

		await handEntry();
		const preview = await previewImport(db, 'a', bankAccountId, results(tax));
		expect(preview?.rows[0]).toMatchObject({
			status: 'new',
			reason: 'Schon von Hand erfasst: Grundsteuer Q4 vom 14.10.2026'
		});
		const result = await commitImport(db, contextA, bankAccountId, 'umsatz.csv', results(tax));
		expect(result).toMatchObject({ assigned: 0, new: 1 });
		expect(await db.select().from(expenses)).toHaveLength(1);
		expect(await openTransaction()).toBeDefined();
	});

	it('offers and matches a manually recorded refund for an incoming bank transaction', async () => {
		const refundId = await handEntry('2026-04-22', -100_00);
		const incomingRefund = `DE02120300000000202051;23.04.26;23.04.26;X;Guthaben Hausgeldabrechnung 2025;;;;;;;WEG Verwaltung;DE89370400440532013000;INGDDEFFXXX;100,00;EUR;Umsatz gebucht`;
		await commitImport(db, contextA, bankAccountId, 'erstattung.csv', results(incomingRefund));
		const transaction = await openTransaction();
		const entries = (await handEntriesFor(db, 'a', [transaction])).get(transaction.id);
		expect(entries?.map((entry) => [entry.id, entry.amount])).toEqual([[refundId, -100_00]]);

		expect(await matchHandEntry(db, contextA, transaction.id, refundId)).toBe('matched');
		const [matched] = await db.select().from(expenses).where(eq(expenses.id, refundId));
		expect(matched).toMatchObject({
			bankTransactionId: transaction.id,
			enteredByHand: true,
			amount: -100_00,
			date: '2026-04-23'
		});
		expect(await integrityProblems(db)).toEqual([]);
	});
});
