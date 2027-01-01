import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { suggestAssociation } from '#lib/domain/association-import.ts';
import { changeAssociationKey } from '#lib/server/association-keys.ts';
import {
	associationImportOptions,
	associationReview,
	importedLines,
	itemSource
} from '#lib/server/association-import.ts';
import {
	deleteAssociationStatement,
	listAssociationStatements
} from '#lib/server/association-statements.ts';
import type { Database } from '#lib/server/db/index.ts';
import {
	associationStatementLines,
	associationStatements,
	auditLog,
	costCategories,
	costItems,
	documents,
	expenses,
	properties
} from '#lib/server/db/schema.ts';
import { deleteDocument, listDocuments, updateDocumentLinks } from '#lib/server/documents.ts';
import { createExpense, updateExpense } from '#lib/server/expenses.ts';
import { exportJson } from '#lib/server/export.ts';
import {
	deleteCostItem,
	ensureDefaults,
	listCostItems,
	updateCostItem
} from '#lib/server/operating-costs.ts';
import { getProperty } from '#lib/server/properties.ts';
import { restoreExport } from '#lib/server/restore.ts';
import { approveStatement, createStatement, getStatement } from '#lib/server/statements.ts';
import { loadTaxOverview } from '#lib/server/tax.ts';
import {
	contextA,
	contextB,
	integrityProblems,
	memoryStorage,
	outcome,
	ownerA,
	routeEvent,
	seedCostItem,
	seedLease,
	seedUnit,
	testDatabase
} from '#lib/server/testing.ts';
import { actions, load } from './+page.server';
import { categoryFields, clearPreviousAgreement, reviewLine, reviewLines } from './review';

const storage = vi.hoisted(() => ({
	current: undefined as unknown as ReturnType<typeof memoryStorage>
}));
vi.mock('#lib/server/storage/index.ts', async (original) => ({
	...(await original<typeof import('#lib/server/storage/index.ts')>()),
	getStorage: async () => storage.current
}));

let db: Database;
let propertyId: string;
let unitId: string;
let form: Record<string, string | File>;
const post = (changes: typeof form = {}, id = propertyId) =>
	outcome(() => actions.default(routeEvent(db, { params: { id }, form: { ...form, ...changes } })));

beforeEach(async () => {
	storage.current = memoryStorage();
	db = await testDatabase();
	({ propertyId, unitId } = await seedUnit(db, 'a'));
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
	it('does not apply the cleaning clause to pest control just because both are BetrKV 9', async () => {
		await seedLease(db, 'a', unitId, { startDate: '2024-01-01' });
		const property = { ownershipShare: 100, ownershipShareTotal: 1000 };
		await db.update(properties).set(property).where(eq(properties.id, propertyId));
		// The lease only specifies a different share for Hausreinigung.
		expect(
			await post({
				periodStart: '2024-01-01',
				periodEnd: '2024-12-31',
				'0.description': 'Hausreinigung',
				'0.agreedKey': 'Wohnfläche',
				'0.agreedKeyShare': '200',
				'0.agreedKeyTotal': '1000'
			})
		).toHaveProperty('redirect');
		const options = await associationImportOptions(db, 'a', propertyId);
		const review = await associationReview(db, 'a', propertyId);
		const { suggestions } = suggestAssociation([
			{ page: 2, top: 0, height: 0.01, text: 'Schädlingsbekämpfung 4.200,00 420,00' }
		]);
		const data = {
			options,
			property: { ...property, id: propertyId, associationManager: 'Verwaltung' },
			review
		};
		const period = { periodStart: '2025-01-01', periodEnd: '2025-12-31' };
		const [row] = reviewLines(data, suggestions, undefined, period);
		expect(
			reviewLines(data, [{ ...suggestions[0], description: 'Hausreinigung' }], undefined, period)[0]
		).toMatchObject({
			agreedKey: 'Wohnfläche',
			agreedKeyShare: '200',
			agreedKeyTotal: '1000'
		});
		expect(row.categoryId).toBe(form['0.categoryId']);
		expect(
			await post({
				'0.description': row.description,
				'0.categoryId': row.categoryId,
				'0.allocationKeyId': row.allocationKeyId,
				'0.amount': row.amount,
				'0.laborCost': '',
				'0.associationTotal': row.associationTotal,
				'0.associationKey': row.associationKey,
				'0.associationKeyShare': row.associationKeyShare,
				'0.associationKeyTotal': row.associationKeyTotal,
				'0.agreedKey': row.agreedKey,
				'0.agreedKeyShare': row.agreedKeyShare,
				'0.agreedKeyTotal': row.agreedKeyTotal
			})
		).toHaveProperty('redirect');
		const next = await createStatement(db, contextA, {
			propertyId,
			periodStart: '2025-01-01',
			periodEnd: '2025-12-31'
		});
		if (!next.ok) throw new Error(next.message);
		const draft = (await getStatement(db, 'a', next.id))!.result;
		expect(draft.leases[0].costsTotal).toBe(42000);
	});

	it('flags a missing lease key after importing the next PDF without replacing either receipt or the approved result', async () => {
		await seedLease(db, 'a', unitId, { startDate: '2024-01-01' });
		const property = { ownershipShare: 100, ownershipShareTotal: 1000 };
		await db.update(properties).set(property).where(eq(properties.id, propertyId));
		const options = await associationImportOptions(db, 'a', propertyId);
		const { suggestions } = suggestAssociation([
			{ page: 2, top: 0, height: 0.01, text: 'Hausreinigung 7.200,00 720,00' }
		]);
		const line = reviewLine({ options, property }, suggestions[0]);
		const fields = {
			'0.description': line.description,
			'0.amount': line.amount,
			'0.associationTotal': line.associationTotal,
			'0.associationKey': line.associationKey,
			'0.associationKeyShare': line.associationKeyShare,
			'0.associationKeyTotal': line.associationKeyTotal,
			'0.agreedKey': line.agreedKey,
			'0.agreedKeyShare': line.agreedKeyShare,
			'0.agreedKeyTotal': line.agreedKeyTotal,
			'4.amount': '2.000,00',
			'6.amount': '1.980,00'
		};
		const previous = { periodStart: '2024-01-01', periodEnd: '2024-12-31' };
		expect(
			await post({
				...fields,
				...previous,
				'0.agreedKey': 'Wohnfläche',
				'0.agreedKeyShare': '50',
				'0.agreedKeyTotal': '1000'
			})
		).toHaveProperty('redirect');
		const old = await createStatement(db, contextA, { propertyId, ...previous });
		if (!old.ok) throw new Error(old.message);
		expect(
			await approveStatement(
				db,
				contextA,
				old.id,
				{ lateApprovalJustified: false, note: null },
				{ today: '2025-03-01' }
			)
		).toMatchObject({ ok: true });
		const result = async (id: string) => (await getStatement(db, 'a', id))!.result;
		const frozen = await result(old.id);
		expect(frozen.leases[0].costsTotal).toBe(36000);

		expect(await post(fields)).toHaveProperty('redirect');
		const next = await createStatement(db, contextA, {
			propertyId,
			periodStart: '2025-01-01',
			periodEnd: '2025-12-31'
		});
		if (!next.ok) throw new Error(next.message);
		const before = await db.select().from(costItems).orderBy(costItems.periodStart);
		expect(before).toMatchObject([
			{ agreedKeyShare: 50 },
			{ amount: 72000, agreedKey: null, agreedKeyShare: null, agreedKeyTotal: null }
		]);
		const current = await result(next.id);
		expect(current.leases[0].costsTotal).toBe(72000);
		expect(
			current.property.warnings.filter((row) => row.code === 'association_key_change')
		).toMatchObject([
			{
				itemId: before[1].id,
				href: '/betriebskosten/belege/' + before[1].id,
				blocking: false,
				message: expect.stringContaining(
					'Im Vorjahr galt der Schlüssel laut Mietvertrag „Wohnfläche“ (50 von 1000)'
				)
			}
		]);
		expect(await db.select().from(costItems).orderBy(costItems.periodStart)).toEqual(before);
		// The draft follows an explicit correction without carrying over the former share.
		expect(
			await updateCostItem(db, contextA, before[1].id, {
				...before[1],
				agreedKey: 'Wohnfläche',
				agreedKeyShare: 80,
				agreedKeyTotal: 1000
			})
		).toEqual({ ok: true });
		const corrected = await result(next.id);
		expect(corrected.leases[0].costsTotal).toBe(57600);
		expect(
			corrected.property.warnings.find((row) => row.code === 'association_key_change')?.message
		).toContain('80 von 1000, im Vorjahr 50 von 1000');
		expect(await result(old.id)).toEqual(frozen);
	});

	it('offers this property’s versions, validates the agreed key and saves the edited values as receipt snapshots', async () => {
		const property = (await getProperty(db, 'a', propertyId))!;
		const input = { name: 'Wohnfläche', fromYear: 2023, share: 72.3, total: 900 };
		await changeAssociationKey(db, contextA, propertyId, { action: 'create', input });
		expect(await outcome(() => load(routeEvent(db, { parent: { property } })))).toMatchObject({
			data: { associationKeys: [{ ...input, propertyId }] }
		});
		const agreed = { '0.agreedKey': 'Wohnfläche', '0.agreedKeyShare': '72,4' };
		expect(await post(agreed)).toMatchObject({ fail: 400, data: { index: 0 } });
		expect(await post({ ...agreed, '0.agreedKeyTotal': '70' })).toMatchObject({
			fail: 400,
			data: { index: 0 }
		});
		expect(await listCostItems(db, 'a')).toEqual([]);
		expect(
			await post({ ...agreed, '0.agreedKeyTotal': '920', '0.associationKeyShare': '100,01' })
		).toMatchObject({ redirect: expect.any(String) });
		expect(await listCostItems(db, 'a')).toMatchObject([
			{
				associationKey: 'MEA',
				associationKeyShare: 100.01,
				associationKeyTotal: 1000,
				associationTotal: 420000,
				agreedKey: 'Wohnfläche',
				agreedKeyShare: 72.4,
				agreedKeyTotal: 920,
				amount: 42000
			}
		]);
	});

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
		const mea = { name: 'MEA', share: 84.5, total: 1010 };
		expect(reviewLine(data, suggestions[0], mea)).toMatchObject({
			associationKeyShare: '84,5',
			associationKeyTotal: '1010'
		});
		expect(reviewLine(data, { ...suggestions[0], keyShare: 83, keyTotal: 980 }, mea)).toMatchObject(
			{
				associationKeyShare: '83',
				associationKeyTotal: '980'
			}
		);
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

	it('pre-fills only an unambiguous recurring WEG receipt and preserves manual corrections', async () => {
		const options = await associationImportOptions(db, 'a', propertyId);
		const property = (await getProperty(db, 'a', propertyId))!;
		const { suggestions } = suggestAssociation([
			{ page: 1, top: 0, height: 0.01, text: 'Gartenpflege m² 55,00 / 550,00 80,00' }
		]);
		const line = { ...suggestions[0], description: 'Gartenpflege 2026' };
		const prior = {
			id: 'prior-garden',
			propertyId,
			billingCircleId: null,
			supplier: 'Verwaltung',
			periodStart: '2025-01-01',
			periodEnd: '2025-12-31',
			amount: 5000,
			allocable: true,
			description: 'Gartenpflege 2025',
			associationTotal: 50000,
			agreedKey: 'Wohnfläche',
			agreedKeyShare: 72.3,
			agreedKeyTotal: 900,
			categoryId: reviewLine({ options, property }, line).categoryId,
			betrkvItem: 10
		};
		const period = { periodStart: '2026-01-01', periodEnd: '2026-12-31' };
		const data = { options, property, review: { existing: [prior] } };
		const empty = { agreedKey: '', agreedKeyShare: '', agreedKeyTotal: '' };
		expect(reviewLines(data, [line], undefined)[0]).toMatchObject(empty);
		expect(reviewLines(data, [line, line], undefined, period)).toMatchObject([empty, empty]);
		expect(
			reviewLines(data, [{ ...line, betrkvItem: undefined }], undefined, period)[0]
		).toMatchObject(empty);
		const withHistory = (existing: Awaited<ReturnType<typeof associationReview>>['existing']) =>
			reviewLines({ options, property, review: { existing } }, [line], undefined, period)[0];
		expect(withHistory([prior, { ...prior, id: 'second' }])).toMatchObject(empty);
		for (const change of [
			{ propertyId: 'other' },
			{ categoryId: 'other' },
			{ billingCircleId: 'other' },
			{ supplier: 'Andere Verwaltung' },
			{ periodEnd: '2025-11-30' },
			{ periodStart: '2024-01-01', periodEnd: '2024-12-31', description: 'Gartenpflege 2024' },
			{ allocable: false },
			{ associationTotal: null },
			{ agreedKeyShare: null }
		]) {
			expect(withHistory([{ ...prior, ...change }])).toMatchObject(empty);
		}
		const row = withHistory([
			prior,
			{
				...prior,
				id: 'other',
				description: 'Heckenschnitt 2025',
				agreedKey: null,
				agreedKeyShare: null,
				agreedKeyTotal: null
			}
		]);
		expect(row).toMatchObject({
			agreedKey: 'Wohnfläche',
			agreedKeyShare: '72,3',
			agreedKeyTotal: '900'
		});
		clearPreviousAgreement(row);
		expect(row).toMatchObject(empty);
		const edited = withHistory([prior]);
		edited.agreedKeyShare = '75';
		clearPreviousAgreement(edited);
		expect(edited).toMatchObject({
			agreedKey: 'Wohnfläche',
			agreedKeyShare: '75',
			agreedKeyTotal: '900'
		});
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
			associationIncome: '4321',
			'7.kind': 'associationIncome',
			'7.description': 'Waschmarkenverkäufe',
			'7.amount': '12,45',
			'7.page': '3',
			'5.amount': '-32,45',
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
			associationIncome: 1245,
			costsTotal: 168000,
			netCosts: 166755,
			computedBalance: -3245,
			settlement: -1245,
			statedBalance: -3245,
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
		expect(lines).toHaveLength(8);
		expect(lines[7]).toMatchObject({
			kind: 'associationIncome',
			amount: 1245,
			costItemId: null,
			page: 3
		});
		expect((await associationReview(db, 'a', propertyId)).previous[0].associationIncome).toBe(1245);
		expect(lines[0]).toMatchObject({ costItemId: items[0].id, page: 2 });
		expect(await itemSource(db, 'a', propertyId, items[0].id)).toEqual({
			statementId: statement.id,
			documentId: statement.documentId,
			page: 2
		});
		expect(await itemSource(db, 'b', propertyId, items[0].id)).toBeUndefined();
		expect(await importedLines(db, 'b', statement.id)).toEqual([]);
		const tax = await loadTaxOverview(db, 'a', property, 2025);
		expect(tax.incomeTotal).toBe(0);
		expect(tax.findings).toContainEqual({
			code: 'association-income',
			message: expect.stringContaining('12,45')
		});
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
		expect(await listAssociationStatements(restored, 'b')).toMatchObject([
			{ associationIncome: 1245, computedBalance: -3245 }
		]);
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

	it('checks income server-side and never accepts tenant receipts on income lines', async () => {
		const income = {
			'7.kind': 'associationIncome',
			'7.description': 'Habenzinsen',
			'7.amount': '5,00',
			'5.amount': '-25,00',
			count: '10',
			'8.kind': 'checkIncome',
			'8.description': 'Summe Erträge',
			'8.amount': '5,00',
			'9.kind': 'checkNetTotal',
			'9.description': 'Abrechnungssumme',
			'9.amount': '1.675,00'
		};
		const invalid: (typeof form)[] = [
			{ '7.createItem': 'on' },
			{ '7.existingId': crypto.randomUUID() },
			{ '7.amount': '-5,00' },
			{ '8.amount': '0,00' },
			{ '9.amount': '1.680,00' },
			{ '5.amount': '-20,00' }
		];
		for (const change of invalid) {
			expect(await post({ ...income, ...change })).toMatchObject({ fail: 400 });
		}
		expect(await post(income)).toHaveProperty('redirect');
		const [statement] = await listAssociationStatements(db, 'a');
		expect(statement).toMatchObject({
			associationIncome: 500,
			computedBalance: -2500,
			allocableMissing: 0
		});
		expect(await listCostItems(db, 'a')).toHaveLength(1);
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
	it('allows >1 EUR WEG key deviations and rejects renamed duplicates, overlapping bills and excess allocations', async () => {
		expect(await post({ '0.associationTotal': '420,00' })).toHaveProperty('redirect');
		await db.delete(associationStatementLines);
		await db.delete(associationStatements);
		await db.delete(costItems);
		await db.delete(documents);
		storage.current.files.clear();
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

	it('allows creating a separate Beleg instead of linking a matching heating bill and unlinks document on property move', async () => {
		const other = await seedUnit(db, 'a', { propertyName: 'Zweites Haus' });
		const options = await associationImportOptions(db, 'a', propertyId);
		const heat = options.categories.find((c) => c.betrkvItem === 4)!;
		const hotWater = options.categories.find((c) => c.betrkvItem === 5)!;
		const existingId = await seedCostItem(db, 'a', propertyId, {
			categoryId: hotWater.id,
			description: 'Warmwasser 2025',
			amount: 124000,
			periodStart: '2025-01-01',
			periodEnd: '2025-12-31'
		});
		const bill = {
			...form,
			'0.createItem': '',
			'4.amount': '4.180,00',
			'6.amount': '4.160,00',
			'7.kind': 'allocableCosts',
			'7.description': 'Heizkosten laut WEG',
			'7.amount': '1.240,00',
			'7.createItem': 'on',
			'7.categoryId': heat.id,
			'7.allocationKeyId': heat.allocationKeyId!,
			'7.associationTotal': '12.400,00',
			'7.associationKey': 'MEA',
			'7.associationKeyShare': '100',
			'7.associationKeyTotal': '1000',
			'8.kind': 'allocableCosts',
			'8.description': 'Warmwasser laut WEG',
			'8.amount': '1.240,00',
			'8.existingId': existingId,
			count: '9'
		};
		expect(await post(bill)).toHaveProperty('redirect');
		const [statement] = await listAssociationStatements(db, 'a');
		expect((await importedLines(db, 'a', statement.id))[7].costItemId).not.toBe(existingId);
		expect((await importedLines(db, 'a', statement.id))[8].costItemId).toBe(existingId);
		expect(await listCostItems(db, 'a', { propertyId })).toHaveLength(2);
		expect(statement.documentId).toBeTruthy();

		// Changing the original PDF's property clears associationStatements.documentId without deleting either row.
		expect(
			await updateDocumentLinks(db, contextA, statement.documentId!, {
				propertyId: other.propertyId
			})
		).toEqual({ ok: true });
		const [updatedStatement] = await listAssociationStatements(db, 'a');
		expect(updatedStatement.documentId).toBeNull();
		expect(await listDocuments(db, 'a')).toMatchObject([{ propertyId: other.propertyId }]);
		expect(await integrityProblems(db)).toEqual([]);
	});

	it('returns the WEG PDF source link for a linked Messdienst heating bill without associationTotal', async () => {
		const options = await associationImportOptions(db, 'a', propertyId);
		const heat = options.categories.find((c) => c.betrkvItem === 4)!;
		const existingId = await seedCostItem(db, 'a', propertyId, {
			categoryId: heat.id,
			description: 'Messdienst 2025',
			amount: 124000,
			periodStart: '2025-01-01',
			periodEnd: '2025-12-31'
		});
		const bill = {
			...form,
			'0.createItem': '',
			'4.amount': '2.940,00',
			'6.amount': '2.920,00',
			'7.kind': 'allocableCosts',
			'7.description': 'Heizkosten',
			'7.amount': '1.240,00',
			'7.existingId': existingId,
			count: '8'
		};
		expect(await post(bill)).toHaveProperty('redirect');
		const [statement] = await listAssociationStatements(db, 'a');
		expect(await itemSource(db, 'a', propertyId, existingId)).toMatchObject({
			statementId: statement.id,
			documentId: statement.documentId
		});
	});

	it('keeps WEG original PDFs intact and valid when a linked cost item or expense moves or is deleted', async () => {
		const other = await seedUnit(db, 'a');
		expect(await post()).toHaveProperty('redirect');
		const [statement] = await listAssociationStatements(db, 'a');
		const [item] = await listCostItems(db, 'a', { propertyId });
		const docId = statement.documentId!;

		// Link the WEG original PDF to both the cost item and a Hausgeld expense on the same property.
		const createdExpense = await createExpense(db, contextA, {
			scope: { kind: 'property', id: propertyId },
			date: '2025-12-01',
			amount: 168000,
			category: 'association_fee',
			description: 'Hausgeld',
			serviceProviderId: null
		});
		if (!createdExpense.ok) throw new Error(createdExpense.reason);
		expect(
			await updateDocumentLinks(db, contextA, docId, {
				propertyId,
				costItemId: item.id,
				expenseId: createdExpense.id
			})
		).toEqual({ ok: true });

		// Moving the cost item to another property keeps the WEG original PDF at the old property and drops costItemId.
		expect(
			await updateCostItem(db, contextA, item.id, {
				...item,
				propertyId: other.propertyId,
				billingCircleId: null
			})
		).toEqual({ ok: true });
		expect(await listDocuments(db, 'a')).toMatchObject([
			{ id: docId, propertyId, costItemId: null, expenseId: createdExpense.id }
		]);
		expect(await integrityProblems(db)).toEqual([]);

		// Moving the expense to another property must not move the WEG original PDF away from its statement.
		expect(
			await updateExpense(db, contextA, createdExpense.id, {
				scope: { kind: 'property', id: other.propertyId },
				date: '2025-12-01',
				amount: 168000,
				category: 'association_fee',
				description: 'Hausgeld',
				serviceProviderId: null
			})
		).toBe('updated');
		expect(await listDocuments(db, 'a')).toMatchObject([{ id: docId, propertyId }]);
		expect(await integrityProblems(db)).toEqual([]);

		// Re-link the WEG original PDF solely to a new cost item on propertyId, then delete that cost item:
		// the WEG original PDF must survive instead of being deleted with ownReceipts.
		const options = await associationImportOptions(db, 'a', propertyId);
		const cat = options.categories.find((c) => c.betrkvItem === 9)!;
		const secondItemId = await seedCostItem(db, 'a', propertyId, {
			categoryId: cat.id,
			description: 'Hausreinigung 2',
			amount: 10000,
			periodStart: '2025-01-01',
			periodEnd: '2025-12-31'
		});
		expect(
			await updateDocumentLinks(db, contextA, docId, {
				propertyId,
				costItemId: secondItemId,
				expenseId: null
			})
		).toEqual({ ok: true });
		expect(await deleteCostItem(db, contextA, secondItemId)).toBe('deleted');
		expect(await listDocuments(db, 'a')).toMatchObject([
			{ id: docId, propertyId, costItemId: null }
		]);
		expect((await listAssociationStatements(db, 'a'))[0].documentId).toBe(docId);
		expect(await integrityProblems(db)).toEqual([]);
	});

	it('refuses viewers on both load and submit', async () => {
		const property = (await getProperty(db, 'a', propertyId))!;
		const viewer = { ...ownerA, role: 'viewer' as const, id: 'viewer-a' };
		expect(
			await outcome(() => load(routeEvent(db, { parent: { property }, user: viewer })))
		).toMatchObject({ error: 403 });
		expect(
			await outcome(() =>
				actions.default(routeEvent(db, { params: { id: propertyId }, form, user: viewer }))
			)
		).toMatchObject({ error: 403 });
	});
});
