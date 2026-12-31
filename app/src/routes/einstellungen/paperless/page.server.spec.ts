import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { resetAccount } from '#lib/server/accounts.ts';
import type { Database } from '#lib/server/db/index.ts';
import {
	auditLog,
	documents,
	paperlessConnections,
	paperlessImports
} from '#lib/server/db/schema.ts';
import { deleteDocument, openDocument, MAX_DOCUMENT_BYTES } from '#lib/server/documents.ts';
import { exportJson } from '#lib/server/export.ts';
import { listTags, taggedDocuments } from '#lib/server/paperless/client.ts';
import { restoreExport } from '#lib/server/restore.ts';
import {
	contextA,
	contextB,
	managerA,
	memoryStorage,
	outcome,
	routeEvent,
	seedLease,
	seedTenant,
	seedUnit,
	testDatabase
} from '#lib/server/testing.ts';
import { actions, load } from './+page.server';

const env = vi.hoisted(() => ({
	DEMO: false,
	HOSTED: false,
	ACCOUNT_LIMITS: false,
	PAPERLESS_KEY_SECRET: 'a long test-only string to seal the token',
	PAPERLESS_ALLOWED_URLS: 'https://paper.example.org/files/, http://paperless:8000'
}));
vi.mock('$app/env/private', () => env);
const storage = vi.hoisted(() => ({ current: undefined as unknown }));
vi.mock('#lib/server/storage/index.ts', async (original) => ({
	...(await original<typeof import('#lib/server/storage/index.ts')>()),
	getStorage: async () => storage.current
}));

let db: Database;
const url = 'https://paper.example.org/files';
const token = 'only-used-in-tests';
const tags = [
	{ id: 7, name: 'Miete' },
	{ id: 4, name: 'Vertrag' }
];
const pdf = '%PDF-1.7\nexample';
const row = { id: 23, title: 'Vertrag', tags: [7, 4] };
const remote = vi.fn<typeof fetch>();
const post = (action: keyof typeof actions, form: Record<string, string> = {}) =>
	outcome(() => actions[action](routeEvent(db, { form })));
const connect = () => post('connect', { url: url + '/', token });
const grab = (fields: Record<string, string> = {}) =>
	post('import', { url, tagId: '7', ...fields });
const list = (results: unknown[], next: string | null = null) => Response.json({ results, next });

beforeEach(async () => {
	env.HOSTED = false;
	env.DEMO = false;
	env.PAPERLESS_KEY_SECRET = 'a long test-only string to seal the token';
	env.PAPERLESS_ALLOWED_URLS = 'https://paper.example.org/files/, http://paperless:8000';
	storage.current = memoryStorage();
	db = await testDatabase();
	remote.mockReset();
	vi.stubGlobal('fetch', remote);
	remote.mockImplementation(async (input) => {
		const target = new URL(String(input));
		if (target.pathname.endsWith('/tags/')) return list(tags);
		if (target.pathname.endsWith('/documents/')) return list([row]);
		return new Response(pdf);
	});
});
afterEach(() => {
	vi.unstubAllGlobals();
});

it('limits pages and all actions to self-hosted owners, including when not configured', async () => {
	for (const run of [load, actions.connect, actions.disconnect, actions.import]) {
		expect(await outcome(() => run(routeEvent(db, { user: managerA })))).toMatchObject({
			error: 403
		});
		env.HOSTED = true;
		expect(await outcome(() => run(routeEvent(db)))).toMatchObject({ error: 404 });
		env.HOSTED = false;
	}
	env.DEMO = true;
	expect(await outcome(() => load(routeEvent(db)))).toMatchObject({ error: 404 });
	env.DEMO = false;
	env.PAPERLESS_ALLOWED_URLS = '';
	expect(await load(routeEvent(db))).toMatchObject({ available: false, connected: false });
	expect(await connect()).toMatchObject({ error: 400 });
	expect(await grab()).toMatchObject({ error: 400 });
	expect(remote).not.toHaveBeenCalled();
});

it('pins the exact base, including its path, ignores pagination URLs and never echoes a token', async () => {
	for (const other of [
		'broken',
		'file:///files',
		'https://user@paper.example.org/files',
		url + '?x=1',
		url + '#bad',
		url + '-other',
		'https://paper.example.org.invalid/files'
	]) {
		expect(await post('connect', { url: other, token })).toMatchObject({ fail: 400 });
	}
	expect(await post('connect', { url, token: 'bad\nheader' })).toMatchObject({ fail: 400 });
	expect(remote).not.toHaveBeenCalled();
	remote
		.mockResolvedValueOnce(list([tags[1]], 'https://other.invalid/?page=2'))
		.mockResolvedValueOnce(list([tags[0]]));
	expect(await connect()).toEqual({ data: { tested: true, tags } });
	expect(remote).toHaveBeenCalledTimes(2);
	for (const [address, options] of remote.mock.calls) {
		expect(String(address)).toMatch(/^https:\/\/paper\.example\.org\/files\/api\/tags\//);
		expect(options).toMatchObject({
			redirect: 'error',
			headers: { authorization: 'Token ' + token }
		});
	}
	expect(remote.mock.calls[1][0]).toContain('page=2');
	const [connection] = await db.select().from(paperlessConnections);
	expect(connection.ciphertext).not.toContain(token);
	const loaded = await load(routeEvent(db));
	expect(loaded).toMatchObject({ connected: true, baseUrl: url });
	expect(JSON.stringify([loaded, await db.select().from(auditLog)])).not.toContain(token);
	expect(JSON.stringify(loaded)).not.toContain(connection.ciphertext);
	expect(await post('connect', { url, token: '' })).toMatchObject({ data: { tags } });
	expect(await post('connect', { url: 'http://paperless:8000' })).toMatchObject({ fail: 400 });
	remote.mockResolvedValueOnce(new Response(token, { status: 401 }));
	const rejected = await post('connect', { url, token: 'changed' });
	expect(rejected).toMatchObject({ fail: 400 });
	expect(JSON.stringify(rejected)).not.toContain(token);
	expect(await db.select().from(paperlessConnections)).toEqual([connection]);
	env.PAPERLESS_KEY_SECRET = 'an entirely different test-only key for this instance';
	expect(await grab()).toMatchObject({ fail: 400 });
	env.PAPERLESS_ALLOWED_URLS = 'http://paperless:8000';
	expect(await grab()).toMatchObject({ fail: 400 });
	expect(await post('disconnect')).toEqual({ data: { disconnected: true } });
	expect(await db.select().from(paperlessConnections)).toEqual([]);
});

it('rejects an invalid category before fetching any documents', async () => {
	await connect();
	remote.mockClear();
	expect(await grab({ category: 'x'.repeat(61) })).toMatchObject({
		fail: 400,
		data: { message: expect.stringContaining('60 Zeichen') }
	});
	expect(remote).not.toHaveBeenCalled();
});

it('uses the document store, skips duplicates across tags and reconnects, and restores import identities but no credentials', async () => {
	await connect();
	remote
		.mockResolvedValueOnce(list(tags))
		.mockResolvedValueOnce(list([row], 'https://other.invalid'));
	expect(await grab({ category: ' Mietvertrag ' })).toMatchObject({
		data: { category: 'Mietvertrag', summary: { imported: 1, skipped: 0, more: true, failed: [] } }
	});
	const [file] = await db.select().from(documents);
	expect(file).toMatchObject({
		name: 'Vertrag.pdf',
		category: 'Mietvertrag',
		accountId: 'a',
		mimeType: 'application/pdf',
		leaseId: null,
		propertyId: null,
		tenantId: null
	});
	const opened = await openDocument(db, 'a', file.id);
	expect(await new Response(opened!.body).text()).toBe(pdf);
	expect(remote.mock.calls.some(([request]) => String(request).includes('tags__id__all=7'))).toBe(
		true
	);
	await post('disconnect');
	await connect();
	expect(await grab({ tagId: '4', page: '2', category: 'Rechnung' })).toMatchObject({
		data: { summary: { imported: 0, skipped: 1, page: 2 } }
	});
	expect(remote.mock.calls.filter(([input]) => String(input).endsWith('/download/'))).toHaveLength(
		1
	);
	const [connection] = await db.select().from(paperlessConnections);
	expect(connection.tagId).toBe(4);
	let json = '';
	for await (const part of exportJson(db, 'a')) json += part;
	expect(json).not.toContain(connection.ciphertext);
	expect(json).not.toContain(url);
	expect(json).not.toContain(token);
	const restored = await testDatabase();
	const invalid = JSON.parse(json);
	invalid.tables.documents[0].category = 'x'.repeat(61);
	expect(await restoreExport(restored, contextB, invalid)).toMatchObject({
		ok: false,
		reason: 'malformed'
	});
	expect(await restoreExport(restored, contextB, JSON.parse(json))).toMatchObject({ ok: true });
	expect(await restored.select().from(documents)).toMatchObject([
		{ name: 'Vertrag.pdf', category: 'Mietvertrag' }
	]);
	expect(await restored.select().from(paperlessConnections)).toHaveLength(0);
	expect(await restored.select().from(paperlessImports)).toMatchObject([
		{ accountId: 'b', documentId: file.id, externalId: 23 }
	]);
	await deleteDocument(db, contextA, file.id);
	expect(await db.select().from(paperlessImports)).toEqual([]);
	expect(await grab()).toMatchObject({ data: { summary: { imported: 1 } } });
	await resetAccount(db, contextA);
	expect(await db.select().from(paperlessConnections)).toEqual([]);
	expect(await db.select().from(paperlessImports)).toEqual([]);
});

it('allows only local assignment targets and never changes earlier imports on retry', async () => {
	const { propertyId, unitId } = await seedUnit(db, 'a');
	const tenantId = await seedTenant(db, 'a');
	const leaseId = await seedLease(db, 'a', unitId, { tenantIds: [tenantId] });
	const foreign = await seedUnit(db, 'b');
	await connect();
	expect(await load(routeEvent(db))).toMatchObject({
		destinations: [
			{ value: 'propertyId/' + propertyId },
			{ value: 'leaseId/' + leaseId },
			{ value: 'tenantId/' + tenantId }
		]
	});
	expect(await grab({ destination: 'propertyId/' + foreign.propertyId })).toMatchObject({
		fail: 400
	});
	expect(await grab({ tagId: '89' })).toMatchObject({ fail: 400 });
	expect(await grab({ page: '0' })).toMatchObject({ fail: 400 });
	expect(await grab({ destination: 'leaseId/' + leaseId })).toMatchObject({
		data: { summary: { imported: 1 } }
	});
	expect(await grab({ destination: 'tenantId/' + tenantId })).toMatchObject({
		data: { summary: { skipped: 1 } }
	});
	expect(await db.select().from(documents).where(eq(documents.accountId, 'a'))).toMatchObject([
		{ leaseId, tenantId: null }
	]);
});

it('bounds responses, skips non-PDFs and reports partial results without corrupting successful files', async () => {
	await connect();
	remote
		.mockResolvedValueOnce(list(tags))
		.mockResolvedValueOnce(list([row, { ...row, id: 24 }, { ...row, id: 25 }, { ...row, id: 26 }]))
		.mockResolvedValueOnce(new Response('<html>login</html>'))
		.mockResolvedValueOnce(
			new Response(pdf, { headers: { 'content-length': String(MAX_DOCUMENT_BYTES + 1) } })
		)
		.mockResolvedValueOnce(new Response('oops', { status: 500 }))
		.mockResolvedValueOnce(new Response(pdf));
	expect(await grab()).toMatchObject({
		data: {
			summary: {
				imported: 1,
				failed: [
					expect.stringContaining('23'),
					expect.stringContaining('24'),
					expect.stringContaining('25')
				]
			}
		}
	});
	expect(await db.select().from(paperlessImports)).toMatchObject([{ externalId: 26 }]);
	const connection = { baseUrl: url, token };
	remote.mockResolvedValueOnce(list([{ ...row, tags: [4] }]));
	await expect(taggedDocuments(connection, 7, 1)).rejects.toThrow('unerwartete Antwort');
	for (const response of [
		new Response('not json'),
		list([{ id: 'bad' }]),
		list([tags[0], tags[0]]),
		Response.json({ error: token }),
		new Response(new Uint8Array(1024 * 1024 + 1))
	]) {
		remote.mockResolvedValueOnce(response);
		await expect(listTags(connection)).rejects.toThrow(/unerwartete Antwort|zu groß/);
	}
	remote.mockRejectedValueOnce(new Error(token));
	await expect(listTags(connection)).rejects.toThrow('nicht erreichbar');
	let id = 0;
	remote.mockImplementation(async () => list([{ id: ++id, name: 'Miete' }], 'next'));
	await expect(listTags(connection)).rejects.toThrow('zu lang');
});

it('keeps only one file and mapping when imports race', async () => {
	await connect();
	await Promise.all([grab(), grab()]);
	expect(await db.select().from(paperlessImports)).toHaveLength(1);
	expect(await db.select().from(documents)).toHaveLength(1);
});
