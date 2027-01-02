import { eq } from 'drizzle-orm';
import { unzipSync } from 'fflate';
import { PDFDocument } from 'pdf-lib';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { addDays, today } from '#lib/dates.ts';
import { MAX_LETTERS } from '#lib/domain/correspondence.ts';
import {
	letterAudience,
	letterHistory,
	letterZip,
	listTemplates,
	saveTemplate
} from '#lib/server/correspondence.ts';
import type { Database } from '#lib/server/db/index.ts';
import {
	accounts,
	auditLog,
	documents,
	documentTexts,
	leaseTenants,
	properties,
	tenants,
	units
} from '#lib/server/db/schema.ts';
import {
	listDocuments,
	MAX_ACCOUNT_DOCUMENT_BYTES,
	updateDocumentLinks
} from '#lib/server/documents.ts';
import { exportJson } from '#lib/server/export.ts';
import { restoreExport } from '#lib/server/restore.ts';
import { refusesViewer } from '#lib/server/roles.ts';
import {
	address,
	contextA,
	contextB,
	memoryStorage,
	outcome,
	routeEvent,
	seedLease,
	seedTenant,
	seedUnit,
	testDatabase
} from '#lib/server/testing.ts';
import { actions, load } from './+page.server';
import { GET } from './[batchId]/+server';

let storage: ReturnType<typeof memoryStorage>;
vi.mock('#lib/server/storage/index.ts', async (original) => ({
	...(await original<typeof import('#lib/server/storage/index.ts')>()),
	getStorage: async () => storage
}));

let db: Database;
let propertyId: string;
let leaseId: string;
let tenantId: string;
const draft = {
	subject: 'Ablesung {{Einheit}}',
	body: '{{Anrede}}\n\nBitte melden Sie die Zählerstände.'
};
const template = { ...draft, name: 'Ablesung' };

beforeEach(async () => {
	storage = memoryStorage();
	db = await testDatabase();
	await db
		.update(accounts)
		.set({ ...address, landlordName: 'Vera Vermieterin' })
		.where(eq(accounts.id, 'a'));
	const unit = await seedUnit(db, 'a');
	propertyId = unit.propertyId;
	tenantId = await seedTenant(db, 'a', { street: 'Weg 7', postalCode: '04109', city: 'Leipzig' });
	leaseId = await seedLease(db, 'a', unit.unitId, {
		tenantIds: [tenantId, await seedTenant(db, 'a', { firstName: 'Erik' })]
	});
});

function post(
	action: keyof typeof actions,
	form: Record<string, string | string[]>,
	id = propertyId
) {
	return outcome(() => actions[action](routeEvent(db, { params: { id }, form })));
}

async function versions() {
	return (await letterAudience(db, 'a', propertyId)).recipients.map((r) => r.version);
}

async function secondLease(lastName = 'Müller') {
	const [unit] = await db
		.insert(units)
		.values({ accountId: 'a', propertyId, name: 'OG / rechts', kind: 'apartment' })
		.returning();
	return seedLease(db, 'a', unit.id, {
		tenantIds: [await seedTenant(db, 'a', { lastName })]
	});
}

describe('property correspondence', () => {
	it('includes current lease parties only, with the postal address or the property as fallback', async () => {
		await secondLease();
		const elsewhere = await seedUnit(db, 'a');
		await seedLease(db, 'a', elsewhere.unitId, { tenantIds: [tenantId] });
		for (const [startDate, endDate] of [
			['2020-01-01', '2021-01-01'],
			[addDays(today(), 1), null]
		] as const) {
			const [unit] = await db
				.insert(units)
				.values({ accountId: 'a', propertyId, name: startDate, kind: 'apartment' })
				.returning();
			await seedLease(db, 'a', unit.id, { startDate, endDate, tenantIds: [tenantId] });
		}
		expect(
			await outcome(() => load(routeEvent(db, { parent: { property: { id: propertyId } } })))
		).toMatchObject({
			data: {
				complete: true,
				sender: ['Vera Vermieterin', 'Lindenstraße 4', '10115 Berlin'],
				history: [],
				templates: [],
				recipients: [
					{
						leaseId,
						address: ['Familie Mustermann', 'Weg 7', '04109 Leipzig'],
						fields: { Anrede: 'Guten Tag Familie Mustermann,', Mietbeginn: '01.01.2025' }
					},
					{ address: ['Erika Müller', 'Lindenstraße 4', '10115 Berlin'] }
				]
			}
		});
		await db
			.update(leaseTenants)
			.set({ leftOn: addDays(today(), -1) })
			.where(eq(leaseTenants.leaseId, leaseId));
		expect(await versions()).toHaveLength(1);
		await db.update(properties).set({ archivedAt: today() }).where(eq(properties.id, propertyId));
		expect(await versions()).toEqual([]);
	});

	it('stores account-wide templates and audits changes without overwriting existing names', async () => {
		expect(await post('save', template)).toMatchObject({ data: { saved: expect.any(String) } });
		const [saved] = await listTemplates(db, 'a');
		expect(saved).toMatchObject(template);
		expect(await post('save', template)).toMatchObject({ fail: 400 });
		expect(await post('save', { ...template, name: '' })).toMatchObject({ fail: 400 });
		expect(await post('save', { ...template, body: '{{Falsch}}' })).toMatchObject({ fail: 400 });
		const other = await seedUnit(db, 'a');
		expect(
			await post('save', { ...template, templateId: saved.id, body: 'Neu' }, other.propertyId)
		).toEqual({ data: { saved: saved.id } });
		expect(await listTemplates(db, 'a')).toEqual([{ ...saved, body: 'Neu' }]);
		expect(await post('delete', { templateId: saved.id })).toEqual({ data: { deleted: true } });
		expect(await listTemplates(db, 'a')).toEqual([]);
		const log = await db.select().from(auditLog).where(eq(auditLog.entityId, saved.id));
		expect(log.map((row) => row.action).sort()).toEqual(['create', 'delete', 'update']);
	});

	it('rejects foreign ids, missing sessions and viewer writes', async () => {
		const other = await seedUnit(db, 'b');
		await saveTemplate(db, contextB, '', 'Ablesung', draft);
		const [foreign] = await listTemplates(db, 'b');
		expect(await listTemplates(db, 'a')).toEqual([]);
		expect(await post('save', { ...template, templateId: foreign.id })).toMatchObject({
			fail: 400
		});
		expect(await post('delete', { templateId: foreign.id })).toMatchObject({ error: 404 });
		expect(await listTemplates(db, 'b')).toEqual([foreign]);
		for (const action of ['save', 'delete', 'file'] as const) {
			expect(refusesViewer('POST', `/objekte/${propertyId}/briefe`, action)).toBe(true);
			expect(await post(action, template, other.propertyId)).toMatchObject({ error: 404 });
		}
		expect(await outcome(() => load(routeEvent(db, { user: null })))).toEqual({
			redirect: '/anmelden'
		});
	});

	it('files one private PDF per lease in a single series, and exports its template and links', async () => {
		const second = await secondLease();
		await post('save', template);
		expect(await post('file', { ...draft, recipient: await versions() })).toMatchObject({
			data: { filed: expect.any(String) }
		});
		const [batch] = await letterHistory(db, 'a', propertyId);
		expect(batch.letters).toHaveLength(2);
		expect(await letterHistory(db, 'b', propertyId)).toEqual([]);
		expect(await letterZip(db, 'b', propertyId, batch.id)).toBeUndefined();
		expect(
			await outcome(() => GET(routeEvent(db, { params: { id: 'other', batchId: batch.id } })))
		).toMatchObject({ error: 404 });
		const response = await GET(routeEvent(db, { params: { id: propertyId, batchId: batch.id } }));
		expect(response.headers.get('Cache-Control')).toContain('no-store');
		const entries = unzipSync(new Uint8Array(await response.arrayBuffer()));
		const paths = Object.keys(entries);
		expect(paths).toHaveLength(2);
		expect(paths[1]).not.toContain('/');
		for (const [index, id] of [leaseId, second].entries()) {
			const docs = await listDocuments(db, 'a', { leaseId: id });
			expect(docs).toMatchObject([
				{ propertyId, letterBatchId: batch.id, sharedWithTenant: false, uploadedBy: 'user-a' }
			]);
			const indexed = await db
				.select()
				.from(documentTexts)
				.where(eq(documentTexts.documentId, docs[0].id));
			expect(indexed.length).toBeGreaterThan(0);
			const bytes = entries[paths[index]];
			expect(bytes).toEqual(storage.files.get(docs[0].storageKey));
			expect((await PDFDocument.load(bytes)).getTitle()).toBe(
				index === 0 ? 'Ablesung EG links' : 'Ablesung OG / rechts'
			);
		}
		let json = '';
		for await (const piece of exportJson(db, 'a')) json += piece;
		const target = await testDatabase();
		expect(await restoreExport(target, contextB, JSON.parse(json))).toMatchObject({ ok: true });
		expect(await listTemplates(target, 'b')).toMatchObject([template]);
		expect(await letterHistory(target, 'b', propertyId)).toEqual([batch]);

		storage.files.clear();
		const missing = await letterZip(db, 'a', propertyId, batch.id);
		await expect(new Response(missing).arrayBuffer()).rejects.toThrow('Brief fehlt');
	});

	it('files nothing if the second addressee would print as question marks', async () => {
		await secondLease('Петренко');
		expect(await post('file', { ...draft, recipient: await versions() })).toMatchObject({
			fail: 400,
			data: { message: expect.stringContaining('Петренко') }
		});
		expect(storage.files.size).toBe(0);
		expect(await letterHistory(db, 'a', propertyId)).toEqual([]);
	});

	it('never files part of a stale or invalid selection', async () => {
		const [first] = await versions();
		await secondLease();
		const selected = await versions();
		for (const recipient of [
			[],
			[first, first],
			[first, 'unknown'],
			Array(MAX_LETTERS + 1).fill(first)
		]) {
			expect(await post('file', { ...draft, recipient })).toMatchObject({ fail: 400 });
		}
		expect(
			await post('file', { ...draft, body: '{{Unbekannt}}', recipient: selected })
		).toMatchObject({ fail: 400 });
		await db.update(tenants).set({ street: 'Neu 4' }).where(eq(tenants.id, tenantId));
		expect(await post('file', { ...draft, recipient: selected })).toMatchObject({
			fail: 400,
			data: { message: expect.stringContaining('geändert') }
		});
		await db.update(tenants).set({ postalCode: null }).where(eq(tenants.id, tenantId));
		expect(await post('file', { ...draft, recipient: await versions() })).toMatchObject({
			fail: 400,
			data: { message: expect.stringContaining('Postanschrift') }
		});
		await db.update(accounts).set({ street: null });
		expect(await post('file', { ...draft, recipient: await versions() })).toMatchObject({
			fail: 400,
			data: { message: expect.stringContaining('Absenderadresse') }
		});
		expect(storage.files.size).toBe(0);
		expect(await listDocuments(db, 'a')).toEqual([]);
	});

	it('checks the quota before storage and removes written files if a later write fails', async () => {
		await secondLease();
		const form = { ...draft, recipient: await versions() };
		await db.insert(documents).values({
			accountId: 'a',
			name: 'existing',
			storageKey: 'a/file',
			size: MAX_ACCOUNT_DOCUMENT_BYTES,
			mimeType: 'application/pdf'
		});
		expect(await post('file', form)).toMatchObject({
			fail: 400,
			data: { message: expect.stringContaining('Dokumentenspeicher') }
		});
		expect(storage.files.size).toBe(0);
		await db.delete(documents);
		const put = storage.put;
		vi.spyOn(storage, 'put')
			.mockImplementationOnce(put)
			.mockRejectedValueOnce(new Error('storage failed'));
		await expect(post('file', form)).rejects.toThrow('storage failed');
		expect(storage.files.size).toBe(0);
		expect(await listDocuments(db, 'a')).toEqual([]);
	});

	it('clears letterBatchId when a filed letter moves to another property', async () => {
		const [first] = await versions();
		expect(await post('file', { ...draft, recipient: [first] })).toMatchObject({
			data: { filed: expect.any(String) }
		});
		const [{ letters }] = await letterHistory(db, 'a', propertyId);
		const other = await seedUnit(db, 'a', { name: 'Hof 2' });
		expect(
			await updateDocumentLinks(db, contextA, letters[0].id, {
				propertyId: other.propertyId,
				leaseId
			})
		).toEqual({ ok: true });
		expect(await letterHistory(db, 'a', propertyId)).toEqual([]);
		expect(await letterHistory(db, 'a', other.propertyId)).toEqual([]);
		const [doc] = await db.select().from(documents).where(eq(documents.id, letters[0].id));
		expect(doc.letterBatchId).toBeNull();
	});
});
