import { eq } from 'drizzle-orm';
import { mkdtemp, readFile, readdir, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { documentLinkVersion, MAX_DOCUMENT_ITEMS } from '../domain/documents';
import type { Database } from './db';
import * as batch from './db/batch';
import { deleteCostItem } from './operating-costs/cost-items';
import {
	allocationKeys,
	auditLog,
	costCategories,
	costItems,
	discardedFiles,
	documents
} from './db/schema';
import {
	MAX_ACCOUNT_DOCUMENTS,
	MAX_ACCOUNT_DOCUMENT_BYTES,
	MAX_DOCUMENT_BYTES,
	countUnassignedDocuments,
	deleteDocument,
	getDocument,
	listDocuments,
	openDocument,
	storeDocument,
	updateDocumentLinks
} from './documents';
import { createLease } from './leases';
import { openFileStorage } from './storage/fs';
import type { Storage } from './storage';
import {
	contextA,
	contextB,
	leaseInput,
	seedCostItem as seedReceiptItem,
	seedLease,
	seedTenant,
	seedUnit,
	testDatabase
} from './testing';

let db: Database;
let root: string;
let storage: Storage;

beforeEach(async () => {
	db = await testDatabase();
	root = await mkdtemp(join(tmpdir(), 'mietkartei-documents-'));
	storage = openFileStorage(root);
});

afterEach(async () => {
	await rm(root, { recursive: true, force: true });
});

const bytes = (text: string) => new TextEncoder().encode(text);
const pdf = { name: 'Mietvertrag.pdf', mimeType: 'application/pdf', bytes: bytes('%PDF-1.4 test') };

/** Every file below the storage root, as paths relative to it. */
async function storedFiles(): Promise<string[]> {
	const entries = await readdir(root, { recursive: true, withFileTypes: true });
	return entries
		.filter((entry) => entry.isFile())
		.map((entry) => join(entry.parentPath, entry.name).slice(root.length + 1))
		.sort();
}

async function exists(path: string): Promise<boolean> {
	return stat(path).then(
		() => true,
		() => false
	);
}

async function readBody(body: ReadableStream): Promise<string> {
	return new TextDecoder().decode(await new Response(body).arrayBuffer());
}

async function store(context: typeof contextA, input: Partial<typeof pdf> & { links?: object }) {
	const result = await storeDocument(db, context, { ...pdf, ...input }, { storage });
	if (!result.ok) throw new Error(`setup failed: ${result.reason}`);
	return result.id;
}

/** A cost item with the category and key it needs; returns its id. */
async function seedCostItem(db: Database, accountId: string, propertyId: string) {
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
			description: 'Grundsteuer 2025',
			periodStart: '2025-01-01',
			periodEnd: '2025-12-31',
			amount: 48000
		})
		.returning({ id: costItems.id });
	return item.id;
}

describe('storeDocument', () => {
	it('validates every assignment before writing and keeps independent category changes', async () => {
		const { propertyId } = await seedUnit(db, 'a');
		const a = await seedReceiptItem(db, 'a', propertyId),
			b = await seedReceiptItem(db, 'a', propertyId),
			c = await seedReceiptItem(db, 'a', propertyId);
		const other = await seedReceiptItem(db, 'a', (await seedUnit(db, 'a')).propertyId);
		const foreign = await seedReceiptItem(db, 'b', (await seedUnit(db, 'b')).propertyId);
		for (const bad of [a, foreign, other, 'missing']) {
			expect(
				await storeDocument(db, contextA, { ...pdf, links: { costItemIds: [a, bad] } }, { storage })
			).toEqual({ ok: false, reason: 'unknown-link' });
		}
		expect(await storedFiles()).toEqual([]);
		const id = await store(contextA, { links: { costItemIds: [a, b] } });
		const original = { links: documentLinkVersion({ costItemIds: [a, b] }), category: null };
		expect(await updateDocumentLinks(db, contextA, id, { costItemIds: [a, foreign] })).toEqual({
			ok: false,
			reason: 'unknown-link'
		});
		expect(
			await updateDocumentLinks(db, contextA, id, { costItemIds: [c, a] }, undefined, original)
		).toEqual({ ok: true });
		expect(
			await updateDocumentLinks(db, contextA, id, { costItemIds: [a] }, undefined, original)
		).toEqual({ ok: false, reason: 'stale' });
		expect(
			await updateDocumentLinks(db, contextA, id, { costItemIds: [b, a] }, 'Rechnung', original)
		).toEqual({ ok: true });
		expect(await getDocument(db, 'a', id)).toMatchObject({
			category: 'Rechnung',
			costItemId: a,
			costItemIds: [a, c]
		});
		expect(await listDocuments(db, 'a', { costItemId: b })).toEqual([]);
		expect(await listDocuments(db, 'b', { costItemId: c })).toEqual([]);
		await deleteDocument(db, contextA, id);
		expect(await listDocuments(db, 'a', { costItemId: c })).toEqual([]);
	});

	it('saves the full selection across query batches and refuses one more without losing links', async () => {
		const { propertyId } = await seedUnit(db, 'a');
		const ids = [];
		for (let i = 0; i < MAX_DOCUMENT_ITEMS; i++) {
			ids.push(await seedReceiptItem(db, 'a', propertyId));
		}
		const id = await store(contextA, { links: { costItemIds: ids } });
		const extra = await seedReceiptItem(db, 'a', propertyId);
		expect(await updateDocumentLinks(db, contextA, id, { costItemIds: [...ids, extra] })).toEqual({
			ok: false,
			reason: 'unknown-link'
		});
		const files = await listDocuments(db, 'a', { costItemId: ids.at(-1) });
		expect(files).toHaveLength(1);
		expect(files[0].costItemId).toBe(ids[0]);
		expect(files[0].costItemIds).toEqual([ids[0], ...ids.slice(1).sort()]);
		expect(await storedFiles()).toEqual([`a/${id}`, `a/${id}.type`]);
	});

	it('rolls back the file and all links if a cost item moves while the upload is in progress', async () => {
		const { propertyId } = await seedUnit(db, 'a');
		const other = await seedUnit(db, 'a');
		const first = await seedReceiptItem(db, 'a', propertyId);
		const second = await seedReceiptItem(db, 'a', propertyId);
		const put = storage.put.bind(storage);
		storage.put = async (...args) => {
			await put(...args);
			await db
				.update(costItems)
				.set({ propertyId: other.propertyId })
				.where(eq(costItems.id, second));
		};
		expect(
			await storeDocument(
				db,
				contextA,
				{ ...pdf, links: { costItemIds: [first, second] } },
				{ storage }
			)
		).toEqual({ ok: false, reason: 'unknown-link' });
		expect(await listDocuments(db, 'a')).toEqual([]);
		expect(await storedFiles()).toEqual([]);
	});

	it('stores the bytes, the row with its links and an audit line', async () => {
		const { propertyId, unitId } = await seedUnit(db, 'a');
		const tenantId = await seedTenant(db, 'a');
		const lease = await createLease(db, contextA, leaseInput(unitId, { tenantIds: [tenantId] }));
		if (!lease.ok) throw new Error('setup failed');
		const costItemId = await seedCostItem(db, 'a', propertyId);

		const result = await storeDocument(
			db,
			contextA,
			{
				...pdf,
				name: '  Mietvertrag.pdf ',
				links: { propertyId, unitId, leaseId: lease.id, tenantId, costItemId }
			},
			{ storage }
		);
		expect(result.ok).toBe(true);
		if (!result.ok) return;

		expect(await getDocument(db, 'a', result.id)).toMatchObject({
			accountId: 'a',
			name: 'Mietvertrag.pdf',
			mimeType: 'application/pdf',
			size: pdf.bytes.byteLength,
			storageKey: `a/${result.id}`,
			propertyId,
			unitId,
			leaseId: lease.id,
			tenantId,
			costItemId,
			uploadedBy: 'user-a'
		});
		expect(await storedFiles()).toEqual([`a/${result.id}`, `a/${result.id}.type`]);
		expect(await readFile(join(root, 'a', result.id), 'utf8')).toBe('%PDF-1.4 test');
		expect(await readFile(join(root, 'a', `${result.id}.type`), 'utf8')).toBe('application/pdf');

		// The lease logged its own creation; the upload is the only document entry.
		const audit = await db.select().from(auditLog).where(eq(auditLog.entity, 'document'));
		expect(
			audit.map((entry) => [entry.accountId, entry.entityId, entry.action, entry.summary])
		).toEqual([['a', result.id, 'upload', 'Dokument Mietvertrag.pdf hochgeladen']]);
	});

	it('falls back to a generic name and type and cuts the name at 200 characters', async () => {
		const unnamed = await store(contextA, { name: '   ', mimeType: '' });
		expect(await getDocument(db, 'a', unnamed)).toMatchObject({
			name: 'Dokument',
			mimeType: 'application/octet-stream'
		});
		const long = await store(contextA, { name: 'x'.repeat(250) });
		expect((await getDocument(db, 'a', long))!.name).toBe('x'.repeat(200));
	});

	it('rejects empty and too large files without storing anything', async () => {
		expect(
			await storeDocument(db, contextA, { ...pdf, bytes: new Uint8Array(0) }, { storage })
		).toEqual({ ok: false, reason: 'empty' });
		expect(
			await storeDocument(
				db,
				contextA,
				{ ...pdf, bytes: new Uint8Array(MAX_DOCUMENT_BYTES + 1) },
				{ storage }
			)
		).toEqual({ ok: false, reason: 'too-large' });
		expect(await storedFiles()).toEqual([]);
		expect(await db.select().from(documents)).toEqual([]);
		expect(await db.select().from(auditLog)).toEqual([]);
	});

	it('stores a file whose bytes do not match its inline type as a download only', async () => {
		const id = await store(contextA, {
			name: 'bild.png',
			mimeType: 'image/png',
			bytes: bytes('<svg/>')
		});
		expect((await getDocument(db, 'a', id))!.mimeType).toBe('application/octet-stream');
	});

	it('refuses an upload beyond the account quota and counts only the own account', async () => {
		// Rows stand in for stored files; the quota only reads the documents table.
		const row = (accountId: string, index: number, size: number) => ({
			id: `${accountId}-${index}`,
			accountId,
			name: `${index}.pdf`,
			mimeType: 'application/pdf',
			size,
			storageKey: `${accountId}/${index}`
		});
		await db.insert(documents).values(row('b', 0, MAX_ACCOUNT_DOCUMENT_BYTES));
		await db.insert(documents).values(row('a', 0, MAX_ACCOUNT_DOCUMENT_BYTES - 10));
		expect(await storeDocument(db, contextA, pdf, { storage })).toEqual({
			ok: false,
			reason: 'quota'
		});
		await db.delete(documents).where(eq(documents.accountId, 'a'));
		const many = Array.from({ length: MAX_ACCOUNT_DOCUMENTS }, (_, index) => row('a', index, 1));
		for (let start = 0; start < many.length; start += 100) {
			await db.insert(documents).values(many.slice(start, start + 100));
		}
		expect(await storeDocument(db, contextA, pdf, { storage })).toEqual({
			ok: false,
			reason: 'quota'
		});
		expect(await storedFiles()).toEqual([]);
		// Account b is at its byte limit only; a small file still fits for a.
		await db.delete(documents).where(eq(documents.accountId, 'a'));
		expect((await storeDocument(db, contextA, pdf, { storage })).ok).toBe(true);
	});

	it('refuses a link to another account and writes no object', async () => {
		const { propertyId, unitId } = await seedUnit(db, 'b');
		const tenantId = await seedTenant(db, 'b');
		const lease = await createLease(db, contextB, leaseInput(unitId));
		if (!lease.ok) throw new Error('setup failed');
		const costItemId = await seedCostItem(db, 'b', propertyId);

		for (const links of [
			{ propertyId },
			{ unitId },
			{ leaseId: lease.id },
			{ tenantId },
			{ costItemId }
		]) {
			expect(await storeDocument(db, contextA, { ...pdf, links }, { storage })).toEqual({
				ok: false,
				reason: 'unknown-link'
			});
		}
		expect(await storedFiles()).toEqual([]);
		expect(await db.select().from(documents)).toEqual([]);
	});

	it('refuses a unit or cost item of another property than the one given', async () => {
		const here = await seedUnit(db, 'a', { propertyName: 'Hier' });
		const there = await seedUnit(db, 'a', { propertyName: 'Dort' });
		const costItemId = await seedCostItem(db, 'a', there.propertyId);
		for (const links of [
			{ propertyId: here.propertyId, unitId: there.unitId },
			{ propertyId: here.propertyId, costItemId }
		]) {
			expect(await storeDocument(db, contextA, { ...pdf, links }, { storage })).toEqual({
				ok: false,
				reason: 'unknown-link'
			});
		}
		const links = { propertyId: there.propertyId, unitId: there.unitId, costItemId };
		expect((await storeDocument(db, contextA, { ...pdf, links }, { storage })).ok).toBe(true);
	});

	it('removes the object again when the row cannot be written', async () => {
		// The uploader must exist; an unknown user id makes the insert fail.
		const ghost = { accountId: 'a', userId: 'ghost' };
		await expect(storeDocument(db, ghost, pdf, { storage })).rejects.toThrow();
		expect(await storedFiles()).toEqual([]);
		expect(await db.select().from(documents)).toEqual([]);
	});
});

describe('getDocument and openDocument', () => {
	it('opens the document with its bytes for the download', async () => {
		const id = await store(contextA, {});
		const opened = await openDocument(db, 'a', id, { storage });
		expect(opened).toBeDefined();
		expect(opened!.document.id).toBe(id);
		expect(opened!.contentType).toBe('application/pdf');
		expect(opened!.size).toBe(pdf.bytes.byteLength);
		expect(await readBody(opened!.body)).toBe('%PDF-1.4 test');
	});

	it('does not open a document whose object is gone', async () => {
		const id = await store(contextA, {});
		await rm(join(root, 'a', id));
		expect(await openDocument(db, 'a', id, { storage })).toBeUndefined();
		// The row itself is still there, so the user can delete it.
		expect(await getDocument(db, 'a', id)).toBeDefined();
	});

	it('does not return a document of another account', async () => {
		const id = await store(contextB, {});
		expect(await getDocument(db, 'a', id)).toBeUndefined();
		expect(await openDocument(db, 'a', id, { storage })).toBeUndefined();
		expect(await getDocument(db, 'b', id)).toBeDefined();
	});
});

describe('listDocuments', () => {
	it('lists the documents of the account newest first, and by each link kind', async () => {
		const { propertyId, unitId } = await seedUnit(db, 'a');
		const tenantId = await seedTenant(db, 'a');
		const lease = await createLease(db, contextA, leaseInput(unitId, { tenantIds: [tenantId] }));
		if (!lease.ok) throw new Error('setup failed');
		const costItemId = await seedCostItem(db, 'a', propertyId);

		const older = await store(contextA, { name: 'Alt.pdf', links: { propertyId, unitId } });
		const newer = await store(contextA, {
			name: 'Neu.pdf',
			links: { leaseId: lease.id, tenantId, costItemId }
		});
		const loose = await store(contextA, { name: 'Lose.pdf' });
		await db
			.update(documents)
			.set({ createdAt: new Date('2025-01-01T00:00:00Z') })
			.where(eq(documents.id, older));
		await db
			.update(documents)
			.set({ createdAt: new Date('2025-03-01T00:00:00Z') })
			.where(eq(documents.id, newer));
		await db
			.update(documents)
			.set({ createdAt: new Date('2025-02-01T00:00:00Z') })
			.where(eq(documents.id, loose));

		const ids = (rows: { id: string }[]) => rows.map((row) => row.id);
		expect(ids(await listDocuments(db, 'a'))).toEqual([newer, loose, older]);
		expect(ids(await listDocuments(db, 'a', { propertyId }))).toEqual([older]);
		expect(ids(await listDocuments(db, 'a', { unitId }))).toEqual([older]);
		expect(ids(await listDocuments(db, 'a', { leaseId: lease.id }))).toEqual([newer]);
		expect(ids(await listDocuments(db, 'a', { tenantId }))).toEqual([newer]);
		expect(ids(await listDocuments(db, 'a', { costItemId }))).toEqual([newer]);
		expect(ids(await listDocuments(db, 'a', { propertyId, leaseId: lease.id }))).toEqual([]);
	});

	it('does not list documents of another account', async () => {
		const { propertyId } = await seedUnit(db, 'b');
		await store(contextB, { links: { propertyId } });
		await store(contextA, {});
		expect(await listDocuments(db, 'a')).toHaveLength(1);
		expect(await listDocuments(db, 'a', { propertyId })).toEqual([]);
		expect(await listDocuments(db, 'b')).toHaveLength(1);
	});
});

describe('deleteDocument', () => {
	it('removes the row, keeps the file as discarded, and logs it', async () => {
		const id = await store(contextA, { name: 'Beleg.pdf' });
		expect(await deleteDocument(db, contextA, id, { storage })).toBe(true);
		expect(await getDocument(db, 'a', id)).toBeUndefined();
		// The file stays until purgeDiscarded, TRASH_DAYS later.
		expect(await storedFiles()).toEqual([`a/${id}`, `a/${id}.type`]);
		expect(await db.select().from(discardedFiles)).toEqual([
			expect.objectContaining({ storageKey: `a/${id}` })
		]);

		const audit = await db.select().from(auditLog).where(eq(auditLog.action, 'delete'));
		expect(audit).toMatchObject([
			{
				entity: 'document',
				entityId: id,
				summary: 'Dokument Beleg.pdf gelöscht',
				actorName: 'a@example.org'
			}
		]);
		expect(await deleteDocument(db, contextA, id)).toBe(false);
	});

	it.each(['file', 'item'])(
		'does not log a file deletion when a second link arrives during %s deletion',
		async (target) => {
			const { propertyId } = await seedUnit(db, 'a');
			const first = await seedReceiptItem(db, 'a', propertyId);
			const second = await seedReceiptItem(db, 'a', propertyId);
			const id = await store(contextA, { links: { costItemId: first } });
			const run = batch.runBatch;
			const spy = vi
				.spyOn(batch, 'runBatch')
				.mockImplementationOnce(async (database, statements) => {
					expect(
						await updateDocumentLinks(db, contextA, id, { costItemIds: [first, second] })
					).toEqual({ ok: true });
					return run(database, statements);
				});
			try {
				const result =
					target === 'file'
						? await deleteDocument(db, contextA, id, { onlyItem: first })
						: await deleteCostItem(db, contextA, first);
				expect((await getDocument(db, 'a', id))?.costItemIds).toEqual(
					target === 'file' ? [first, second] : [second]
				);
				expect(await db.select().from(discardedFiles)).toEqual([]);
				const log = await db.select().from(auditLog).where(eq(auditLog.entityId, id));
				expect(log.map((entry) => entry.action)).not.toContain('delete');
				expect(result).toBe(target === 'file' ? false : 'deleted');
			} finally {
				spy.mockRestore();
			}
		}
	);

	it('does not delete a document of another account', async () => {
		const id = await store(contextB, {});
		expect(await deleteDocument(db, contextA, id, { storage })).toBe(false);
		expect(await getDocument(db, 'b', id)).toBeDefined();
		expect(await exists(join(root, 'b', id))).toBe(true);
		expect(await db.select().from(auditLog).where(eq(auditLog.accountId, 'a'))).toEqual([]);
	});
});

describe('storeDocument with an id of the caller', () => {
	it('keeps the file of the first call when a retry with the same id fails', async () => {
		const id = '7d4f7c55-2a51-4d7c-9a0e-3c1f5b2b8e10';
		expect(await storeDocument(db, contextA, { ...pdf, id }, { storage })).toEqual({
			ok: true,
			id
		});
		const before = await storedFiles();
		await expect(
			storeDocument(db, contextA, { ...pdf, id, bytes: bytes('%PDF-1.4 other') }, { storage })
		).rejects.toThrow();
		expect(await storedFiles()).toEqual(before);
		const opened = await openDocument(db, 'a', id, { storage });
		expect(await readBody(opened!.body)).toBe('%PDF-1.4 test');
	});
});

describe('updateDocumentLinks', () => {
	it('checks the previous category inside the write batch when two requests race', async () => {
		const id = await store(contextA, {});
		const attempts = await Promise.all(
			['Vertrag', 'Beleg'].map((category) => updateDocumentLinks(db, contextA, id, {}, category))
		);
		expect(attempts).toContainEqual({ ok: true });
		expect(attempts).toContainEqual({ ok: false, reason: 'stale' });
		expect(await getDocument(db, 'a', id)).toMatchObject({
			category: attempts[0].ok ? 'Vertrag' : 'Beleg'
		});
	});

	it('replaces the links and refuses rows of another account', async () => {
		const { propertyId } = await seedUnit(db, 'a');
		const id = await store(contextA, {});
		expect(await listDocuments(db, 'a', { unassigned: true })).toHaveLength(1);
		expect(await countUnassignedDocuments(db, 'a')).toBe(1);
		expect(await updateDocumentLinks(db, contextA, id, { propertyId })).toEqual({ ok: true });
		expect(await countUnassignedDocuments(db, 'a')).toBe(0);
		const foreign = await seedUnit(db, 'b');
		expect(await updateDocumentLinks(db, contextA, id, { propertyId: foreign.propertyId })).toEqual(
			{ ok: false, reason: 'unknown-link' }
		);
		expect(await updateDocumentLinks(db, contextB, id, {})).toEqual({
			ok: false,
			reason: 'missing'
		});
		expect(await updateDocumentLinks(db, contextA, id, {})).toEqual({ ok: true });
		expect(await getDocument(db, 'a', id)).toMatchObject({ propertyId: null });
	});

	it('stops sharing a document with tenants once it leaves their lease', async () => {
		const { unitId, propertyId } = await seedUnit(db, 'a');
		const second = await seedUnit(db, 'a', { name: 'OG' });
		const lease = { id: await seedLease(db, 'a', unitId) };
		const other = { id: await seedLease(db, 'a', second.unitId) };
		const id = await store(contextA, { links: { leaseId: lease.id } });
		await db.update(documents).set({ sharedWithTenant: true }).where(eq(documents.id, id));
		// Linking more to the same lease keeps the sharing.
		await updateDocumentLinks(db, contextA, id, { leaseId: lease.id, propertyId });
		expect(await getDocument(db, 'a', id)).toMatchObject({ sharedWithTenant: true });
		await updateDocumentLinks(db, contextA, id, { leaseId: other.id });
		expect(await getDocument(db, 'a', id)).toMatchObject({
			leaseId: other.id,
			sharedWithTenant: false
		});
	});
});
