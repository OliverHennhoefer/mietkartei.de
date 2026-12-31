import { eq } from 'drizzle-orm';
import { strFromU8, unzipSync } from 'fflate';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { pdfText } from '../../../e2e/pdf-text';
import { statementLetter } from '../domain/statement-letter';
import { formatCents } from '../money';
import type { Database } from './db';
import { costItems, operatingCostStatements } from './db/schema';
import { storeDocument } from './documents';
import { RECEIPTS_OVERVIEW, receiptCount, receiptPackage } from './statement-receipts';
import {
	approveStatement,
	createStatement,
	getDraftLeasePreview,
	getLeaseResult,
	getStatement
} from './statements';
import {
	contextA,
	memoryStorage,
	seedCostItem,
	seedLease,
	seedUnit,
	testDatabase
} from './testing';

let db: Database;

beforeEach(async () => {
	db = await testDatabase();
	vi.useFakeTimers({ toFake: ['Date'] });
	vi.setSystemTime(new Date('2026-03-01T10:00:00Z'));
});

afterEach(() => {
	vi.useRealTimers();
});

async function seed(storage: ReturnType<typeof memoryStorage>) {
	const { propertyId, unitId } = await seedUnit(db, 'a');
	const leaseId = await seedLease(db, 'a', unitId, {
		startDate: '2025-01-01',
		letterLanguage: 'en'
	});
	const grundsteuer = await seedCostItem(db, 'a', propertyId, {
		description: 'Grundsteuer 2025',
		amount: 60000
	});
	const verwaltung = await seedCostItem(db, 'a', propertyId, {
		description: 'Kontoführung',
		amount: 12000,
		allocable: false
	});
	const store = async (name: string, costItemId: string, text: string) => {
		const stored = await storeDocument(
			db,
			contextA,
			{
				name,
				mimeType: 'application/pdf',
				bytes: new TextEncoder().encode(text),
				links: { propertyId, costItemId }
			},
			{ storage }
		);
		if (!stored.ok) throw new Error(stored.reason);
		return stored.id;
	};
	await store('Bescheid.pdf', grundsteuer, 'bescheid');
	await store('Änderung: Hebesatz.pdf', grundsteuer, 'aenderung');
	await store('Kontoauszug.pdf', verwaltung, 'privat');
	const created = await createStatement(db, contextA, {
		propertyId,
		periodStart: '2025-01-01',
		periodEnd: '2025-12-31'
	});
	if (!created.ok) throw new Error(created.message);
	return { statementId: created.id, leaseId, grundsteuer };
}

async function readStream(body: ReadableStream<Uint8Array>): Promise<Uint8Array> {
	return new Uint8Array(await new Response(body).arrayBuffer());
}

describe('receiptPackage', () => {
	it('freezes the same invoice in the preview, approved letter and ZIP without looking up later edits', async () => {
		const storage = memoryStorage();
		const { statementId, leaseId, grundsteuer } = await seed(storage);
		const overview = async () => {
			const pack = (await receiptPackage(db, 'a', statementId, { storage }))!;
			return pdfText(unzipSync(await readStream(pack.body))[RECEIPTS_OVERVIEW]);
		};
		await db
			.update(costItems)
			.set({
				periodStart: '2024-04-01',
				periodEnd: '2025-03-31',
				amount: 90000
			})
			.where(eq(costItems.id, grundsteuer));
		const preview = (await getDraftLeasePreview(db, 'a', statementId, leaseId, false))!;
		const draft = statementLetter(preview.lease, { draft: true });
		expect(draft.appendices).toHaveLength(4);
		expect(draft.watermark).toBe('ENTWURF / DRAFT');
		expect(
			await approveStatement(db, contextA, statementId, {
				lateApprovalJustified: false,
				note: null
			})
		).toMatchObject({ ok: true });
		await db
			.update(costItems)
			.set({
				periodStart: '2025-01-01',
				periodEnd: '2025-12-31',
				amount: 12345,
				description: 'Ersetzt'
			})
			.where(eq(costItems.id, grundsteuer));
		const approved = (await getLeaseResult(db, 'a', statementId, leaseId))!;
		expect(approved.costTableVersion).toBe(2);
		expect(approved.lines[0].receipt).not.toHaveProperty('description');
		expect(statementLetter(approved)).toEqual({ ...draft, watermark: undefined });
		const text = await overview();
		expect(text).toContain('Grundsteuer 2025');
		expect(text).toContain('01.04.2024');
		expect(text).toContain('31.03.2025');
		expect(text).toContain('90 von 365');
		expect(text).toContain(formatCents(90000));
		expect(text).toContain(formatCents(22192));
		expect(text).not.toMatch(/Kontoführung|Ersetzt/);

		const { property } = (await getStatement(db, 'a', statementId))!.result;
		// Earlier version 2 approvals also stored the description inside the receipt.
		for (const item of property.items) item.receipt!.description = item.description;
		await db
			.update(operatingCostStatements)
			.set({ result: JSON.stringify(property) })
			.where(eq(operatingCostStatements.id, statementId));
		expect(await overview()).toEqual(text);

		// Old approvals have the in-period amount only. They must not acquire today's dates.
		for (const item of property.items) delete item.receipt;
		await db
			.update(operatingCostStatements)
			.set({ result: JSON.stringify(property) })
			.where(eq(operatingCostStatements.id, statementId));
		const legacy = await overview();
		expect(legacy).toContain(formatCents(22192));
		expect(legacy).not.toMatch(/Rechnungs-|01\.04\.2024|Ersetzt/);
	});

	it('packs the overview and the documents of the allocable items, numbered', async () => {
		const storage = memoryStorage();
		const { statementId } = await seed(storage);
		const view = (await getStatement(db, 'a', statementId))!;
		expect(await receiptCount(db, 'a', view.result.property.items)).toBe(2);

		const receipts = (await receiptPackage(db, 'a', statementId, { storage }))!;
		expect(receipts.filename).toBe('Belege Betriebskostenabrechnung 2025 Haus.zip');
		expect(receipts).toMatchObject({ files: 2, missing: 0 });
		const files = unzipSync(await readStream(receipts.body));
		// The overview first; the Kontoführung is not allocable and stays out.
		expect(Object.keys(files)).toEqual([
			RECEIPTS_OVERVIEW,
			'01 Grundsteuer - Bescheid.pdf',
			'01-2 Grundsteuer - Änderung_ Hebesatz.pdf'
		]);
		expect(strFromU8(files['01 Grundsteuer - Bescheid.pdf'])).toBe('bescheid');
		expect(strFromU8(files[RECEIPTS_OVERVIEW].subarray(0, 5))).toBe('%PDF-');
	});

	it('names documents whose file is gone and answers undefined for another account', async () => {
		const storage = memoryStorage();
		const { statementId } = await seed(storage);
		const [first] = [...storage.files.keys()];
		storage.files.delete(first);
		const receipts = (await receiptPackage(db, 'a', statementId, { storage }))!;
		expect(receipts).toMatchObject({ files: 1, missing: 1 });
		expect(Object.keys(unzipSync(await readStream(receipts.body)))).toHaveLength(2);
		expect(await receiptPackage(db, 'b', statementId, { storage })).toBeUndefined();
	});

	it('streams via get fallback when storage has no exists() and cleans up on cancel or error', async () => {
		const storage = memoryStorage();
		const { statementId } = await seed(storage);
		const withoutExists = { ...storage, exists: undefined };
		const receipts = (await receiptPackage(db, 'a', statementId, { storage: withoutExists }))!;
		expect(receipts).toMatchObject({ files: 2, missing: 0 });
		const reader = receipts.body.getReader();
		await reader.read();
		await reader.cancel('aborted');

		const failingStorage = {
			...storage,
			get: async () => {
				throw new Error('storage down');
			}
		};
		const broken = (await receiptPackage(db, 'a', statementId, { storage: failingStorage }))!;
		await expect(readStream(broken.body)).rejects.toThrow('storage down');
	});

	it('finds the documents of a statement with more items than D1 binds parameters', async () => {
		const storage = memoryStorage();
		const { statementId } = await seed(storage);
		const view = (await getStatement(db, 'a', statementId))!;
		const many = [
			...Array.from({ length: 150 }, (_, index) => ({
				...view.result.property.items[0],
				itemId: `other-${index}`
			})),
			...view.result.property.items
		];
		expect(await receiptCount(db, 'a', many)).toBe(2);
	});
});
