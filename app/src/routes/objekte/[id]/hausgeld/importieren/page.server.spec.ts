import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { suggestAssociation } from '#lib/domain/association-import.ts';
import {
	associationImportOptions,
	importedLines,
	itemSource
} from '#lib/server/association-import.ts';
import {
	deleteAssociationStatement,
	listAssociationStatements
} from '#lib/server/association-statements.ts';
import type { Database } from '#lib/server/db/index.ts';
import {
	auditLog,
	costCategories,
	costItems,
	expenses,
	properties
} from '#lib/server/db/schema.ts';
import { deleteDocument, listDocuments } from '#lib/server/documents.ts';
import { exportJson } from '#lib/server/export.ts';
import {
	deleteCostItem,
	ensureDefaults,
	listCostItems,
	updateCostItem
} from '#lib/server/operating-costs.ts';
import { getProperty } from '#lib/server/properties.ts';
import { restoreExport } from '#lib/server/restore.ts';
import { loadTaxOverview } from '#lib/server/tax.ts';
import {
	contextA,
	contextB,
	integrityProblems,
	memoryStorage,
	outcome,
	routeEvent,
	seedCostItem,
	seedUnit,
	testDatabase
} from '#lib/server/testing.ts';
import { actions, load } from './+page.server';
import { categoryFields, reviewLine } from './review';

const storage = vi.hoisted(() => ({
	current: undefined as unknown as ReturnType<typeof memoryStorage>
}));
vi.mock('#lib/server/storage/index.ts', async (original) => ({
	...(await original<typeof import('#lib/server/storage/index.ts')>()),
	getStorage: async () => storage.current
}));

let db: Database;
let propertyId: string;
let form: Record<string, string | File>;
const post = (changes: typeof form = {}, id = propertyId) =>
	outcome(() => actions.default(routeEvent(db, { params: { id }, form: { ...form, ...changes } })));

beforeEach(async () => {
	storage.current = memoryStorage();
	db = await testDatabase();
	({ propertyId } = await seedUnit(db, 'a'));
	await db
		.update(properties)
		.set({ kind: 'condominium', associationManager: 'Verwaltung' })
		.where(eq(properties.id, propertyId));
	await ensureDefaults(db, 'a');
	const { categories } = await associationImportOptions(db, 'a', propertyId);
	const category = categories.find((c) => c.betrkvItem === 9)!;
	form = {
		file: new File(['%PDF-1.7 test'], 'Abrechnung.pdf', { type: 'application/pdf' }),
		confirmed: 'on',
		count: '8',
		periodStart: '2025-01-01',
		periodEnd: '2025-12-31',
		'0.description': 'Hausreinigung',
		'0.amount': '420,00',
		'0.kind': 'allocableCosts',
		'0.createItem': 'on',
		'0.page': '2',
		'0.categoryId': category.id,
		'0.allocationKeyId': category.allocationKeyId!,
		'0.associationTotal': '4.200,00',
		'0.associationKey': 'MEA',
		'0.associationKeyTotal': '1000',
		'0.associationKeyShare': '100',
		'0.taxRelief': 'household_service',
		'0.laborCost': '310,50',
		'1.description': 'Verwalter',
		'1.amount': '360,00',
		'1.kind': 'nonAllocableCosts',
		'2.description': 'Zuführung',
		'2.amount': '900,00',
		'2.kind': 'reserveContribution',
		'3.description': 'Entnahme',
		'3.amount': '70,00',
		'3.kind': 'reserveWithdrawal',
		'4.description': 'Hausgeld',
		'4.amount': '1.700,00',
		'4.kind': 'feesDue',
		'5.description': 'Guthaben',
		'5.amount': '-20,00',
		'5.kind': 'statedBalance',
		'6.description': 'Kontrolle',
		'6.amount': '1.680,00',
		'6.kind': 'checkTotal',
		'7.kind': 'ignore'
	};
});

describe('WEG PDF import', () => {
	it('suggests the right defaults without creating a Beleg or mixing MEA and floor area', async () => {
		const options = await associationImportOptions(db, 'a', propertyId);
		const data = { options, property: { ownershipShare: 85, ownershipShareTotal: 1000 } };
		const { suggestions } = suggestAssociation(
			['Hausreinigung 4.200,00 357,00', 'Gartenpflege m² 55,00 / 550,00 80,00'].map((text) => ({
				page: 1,
				top: 0,
				height: 0.01,
				text
			}))
		);
		const cleaning = reviewLine(data, suggestions[0]);
		expect(cleaning).toMatchObject({
			categoryId: form['0.categoryId'],
			allocationKeyId: form['0.allocationKeyId'],
			createItem: false,
			associationTotal: '4.200,00',
			associationKeyShare: '85',
			associationKeyTotal: '1000',
			taxRelief: 'household_service'
		});
		expect(reviewLine(data, suggestions[1])).toMatchObject({
			associationKey: 'm²',
			associationKeyShare: '55',
			associationKeyTotal: '550'
		});
		expect(categoryFields({ ...options, keys: [] }, cleaning.categoryId).allocationKeyId).toBe('');
		expect(reviewLine(data)).toMatchObject({ amount: '', categoryId: '', taxRelief: '' });
	});

	it('saves entered shares once with their source, reconciles and uses only actual payments for tax', async () => {
		const property = (await getProperty(db, 'a', propertyId))!;
		expect(await outcome(() => load(routeEvent(db, { parent: { property } })))).toMatchObject({
			data: { options: { categories: expect.any(Array) } }
		});
		await db.insert(expenses).values({
			accountId: 'a',
			propertyId,
			date: '2025-11-30',
			amount: 168000,
			category: 'association_fee',
			description: 'Hausgeld'
		});
		// The header, account and property cannot be spoofed through extra form fields.
		const result = await post({
			propertyId: 'b',
			accountId: 'b',
			allocableCosts: '1234',
			'0.propertyId': 'b',
			'0.periodStart': '2010-01-01'
		});
		const [statement] = await listAssociationStatements(db, 'a');
		expect(result).toEqual({ redirect: '/objekte/' + propertyId + '/hausgeld/' + statement.id });
		expect(statement).toMatchObject({
			propertyId,
			allocableCosts: 42000,
			allocableRecorded: 42000,
			nonAllocableCosts: 36000,
			reserveContribution: 90000,
			reserveWithdrawal: 7000,
			feesDue: 170000,
			feesPaid: 168000,
			statedBalance: -2000,
			balanceDifference: 0
		});
		expect(await listDocuments(db, 'a')).toMatchObject([
			{ id: statement.documentId, propertyId, sharedWithTenant: false, costItemId: null }
		]);
		expect(storage.current.files.size).toBe(1);
		const items = await listCostItems(db, 'a');
		expect(items).toMatchObject([
			{
				description: 'Hausreinigung',
				periodStart: '2025-01-01',
				amount: 42000,
				associationTotal: 420000,
				supplier: 'Verwaltung',
				laborCost: 31050,
				taxRelief: 'household_service'
			}
		]);
		const lines = await importedLines(db, 'a', statement.id);
		expect(lines).toHaveLength(7);
		expect(lines[0]).toMatchObject({ costItemId: items[0].id, page: 2 });
		expect(await itemSource(db, 'a', propertyId, items[0].id)).toEqual({
			statementId: statement.id,
			documentId: statement.documentId,
			page: 2
		});
		expect(await itemSource(db, 'b', propertyId, items[0].id)).toBeUndefined();
		expect(await importedLines(db, 'b', statement.id)).toEqual([]);
		const tax = await loadTaxOverview(db, 'a', property, 2025);
		expect(Object.fromEntries(tax.costs.map((row) => [row.key, row.amount]))).toEqual({
			allocatedCosts: 42000,
			unallocatedCosts: 36000,
			maintenance: 7000
		});
		expect(await db.select().from(auditLog)).toHaveLength(3);
		expect(await post()).toMatchObject({
			fail: 400,
			data: { message: expect.stringContaining('Wirtschaftsjahr') }
		});
		expect(storage.current.files.size).toBe(1);

		let json = '';
		for await (const part of exportJson(db, 'a')) json += part;
		const restored = await testDatabase();
		expect(await restoreExport(restored, contextB, JSON.parse(json))).toMatchObject({ ok: true });
		expect(await importedLines(restored, 'b', statement.id)).toEqual(
			lines.map((line) => ({ ...line, accountId: 'b' }))
		);
		expect(await integrityProblems(restored)).toEqual([]);

		await deleteCostItem(db, contextA, items[0].id);
		expect((await importedLines(db, 'a', statement.id))[0].costItemId).toBeNull();
		await deleteDocument(db, contextA, statement.documentId!);
		expect((await listAssociationStatements(db, 'a'))[0].documentId).toBeNull();
		await deleteAssociationStatement(db, contextA, statement.id);
		expect(await importedLines(db, 'a', statement.id)).toEqual([]);
		expect(await integrityProblems(db)).toEqual([]);
	});

	it('rejects other properties, unauthorized references, incomplete and inconsistent forms before any writes', async () => {
		const other = await seedUnit(db, 'b');
		await ensureDefaults(db, 'b');
		const foreign = await associationImportOptions(db, 'b', other.propertyId);
		expect(await post({}, other.propertyId)).toMatchObject({ error: 404 });
		expect(
			await outcome(() => load(routeEvent(db, { parent: { property: { kind: 'building' } } })))
		).toMatchObject({ error: 404 });
		const invalid: (typeof form)[] = [
			{ confirmed: '' },
			{ '4.kind': 'ignore' },
			{ '6.amount': '1.800,00' },
			{ '5.amount': '20,00' },
			{ file: new File(['invalid'], 'foo.pdf') },
			{ count: '300' },
			{ periodStart: '2027-01-01' },
			{ '0.categoryId': foreign.categories[0].id },
			{ '0.allocationKeyId': foreign.keys[0].id },
			{ '0.billingCircleId': 'x' },
			{ '0.allocationKeyId': '' },
			{ '0.associationTotal': '' },
			{ '0.associationKeyShare': '1001' },
			{ '0.laborCost': '500' },
			{ '0.page': '0' },
			{ '1.kind': 'invalid' },
			{ '1.amount': 'x' },
			{ '2.amount': '-1' },
			{ '1.createItem': 'on' },
			{ '6.kind': 'statedBalance' },
			{ '6.kind': 'feesDue' },
			{ count: '1', '0.kind': 'ignore', '0.createItem': '' }
		];
		for (const changes of invalid)
			expect(await post(changes), JSON.stringify(changes)).toMatchObject({ fail: 400 });
		expect(await listAssociationStatements(db, 'a')).toEqual([]);
		expect(await listCostItems(db, 'a')).toEqual([]);
		expect(storage.current.files.size).toBe(0);
	});

	it('does not duplicate existing Belege and accepts a statement without a new Beleg', async () => {
		await seedCostItem(db, 'a', propertyId, {
			categoryId: String(form['0.categoryId']),
			description: 'Hausreinigung',
			amount: 42000
		});
		expect(await post()).toMatchObject({
			fail: 400,
			data: { message: expect.stringContaining('Beleg bereits') }
		});
		expect(
			await post({ '0.createItem': '', amountInput: 'datev', '0.amount': '42000' })
		).toMatchObject({ redirect: expect.any(String) });
		expect((await listAssociationStatements(db, 'a'))[0].allocableCosts).toBe(42000);
		expect(await listCostItems(db, 'a')).toHaveLength(1);
	});

	it('links a Messdienst bill instead of inserting it a second time and rechecks on change', async () => {
		const { categories } = await associationImportOptions(db, 'a', propertyId);
		const heat = categories.find((c) => c.betrkvItem === 4)!;
		const options = { amount: 124000, description: 'Messdienst', categoryId: heat.id };
		const id = await seedCostItem(db, 'a', propertyId, options);
		const other = await seedUnit(db, 'a', { propertyName: 'Andere Wohnung' });
		const wrong = await seedCostItem(db, 'a', other.propertyId, options);
		const bill = {
			'7.kind': 'allocableCosts',
			'7.description': 'Heizkosten',
			'7.amount': '1.240,00',
			'7.existingId': id,
			'5.amount': '1.220,00',
			'6.amount': '2.920,00'
		};
		const invalidLinks: (typeof form)[] = [
			{ '7.existingId': wrong },
			{ '7.createItem': 'on' },
			{ '7.kind': 'nonAllocableCosts' },
			{ '7.amount': '1.241,00' },
			{ periodStart: '2025-02-01' },
			{
				count: '9',
				'8.kind': 'allocableCosts',
				'8.description': 'Heizkosten',
				'8.amount': '1.240,00',
				'8.existingId': id
			}
		];
		for (const bad of invalidLinks)
			expect(await post({ ...bill, ...bad })).toMatchObject({ fail: 400 });
		expect(await post(bill)).toHaveProperty('redirect');
		const [statement] = await listAssociationStatements(db, 'a');
		expect(statement).toMatchObject({ allocableRecorded: 166000, allocableMissing: 0 });
		expect((await importedLines(db, 'a', statement.id))[7].costItemId).toBe(id);
		expect(await listCostItems(db, 'a', { propertyId })).toHaveLength(2);
		const [existing] = await db.select().from(costItems).where(eq(costItems.id, id));
		expect(await updateCostItem(db, contextA, id, { ...existing, amount: 122000 })).toEqual({
			ok: true
		});
		expect((await importedLines(db, 'a', statement.id))[7].costItemId).toBeNull();
		expect((await listAssociationStatements(db, 'a'))[0].allocableMissing).toBe(124000);
	});
	it('rejects switched shares, renamed duplicates, overlapping bills and excess allocations', async () => {
		expect(await post({ '0.amount': '4200,00', '0.associationTotal': '420,00' })).toMatchObject({
			fail: 400,
			data: { message: expect.stringContaining('WEG-Schlüssel') }
		});
		const shared = {
			categoryId: String(form['0.categoryId']),
			description: 'Reinigung durch Dienstleister',
			amount: 42000,
			periodStart: '2025-03-01'
		};
		const id = await seedCostItem(db, 'a', propertyId, shared);
		expect(await post()).toMatchObject({
			fail: 400,
			data: { message: expect.stringContaining('Beleg bereits') }
		});
		await deleteCostItem(db, contextA, id);
		await seedCostItem(db, 'a', propertyId, {
			...shared,
			amount: 22000,
			associationTotal: 220000,
			associationKey: 'MEA',
			associationKeyTotal: 1000,
			associationKeyShare: 100
		});
		expect(await post()).toMatchObject({
			fail: 400,
			data: { message: expect.stringContaining('übersteigen') }
		});
		expect(storage.current.files.size).toBe(0);
	});
	it('keeps only one original and one set of costs on two confirmations', async () => {
		const results = await Promise.all([post(), post()]);
		expect(results.filter((r) => 'redirect' in r)).toHaveLength(1);
		expect(results.filter((r) => 'fail' in r)).toHaveLength(1);
		expect(await listAssociationStatements(db, 'a')).toHaveLength(1);
		expect(await listCostItems(db, 'a', { propertyId })).toHaveLength(1);
		expect(storage.current.files.size).toBe(1);
	});

	it('keeps the original and the confirmed figures on the property when a Beleg moves', async () => {
		const other = await seedUnit(db, 'a', { propertyName: 'Anderes Haus' });
		await post();
		const [item] = await db.select().from(costItems);
		const [statement] = await listAssociationStatements(db, 'a');
		expect(
			await updateCostItem(db, contextA, item.id, { ...item, propertyId: other.propertyId })
		).toEqual({ ok: true });
		expect((await importedLines(db, 'a', statement.id))[0]).toMatchObject({
			amount: 42000,
			costItemId: null
		});
		expect(await listDocuments(db, 'a')).toMatchObject([{ propertyId }]);
	});

	it('removes the file if a concurrent change makes the batch fail', async () => {
		const put = storage.current.put;
		// Simulate the removal of the category after validation and before the batch.
		storage.current.put = async (...args) => {
			await put(...args);
			await db.delete(costCategories).where(eq(costCategories.id, String(form['0.categoryId'])));
		};
		expect(await post()).toMatchObject({
			fail: 400,
			data: { message: expect.stringContaining('geändert') }
		});
		expect(storage.current.files.size).toBe(0);
		expect(await listDocuments(db, 'a')).toEqual([]);
		expect(await listAssociationStatements(db, 'a')).toEqual([]);
		expect(await db.select().from(auditLog)).toEqual([]);
	});
});
