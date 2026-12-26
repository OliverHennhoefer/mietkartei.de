import { eq } from 'drizzle-orm';
import { strFromU8, strToU8, unzipSync } from 'fflate';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { decodeCsv, parseCsv } from '#lib/csv.ts';
import { today } from '#lib/dates.ts';
import { setDatevNumbers } from '#lib/server/bank/datev.ts';
import { commitImport } from '#lib/server/bank/imports.ts';
import { createRule } from '#lib/server/bank/rules.ts';
import { assignExpense, assignTransaction, undoAssignment } from '#lib/server/bank/transactions.ts';
import type { Database } from '#lib/server/db/index.ts';
import {
	auditLog,
	bankAccounts,
	bankTransactions,
	contraAccounts,
	expenses,
	payments,
	properties,
	rentCharges
} from '#lib/server/db/schema.ts';
import { listDocuments, storeDocument, type DocumentLinks } from '#lib/server/documents.ts';
import { linkPayments } from '#lib/server/operating-costs/cost-item-payments.ts';
import { saveDepreciation, saveLoanInterest } from '#lib/server/tax.ts';
import {
	contextA,
	contextB,
	managerA,
	memoryStorage,
	outcome,
	routeEvent,
	seedCostItem,
	seedLease,
	seedUnit,
	testDatabase
} from '#lib/server/testing.ts';
import { actions, load } from './+page.server';
import { GET } from './herunterladen/+server';

let db: Database;
let storage: ReturnType<typeof memoryStorage>;
let propertyId: string;
let unitId: string;
const url = '/bank/datev/paket?jahr=2025';
const extf = 'EXTF_Buchungsstapel_20250101_20251231.csv';
const numbers = { advisorNumber: '29098', clientNumber: '55003' };

vi.mock('#lib/server/storage/index.ts', async (original) => ({
	...(await original<typeof import('#lib/server/storage/index.ts')>()),
	getStorage: async () => storage
}));

beforeEach(async () => {
	db = await testDatabase();
	storage = memoryStorage();
	({ propertyId, unitId } = await seedUnit(db, 'a', { propertyName: 'Haus/A' }));
	await db.insert(bankAccounts).values({
		id: 'bank',
		accountId: 'a',
		name: 'Girokonto',
		ledgerNumber: '1200',
		iban: 'DE02120300000000202051',
		holder: 'Erika'
	});
	await db.insert(contraAccounts).values({
		id: 'contra',
		accountId: 'a',
		name: 'Grundsteuer',
		number: '4401',
		kind: 'expense',
		expenseCategory: 'operating_costs'
	});
});

async function bank(id: string, amount: number, bookingDate = '2025-01-01') {
	await db.insert(bankTransactions).values({
		id,
		accountId: 'a',
		bankAccountId: 'bank',
		bookingDate,
		amount,
		counterpartName: id,
		fingerprint: id
	});
}

async function assign(id: string, costItemId?: string) {
	expect(
		await assignExpense(db, contextA, id, {
			description: 'Grundsteuer',
			scope: { kind: 'property', id: propertyId },
			category: null,
			contraAccountId: 'contra',
			costItemId
		})
	).toBe('assigned');
}

async function attach(
	links: DocumentLinks,
	name = 'Bescheid.pdf',
	context = contextA,
	mimeType = 'application/pdf'
) {
	const result = await storeDocument(
		db,
		context,
		{ links, name, mimeType, bytes: strToU8(`%PDF-${name}`) },
		{ storage }
	);
	if (!result.ok) throw new Error(result.reason);
	return result.id;
}

const review = () => load(routeEvent(db, { url }));
const download = async () => (await GET(routeEvent(db, { url }))) as Response;
const unzip = async (response: Response) => unzipSync(new Uint8Array(await response.arrayBuffer()));
const exportsOf = () => db.select().from(auditLog).where(eq(auditLog.action, 'export'));

describe('annual tax package', () => {
	it('attaches a missing receipt from the review only for an expense of this year and account', async () => {
		await bank('Strom', -5500);
		await assignExpense(db, contextA, 'Strom', {
			description: 'Strom',
			scope: { kind: 'unit', id: unitId },
			category: 'operating_costs'
		});
		const [expense] = await db.select().from(expenses);
		await db.insert(expenses).values({
			id: 'other',
			accountId: 'b',
			date: '2025-01-02',
			amount: 12000,
			category: 'management',
			description: 'Verwaltung'
		});
		const file = new File(['%PDF-Rechnung'], 'Strom.pdf', { type: 'application/pdf' });
		const target = `${url}&beleg=${expense.id}`;
		const post = (url: string) =>
			outcome(() => actions.attach(routeEvent(db, { url, form: { file } })));
		expect(
			await outcome(() =>
				actions.attach(routeEvent(db, { user: managerA, url: target, form: { file } }))
			)
		).toMatchObject({ error: 403 });
		expect(await post(`${url}&beleg=other`)).toMatchObject({ error: 404 });
		expect(await post(target.replace('2025', '2024'))).toMatchObject({ error: 404 });
		expect(
			await outcome(() => actions.attach(routeEvent(db, { url: target, form: {} })))
		).toMatchObject({ fail: 400 });
		expect(await review()).toMatchObject({
			summary: {
				findings: expect.arrayContaining([expect.objectContaining({ uploadFor: expense.id })])
			}
		});
		expect(await post(target)).toEqual({ redirect: url });
		expect(await listDocuments(db, 'a', { propertyId, unitId })).toMatchObject([
			{ name: 'Strom.pdf', expenseId: expense.id }
		]);
		expect(await review()).toMatchObject({ summary: { withReceipt: 1, files: 1 } });
		const files = await unzip(await download());
		expect(strFromU8(files['Originale/Beleg_0001.pdf'])).toBe('%PDF-Rechnung');
	});

	it('limits review and download to the owner, checks the year and defaults to last year', async () => {
		for (const handler of [load, GET]) {
			expect(await outcome(() => handler(routeEvent(db, { user: null })))).toMatchObject({
				redirect: '/anmelden'
			});
			expect(await outcome(() => handler(routeEvent(db, { user: managerA })))).toMatchObject({
				error: 403
			});
			for (const year of ['2025x', '1899', '9999']) {
				expect(
					await outcome(() => handler(routeEvent(db, { url: `/?jahr=${year}` })))
				).toMatchObject({ error: 400 });
			}
		}
		expect(await load(routeEvent(db))).toMatchObject({
			summary: { year: Number(today().slice(0, 4)) - 1 }
		});
		expect(await exportsOf()).toEqual([]);
	});

	it('matches EXTF column 20 to exactly one unchanged original across instalments, and isolates accounts and years', async () => {
		await setDatevNumbers(db, contextA, numbers);
		const item = await seedCostItem(db, 'a', propertyId, { amount: 60000 });
		await bank('Erste Rate', -15000);
		await bank('Zweite Rate', -35000, '2025-12-31');
		await bank('Dritte Rate', -10000, '2026-01-01');
		for (const id of ['Erste Rate', 'Zweite Rate', 'Dritte Rate']) await assign(id, item);
		const [first] = await db
			.select()
			.from(expenses)
			.where(eq(expenses.bankTransactionId, 'Erste Rate'));
		// One file reached both directly and through the invoice.
		await attach({ expenseId: first.id, costItemId: item }, '../A & "B".pdf');
		await attach({ propertyId }, 'Mietvertrag.pdf');
		await db.insert(expenses).values({
			id: 'old',
			accountId: 'a',
			propertyId,
			date: '2024-12-31',
			amount: 70000,
			description: 'Vorjahr',
			category: 'other'
		});
		await attach({ expenseId: 'old' }, 'Vorjahr.pdf');
		const foreign = await seedUnit(db, 'b', { propertyName: 'Fremdes Haus' });
		await db.insert(expenses).values({
			id: 'foreign',
			accountId: 'b',
			propertyId: foreign.propertyId,
			date: '2025-06-05',
			amount: 100,
			description: 'Fremd',
			category: 'other'
		});
		await attach({ expenseId: 'foreign' }, 'Fremd.pdf', contextB);
		await saveDepreciation(db, contextA, propertyId, {
			acquisitionDate: '2019-01-01',
			acquisitionCost: 25000000,
			buildingShare: 80,
			depreciationRate: 2
		});
		await saveLoanInterest(db, contextA, propertyId, 2025, 210000);
		expect(await review()).toEqual({
			currentYear: expect.any(Number),
			summary: expect.objectContaining({
				properties: 1,
				expenses: 2,
				files: 1,
				withReceipt: 2,
				linked: 2,
				bookings: 2,
				findings: []
			})
		});
		const response = await download();
		expect(response.headers.get('Content-Type')).toBe('application/zip');
		expect(response.headers.get('Cache-Control')).toBe('private, no-store');
		expect(response.headers.get('Content-Disposition')).toBe(
			'attachment; filename="Steuerberaterpaket-2025.zip"'
		);
		expect(await exportsOf()).toEqual([]);
		const files = await unzip(response);
		expect(Object.keys(files).sort()).toEqual(
			[
				'00 Übersicht.pdf',
				'Anlage V/001 Haus_A 2025.csv',
				'Anlage V/001 Haus_A 2025.pdf',
				'Belegjournal.csv',
				'Belegjournal.pdf',
				'Belege.zip',
				extf
			].sort()
		);
		const tax = strFromU8(files['Anlage V/001 Haus_A 2025.csv']);
		expect(tax).toContain('4.000,00');
		expect(tax).toContain('2.100,00');
		expect(tax).toContain('Betriebskosten;500,00');
		const [, columns, a, b] = parseCsv(decodeCsv(files[extf]));
		expect(columns).toHaveLength(20);
		expect(columns[19]).toBe('Beleglink');
		expect(a[19]).toMatch(/^BEDI "[a-f0-9-]{36}"$/);
		expect(b[19]).toBe(a[19]);
		const guid = a[19].slice(6, -1);
		const inner = unzipSync(files['Belege.zip']);
		expect(Object.keys(inner)).toEqual(['document.xml', 'Beleg_0001.pdf']);
		expect(strFromU8(inner['document.xml'])).toContain(
			`guid="${guid}" type="1"><extension xsi:type="File" name="Beleg_0001.pdf"`
		);
		expect(strFromU8(inner['Beleg_0001.pdf'])).toBe('%PDF-../A & "B".pdf');
		const journal = parseCsv(decodeCsv(files['Belegjournal.csv']));
		expect(journal).toHaveLength(3);
		expect(journal[1].slice(8)).toEqual([
			'1200',
			'4401',
			'3',
			guid,
			'../A & "B".pdf',
			'Belege.zip/Beleg_0001.pdf'
		]);
		expect(journal[2][10]).toBe('4');
		expect(await exportsOf()).toMatchObject([
			{
				accountId: 'a',
				userId: 'user-a',
				summary: expect.stringContaining('Steuerberaterpaket 2025')
			}
		]);
		expect(decodeCsv((await unzip(await download()))[extf])).toContain(guid);
	});

	it('keeps split expenses separate and refuses ambiguous links, absent objects and unsupported types', async () => {
		await setDatevNumbers(db, contextA, numbers);
		await bank('Split', -5000);
		await assignExpense(db, contextA, 'Split', {
			description: '=Ausgabe',
			scope: { kind: 'unit', id: unitId },
			category: 'maintenance',
			contraAccountId: 'contra',
			splits: [{ amount: 2000, contraAccountId: 'contra' }]
		});
		const parts = await db.select().from(expenses);
		const main = parts.find((row) => row.amount === 3000)!;
		const other = parts.find((row) => row.amount === 2000)!;
		await attach({ expenseId: main.id });
		await attach({ expenseId: other.id }, 'Anlage.pdf');
		await attach({ expenseId: other.id }, 'Anlage.pdf');
		await bank('Erstattung', 500);
		await assign('Erstattung');
		const [refund] = await db
			.select()
			.from(expenses)
			.where(eq(expenses.bankTransactionId, 'Erstattung'));
		await attach({ expenseId: refund.id }, 'Brief.txt', contextA, 'text/plain');
		await db.insert(expenses).values({
			id: 'manual',
			accountId: 'a',
			date: '2025-01-02',
			amount: 5000,
			category: 'loan_payment',
			description: 'Darlehen',
			propertyId
		});
		const gone = await attach({ expenseId: 'manual' }, 'Fehlt.pdf');
		storage.files.delete(`a/${gone}`);
		const view = await review();
		expect(view).toMatchObject({
			summary: { expenses: 4, manualExpenses: 1, withReceipt: 3, files: 4, linked: 1, bookings: 3 }
		});
		for (const text of ['Mehrere Dateien', 'Dateiformat', 'Fehlt.pdf', 'Zinsen'])
			expect(JSON.stringify(view)).toContain(text);
		const files = await unzip(await download());
		expect(Object.keys(files).filter((key) => key.startsWith('Originale/'))).toHaveLength(3);
		const rows = parseCsv(decodeCsv(files[extf])).slice(2);
		expect(rows).toHaveLength(3);
		expect(rows.every((row) => row.length === 20)).toBe(true);
		expect(rows.find((row) => row[0] === '30,00')?.[19]).toContain('BEDI');
		expect(rows.find((row) => row[0] === '20,00')?.[19]).toBe('');
		expect(rows.find((row) => row[0] === '5,00')?.[1]).toBe('S');
		const csv = decodeCsv(files['Belegjournal.csv']);
		expect(csv).toContain(";'=Ausgabe;");
		expect(csv).toContain('Datei fehlt');
		expect(csv).toContain(';-5,00;');
	});

	it('links to the original photo after the expense is linked to a cost item', async () => {
		await setDatevNumbers(db, contextA, numbers);
		await bank('Strom', -5500);
		await assign('Strom');
		const [expense] = await db.select().from(expenses);
		await attach({ expenseId: expense.id }, 'Rechnung.heic', contextA, 'image/heic');
		const item = await seedCostItem(db, 'a', propertyId, { amount: 5500 });
		expect(await linkPayments(db, contextA, item, [expense.id])).toBe('linked');
		expect((await review())?.summary.findings).toContainEqual(
			expect.objectContaining({
				message: expect.stringContaining('Dateiformat'),
				href: `/dokumente?expenseId=${expense.id}`
			})
		);
	});

	it('explains DATEV gaps, missing invoices, portfolio expenses and open transactions without making a broken batch', async () => {
		await bank('Offen', 6800);
		await bank('Nicht im Jahr', -2000, '2026-01-01');
		await bank('Gültig', -2000);
		await assign('Gültig');
		await bank('Ohne Gegenkonto', -1000);
		await assignExpense(db, contextA, 'Ohne Gegenkonto', {
			category: 'other',
			description: 'Allgemein',
			scope: { kind: 'portfolio' }
		});
		await seedCostItem(db, 'a', propertyId);
		await db.update(properties).set({ archivedAt: '2026-01-01' });
		const before = await review();
		expect(before).toMatchObject({ summary: { properties: 1, bookings: 0, files: 0 } });
		for (const text of [
			'Beraternummer',
			'Ohne Gegenkonto',
			'Offen',
			'gesamten Bestand',
			'600,00',
			'Belegdatei'
		])
			expect(JSON.stringify(before)).toContain(text);
		expect(JSON.stringify(before)).not.toContain('Nicht im Jahr');
		const files = await unzip(await download());
		expect(files[extf]).toBeUndefined();
		expect(files['Belege.zip']).toBeUndefined();
		await setDatevNumbers(db, contextA, numbers);
		await db.update(contraAccounts).set({ number: '44010' });
		expect(JSON.stringify(await review())).toContain('gleich lang');
		await db.update(expenses).set({ amount: 1 });
		expect(JSON.stringify(await review())).toContain('Teilbeträge');
	});

	it('keeps the original and the reversal distinct and records a later reassignment only once in EXTF', async () => {
		const leaseId = await seedLease(db, 'a', unitId);
		await db
			.insert(payments)
			.values({ accountId: 'a', leaseId, date: '2025-06-01', amount: 60000 });
		const charge = {
			accountId: 'a',
			leaseId,
			period: '2024-12',
			dueDate: '2025-02-01',
			kind: 'statement_balance' as const
		};
		await db.insert(rentCharges).values([
			{ ...charge, id: 'source', referenceId: 'first', amount: 12000 },
			{
				...charge,
				id: 'reversal',
				referenceId: 'second',
				reversesChargeId: 'source',
				amount: -4000,
				note: 'Teilkorrektur'
			}
		]);
		await setDatevNumbers(db, contextA, numbers);
		await bank('Buchung', -5000);
		await assign('Buchung');
		await undoAssignment(db, contextA, 'Buchung');
		expect(await review()).toMatchObject({
			summary: { corrections: 2, manualPayments: 1, bookings: 0, expenses: 0 }
		});
		await assign('Buchung');
		const files = await unzip(await download());
		const rows = parseCsv(decodeCsv(files['Stornoprotokoll.csv']));
		expect(rows.slice(1).map((row) => row[0])).toEqual([
			'Zugeordnet',
			'Zuordnung aufgehoben',
			'Zugeordnet',
			'Sollstellung storniert'
		]);
		expect(rows[4].slice(2, 9)).toEqual([
			'2025-02-01',
			'source',
			'120,00',
			'reversal',
			'-40,00',
			'first',
			'second'
		]);
		expect(parseCsv(decodeCsv(files[extf]))).toHaveLength(3);
	});

	it('flags a missing original assignment only on the first reversal of a rule-matched rent', async () => {
		const leaseId = await seedLease(db, 'a', unitId);
		await createRule(db, contextA, {
			name: 'Miete',
			leaseId,
			contraAccountId: null,
			field: 'counterpartName',
			pattern: 'Max Müller',
			direction: 'incoming',
			confirmed: true
		});
		const row = {
			bookingDate: '2025-07-01',
			valueDate: null,
			amount: 85000,
			counterpartName: 'Max Müller',
			counterpartIban: null,
			purpose: 'Miete',
			externalId: null
		};
		expect(await commitImport(db, contextA, 'bank', 'Juli.csv', [{ ok: true, row }])).toMatchObject(
			{ assigned: 1 }
		);
		const [transaction] = await db.select().from(bankTransactions);
		await undoAssignment(db, contextA, transaction.id);
		await assignTransaction(db, contextA, transaction.id, {
			target: 'rent',
			parts: [{ leaseId, amount: row.amount }]
		});
		await undoAssignment(db, contextA, transaction.id);
		const files = await unzip(await download());
		const [, first, assignment, second] = parseCsv(decodeCsv(files['Stornoprotokoll.csv']));
		expect(first[10]).toContain('Die ursprüngliche Zuordnung fehlt im Umsatzprotokoll.');
		expect(assignment[0]).toBe('Zugeordnet');
		expect(second[10]).not.toContain('Die ursprüngliche Zuordnung fehlt');
	});

	it('does not log cancellations or deliver a link if storage disappears mid-export', async () => {
		await bank('Posten', -500);
		await assign('Posten');
		const [expense] = await db.select().from(expenses);
		await attach({ expenseId: expense.id });
		const response = await download();
		await response.body!.cancel();
		await setDatevNumbers(db, contextA, numbers);
		const broken = await download();
		storage.files.clear();
		await expect(broken.arrayBuffer()).rejects.toThrow('Receipt disappeared');
		expect(await exportsOf()).toEqual([]);
	});
});
