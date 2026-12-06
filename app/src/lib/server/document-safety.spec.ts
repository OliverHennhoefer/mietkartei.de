import { beforeEach, describe, expect, it } from 'vitest';
import type { Database } from './db';
import { discardedFiles, documentBackups, documents } from './db/schema';
import { BACKUP_BATCH, backUpDocuments, purgeDiscarded } from './document-safety';
import { storeDocument } from './documents';
import { BACKUP_REFRESH_DAYS, TRASH_DAYS } from './storage';
import { contextA, memoryStorage, testDatabase } from './testing';

const day = 86_400_000;
const after = (days: number) => new Date(Date.now() + days * day);

let db: Database;
let storage: ReturnType<typeof memoryStorage>;

beforeEach(async () => {
	db = await testDatabase();
	storage = memoryStorage({ backup: true });
});

async function store(name = 'Beleg.pdf', bytes = new Uint8Array([1, 2, 3])) {
	const stored = await storeDocument(
		db,
		contextA,
		{ name, mimeType: 'application/pdf', bytes },
		{ storage }
	);
	if (!stored.ok) throw new Error(stored.reason);
	return `a/${stored.id}`;
}

describe('purgeDiscarded', () => {
	it('deletes discarded files after TRASH_DAYS and keeps those a document uses again', async () => {
		const used = await store();
		await storage.put('a/gone', new Uint8Array([1]), 'application/pdf');
		await storage.put('a/recent', new Uint8Array([1]), 'application/pdf');
		const old = after(-TRASH_DAYS - 1);
		await db
			.insert(discardedFiles)
			.values([
				{ storageKey: 'a/gone', discardedAt: old },
				{ storageKey: used, discardedAt: old },
				{ storageKey: 'a/missing', discardedAt: old },
				{ storageKey: 'a/recent' }
			]);

		expect(await purgeDiscarded(db, { storage })).toBe(2);
		expect([...storage.files.keys()].sort()).toEqual(['a/recent', used].sort());
		expect((await db.select().from(discardedFiles)).map((row) => row.storageKey)).toEqual([
			'a/recent'
		]);
	});

	it('also empties the trash of version 0.4.0', async () => {
		await storage.put('trash/a/old', new Uint8Array([1]), 'application/pdf');
		expect(await purgeDiscarded(db, { storage, now: after(TRASH_DAYS + 1) })).toBe(1);
		expect(storage.files.size).toBe(0);
	});

	it('keeps the rows when the storage fails, so the next run tries again', async () => {
		await db.insert(discardedFiles).values({ storageKey: 'a/x', discardedAt: after(-60) });
		const failing = {
			...storage,
			deleteMany: () => Promise.reject(new Error('R2 nicht erreichbar'))
		};
		await expect(purgeDiscarded(db, { storage: failing })).rejects.toThrow('R2');
		expect(await db.select().from(discardedFiles)).toHaveLength(1);
	});
});

describe('backUpDocuments', () => {
	it('copies documents without a copy, a batch at a time, without listing anything', async () => {
		const keys = [await store('1.pdf'), await store('2.pdf')];
		expect(await backUpDocuments(db, { storage })).toBe(2);
		expect([...storage.backups.keys()].sort()).toEqual(keys.sort());
		expect(await backUpDocuments(db, { storage })).toBe(0);
		expect(await db.select().from(documentBackups)).toHaveLength(2);
	});

	it('takes at most BACKUP_BATCH per run, those without a copy first', async () => {
		const aging = await store('alt.pdf');
		await db.insert(documentBackups).values({
			storageKey: aging,
			size: 3,
			copiedAt: after(-BACKUP_REFRESH_DAYS - 1)
		});
		await db.insert(documents).values(
			Array.from({ length: BACKUP_BATCH }, (_, index) => ({
				accountId: 'a',
				name: `${index}.pdf`,
				mimeType: 'application/pdf',
				size: 1,
				storageKey: `a/neu-${index}`
			}))
		);
		for (let index = 0; index < BACKUP_BATCH; index++) {
			await storage.put(`a/neu-${index}`, new Uint8Array([1]), 'application/pdf');
		}
		expect(await backUpDocuments(db, { storage })).toBe(BACKUP_BATCH);
		expect(storage.backups.has(aging)).toBe(false);
		expect(await backUpDocuments(db, { storage })).toBe(1);
		expect(storage.backups.has(aging)).toBe(true);
	});

	it('copies again after BACKUP_REFRESH_DAYS and when the size differs', async () => {
		const key = await store();
		await backUpDocuments(db, { storage });
		expect(await backUpDocuments(db, { storage, now: after(BACKUP_REFRESH_DAYS - 1) })).toBe(0);
		expect(await backUpDocuments(db, { storage, now: after(BACKUP_REFRESH_DAYS + 1) })).toBe(1);
		await db.update(documentBackups).set({ size: 1 });
		expect(await backUpDocuments(db, { storage, now: after(BACKUP_REFRESH_DAYS + 1) })).toBe(1);
		expect(storage.backups.get(key)).toHaveLength(3);
	});

	it('notes a missing file, tries it again a day later and forgets copies of deleted documents', async () => {
		await db.insert(documents).values({
			accountId: 'a',
			name: 'Ohne Datei.pdf',
			mimeType: 'application/pdf',
			size: 1,
			storageKey: 'a/ohne-datei'
		});
		await db
			.insert(documentBackups)
			.values({ storageKey: 'a/geloescht', size: 1, copiedAt: new Date() });
		expect(await backUpDocuments(db, { storage })).toBe(0);
		expect(await db.select().from(documentBackups)).toEqual([
			expect.objectContaining({ storageKey: 'a/ohne-datei', size: null })
		]);
		await storage.put('a/ohne-datei', new Uint8Array([1]), 'application/pdf');
		expect(await backUpDocuments(db, { storage, now: after(0.5) })).toBe(0);
		expect(await backUpDocuments(db, { storage, now: after(1.5) })).toBe(1);
		expect(storage.backups.has('a/ohne-datei')).toBe(true);
	});

	it('does not let missing files fill every batch', async () => {
		await db.insert(documents).values(
			Array.from({ length: BACKUP_BATCH }, (_, index) => ({
				accountId: 'a',
				name: `${index}.pdf`,
				mimeType: 'application/pdf',
				size: 1,
				storageKey: `a/fehlt-${index}`
			}))
		);
		expect(await backUpDocuments(db, { storage })).toBe(0);
		const key = await store();
		expect(await backUpDocuments(db, { storage })).toBe(1);
		expect(storage.backups.has(key)).toBe(true);
	});

	it('does nothing without a backup bucket', async () => {
		await store();
		expect(await backUpDocuments(db, { storage: memoryStorage() })).toBe(0);
		expect(await db.select().from(documentBackups)).toEqual([]);
	});

	it('records earlier copies even when a later file in the batch fails', async () => {
		const first = await store('1.pdf');
		await store('2.pdf');
		let seen = 0;
		const flaky = {
			...storage,
			async backUp(key: string) {
				seen++;
				if (seen > 1) throw new Error('R2 timeout');
				return storage.backUp!(key);
			}
		};
		await expect(backUpDocuments(db, { storage: flaky })).rejects.toThrow('R2 timeout');
		expect(await db.select().from(documentBackups)).toEqual([
			expect.objectContaining({ storageKey: first, size: 3 })
		]);
	});
});

describe('storageRowsOf', () => {
	it('deletes only exact prefix matches without treating SQL LIKE wildcards specially', async () => {
		const { storageRowsOf } = await import('./document-safety');
		const { runBatch } = await import('./db/batch');
		await db
			.insert(discardedFiles)
			.values([{ storageKey: 'a_1/doc' }, { storageKey: 'ax1/doc' }, { storageKey: 'a_10/doc' }]);
		await db.insert(documentBackups).values([
			{ storageKey: 'a_1/doc', size: 1, copiedAt: new Date() },
			{ storageKey: 'ax1/doc', size: 1, copiedAt: new Date() }
		]);
		await runBatch(db, storageRowsOf(db, 'a_1/'));
		expect((await db.select().from(discardedFiles)).map((row) => row.storageKey).sort()).toEqual([
			'a_10/doc',
			'ax1/doc'
		]);
		expect((await db.select().from(documentBackups)).map((row) => row.storageKey)).toEqual([
			'ax1/doc'
		]);
		expect(() => storageRowsOf(db, 'a_1')).toThrow('Invalid storage prefix');
	});
});
