import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { parseBankFile } from '../../domain/bank-matching';
import type { Database } from '../db';
import { expenses } from '../db/schema';
import { createExpense } from '../expenses';
import { costItemPayments, linkPayments, unbilledPayments } from '../operating-costs';
import { contextA, integrityProblems, seedCostItem, seedUnit, testDatabase } from '../testing';
import { createBankAccount } from './accounts';
import { costItemSuggestions } from './cost-item-suggestions';
import { commitImport } from './imports';
import { assignExpense, listTransactions } from './transactions';

// The gas bill of 2025 (3.400 €, GASAG) is paid by Abschläge of 250 €; the Nachzahlung of 400 €
// leaves the account on 10 March 2026.
const statement = (lines: string[]) =>
	[
		'Auftragskonto;Buchungstag;Valutadatum;Buchungstext;Verwendungszweck;Glaeubiger ID;Mandatsreferenz;Kundenreferenz (End-to-End);Sammlerreferenz;Lastschrift Ursprungsbetrag;Auslagenersatz Ruecklastschrift;Beguenstigter/Zahlungspflichtiger;Kontonummer/IBAN;BIC (SWIFT-Code);Betrag;Waehrung;Info',
		...lines
	].join('\n');
const line = (day: string, purpose: string, name: string, amount: string) =>
	`DE02120300000000202051;${day};${day};X;${purpose};;;;;;;${name};DE54100500006603058742;INGDDEFFXXX;${amount};EUR;Umsatz gebucht`;

let db: Database;
let propertyId: string;
let otherPropertyId: string;
let gasId: string;

const year2025 = { from: '2025-01-01', to: '2025-12-31' };

beforeEach(async () => {
	db = await testDatabase();
	({ propertyId } = await seedUnit(db, 'a'));
	({ propertyId: otherPropertyId } = await seedUnit(db, 'a', { propertyName: 'Zweites' }));
	gasId = await seedCostItem(db, 'a', propertyId, {
		description: 'Erdgas 2025',
		supplier: 'GASAG AG',
		amount: 3_400_00
	});
	await seedCostItem(db, 'a', propertyId, { description: 'Wasser 2025', amount: 900_00 });
	const bank = await createBankAccount(db, contextA, {
		name: 'Mietkonto',
		iban: 'DE02120300000000202051',
		bic: null,
		holder: 'Oliver'
	});
	if (!bank.ok) throw new Error('setup failed');
	const parsed = parseBankFile(
		statement([
			line('10.03.26', 'Nachzahlung Erdgas 2025', 'GASAG AG', '-400,00'),
			line('15.03.26', 'Abschlag', 'GASAG AG', '-260,00'),
			line('20.03.26', 'Rechnung', 'Stadtwerke', '-900,00'),
			line('21.03.26', 'Gutschrift', 'GASAG AG', '50,00')
		])
	)!;
	await commitImport(db, contextA, bank.id, 'umsatz.csv', parsed.results);
});

async function expense(date: string, amount: number, description = 'Abschlag Erdgas') {
	const created = await createExpense(db, contextA, {
		date,
		amount,
		category: 'operating_costs',
		description,
		scope: { kind: 'property', id: propertyId },
		serviceProviderId: null
	});
	if (!created.ok) throw new Error(created.reason);
	return created.id;
}

async function open() {
	const rows = (await listTransactions(db, 'a', { status: 'unmatched' })).rows;
	const by = (purpose: string) => rows.find((row) => row.purpose === purpose)!;
	return {
		rows,
		nachzahlung: by('Nachzahlung Erdgas 2025'),
		abschlag: by('Abschlag'),
		water: by('Rechnung')
	};
}

describe('Belege for a bank transaction', () => {
	it('suggests the Beleg whose open amount it is, or whose supplier it pays', async () => {
		const ids: string[] = [];
		for (let month = 1; month <= 12; month++) {
			ids.push(await expense(`2025-${String(month).padStart(2, '0')}-05`, 250_00));
		}
		await linkPayments(db, contextA, gasId, ids);
		const { rows, nachzahlung, abschlag, water } = await open();
		const suggestions = await costItemSuggestions(db, 'a', rows);
		expect(suggestions.get(nachzahlung.id)).toMatchObject([
			{ id: gasId, open: 400_00, exact: true, propertyId }
		]);
		expect(suggestions.get(abschlag.id)).toMatchObject([{ id: gasId, exact: false }]);
		expect(suggestions.get(water.id)).toMatchObject([{ description: 'Wasser 2025', exact: true }]);
		// Money coming in pays no Beleg.
		expect(suggestions.size).toBe(3);
		expect((await costItemSuggestions(db, 'b', rows)).size).toBe(0);
	});

	it('books the transaction as a payment of the Beleg, on its property', async () => {
		const { nachzahlung, water } = await open();
		expect(
			await assignExpense(db, contextA, nachzahlung.id, {
				category: 'operating_costs',
				scope: { kind: 'portfolio' },
				description: 'Nachzahlung Erdgas 2025',
				costItemId: gasId
			})
		).toBe('assigned');
		const [row] = await db
			.select()
			.from(expenses)
			.where(eq(expenses.bankTransactionId, nachzahlung.id));
		expect(row).toMatchObject({ costItemId: gasId, propertyId, amount: 400_00 });
		expect(await costItemPayments(db, 'a', { id: gasId, amount: 3_400_00 })).toMatchObject({
			paid: 400_00
		});
		expect(
			await assignExpense(db, contextA, water.id, {
				category: 'operating_costs',
				scope: { kind: 'property', id: otherPropertyId },
				description: 'Wasser',
				costItemId: gasId
			})
		).toBe('unknown-cost-item');
		expect(
			await assignExpense(db, contextA, water.id, {
				category: 'operating_costs',
				scope: { kind: 'portfolio' },
				description: 'Wasser',
				costItemId: 'fremd'
			})
		).toBe('unknown-cost-item');
		expect(await integrityProblems(db)).toEqual([]);
	});
});

describe('Betriebskosten without a Beleg', () => {
	it('names recurring payments of the year that pay no Beleg, by property', async () => {
		const ids: string[] = [];
		for (let month = 1; month <= 12; month++) {
			ids.push(await expense(`2025-${String(month).padStart(2, '0')}-05`, 250_00));
		}
		await expense('2025-03-01', 30_00, 'Hausordnung 03/2025 Schmidt');
		await expense('2025-04-01', 30_00, 'Hausordnung 04/2025 Schmidt');
		await expense('2025-05-01', 99_00, 'Einmalig');
		await expense('2024-05-01', 250_00);
		expect(await unbilledPayments(db, 'a', year2025)).toEqual([
			{ propertyId, propertyName: 'Haus', label: 'Abschlag Erdgas', count: 12, total: 3_000_00 },
			{
				propertyId,
				propertyName: 'Haus',
				label: 'Hausordnung 03/2025 Schmidt',
				count: 2,
				total: 60_00
			}
		]);
		await linkPayments(db, contextA, gasId, ids);
		expect(
			(await unbilledPayments(db, 'a', { ...year2025, propertyId })).map((group) => group.count)
		).toEqual([2]);
		expect(await unbilledPayments(db, 'a', { ...year2025, propertyId: otherPropertyId })).toEqual(
			[]
		);
		expect(await unbilledPayments(db, 'b', year2025)).toEqual([]);
	});

	it('takes the period of the statement and counts a split bank transaction once', async () => {
		const { nachzahlung, abschlag } = await open();
		// One transaction in two parts with the same description is one payment.
		await db.insert(expenses).values(
			[150_00, 110_00].map((amount) => ({
				accountId: 'a',
				propertyId,
				date: '2026-03-15',
				amount,
				category: 'operating_costs' as const,
				description: 'Abschlag Wasser',
				bankTransactionId: abschlag.id
			}))
		);
		await expense('2026-03-10', 400_00, 'Abschlag Wasser');
		await db
			.update(expenses)
			.set({ bankTransactionId: nachzahlung.id })
			.where(eq(expenses.date, '2026-03-10'));
		const period = { from: '2025-07-01', to: '2026-06-30', propertyId };
		expect(await unbilledPayments(db, 'a', period)).toMatchObject([
			{ label: 'Abschlag Wasser', count: 2, total: 660_00 }
		]);
		await db.delete(expenses).where(eq(expenses.date, '2026-03-10'));
		expect(await unbilledPayments(db, 'a', period)).toEqual([]);
		expect(await unbilledPayments(db, 'a', { from: '2026-04-01', to: '2026-12-31' })).toEqual([]);
	});
});
