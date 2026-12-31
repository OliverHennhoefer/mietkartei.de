import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ApiCaller } from '../api-keys';
import type { Database } from '../db';
import { documents, properties, serviceProviders, tasks } from '../db/schema';
import { listMaintenance } from '../maintenance';
import { memoryStorage, ownerA, seedLease, seedUnit, testDatabase } from '../testing';
import { operationByName } from './operations';
import { runOperation } from './request';

const storage = vi.hoisted(() => ({ current: undefined as unknown }));
vi.mock('../storage/index', async (original) => ({
	...(await original<typeof import('../storage/index')>()),
	getStorage: async () => storage.current
}));

let db: Database;
let id: string;
let unitId: string;
const writer: ApiCaller = { user: ownerA, keyId: 'owner', scope: 'write' };
const reader: ApiCaller = { ...writer, scope: 'read' };
const call = (name: string, input: Record<string, unknown>, caller = writer) =>
	runOperation(db, caller, operationByName.get(name)!, input);
const device = { kind: 'smoke_alarm', name: 'Melder Flur', installedOn: '2023-02-01' };
const schedule = { dueDate: '2024-01-31', repeatMonths: 12 };
const list = () =>
	call('list_maintenance', { id }, reader) as Promise<Awaited<ReturnType<typeof listMaintenance>>>;
async function create() {
	const result = (await call('create_equipment', { id, ...device, unitId, ...schedule })) as {
		equipmentId: string;
	};
	const [item] = (await list()).devices;
	return { id, equipmentId: result.equipmentId, taskId: item.visits[0].id };
}
beforeEach(async () => {
	db = await testDatabase();
	storage.current = memoryStorage();
	({ propertyId: id, unitId } = await seedUnit(db, 'a'));
	await db.insert(serviceProviders).values([
		{ id: 'provider', name: 'Prüfdienst', accountId: 'a' },
		{ id: 'foreign', name: 'Fremd', accountId: 'b' }
	]);
});

describe('equipment and maintenance', () => {
	it('preserves device details, records an order and visit, and creates only one follow-up when completing twice', async () => {
		const ids = await create();
		const link = { id, equipmentId: ids.equipmentId };
		await call('update_equipment', {
			...link,
			location: 'Treppenhaus',
			clear: 'unitId',
			serviceProviderId: 'provider'
		});
		expect(await call('list_maintenance', link)).toMatchObject({
			devices: [
				{
					...device,
					unitId: null,
					location: 'Treppenhaus',
					inspectionHint: expect.any(String),
					visits: [{ ...schedule, overdue: true, id: ids.taskId }]
				}
			]
		});
		const record = (input: Record<string, unknown>) =>
			call('record_maintenance_visit', { ...ids, ...input });
		await expect(record({ orderedOn: '2024-01-15' })).rejects.toMatchObject({ status: 400 });
		await expect(record({ performedOn: '2022-01-01' })).rejects.toMatchObject({ status: 400 });
		await expect(record({ report: 'Fehler' })).rejects.toMatchObject({ status: 400 });
		await expect(record({ serviceProviderId: 'foreign' })).rejects.toMatchObject({ status: 400 });
		await expect(record({})).rejects.toMatchObject({ status: 400 });
		const order = { orderedOn: '2024-01-15', serviceProviderId: 'provider' };
		await record(order);
		expect(await record({ performedOn: '2024-01-24', report: 'Geprüft' })).toMatchObject(order);
		await record({ clear: 'report' });
		const done = (done: boolean) => call('set_maintenance_done', { ...ids, done });
		await done(true);
		await done(true);
		expect((await list()).devices[0].visits).toMatchObject([
			{ done: false, report: null, orderedOn: null, serviceProviderId: 'provider' },
			{ ...order, id: ids.taskId, done: true, missingProof: true }
		]);
		await done(false);
		expect((await list()).devices[0].visits).toMatchObject([{ id: ids.taskId, done: false }]);
	});

	it('creates another inspection and links an eligible open task only once', async () => {
		const { equipmentId } = await create();
		const plan = { id, equipmentId, title: 'Prüfung', dueDate: '2027-01-01' };
		await expect(
			call('create_maintenance_plan', { ...plan, dueDate: '2022-01-01' })
		).rejects.toMatchObject({ status: 400 });
		expect(await call('create_maintenance_plan', plan)).toEqual({
			equipmentId,
			taskId: expect.any(String)
		});
		await db.insert(tasks).values({
			id: 'task',
			propertyId: id,
			accountId: 'a',
			title: 'Test',
			category: 'maintenance'
		});
		const link = { id, equipmentId, taskId: 'task' };
		expect((await list()).unassigned).toMatchObject([{ id: 'task' }]);
		expect(await call('link_maintenance_task', link)).toMatchObject({ taskId: 'task' });
		await expect(call('link_maintenance_task', link)).rejects.toMatchObject({ status: 404 });
		expect((await list()).devices[0].visits).toHaveLength(3);
	});

	it('keeps contracts on the device and proof on the visit with both upload transports', async () => {
		const { equipmentId, taskId } = await create();
		const links = { propertyId: id, equipmentId };
		const file = new File(['%PDF-1.4 Test'], 'Vertrag.pdf', { type: 'application/pdf' });
		const upload = (input: Record<string, unknown>) =>
			runOperation(db, writer, operationByName.get('upload_document')!, input, true, file);
		await expect(
			upload({ ...links, handoverId: 'handover', leaseId: 'lease' })
		).rejects.toMatchObject({ status: 400, message: expect.stringContaining('maintenance') });
		await expect(upload({ equipmentId })).rejects.toMatchObject({ status: 400 });
		await expect(upload({ ...links, unitId })).rejects.toMatchObject({ status: 400 });
		const leaseId = await seedLease(db, 'a', (await seedUnit(db, 'a')).unitId);
		await expect(upload({ ...links, taskId, leaseId })).rejects.toMatchObject({
			status: 400
		});
		await expect(
			call('upload_document_content', {
				...links,
				taskId,
				costItemIds: ['receipt'],
				fileName: file.name,
				mimeType: file.type,
				contentBase64: btoa('%PDF-1.4 Proof')
			})
		).rejects.toMatchObject({ status: 400 });
		await expect(upload({ ...links, taskId: 'absent' })).rejects.toMatchObject({ status: 404 });
		await expect(upload({ ...links, equipmentId: 'absent' })).rejects.toMatchObject({
			status: 404
		});
		expect(await upload(links)).toMatchObject({ equipmentId, taskId: null });
		expect(
			await call('upload_document_content', {
				...links,
				taskId,
				fileName: 'Prüfung.pdf',
				mimeType: file.type,
				contentBase64: btoa('%PDF-1.4 Proof')
			})
		).toMatchObject({ taskId });
		expect((await list()).devices[0]).toMatchObject({
			contracts: [{ name: file.name }],
			visits: [{ proofs: [{ name: 'Prüfung.pdf' }] }]
		});
		expect(await call('delete_equipment', { id, equipmentId })).toEqual({
			equipmentId,
			deleted: true
		});
		expect((await list()).devices).toEqual([]);
		expect(await db.select().from(documents)).toHaveLength(2);
		expect(await db.select().from(tasks)).toMatchObject([{ id: taskId, equipmentId: null }]);
	});

	it('enforces account, property, unit and visit boundaries, including archived properties', async () => {
		const { propertyId: foreign, unitId: foreignUnit } = await seedUnit(db, 'b');
		const add = { ...device, id };
		for (const scope of ['read', 'capture', 'finance', 'manage', 'export'] as const) {
			await expect(call('create_equipment', add, { ...reader, scope })).rejects.toMatchObject({
				status: 403
			});
		}
		await expect(call('create_equipment', { ...add, id: foreign })).rejects.toMatchObject({
			status: 404
		});
		await expect(call('list_maintenance', { id: foreign })).rejects.toMatchObject({ status: 404 });
		for (const values of [
			{ unitId: foreignUnit },
			{ serviceProviderId: 'foreign' },
			{ repeatMonths: 2 }
		]) {
			await expect(call('create_equipment', { ...add, ...values })).rejects.toMatchObject({
				status: 400
			});
		}
		const { equipmentId, taskId } = await create();
		for (const fields of [{}, { clear: 'name' }, { installedOn: '2026-01-01' }]) {
			await expect(call('update_equipment', { id, equipmentId, ...fields })).rejects.toMatchObject({
				status: 400
			});
		}
		const absent = { id, equipmentId: 'missing' };
		for (const name of ['update_equipment', 'delete_equipment', 'list_maintenance']) {
			await expect(call(name, absent)).rejects.toMatchObject({ status: 404 });
		}
		await expect(
			call('record_maintenance_visit', { ...absent, taskId, report: 'OK' })
		).rejects.toMatchObject({ status: 404 });
		await expect(
			call('set_maintenance_done', { ...absent, taskId, done: true })
		).rejects.toMatchObject({ status: 404 });
		await db.update(properties).set({ archivedAt: '2025-01-01' }).where(eq(properties.id, id));
		await expect(call('delete_equipment', { id, equipmentId })).rejects.toMatchObject({
			status: 400
		});
		expect(await list()).toMatchObject({ archived: true, devices: [{ id: equipmentId }] });
	});
});
