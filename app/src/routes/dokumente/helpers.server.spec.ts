import { describe, expect, it } from 'vitest';
import { today } from '#lib/dates.ts';
import {
	allocationKeys,
	costCategories,
	costItems,
	documents,
	expenses
} from '#lib/server/db/schema.ts';
import { createLease } from '#lib/server/leases.ts';
import {
	contextA,
	contextB,
	leaseInput,
	seedTenant,
	seedUnit,
	testDatabase
} from '#lib/server/testing.ts';
import { documentRow, loadDocumentLinkOptions } from './helpers.server';

async function seedCostItem(
	db: Awaited<ReturnType<typeof testDatabase>>,
	accountId: string,
	propertyId: string,
	description: string
) {
	const [category] = await db
		.insert(costCategories)
		.values({ accountId, name: 'Grundsteuer', betrkvItem: 1 })
		.returning({ id: costCategories.id });
	const [key] = await db
		.insert(allocationKeys)
		.values({ accountId, name: 'Wohnfläche', kind: 'area' })
		.returning({ id: allocationKeys.id });
	const [item] = await db
		.insert(costItems)
		.values({
			accountId,
			propertyId,
			categoryId: category.id,
			allocationKeyId: key.id,
			description,
			periodStart: '2025-01-01',
			periodEnd: '2025-12-31',
			amount: 48000
		})
		.returning({ id: costItems.id });
	return item.id;
}

describe('loadDocumentLinkOptions', () => {
	it('lists properties, units, leases with tenants, tenants and cost items as labels', async () => {
		const db = await testDatabase();
		const { propertyId, unitId } = await seedUnit(db, 'a', {
			propertyName: 'Lindenstraße 4',
			name: 'EG links'
		});
		const tenantId = await seedTenant(db, 'a', { firstName: 'Erika', lastName: 'Mustermann' });
		const lease = await createLease(db, contextA, leaseInput(unitId, { tenantIds: [tenantId] }));
		if (!lease.ok) throw new Error('setup failed');
		const costItemId = await seedCostItem(db, 'a', propertyId, 'Grundsteuer 2025');

		expect(await loadDocumentLinkOptions(db, 'a')).toEqual({
			properties: [{ id: propertyId, label: 'Lindenstraße 4' }],
			units: [{ id: unitId, label: 'EG links · Lindenstraße 4', propertyId }],
			leases: [{ id: lease.id, label: 'EG links · Lindenstraße 4 · Erika Mustermann' }],
			tenants: [{ id: tenantId, label: 'Erika Mustermann' }],
			costItems: [
				{
					id: costItemId,
					label: expect.stringContaining(
						'Grundsteuer 2025 · Lindenstraße 4 · 01.01.2025 – 31.12.2025'
					)
				}
			],
			expenses: []
		});
	});

	it('offers the expenses of the last three years and older ones a document names', async () => {
		const db = await testDatabase();
		const year = Number(today().slice(0, 4));
		const expense = (id: string, date: string, amount: number, description: string) => ({
			id,
			accountId: 'a',
			date,
			amount,
			category: 'maintenance' as const,
			description
		});
		await db
			.insert(expenses)
			.values([
				expense('e1', `${year - 2}-05-02`, 24000, 'Heizungswartung'),
				expense('e2', `${year}-01-15`, 9800, 'Schornsteinfeger'),
				expense('old', `${year - 5}-03-01`, 5000, 'Alt'),
				expense('linked', `${year - 6}-03-01`, 7000, 'Alt mit Beleg')
			]);
		await db.insert(documents).values({
			id: 'd1',
			accountId: 'a',
			name: 'Rechnung.pdf',
			mimeType: 'application/pdf',
			size: 1,
			storageKey: 'a/d1',
			expenseId: 'linked'
		});
		expect((await loadDocumentLinkOptions(db, 'a')).expenses).toEqual([
			{
				id: 'e2',
				label: `15.01.${year} · Schornsteinfeger · 98,00\u00a0€`,
				href: `/auswertung/ausgaben?jahr=${year}&bearbeiten=e2`
			},
			{
				id: 'e1',
				label: `02.05.${year - 2} · Heizungswartung · 240,00\u00a0€`,
				href: `/auswertung/ausgaben?jahr=${year - 2}&bearbeiten=e1`
			},
			{
				id: 'linked',
				label: `01.03.${year - 6} · Alt mit Beleg · 70,00\u00a0€`,
				href: `/auswertung/ausgaben?jahr=${year - 6}&bearbeiten=linked`
			}
		]);
	});

	it('labels a lease without tenants by unit and property alone', async () => {
		const db = await testDatabase();
		const { unitId } = await seedUnit(db, 'a', { propertyName: 'Haus', name: 'DG' });
		const lease = await createLease(db, contextA, leaseInput(unitId));
		if (!lease.ok) throw new Error('setup failed');
		expect((await loadDocumentLinkOptions(db, 'a')).leases).toEqual([
			{ id: lease.id, label: 'DG · Haus' }
		]);
	});

	it('does not leak into another account', async () => {
		const db = await testDatabase();
		const { propertyId, unitId } = await seedUnit(db, 'b');
		const tenantId = await seedTenant(db, 'b');
		const lease = await createLease(db, contextB, leaseInput(unitId, { tenantIds: [tenantId] }));
		if (!lease.ok) throw new Error('setup failed');
		await seedCostItem(db, 'b', propertyId, 'Fremd');

		expect(await loadDocumentLinkOptions(db, 'a')).toEqual({
			properties: [],
			units: [],
			leases: [],
			tenants: [],
			costItems: [],
			expenses: []
		});
		const own = await loadDocumentLinkOptions(db, 'b');
		expect(own.properties).toHaveLength(1);
		expect(own.leases).toHaveLength(1);
		expect(own.costItems).toEqual([
			{ id: expect.any(String), label: expect.stringContaining('Fremd ·') }
		]);
	});
});

describe('documentRow', () => {
	it('keeps what the page shows and drops the storage key', () => {
		const createdAt = new Date('2026-10-20T10:00:00Z');
		const document: typeof documents.$inferSelect = {
			id: 'd1',
			accountId: 'a',
			name: 'Mietvertrag.pdf',
			category: 'Mietvertrag',
			mimeType: 'application/pdf',
			size: 1234,
			storageKey: 'a/d1',
			letterBatchId: null,
			propertyId: 'p1',
			unitId: null,
			leaseId: 'l1',
			tenantId: null,
			costItemId: null,
			expenseId: 'e1',
			taskId: null,
			handoverId: null,
			equipmentId: null,
			uploadedBy: 'user-a',
			sharedWithTenant: false,
			contentHash: null,
			receiptDraft: null,
			invoiceNumber: null,
			invoiceKey: null,
			createdAt
		};
		expect(documentRow({ ...document, costItemIds: [] })).toEqual({
			id: 'd1',
			name: 'Mietvertrag.pdf',
			category: 'Mietvertrag',
			mimeType: 'application/pdf',
			size: 1234,
			createdAt,
			propertyId: 'p1',
			unitId: null,
			leaseId: 'l1',
			tenantId: null,
			costItemIds: [],
			costItemId: null,
			expenseId: 'e1'
		});
	});
});

describe('handover signature category restrictions', () => {
	it('refuses uploading or assigning a reserved signature category', async () => {
		const { assignDocument, uploadDocument } = await import('./helpers.server');
		const { ownerA } = await import('#lib/server/testing.ts');
		const db = await testDatabase();
		const locals = { db, user: ownerA } as unknown as App.Locals;

		const uploadForm = new FormData();
		uploadForm.set('file', new File(['png'], 'sig.png', { type: 'image/png' }));
		uploadForm.set('category', 'Unterschrift Vermieter');
		const uploadResult = await uploadDocument(
			locals,
			new Request('http://local/', { method: 'POST', body: uploadForm })
		);
		expect(uploadResult).toMatchObject({
			status: 400,
			data: { errors: { category: expect.stringContaining('Übergabeprotokoll') } }
		});

		const assignForm = new FormData();
		assignForm.set('documentId', 'doc-1');
		assignForm.set('category', 'Unterschrift Mieter');
		const assignResult = await assignDocument(
			locals,
			new Request('http://local/', { method: 'POST', body: assignForm }),
			'/dokumente'
		);
		expect(assignResult).toMatchObject({
			status: 400,
			data: { message: expect.stringContaining('Übergabeprotokoll') }
		});
	});
});
