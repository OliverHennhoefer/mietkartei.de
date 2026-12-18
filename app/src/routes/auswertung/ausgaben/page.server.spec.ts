import { beforeEach, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import type { Database } from '#lib/server/db/index.ts';
import { documents } from '#lib/server/db/schema.ts';
import { listDocuments, updateDocumentLinks } from '#lib/server/documents.ts';
import { deleteCostItem } from '#lib/server/operating-costs/cost-items.ts';
import { listExpenses } from '#lib/server/expenses.ts';
import {
	contextA,
	memoryStorage,
	outcome,
	routeEvent,
	seedCostItem,
	seedUnit,
	testDatabase
} from '#lib/server/testing.ts';
import { actions, load } from './+page.server';

// The receipts of Ausgaben: uploaded in the dialog, listed with the expense, kept as documents
// without the link when the expense goes.

const storage = vi.hoisted(() => ({ current: undefined as unknown }));
vi.mock('#lib/server/storage/index.ts', async (original) => ({
	...(await original<typeof import('#lib/server/storage/index.ts')>()),
	getStorage: async () => storage.current
}));

let db: Database;
let unitId: string;
let propertyId: string;

beforeEach(async () => {
	storage.current = memoryStorage();
	db = await testDatabase();
	({ propertyId, unitId } = await seedUnit(db, 'a'));
});

function run(handler: (event: never) => unknown, options: Parameters<typeof routeEvent>[1] = {}) {
	return outcome(() => handler(routeEvent(db, options)));
}

const expense = {
	date: '2025-03-03',
	description: 'Heizungswartung',
	amount: '240,00',
	category: 'maintenance',
	scope: 'portfolio'
};

const pdf = (name = 'Rechnung.pdf') =>
	new File(['%PDF-1.4 Rechnung'], name, { type: 'application/pdf' });

type Receipts = Record<string, { id: string; name: string }[]>;

describe('auswertung/ausgaben receipts', () => {
	it('stores the receipt of a new expense as its document, with its property and unit', async () => {
		const created = await run(actions.create, {
			form: { ...expense, scope: `unit:${unitId}`, receipt: pdf() }
		});
		expect(created).toMatchObject({ data: { year: 2025, receiptError: undefined } });
		const [stored] = await listExpenses(db, 'a');
		const [document] = await listDocuments(db, 'a');
		expect(document).toMatchObject({
			name: 'Rechnung.pdf',
			expenseId: stored.id,
			propertyId,
			unitId
		});
		const page = (await run(load, { url: '/auswertung/ausgaben?jahr=2025' })) as {
			data: { receipts: Receipts };
		};
		expect(page.data.receipts[stored.id]).toMatchObject([
			{ id: document.id, name: 'Rechnung.pdf' }
		]);
		// Another year's list does not carry it.
		const other = (await run(load, { url: '/auswertung/ausgaben?jahr=2024' })) as {
			data: { receipts: Receipts };
		};
		expect(other.data.receipts).toEqual({});
	});

	it('saves the expense without a receipt, and says why a receipt was refused', async () => {
		expect(await run(actions.create, { form: expense })).toMatchObject({
			data: { receiptError: undefined }
		});
		const refused = await run(actions.create, {
			form: { ...expense, receipt: new File([''], 'leer.pdf') }
		});
		expect(refused).toMatchObject({
			data: { receiptError: 'Die Ausgabe ist gespeichert, der Beleg nicht: Die Datei ist leer.' }
		});
		expect(await listExpenses(db, 'a')).toHaveLength(2);
		expect(await listDocuments(db, 'a')).toEqual([]);
	});

	it('adds a receipt when editing, and keeps it unlinked when the expense is deleted', async () => {
		await run(actions.create, { form: expense });
		const [stored] = await listExpenses(db, 'a');
		const edit = { ...expense, id: stored.id, receipt: pdf('Quittung.pdf') };
		expect(await run(actions.update, { form: edit })).toEqual({
			redirect: '/auswertung/ausgaben?jahr=2025'
		});
		expect(await listDocuments(db, 'a', { expenseId: stored.id })).toHaveLength(1);

		expect(await run(actions.delete, { form: { id: stored.id } })).toEqual({
			redirect: '/auswertung/ausgaben'
		});
		const [document] = await listDocuments(db, 'a');
		expect(document).toMatchObject({ name: 'Quittung.pdf', expenseId: null });
		expect(await listDocuments(db, 'a', { unassigned: true })).toHaveLength(1);
	});

	it('moves receipts along when the expense moves, but keeps links set on purpose', async () => {
		const other = await seedUnit(db, 'a', { propertyName: 'Zweites' });
		await run(actions.create, { form: { ...expense, scope: `unit:${unitId}`, receipt: pdf() } });
		const [stored] = await listExpenses(db, 'a');
		const [receipt] = await listDocuments(db, 'a');
		// A second receipt the user filed under the property alone, on purpose.
		await run(actions.update, {
			form: { ...expense, id: stored.id, scope: `unit:${unitId}`, receipt: pdf('Quittung.pdf') }
		});
		const quittung = (await listDocuments(db, 'a')).find((row) => row.name === 'Quittung.pdf')!;
		await db.update(documents).set({ unitId: null }).where(eq(documents.id, quittung.id));

		await run(actions.update, {
			form: { ...expense, id: stored.id, scope: `property:${other.propertyId}` }
		});
		const after = await listDocuments(db, 'a', { expenseId: stored.id });
		expect(after.find((row) => row.id === receipt.id)).toMatchObject({
			propertyId: other.propertyId,
			unitId: null
		});
		expect(after.find((row) => row.id === quittung.id)).toMatchObject({
			propertyId,
			unitId: null
		});
	});

	it('keeps the saved expense when the storage fails, with a note on the receipt', async () => {
		const failing = memoryStorage();
		failing.put = async () => {
			throw new Error('R2 down');
		};
		storage.current = failing;
		const spy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
		const created = await run(actions.create, { form: { ...expense, receipt: pdf() } });
		spy.mockRestore();
		expect(created).toMatchObject({
			data: { year: 2025, receiptError: expect.stringContaining('Die Ausgabe ist gespeichert') }
		});
		expect(await listExpenses(db, 'a')).toHaveLength(1);
		expect(await listDocuments(db, 'a')).toEqual([]);
	});

	it('keeps a receipt shared with a Beleg: deleting the Beleg or moving the expense leaves it', async () => {
		const other = await seedUnit(db, 'a', { propertyName: 'Zweites' });
		await run(actions.create, {
			form: { ...expense, scope: `property:${propertyId}`, receipt: pdf() }
		});
		const [stored] = await listExpenses(db, 'a');
		const [receipt] = await listDocuments(db, 'a');
		const costItemId = await seedCostItem(db, 'a', propertyId);
		await updateDocumentLinks(db, contextA, receipt.id, {
			expenseId: stored.id,
			costItemId,
			propertyId
		});

		await run(actions.update, {
			form: { ...expense, id: stored.id, scope: `property:${other.propertyId}` }
		});
		expect((await listDocuments(db, 'a'))[0]).toMatchObject({ propertyId, costItemId });

		expect(await deleteCostItem(db, contextA, costItemId)).toBe('deleted');
		expect(await listDocuments(db, 'a')).toMatchObject([
			{ id: receipt.id, expenseId: stored.id, costItemId: null }
		]);
	});
});
