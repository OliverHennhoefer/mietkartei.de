import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { emptyFacts, readInvoiceXml } from '#lib/domain/invoice.ts';
import { invoiceFixture } from '#lib/domain/invoice-fixture.ts';
import { type Draft } from '#lib/domain/receipt-draft.ts';
import type { Database } from '#lib/server/db/index.ts';
import * as batch from '#lib/server/db/batch.ts';
import { deleteProperty } from '#lib/server/deletion.ts';
import {
	auditLog,
	billingCircles,
	costCategories,
	costItems,
	documents,
	expenses,
	properties
} from '#lib/server/db/schema.ts';
import {
	countReceiptDrafts,
	countUnassignedDocuments,
	getDocument,
	storeDocument,
	updateDocumentLinks
} from '#lib/server/documents.ts';
import {
	deleteCostItem,
	ensureDefaults,
	listCategories,
	listCostItems,
	updateCostItem
} from '#lib/server/operating-costs.ts';
import {
	contextA,
	integrityProblems,
	memoryStorage,
	seedCostItem,
	seedTenant,
	seedUnit,
	testDatabase
} from '#lib/server/testing.ts';
import { accept, revise } from './accept.server';
import { intake } from './intake.server';
import { review, suggest } from './suggest.server';

let db: Database;
let storage: ReturnType<typeof memoryStorage>;
let propertyId: string;
let circleId: string;

beforeEach(async () => {
	storage = memoryStorage();
	db = await testDatabase();
	({ propertyId } = await seedUnit(db, 'a'));
	await db
		.update(properties)
		.set({ street: 'Lindenstraße 4', postalCode: '10115' })
		.where(eq(properties.id, propertyId));
	await ensureDefaults(db, 'a');
	circleId = crypto.randomUUID();
	await db.insert(billingCircles).values({ id: circleId, accountId: 'a', propertyId, name: 'Hof' });
	const categories = await listCategories(db, 'a');
	const garden = categories.find((c) => c.betrkvItem === 10)!;
	await db
		.update(costCategories)
		.set({ billingCircleId: circleId })
		.where(eq(costCategories.id, garden.id));
});

async function upload(xml = invoiceFixture()) {
	const file = new File([xml], 'garten.xml', { type: 'application/xml' });
	const added = await intake(db, contextA, { file }, storage);
	if (!('id' in added)) throw Error(added.error);
	const doc = await getDocument(db, 'a', added.id);
	return { id: added.id, ...(JSON.parse(doc!.receiptDraft!) as Draft) };
}

describe('receipt inbox v1', () => {
	it('keeps the original draft when an edit or payment selection cannot be applied', async () => {
		const { id, revision, fields } = await upload();
		for (const change of [
			{ total: '0,00' },
			{ propertyId: '' },
			{ invoiceDate: '' },
			{ periodStart: '' },
			{ periodEnd: '' },
			{ supplier: '' },
			{ periodEnd: '2024-12-31' },
			{ billingCircleId: 'removed' }
		]) {
			expect(await accept(db, contextA, id, revision, { ...fields, ...change })).toHaveProperty(
				'error'
			);
		}
		expect(
			await accept(db, contextA, id, revision, fields, { payments: ['unavailable'] })
		).toMatchObject({
			error: expect.stringContaining('Zahlung')
		});
		const edited = { ...fields, invoiceDate: '2099-01-31' };
		expect((await review(db, 'a', edited, id)).warnings.join(' ')).toContain('Zukunft');
		expect(await revise(db, contextA, id, revision, edited)).toHaveProperty('id');
		expect(await revise(db, contextA, id, revision, null)).toHaveProperty('error');
		expect(await accept(db, contextA, id, revision, fields)).toHaveProperty('error');
		expect(await countReceiptDrafts(db, 'a')).toBe(1);
		expect(await listCostItems(db, 'a')).toEqual([]);
	});

	it('rejects unusable originals before creating any draft', async () => {
		for (const file of [
			new File([], 'empty.pdf'),
			new File(['<broken'], 'bad.xml'),
			new File([new Uint8Array(10 * 1024 * 1024 + 1)], 'large.pdf')
		]) {
			expect(await intake(db, contextA, { file }, storage)).toHaveProperty('error');
		}
		expect(await intake(db, contextA, {}, storage)).toHaveProperty('error');
		expect(await intake(db, contextA, { documentId: 'missing' }, storage)).toHaveProperty('error');
		expect(await countReceiptDrafts(db, 'a')).toBe(0);
	});

	it('keeps a document assigned elsewhere and checks the original even with a suggestion', async () => {
		const doc = await storeDocument(
			db,
			contextA,
			{
				name: 'scan.pdf',
				mimeType: 'application/octet-stream',
				bytes: new TextEncoder().encode('%PDF-1.6')
			},
			{ storage }
		);
		if (!doc.ok) throw Error(doc.reason);
		const input = { documentId: doc.id, suggestion: { ...emptyFacts('PDF'), total: '100,00' } };
		expect(await updateDocumentLinks(db, contextA, doc.id, { propertyId })).toEqual({ ok: true });
		expect(await intake(db, contextA, input, storage)).toHaveProperty('error');
		expect(await countReceiptDrafts(db, 'a')).toBe(0);
		expect(await updateDocumentLinks(db, contextA, doc.id, {})).toEqual({ ok: true });
		expect(await intake(db, contextA, input, storage)).toHaveProperty('id', doc.id);
		const saved = await getDocument(db, 'a', doc.id);
		expect(saved?.mimeType).toBe('application/pdf');
		expect(JSON.parse(saved!.receiptDraft!)).toMatchObject({
			fields: { propertyId, total: '100,00' }
		});
	});

	it('keeps only the tenant link when deleting the property of an accepted invoice', async () => {
		const { id, revision, fields } = await upload();
		const saved = await accept(db, contextA, id, revision, fields);
		if (!('itemId' in saved) || !saved.itemId) throw Error('Missing item');
		const tenantId = await seedTenant(db, 'a');
		expect(
			await updateDocumentLinks(db, contextA, id, {
				propertyId,
				costItemId: saved.itemId,
				tenantId
			})
		).toEqual({ ok: true });
		expect((await getDocument(db, 'a', id))?.invoiceKey).toBeTruthy();
		expect(await deleteProperty(db, contextA, propertyId, { storage })).toBe('deleted');
		expect(await getDocument(db, 'a', id)).toMatchObject({
			tenantId,
			propertyId: null,
			costItemId: null,
			invoiceKey: null,
			invoiceNumber: null
		});
		expect(await integrityProblems(db)).toEqual([]);
	});

	it('rolls back a link change if intake claimed the file between validation and the batch', async () => {
		const doc = await storeDocument(
			db,
			contextA,
			{
				name: 'garten.xml',
				mimeType: 'application/xml',
				bytes: new TextEncoder().encode(invoiceFixture())
			},
			{ storage }
		);
		if (!doc.ok) throw Error(doc.reason);
		const before = await db.select().from(auditLog);
		const run = batch.runBatch;
		const spy = vi.spyOn(batch, 'runBatch').mockImplementationOnce(async (database, statements) => {
			expect(await intake(db, contextA, { documentId: doc.id }, storage)).toHaveProperty(
				'id',
				doc.id
			);
			return run(database, statements);
		});
		try {
			expect(await updateDocumentLinks(db, contextA, doc.id, { propertyId })).toEqual({
				ok: false,
				reason: 'draft-locked'
			});
			expect(await countReceiptDrafts(db, 'a')).toBe(1);
			expect(await db.select().from(auditLog)).toEqual(before);
			expect(await integrityProblems(db)).toEqual([]);
		} finally {
			spy.mockRestore();
		}
	});

	it('uses history for a new scan without an address and keeps exact duplicates blocked', async () => {
		const first = await upload();
		const saved = await accept(db, contextA, first.id, first.revision, first.fields);
		expect(saved).toHaveProperty('itemId');
		const scan = await suggest(db, 'a', { ...emptyFacts('Scan'), supplier: first.fields.supplier });
		expect(scan.fields).toMatchObject({
			propertyId,
			description: first.fields.description,
			categoryId: first.fields.categoryId,
			billingCircleId: circleId,
			allocationKeyId: first.fields.allocationKeyId
		});
		const again = await upload(invoiceFixture() + ' ');
		const checks = await review(db, 'a', again.fields, again.id);
		expect(checks.duplicate?.id).toBe(first.id);
		expect(
			await accept(db, contextA, again.id, again.revision, again.fields, {
				confirmation: checks.confirmation
			})
		).toMatchObject({ error: expect.stringContaining('bereits übernommen') });
		expect(await listCostItems(db, 'a')).toHaveLength(1);
	});

	it.each(['unlink', 'delete', 'move'])(
		'keeps the duplicate check on the remaining receipt after %s of the first item',
		async (action) => {
			const first = await upload();
			const saved = await accept(db, contextA, first.id, first.revision, first.fields);
			if (!('itemId' in saved) || !saved.itemId) throw Error('missing item');
			const second = await seedCostItem(db, 'a', propertyId, {
				supplier: first.fields.supplier,
				amount: 6000
			});
			expect(
				await updateDocumentLinks(db, contextA, first.id, {
					propertyId,
					costItemIds: [saved.itemId, second]
				})
			).toEqual({ ok: true });

			if (action === 'unlink') {
				expect(
					await updateDocumentLinks(db, contextA, first.id, {
						propertyId,
						costItemIds: [second]
					})
				).toEqual({ ok: true });
			} else if (action === 'delete') {
				expect(await deleteCostItem(db, contextA, saved.itemId)).toBe('deleted');
			} else {
				const other = await seedUnit(db, 'a');
				const [item] = await db.select().from(costItems).where(eq(costItems.id, saved.itemId));
				expect(
					await updateCostItem(db, contextA, saved.itemId, {
						...item,
						propertyId: other.propertyId,
						billingCircleId: null,
						supplier: 'Anderer Betrieb'
					})
				).toEqual({ ok: true });
			}
			expect(await getDocument(db, 'a', first.id)).toMatchObject({
				costItemIds: [second],
				invoiceNumber: first.fields.number,
				invoiceKey: '["feingmbh","re202501"]'
			});
			// Different bytes bypass the file hash check. The supplier and number must still block it.
			const again = await upload(invoiceFixture() + ' ');
			const fields = { ...again.fields, propertyId };
			const checks = await review(db, 'a', fields, again.id);
			expect(checks.duplicate).toMatchObject({ id: first.id, item: second });
			expect(
				await accept(db, contextA, again.id, again.revision, fields, {
					confirmation: checks.confirmation
				})
			).toMatchObject({ error: expect.stringContaining('bereits übernommen'), existing: second });
			expect(await integrityProblems(db)).toEqual([]);
		}
	);

	it('keeps the original supplier on promotion until the last assignment is replaced', async () => {
		const { id, revision, fields } = await upload();
		const saved = await accept(db, contextA, id, revision, fields);
		if (!('itemId' in saved) || !saved.itemId) throw Error('missing item');
		const second = await seedCostItem(db, 'a', propertyId, { supplier: 'Anderer Betrieb' });
		const assign = (costItemIds: string[]) =>
			updateDocumentLinks(db, contextA, id, { propertyId, costItemIds });
		expect(await assign([saved.itemId, second])).toEqual({ ok: true });
		expect(await assign([second])).toEqual({ ok: true });
		const [item] = await db.select().from(costItems).where(eq(costItems.id, second));
		expect(await updateCostItem(db, contextA, second, { ...item, supplier: null })).toEqual({
			ok: true
		});
		expect(await getDocument(db, 'a', id)).toMatchObject({
			invoiceKey: '["feingmbh","re202501"]',
			invoiceNumber: fields.number
		});
		expect(await assign([saved.itemId])).toEqual({ ok: true });
		expect(await getDocument(db, 'a', id)).toMatchObject({ invoiceKey: null, invoiceNumber: null });
	});

	it('requires renewed confirmation if a duplicate arrives while the form is open', async () => {
		const first = await upload();
		const fields = { ...first.fields, invoiceDate: '2099-01-31' };
		const before = await review(db, 'a', fields, first.id);
		expect(before.warnings.join(' ')).toContain('Zukunft');
		const second = await upload(invoiceFixture() + ' ');
		const stale = await accept(db, contextA, first.id, first.revision, fields, {
			confirmation: before.confirmation
		});
		expect(stale).toMatchObject({ error: expect.stringContaining('noch einmal im Eingang') });
		expect(await revise(db, contextA, second.id, second.revision, null)).toHaveProperty('id');
		expect((await review(db, 'a', first.fields, first.id)).warnings).toEqual([]);
	});

	it('leaves the property open if two properties match the invoice address', async () => {
		await seedUnit(db, 'a', { propertyName: 'Hinterhaus' });
		const unknown = await suggest(db, 'a', readInvoiceXml(invoiceFixture('02')));
		expect(unknown.fields.propertyId).toBe('');
		expect(unknown.hints.join(' ')).toContain('nicht eindeutig');
	});

	it('accepts a draft only once when two tabs submit together', async () => {
		const { id, revision, fields } = await upload();
		const submit = () => accept(db, contextA, id, revision, fields);
		const results = await Promise.all([submit(), submit()]);
		expect(results.filter((r) => 'itemId' in r)).toHaveLength(1);
		expect(results.filter((r) => 'error' in r)).toHaveLength(1);
		expect(await listCostItems(db, 'a')).toHaveLength(1);
		expect(await integrityProblems(db)).toEqual([]);
	});

	it('applies property billingCircleId default when suggesting category by description', async () => {
		const res = await intake(
			db,
			contextA,
			{
				file: new File([invoiceFixture()], 'rechnung.xml', { type: 'application/xml' })
			},
			storage
		);
		expect('id' in res).toBe(true);
		if (!('id' in res)) return;
		const doc = await getDocument(db, 'a', res.id);
		const draft = JSON.parse(doc!.receiptDraft!) as Draft;
		expect(draft.fields.propertyId).toBe(propertyId);
		expect(draft.fields.billingCircleId).toBe(circleId);
		expect(await countReceiptDrafts(db, 'a')).toBe(1);
		expect(await countUnassignedDocuments(db, 'a')).toBe(0);
		expect(await integrityProblems(db)).toEqual([]);

		// Open receipt drafts cannot be reassigned via updateDocumentLinks.
		expect(await updateDocumentLinks(db, contextA, res.id, { propertyId })).toEqual({
			ok: false,
			reason: 'draft-locked'
		});
	});

	it('detects duplicate files, accepts atomically with payment link, allows re-import after delete', async () => {
		const xml = invoiceFixture();
		const upload = await intake(
			db,
			contextA,
			{ file: new File([xml], 'garten.xml', { type: 'application/xml' }) },
			storage
		);
		if (!('id' in upload)) throw new Error(upload.error);

		// Duplicate SHA-256 rejected.
		const dup = await intake(
			db,
			contextA,
			{ file: new File([xml], 'garten-copy.xml', { type: 'application/xml' }) },
			storage
		);
		expect('error' in dup).toBe(true);

		const expenseId = crypto.randomUUID();
		await db.insert(expenses).values({
			id: expenseId,
			accountId: 'a',
			propertyId,
			date: '2025-01-31',
			amount: 11900,
			category: 'operating_costs',
			description: 'Gartenpflege Fein GmbH'
		});

		const doc = await getDocument(db, 'a', upload.id);
		const draft = JSON.parse(doc!.receiptDraft!) as Draft;
		const accepted = await accept(db, contextA, upload.id, draft.revision, draft.fields, {
			payments: [expenseId]
		});
		expect(accepted).toMatchObject({ id: upload.id, notice: 'Beleg übernommen.' });
		if (!('itemId' in accepted) || !accepted.itemId) throw new Error('missing itemId');

		const stored = await getDocument(db, 'a', upload.id);
		expect(stored?.receiptDraft).toBeNull();
		expect(stored?.costItemId).toBe(accepted.itemId);
		expect(stored?.invoiceNumber).toBe('RE-2025-01');
		expect(stored?.invoiceKey).toBe('["feingmbh","re202501"]');
		expect(await countReceiptDrafts(db, 'a')).toBe(0);
		expect(await integrityProblems(db)).toEqual([]);

		// Updating supplier syncs invoiceKey cleanly.
		const [item] = await db.select().from(costItems).where(eq(costItems.id, accepted.itemId));
		expect(
			await updateCostItem(db, contextA, item.id, { ...item, supplier: 'Fein Neu GmbH' })
		).toEqual({ ok: true });
		expect((await getDocument(db, 'a', upload.id))?.invoiceKey).toBe('["feinneugmbh","re202501"]');

		// Clearing supplier is refused while an invoice number is linked.
		expect(await updateCostItem(db, contextA, item.id, { ...item, supplier: null })).toEqual({
			ok: false,
			reason: 'invoice-supplier'
		});

		// Deleting the cost item preserves the surviving expense receipt and clears invoiceKey/invoiceNumber.
		await db.update(documents).set({ expenseId }).where(eq(documents.id, upload.id));
		expect(await deleteCostItem(db, contextA, item.id)).toBe('deleted');
		const survivor = await getDocument(db, 'a', upload.id);
		expect(survivor).toMatchObject({
			expenseId,
			costItemId: null,
			invoiceKey: null,
			invoiceNumber: null
		});
		expect(await integrityProblems(db)).toEqual([]);

		// A fresh invoice with the same supplier+number is no longer blocked by the deleted item.
		const retry = await intake(
			db,
			contextA,
			{ file: new File([xml + ' '], 'garten-neu.xml', { type: 'application/xml' }) },
			storage
		);
		if (!('id' in retry)) throw new Error(retry.error);
		const retryDraft = JSON.parse((await getDocument(db, 'a', retry.id))!.receiptDraft!) as Draft;
		const checks = await review(db, 'a', retryDraft.fields, retry.id);
		expect(checks.duplicate).toBeUndefined();
	});

	it('takes an unassigned document into the inbox and dismisses cleanly back to Dokumente', async () => {
		const stored = await storeDocument(
			db,
			contextA,
			{
				name: 'rechnung.xml',
				mimeType: 'application/xml',
				bytes: new TextEncoder().encode(invoiceFixture())
			},
			{ storage }
		);
		if (!stored.ok) throw new Error(stored.reason);
		expect(await countUnassignedDocuments(db, 'a')).toBe(1);

		const taken = await intake(db, contextA, { documentId: stored.id }, storage);
		expect(taken).toMatchObject({ id: stored.id });
		expect(await countReceiptDrafts(db, 'a')).toBe(1);
		expect(await countUnassignedDocuments(db, 'a')).toBe(0);

		const doc = await getDocument(db, 'a', stored.id);
		const draft = JSON.parse(doc!.receiptDraft!) as Draft;
		expect(await revise(db, contextA, stored.id, draft.revision, null)).toMatchObject({
			id: stored.id,
			notice: 'Original unter Dokumente abgelegt.'
		});
		expect(await countReceiptDrafts(db, 'a')).toBe(0);
		expect(await countUnassignedDocuments(db, 'a')).toBe(1);
		expect(await listCostItems(db, 'a')).toEqual([]);
	});

	it('uses getCategoryForProperty default even when there is no prior supplier history', async () => {
		const draft = await suggest(db, 'a', {
			source: 'PDF',
			supplier: 'Neu AG',
			number: '1',
			date: '2025-05-01',
			start: '2025-04-01',
			end: '2025-04-30',
			total: '50,00',
			description: 'Gartenpflege',
			address: 'Lindenstraße 4 10115',
			evidence: [],
			warnings: []
		});
		expect(draft.fields.propertyId).toBe(propertyId);
		expect(draft.fields.billingCircleId).toBe(circleId);
	});

	it('detects supported PDF and image types from magic bytes even when File.type is missing or octet-stream', async () => {
		const pdfA = new TextEncoder().encode('%PDF-1.4\n% empty-type\n');
		const resEmpty = await intake(
			db,
			contextA,
			{ file: new File([pdfA], 'beleg-a.pdf', { type: '' }) },
			storage
		);
		expect('id' in resEmpty).toBe(true);
		if (!('id' in resEmpty)) return;
		expect((await getDocument(db, 'a', resEmpty.id))?.mimeType).toBe('application/pdf');

		const pdfB = new TextEncoder().encode('%PDF-1.4\n% octet-stream\n');
		const resOctet = await intake(
			db,
			contextA,
			{ file: new File([pdfB], 'beleg-b.pdf', { type: 'application/octet-stream' }) },
			storage
		);
		expect('id' in resOctet).toBe(true);
		if (!('id' in resOctet)) return;
		expect((await getDocument(db, 'a', resOctet.id))?.mimeType).toBe('application/pdf');

		const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x01]);
		const resPng = await intake(
			db,
			contextA,
			{ file: new File([png], 'foto.png', { type: '' }) },
			storage
		);
		expect('id' in resPng).toBe(true);
		if (!('id' in resPng)) return;
		expect((await getDocument(db, 'a', resPng.id))?.mimeType).toBe('image/png');

		const invalid = await intake(
			db,
			contextA,
			{ file: new File([new TextEncoder().encode('plain text')], 'fake.pdf', { type: '' }) },
			storage
		);
		expect('error' in invalid).toBe(true);
	});
});
