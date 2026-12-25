import { actions as ruleActions, load as rulePage } from './regeln/+page.server';
import { actions as inboxActions, load as inboxPage } from './+page.server';
import { outcome, routeEvent } from '#lib/server/testing.ts';
import { invoiceForEdit, correctInvoice, undoAutomatic } from './correction.server';
import { assignments, preview, applySelected, outdated } from './assignments.server';
import { updateCostItem } from '#lib/server/operating-costs.ts';
import { invoiceKey } from '#lib/domain/receipt-draft.ts';
import { operatingCostStatements, costItems } from '#lib/server/db/schema.ts';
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
import { activeRules, review, suggest } from './suggest.server';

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

async function approved(month = '01', options: Parameters<typeof accept>[5] = {}) {
	const row = await upload(invoiceFixture(month));
	const accepted = await accept(db, contextA, row.id, row.revision, row.fields, options);
	if ('error' in accepted) throw new Error(accepted.error);
	return (await invoiceForEdit(db, 'a', row.id))!;
}
const ruleChange = (form: Record<string, string>) => ruleActions.change(routeEvent(db, { form }));
const business = (r: { id: string; revision: string }) => ({ id: r.id, revision: r.revision });
const xmlPanel = async (id: string) =>
	(await rulePage(routeEvent(db, { url: '/?xml=' + id })))!.auto!;
const savedPanel = async (id: string) =>
	(await rulePage(routeEvent(db, { url: '/?regel=' + id })))!;
const oneAssignment = async () => (await assignments(db, 'a'))[0];
async function expense(itemId: string) {
	await db.insert(expenses).values({
		id: 'expense',
		accountId: 'a',
		propertyId,
		costItemId: itemId,
		date: '2025-01-30',
		amount: 11900,
		category: 'operating_costs',
		description: 'Rechnung'
	});
}
describe('invoice corrections', () => {
	it('changes the invoice number, keeps links for unchanged items and checks the new duplicate key', async () => {
		const original = await approved();
		const id = original.doc.id;
		expect(await invoiceForEdit(db, 'b', id)).toBeUndefined();
		await expense(original.ids[0]);
		const panel = await inboxPage(routeEvent(db, { url: '/?rechnung=' + id }));
		const { fields, revision } = panel!.current!;
		expect(fields.positions[0].itemId).toBe(original.ids[0]);
		fields.number = 'K-001';
		fields.supplier = 'Feiner GmbH';
		const form = {
			id,
			revision,
			fields: JSON.stringify(fields),
			decision: 'correct',
			remember: 'on'
		};
		expect(await inboxActions.review(routeEvent(db, { form }))).toMatchObject({
			items: original.ids
		});
		expect(await outcome(() => inboxActions.review(routeEvent(db, { form })))).toMatchObject({
			fail: 400
		});
		expect(await getDocument(db, 'a', id)).toMatchObject({
			invoiceNumber: 'K-001',
			invoiceKey: invoiceKey(fields)
		});
		expect((await db.select().from(expenses))[0].costItemId).toBe(original.ids[0]);
		expect((await oneAssignment()).supplier).toBe('Feiner GmbH');
		const next = await approved('02');
		const conflict = { ...next.draft.fields, number: fields.number, supplier: fields.supplier };
		expect(
			await correctInvoice(db, contextA, next.doc.id, next.draft.revision, conflict, {
				confirm: true
			})
		).toHaveProperty('error');
		expect(
			await correctInvoice(db, contextB, next.doc.id, next.draft.revision, next.draft.fields, {})
		).toHaveProperty('error');
		const { id: itemId, accountId, createdAt, insurancePolicyId, ...item } = next.items[0];
		expect([accountId, createdAt, insurancePolicyId]).toHaveLength(3);
		expect(await updateCostItem(db, contextA, itemId, { ...item, supplier: 'Neu' })).toEqual({
			ok: true
		});
		expect((await getDocument(db, 'a', next.doc.id))?.invoiceKey).toBe(
			invoiceKey({ supplier: 'Neu', number: next.draft.fields.number })
		);
		expect(await updateCostItem(db, contextA, itemId, { ...item, supplier: null })).toMatchObject({
			reason: 'invoice-supplier'
		});
	});
	it('edits a whole split atomically, rejects foreign positions and permits merging it again', async () => {
		const { doc, ids, draft } = await approved();
		const apply = (d: Draft) => correctInvoice(db, contextA, doc.id, d.revision, d.fields, {});
		const first = draft.fields.positions[0];
		first.amount = '100,00';
		draft.fields.positions.push({
			...first,
			itemId: 'other',
			amount: '19,00',
			description: 'Pflege'
		});
		expect(await apply(draft)).toHaveProperty('error');
		delete draft.fields.positions[1].itemId;
		draft.fields.positions[1].amount = '19,01';
		expect(await apply(draft)).toHaveProperty('error');
		draft.fields.positions[1].amount = '19,00';
		expect(await apply(draft)).toHaveProperty('items');
		const split = (await invoiceForEdit(db, 'a', doc.id))!;
		expect(split.ids[0]).toBe(ids[0]);
		expect(split.items.map((i) => i.amount)).toEqual([10000, 1900]);
		expect(split.doc.costItemId).toBeNull();
		split.draft.fields.positions.splice(0, 1);
		split.draft.fields.positions[0].amount = '119,00';
		expect(await apply(split.draft)).toMatchObject({ items: [split.ids[1]] });
		expect(await db.select().from(receiptItems)).toHaveLength(0);
		expect(await listCostItems(db, 'a')).toHaveLength(1);
		expect((await getDocument(db, 'a', doc.id))?.costItemId).toBe(split.ids[1]);
	});
	it('requires consent to release payments and resists racing edits', async () => {
		const { ids, doc } = await approved();
		await expense(ids[0]);
		const { draft } = (await invoiceForEdit(db, 'a', doc.id))!;
		draft.fields.propertyId = (await seedUnit(db, 'a')).propertyId;
		const change = (unlink: boolean) =>
			correctInvoice(db, contextA, doc.id, draft.revision, draft.fields, { unlink });
		expect(await change(false)).toHaveProperty('error');
		const results = await Promise.all([change(true), change(true)]);
		expect(results.filter((x) => 'error' in x)).toHaveLength(1);
		expect((await db.select().from(expenses))[0]).toMatchObject({ costItemId: null, propertyId });
	});
	it('pauses and edits only future XML allocations, then undoes the automatic invoice without losing payments', async () => {
		const jan = await approved('01', { rule: true });
		const id = jan.doc.id;
		const panel = await xmlPanel(id);
		expect(panel.next).toBe('2025-02-01');
		const request = { ...business(panel), automatic: 'on', decision: 'pause' };
		await ruleChange(request);
		expect((await xmlPanel(id)).paused).toBe(true);
		expect(await outcome(() => ruleChange(request))).toMatchObject({ fail: 400 });
		const pending = await upload(invoiceFixture('02').replace('RE-2025-02', 'Testlauf'));
		expect(pending.items).toBeUndefined();
		await revise(db, contextA, pending.id, pending.revision, null);
		const categoryId = (await listCategories(db, 'a')).find((c) => c.betrkvItem === 1)!.id;
		const edit = {
			...request,
			...business(await xmlPanel(id)),
			decision: 'save',
			categoryId,
			allocationKeyId: panel.allocationKeyId
		};
		expect(await ruleChange(edit)).toHaveProperty('notice');
		await ruleChange({ ...request, ...business(await xmlPanel(id)), decision: 'resume' });
		expect((await xmlPanel(id)).paused).toBe(false);
		const feb = await upload(invoiceFixture('02'));
		expect(feb.items).toHaveLength(1);
		await expense(feb.items![0]);
		const original = (await invoiceForEdit(db, 'a', feb.id))!;
		expect(original.items[0].categoryId).toBe(categoryId);
		expect(original.doc.receiptAutomatic).toBe(true);
		expect(await undoAutomatic(db, contextA, id, jan.draft.revision)).toHaveProperty('error');
		const form = { id: feb.id, revision: original.draft.revision, decision: 'undo' };
		expect(await outcome(() => inboxActions.review(routeEvent(db, { form })))).toMatchObject({
			redirect: '/betriebskosten/belege/eingang?id=' + feb.id
		});
		expect(await undoAutomatic(db, contextA, feb.id, original.draft.revision)).toHaveProperty(
			'error'
		);
		expect((await getDocument(db, 'a', feb.id))?.receiptDraft).toContain('RE-2025-02');
		expect((await db.select().from(expenses))[0].costItemId).toBeNull();
		expect(await activeRules(db, 'a')).toHaveLength(0);
		expect((await listCostItems(db, 'a'))[0].categoryId).toBe(panel.categoryId);
	});
});
describe('assignment previews', () => {
	it('limits a bulk update to selected live rows and protects approved periods', async () => {
		const jan = await approved();
		const feb = await approved('02', {
			remember: true,
			regions: { total: { page: 1, x: 0.1, y: 0.3, w: 0.2, h: 0.08 } }
		});
		const c = (await listCategories(db, 'a')).find((t) => t.betrkvItem === 1)!;
		const r = await oneAssignment();
		const form = {
			...business(r),
			supplier: r.supplier,
			description: r.description,
			propertyId,
			categoryId: c.id,
			allocationKeyId: r.allocationKeyId,
			decision: 'save'
		};
		expect(await outcome(() => ruleChange({ ...form, categoryId: 'foreign' }))).toMatchObject({
			fail: 400
		});
		expect(await ruleChange(form)).toHaveProperty('notice');
		expect(await outcome(() => ruleChange(form))).toMatchObject({ fail: 400 });
		const updated = await oneAssignment();
		const page = await savedPanel(r.id);
		expect(page.regions?.total?.page).toBe(1);
		const first = page.past.find((i) => i.id === jan.ids[0])!;
		const second = page.past.find((i) => i.id === feb.ids[0])!;
		expect((await upload(invoiceFixture('03'))).fields.positions[0].categoryId).toBe(c.id);
		await db.insert(operatingCostStatements).values({
			accountId: 'a',
			propertyId,
			periodStart: '2025-01-01',
			periodEnd: '2025-01-31',
			status: 'approved'
		});
		expect(await applySelected(db, contextA, updated, [first.token, second.token])).toBe(outdated);
		expect(
			(await preview(db, updated)).find((row) => row.token === first.token)?.blocked
		).toBeTruthy();
		expect(
			await ruleChange({ ...business(updated), decision: 'apply', selected: second.token })
		).toHaveProperty('notice');
		expect(await applySelected(db, contextA, updated, [second.token])).toBe(outdated);
		const rows = await db.select().from(costItems);
		expect(rows.find((i) => i.id === jan.ids[0])?.categoryId).toBe(jan.items[0].categoryId);
		expect(rows.find((i) => i.id === feb.ids[0])?.categoryId).toBe(c.id);
		expect(await applySelected(db, contextB, updated, [first.token])).toBeTruthy();
		expect(await ruleChange({ ...business(updated), decision: 'pause' })).toHaveProperty('notice');
		expect(
			await ruleChange({ ...business(await oneAssignment()), decision: 'resume' })
		).toHaveProperty('notice');
		expect(
			await outcome(async () =>
				ruleChange({ ...business(await oneAssignment()), decision: 'delete' })
			)
		).toMatchObject({ redirect: '/betriebskosten/belege/eingang/regeln' });
		expect(await assignments(db, 'a')).toHaveLength(0);
	});
	it('creates a scoped rule from an earlier item and rejects stale or invalid choices', async () => {
		const { items } = await approved();
		const item = items[0];
		const page = await rulePage(routeEvent(db, { url: '/?beleg=' + item.id }));
		expect(page?.selected?.supplier).toBe(item.supplier);
		const form = {
			decision: 'save',
			supplier: item.supplier!,
			description: item.description,
			propertyId,
			categoryId: item.categoryId,
			allocationKeyId: item.allocationKeyId
		};
		expect(await outcome(() => ruleChange(form))).toHaveProperty('redirect');
		const r = await oneAssignment();
		expect(await outcome(() => ruleChange(form))).toMatchObject({ fail: 400 });
		expect(await outcome(() => ruleChange({ ...form, id: r.id, revision: 'old' }))).toMatchObject({
			fail: 400
		});
		expect(await outcome(() => ruleChange({ ...form, supplier: '' }))).toMatchObject({ fail: 400 });
	});
});

it('remembers explicit spelling corrections for scans, keeps the source and can forget them', async () => {
	const facts = {
		...readInvoiceXml(invoiceFixture()),
		source: 'Scan' as const,
		supplier: 'Fe1n GmbH',
		description: 'GartenpfIege',
		identity: ''
	};
	const input = {
		file: new File(['%PDF-1.6 Beispiel'], 'one.pdf', { type: 'application/pdf' }),
		suggestion: facts
	};
	const created = await intake(db, contextA, input, storage);
	if ('error' in created) throw new Error(created.error);
	const draft = JSON.parse((await getDocument(db, 'a', created.id))!.receiptDraft!) as Draft;
	const { fields } = draft;
	fields.supplier = 'Fein GmbH';
	const category = (await listCategories(db, 'a')).find((c) => c.betrkvItem === 1)!;
	fields.positions[0] = {
		...fields.positions[0],
		description: 'Gartenpflege',
		categoryId: category.id,
		allocationKeyId: category.allocationKeyId!
	};
	const regions = { number: { page: 1, x: 0.04, y: 0.7, w: 0.4, h: 0.1 } };
	const accepted = await accept(db, contextA, created.id, draft.revision, fields, {
		remember: true,
		regions
	});
	expect(accepted).toHaveProperty('items');
	const r = await oneAssignment();
	expect(r.recognizedSupplier).toBe(facts.supplier);
	const next = await suggest(db, 'a', facts);
	expect(next.draft.fields.supplier).toBe('Fein GmbH');
	expect(next.draft.fields.positions[0].description).toBe('Gartenpflege');
	expect(next.draft.facts.supplier).toBe('Fe1n GmbH');
	expect(next.rule).toBeUndefined();
	expect((await suggest(db, 'a', { ...facts, source: 'UBL' })).draft.fields.supplier).toBe(
		'Fe1n GmbH'
	);
	expect(
		(await suggest(db, 'a', { ...facts, address: 'Andere Straße' })).draft.fields.supplier
	).toBe('Fe1n GmbH');
	expect((await inboxPage(routeEvent(db)))?.templates).toHaveLength(1);
	expect((await savedPanel(r.id)).spelling).toContain('Fe1n');
	const form = {
		...business(r),
		decision: 'save',
		forget: 'on',
		removeRegion: 'number',
		supplier: r.supplier,
		description: r.description,
		categoryId: r.categoryId,
		allocationKeyId: r.allocationKeyId,
		propertyId
	};
	expect(await ruleChange(form)).toHaveProperty('notice');
	expect(await oneAssignment()).toMatchObject({ recognizedSupplier: null, regions: null });
	expect((await suggest(db, 'a', facts)).draft.fields.supplier).toBe('Fe1n GmbH');
});

it('restores marked regions and paused policies and rejects invalid geometry', async () => {
	const invoice = await approved('01', {
		rule: true,
		remember: true,
		regions: { date: { page: 2, x: 0.2, y: 0.3, w: 0.5, h: 0.1 } }
	});
	const auto = await xmlPanel(invoice.doc.id);
	await ruleChange({ ...business(auto), automatic: 'on', decision: 'pause' });
	let raw = '';
	for await (const part of exportJson(db, 'a')) raw += part;
	const backup = JSON.parse(raw);
	const restored = await testDatabase();
	expect(await restoreExport(restored, contextB, backup)).toMatchObject({ ok: true });
	expect((await assignments(restored, 'b'))[0].regions).toContain('date');
	expect((await activeRules(restored, 'b'))[0].policy).toContain('paused');
	backup.tables.receipt_assignments[0].regions = '{"date":{"page":-1}}';
	expect(await restoreExport(await testDatabase(), contextA, backup)).toMatchObject({
		ok: false,
		reason: 'malformed'
	});
});
