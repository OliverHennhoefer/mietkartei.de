import { beforeEach, describe, it, expect } from 'vitest';
import { eq } from 'drizzle-orm';
import { invoiceFixture } from '#lib/domain/invoice-fixture.ts';
import { readInvoiceXml } from '#lib/domain/invoice.ts';
import type { Draft } from '#lib/domain/receipt-draft.ts';
import { exportJson } from '#lib/server/export.ts';
import { restoreExport } from '#lib/server/restore.ts';
import { receiptCount, receiptPackage } from '#lib/server/statement-receipts.ts';
import { createStatement, getStatement } from '#lib/server/statements.ts';
import {
	memoryStorage,
	seedLease,
	testDatabase,
	seedUnit,
	contextA,
	contextB
} from '#lib/server/testing.ts';
import { documents, expenses, receiptItems } from '#lib/server/db/schema.ts';
import {
	deleteCostItem,
	ensureDefaults,
	listCostItems,
	listCategories
} from '#lib/server/operating-costs.ts';
import {
	getDocument,
	listDocuments,
	storeDocument,
	countReceiptDrafts
} from '#lib/server/documents.ts';
import { intake, disableRule } from './intake.server';
import { accept, revise, stale } from './accept.server';
import { activeRules, review } from './suggest.server';

let db: Awaited<ReturnType<typeof testDatabase>>;
let storage: ReturnType<typeof memoryStorage>;
let propertyId: string;
let unitId: string;
const file = (body = invoiceFixture(), name = 'eins.xml') =>
	new File([body], name, { type: 'application/xml' });
async function upload(xml?: string) {
	const result = await intake(db, contextA, { file: file(xml) }, storage);
	if ('error' in result) throw new Error(result.error);
	const doc = await getDocument(db, 'a', result.id);
	return {
		id: result.id,
		items: result.items,
		...(JSON.parse(doc!.receiptDraft ?? '{}') as Draft)
	};
}
beforeEach(async () => {
	db = await testDatabase();
	storage = memoryStorage();
	({ propertyId, unitId } = await seedUnit(db, 'a'));
	await ensureDefaults(db, 'a');
});

describe('receipt inbox', () => {
	it('keeps drafts private, recognizes renamed files per account and refuses stale submissions', async () => {
		const { id, fields, revision } = await upload();
		expect(fields.propertyId).toBe(propertyId);
		expect(await countReceiptDrafts(db, 'a')).toBe(1);
		expect(await listCostItems(db, 'a')).toEqual([]);
		expect(
			await intake(db, contextA, { file: file(invoiceFixture(), 'renamed.xml') }, storage)
		).toHaveProperty('error');
		expect(storage.files.size).toBe(1);
		expect(await intake(db, contextB, { file: file() }, storage)).toHaveProperty('id');
		expect(await accept(db, contextB, id, revision, fields, {})).toEqual({ error: stale });
		expect(await revise(db, contextA, id, revision, fields)).toHaveProperty('id');
		expect(await accept(db, contextA, id, revision, fields, {})).toEqual({ error: stale });
		const fresh = JSON.parse((await getDocument(db, 'a', id))!.receiptDraft!) as Draft;
		expect(await revise(db, contextA, id, fresh.revision, null)).toHaveProperty('id');
		expect(await countReceiptDrafts(db, 'a')).toBe(0);
		expect(await listDocuments(db, 'a', { unassigned: true })).toHaveLength(1);
	});
	it('links one already recorded payment exactly once and blocks a duplicate number', async () => {
		const { id, fields, revision } = await upload();
		await db.insert(expenses).values({
			id: 'pay',
			propertyId,
			accountId: 'a',
			amount: 11900,
			category: 'operating_costs',
			description: 'Fein GmbH',
			date: '2025-01-28'
		});
		expect((await review(db, 'a', fields, id)).payments[0].likely).toBe(true);
		expect(
			await accept(db, contextA, id, revision, fields, { payments: ['unknown'] })
		).toHaveProperty('error');
		expect(await listCostItems(db, 'a')).toHaveLength(0);
		const responses = await Promise.all(
			[1, 2].map(() => accept(db, contextA, id, revision, fields, { payments: ['pay'] }))
		);
		expect(responses.filter((r) => 'items' in r)).toHaveLength(1);
		const items = await listCostItems(db, 'a');
		expect(items).toHaveLength(1);
		expect(items[0].receipts[0]).toMatchObject({ invoiceNumber: fields.number, id });
		expect(await db.select().from(expenses)).toMatchObject([{ costItemId: items[0].id }]);
		const duplicate = await upload(invoiceFixture() + ' ');
		expect(
			await accept(db, contextA, duplicate.id, duplicate.revision, duplicate.fields, {
				confirm: true
			})
		).toHaveProperty('error');
		expect(await listCostItems(db, 'a')).toHaveLength(1);
	});
	it('validates every position and shares the original without copying or losing it when one item is deleted', async () => {
		const { id, fields, revision } = await upload();
		const first = fields.positions[0];
		const second = (await listCategories(db, 'a')).find((c) => c.betrkvItem === 1)!;
		first.amount = '100';
		fields.positions.push({
			...first,
			amount: '18,99',
			categoryId: second.id,
			description: 'Grundsteuer'
		});
		expect(await accept(db, contextA, id, revision, fields, {})).toHaveProperty('error');
		fields.positions[1].amount = '19';
		expect(
			await accept(
				db,
				contextA,
				id,
				revision,
				{ ...fields, propertyId: (await seedUnit(db, 'b')).propertyId },
				{}
			)
		).toHaveProperty('error');
		expect(await listCostItems(db, 'a')).toEqual([]);
		expect(await accept(db, contextA, id, revision, fields, {})).toHaveProperty('items');
		const items = await listCostItems(db, 'a');
		expect(items.map((i) => i.receipts[0].id)).toEqual([id, id]);
		await seedLease(db, 'a', unitId, { startDate: '2025-01-01' });
		const created = await createStatement(db, contextA, {
			propertyId,
			periodStart: '2025-01-01',
			periodEnd: '2025-12-31'
		});
		if (!created.ok) throw new Error(created.message);
		const view = await getStatement(db, 'a', created.id);
		expect(await receiptCount(db, 'a', view!.result.property.items)).toBe(1);
		const pack = await receiptPackage(db, 'a', created.id, { storage });
		expect(pack).toMatchObject({ files: 1, missing: 0 });
		await new Response(pack!.body).arrayBuffer();
		expect(await listDocuments(db, 'a', { costItemId: items[1].id })).toHaveLength(1);
		await deleteCostItem(db, contextA, items[0].id, { storage });
		expect((await listCostItems(db, 'a'))[0].receipts[0].id).toBe(id);
		expect(await db.select().from(receiptItems)).toHaveLength(1);
		await deleteCostItem(db, contextA, items[1].id, { storage });
		expect(await getDocument(db, 'a', id)).toMatchObject({ invoiceKey: null, propertyId: null });
		expect(await db.select().from(receiptItems)).toEqual([]);
		expect(storage.files.size).toBe(1);
	});
	it('advances an explicitly enabled rule only on a consecutive, otherwise identical document and can revoke it', async () => {
		const { id, revision, fields } = await upload();
		expect(await accept(db, contextA, id, revision, fields, { rule: true })).toHaveProperty(
			'items'
		);
		const feb = await upload(invoiceFixture('02'));
		expect(feb.items).toHaveLength(1);
		expect((await activeRules(db, 'a')).map((r) => r.id)).toEqual([feb.id]);
		expect(
			(await upload(invoiceFixture('03').replace('DE123456789', 'DE987654321'))).items
		).toBeUndefined();
		expect(await disableRule(db, contextB, feb.id)).toHaveProperty('error');
		expect(await disableRule(db, contextA, feb.id)).toHaveProperty('id');
		expect(
			(await upload(invoiceFixture('03').replace('RE-2025-03', 'R-03'))).items
		).toBeUndefined();
		expect(await listCostItems(db, 'a')).toHaveLength(2);
	});
	it.each([
		['missing month', invoiceFixture('03')],
		['new price', invoiceFixture('02').replaceAll('119.00', '120.00').replace('19.00', '20.00')],
		['different service', invoiceFixture('02').replace('Gartenpflege', 'Heckenschnitt')],
		['changed recipient', invoiceFixture('02').replace('Beispiel OHG', 'Käufer')],
		['different delivery', invoiceFixture('02').replace('Lindenstraße 4', 'Bergweg 4')],
		['same invoice number', invoiceFixture('02').replace('RE-2025-02', 'RE-2025-01')]
	])('requires manual review for %s', async (_, xml) => {
		const { id, revision, fields } = await upload();
		await accept(db, contextA, id, revision, fields, { rule: true });
		expect((await upload(xml)).items).toBeUndefined();
		expect(await countReceiptDrafts(db, 'a')).toBe(1);
		expect(await listCostItems(db, 'a')).toHaveLength(1);
	});
	it('rejects spoofed rule data, renamed non-invoices, linked documents and malformed XML', async () => {
		const pdf = new File(['%PDF-1.6 test'], 'a.pdf', { type: 'application/pdf' });
		const result = await intake(
			db,
			contextA,
			{ file: pdf, suggestion: readInvoiceXml(invoiceFixture()) },
			storage
		);
		if ('error' in result) throw new Error(result.error);
		const { revision, fields } = JSON.parse(
			(await getDocument(db, 'a', result.id))!.receiptDraft!
		) as Draft;
		expect(await accept(db, contextA, result.id, revision, fields, { rule: true })).toHaveProperty(
			'error'
		);
		expect(
			await intake(
				db,
				contextA,
				{ file: new File(['html'], 'file.jpg', { type: 'image/jpeg' }) },
				storage
			)
		).toHaveProperty('error');
		expect(
			await intake(db, contextA, { file: file('<!DOCTYPE fake><Invoice/>') }, storage)
		).toHaveProperty('error');
		const stored = await storeDocument(
			db,
			contextA,
			{
				name: 'via-api.xml',
				bytes: new TextEncoder().encode(invoiceFixture()),
				mimeType: 'application/xml',
				links: { propertyId }
			},
			{ storage }
		);
		if (!stored.ok) throw new Error();
		expect(await intake(db, contextA, { documentId: stored.id }, storage)).toHaveProperty('error');
		await db.update(documents).set({ propertyId: null }).where(eq(documents.id, stored.id));
		expect(await intake(db, contextA, { documentId: stored.id }, storage)).toHaveProperty(
			'id',
			stored.id
		);
		expect(storage.files.size).toBe(2);
	});
});

it('keeps receipt data and rules across an export and rejects an invalid draft before restore', async () => {
	const original = await upload();
	await accept(db, contextA, original.id, original.revision, original.fields, { rule: true });
	const pending = await upload(invoiceFixture('03'));
	let raw = '';
	for await (const part of exportJson(db, 'a')) raw += part;
	const backup = JSON.parse(raw);
	const restored = await testDatabase();
	expect(await restoreExport(restored, contextB, backup)).toMatchObject({ ok: true });
	expect(await countReceiptDrafts(restored, 'b')).toBe(1);
	expect(await getDocument(restored, 'b', pending.id)).toMatchObject({
		contentHash: expect.any(String)
	});
	expect(await activeRules(restored, 'b')).toHaveLength(1);
	expect(await activeRules(restored, 'a')).toHaveLength(0);
	backup.tables.documents[0].receiptDraft = '{}';
	expect(await restoreExport(await testDatabase(), contextA, backup)).toMatchObject({
		ok: false,
		reason: 'malformed'
	});
});

it('refuses auto acceptance when settlement information changes or another invoice overlaps', async () => {
	const payment =
		'<cac:PaymentMeans><cac:PayeeFinancialAccount><cbc:ID>TEST-A</cbc:ID></cac:PayeeFinancialAccount></cac:PaymentMeans>';
	const bill = (month: string) =>
		invoiceFixture(month).replace('</Invoice>', payment + '</Invoice>');
	const jan = await upload(bill('01'));
	await accept(db, contextA, jan.id, jan.revision, jan.fields, { rule: true });
	const feb = await upload(bill('02').replace('TEST-A', 'TEST-B'));
	expect(feb.items).toBeUndefined();
	expect(await accept(db, contextA, feb.id, feb.revision, feb.fields, {})).toHaveProperty('items');
	const duplicate = await upload(bill('02').replace('RE-2025-02', 'Feb-extra'));
	expect(duplicate.items).toBeUndefined();
	expect((await review(db, 'a', duplicate.fields, duplicate.id)).warnings.join(' ')).toContain(
		'Dublette'
	);
});
