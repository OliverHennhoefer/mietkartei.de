import { mkdtemp, readdir, rm, unlink, utimes } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Storage } from './index';
import { accountPrefix, getStorage, storageKey } from './index';

const env = vi.hoisted(() => ({ DATABASE_PATH: '/srv/mietkartei/data.db', DATA_DIR: '' }));
vi.mock('$app/env/private', () => env);

const { documentsDirectory, openFileStorage } = await import('./fs');

let root: string;
let storage: Storage;

beforeEach(async () => {
	root = await mkdtemp(join(tmpdir(), 'mietkartei-fs-'));
	storage = openFileStorage(root);
});

afterEach(async () => {
	await rm(root, { recursive: true, force: true });
	env.DATA_DIR = '';
});

async function text(body: ReadableStream) {
	return new Response(body).text();
}

describe('documentsDirectory', () => {
	it('keeps the documents next to the database unless DATA_DIR is set', () => {
		expect(documentsDirectory()).toBe('/srv/mietkartei/documents');
		env.DATA_DIR = '/volume/dokumente';
		expect(documentsDirectory()).toBe('/volume/dokumente');
	});
});

describe('openFileStorage', () => {
	it('stores a stream and reads it back with its content type and size', async () => {
		const key = storageKey('a', 'doc-1');
		await storage.put(key, new Blob(['Hallo']).stream(), 'text/plain');
		const stored = await storage.get(key);
		expect(stored).toMatchObject({ contentType: 'text/plain', size: 5 });
		expect(await text(stored!.body)).toBe('Hallo');
		expect(await storage.exists!(key)).toBe(true);
		expect(await storage.exists!(storageKey('a', 'doc-2'))).toBe(false);
		expect(await storage.get(storageKey('a', 'doc-2'))).toBeUndefined();
	});

	it('throws when the file cannot be read for another reason than being gone', async () => {
		await storage.put(storageKey('a', 'doc-1'), new Uint8Array([1]), 'text/plain');
		await expect(storage.get(storageKey('a', 'x'.repeat(300)))).rejects.toMatchObject({
			code: 'ENAMETOOLONG'
		});
		await expect(storage.exists!(storageKey('a', 'x'.repeat(300)))).rejects.toMatchObject({
			code: 'ENAMETOOLONG'
		});
	});

	it('falls back to a generic content type when its file is gone or empty', async () => {
		const key = storageKey('a', 'doc-1');
		await storage.put(key, new Uint8Array([1, 2, 3]), '');
		expect((await storage.get(key))!.contentType).toBe('application/octet-stream');
		await unlink(join(root, 'a', 'doc-1.type'));
		expect((await storage.get(key))!.contentType).toBe('application/octet-stream');
	});

	it('removes the account directory with its last file only', async () => {
		await storage.put(storageKey('a', 'doc-1'), new Uint8Array([1]), 'application/pdf');
		await storage.put(storageKey('a', 'doc-2'), new Uint8Array([2]), 'application/pdf');
		await storage.delete(storageKey('a', 'doc-1'));
		expect(await readdir(join(root, 'a'))).toEqual(['doc-2', 'doc-2.type']);
		await storage.delete(storageKey('a', 'doc-2'));
		expect(await readdir(root)).toEqual([]);
		// Deleting a missing key is fine.
		await storage.delete(storageKey('a', 'doc-3'));
	});

	it('deletes every file of an account and nothing of another', async () => {
		await storage.put(storageKey('a', 'doc-1'), new Uint8Array([1]), 'application/pdf');
		await storage.put(storageKey('b', 'doc-1'), new Uint8Array([1]), 'application/pdf');
		await storage.deletePrefix(accountPrefix('a'));
		expect(await readdir(root)).toEqual(['b']);
	});

	it('deletes many keys, missing ones too, and has no backup', async () => {
		await storage.put(storageKey('a', 'doc-1'), new Uint8Array([1]), 'application/pdf');
		await storage.put(storageKey('a', 'doc-2'), new Uint8Array([2]), 'application/pdf');
		await storage.deleteMany([storageKey('a', 'doc-1'), storageKey('a', 'missing')]);
		expect(await readdir(join(root, 'a'))).toEqual(['doc-2', 'doc-2.type']);
		expect(storage.backUp).toBeUndefined();
	});

	it('purges what version 0.4.0 moved into the trash after its time', async () => {
		await storage.put('trash/a/doc-1', new Uint8Array([1]), 'application/pdf');
		// The filesystem clock can differ from the application clock during a rollover test.
		const written = new Date('2026-12-31T23:59:59Z');
		await utimes(join(root, 'trash/a/doc-1'), written, written);
		expect(await storage.purgeTrash(written)).toBe(0);
		expect(await storage.purgeTrash(new Date('2027-01-01T00:00:00Z'))).toBe(1);
		expect(await readdir(join(root, 'trash'))).toEqual([]);
	});

	it('purges nothing without a trash', async () => {
		expect(await storage.purgeTrash(new Date())).toBe(0);
	});

	it('lists keys under a prefix, skipping .type sidecars and returning [] when missing', async () => {
		expect(await storage.listKeys(accountPrefix('missing'))).toEqual([]);
		await storage.put(storageKey('a', 'doc-1'), new Uint8Array([1]), 'application/pdf');
		await storage.put('a/sub/doc-2', new Uint8Array([2]), 'image/png');
		await storage.put(storageKey('b', 'doc-3'), new Uint8Array([3]), 'application/pdf');
		expect((await storage.listKeys(accountPrefix('a'))).sort()).toEqual(['a/doc-1', 'a/sub/doc-2']);
		await expect(storage.listKeys('a')).rejects.toThrow('Invalid storage prefix');
		await expect(storage.listKeys('./')).rejects.toThrow('Invalid storage prefix');
		await expect(storage.listKeys('../')).rejects.toThrow('Invalid storage key');
	});

	it('refuses keys and prefixes that leave the directory', async () => {
		await expect(storage.put('../outside', new Uint8Array([1]), 'text/plain')).rejects.toThrow(
			'Invalid storage key'
		);
		await expect(storage.get('a/\0doc')).rejects.toThrow('Invalid storage key');
		await expect(storage.deletePrefix('a')).rejects.toThrow('Invalid storage prefix');
		await expect(storage.deletePrefix('./')).rejects.toThrow('Invalid storage prefix');
		await expect(storage.deletePrefix('../')).rejects.toThrow('Invalid storage key');
	});
});

describe('getStorage', () => {
	it('opens the file storage of the node target once', async () => {
		const first = await getStorage();
		expect(Object.keys(first).sort()).toEqual([
			'delete',
			'deleteMany',
			'deletePrefix',
			'exists',
			'get',
			'listKeys',
			'purgeTrash',
			'put'
		]);
		expect(await getStorage()).toBe(first);
	});
});
