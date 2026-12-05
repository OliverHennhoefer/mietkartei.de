import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Database } from './db';
import { accounts, documents } from './db/schema';
import { createDemoData } from './demo';
import { MAX_ACCOUNT_DOCUMENT_BYTES, storeDocument } from './documents';
import { exportJson, type ExportData } from './export';
import { accountLimits, assertQuota, QUOTAS } from './quotas';
import { restoreExport } from './restore';
import { contextA, memoryStorage, testDatabase } from './testing';

// A self-hosted instance: neither HOSTED nor ACCOUNT_LIMITS, so its landlord's data may grow
// beyond the limits of the hosted variant, and an export of it comes back whole.
vi.mock('$app/env/private', async (importOriginal) => ({
	...(await importOriginal<Record<string, unknown>>()),
	HOSTED: false,
	ACCOUNT_LIMITS: false
}));

let db: Database;

beforeEach(async () => {
	db = await testDatabase();
});

describe('a self-hosted instance', () => {
	it('has no limits per account', async () => {
		expect(accountLimits()).toBe(false);
		await expect(
			assertQuota(db, 'a', 'properties', QUOTAS.properties.max + 1)
		).resolves.toBeUndefined();
	});

	it('stores documents beyond the 1 GB of the hosted variant', async () => {
		await db.insert(documents).values({
			id: 'a-0',
			accountId: 'a',
			name: 'Alt.pdf',
			mimeType: 'application/pdf',
			size: MAX_ACCOUNT_DOCUMENT_BYTES,
			storageKey: 'a/0'
		});
		const pdf = {
			name: 'Beleg.pdf',
			mimeType: 'application/pdf',
			bytes: new TextEncoder().encode('%PDF-1.4 test')
		};
		expect((await storeDocument(db, contextA, pdf, { storage: memoryStorage() })).ok).toBe(true);
	});

	it('restores an export with more than the hosted variant allows', async () => {
		const source = await testDatabase();
		const created = await createDemoData(source, contextA, { storage: memoryStorage() });
		if (!created.ok) throw new Error(created.reason);
		await source.update(accounts).set({ landlordName: 'Erika Muster' });
		let text = '';
		for await (const piece of exportJson(source, 'a')) text += piece;
		const exported = JSON.parse(text) as ExportData;
		exported.tables.documents[0].size = 2 * 1024 * 1024 * 1024;
		const [property] = exported.tables.properties;
		exported.tables.properties.push(
			...Array.from({ length: QUOTAS.properties.max }, () => ({
				...property,
				id: crypto.randomUUID()
			}))
		);
		expect(await restoreExport(db, contextA, exported)).toMatchObject({ ok: true });
	});
});
