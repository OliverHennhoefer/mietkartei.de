import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { calendarEntries } from '#lib/server/calendar.ts';
import type { Database } from '#lib/server/db/index.ts';
import {
	auditLog,
	documents,
	equipment,
	expenses,
	serviceProviders,
	tasks
} from '#lib/server/db/schema.ts';
import {
	deleteProperty,
	deleteUnit,
	propertyDeletion,
	unitDeletion
} from '#lib/server/deletion.ts';
import { getDocument, updateDocumentLinks } from '#lib/server/documents.ts';
import { exportJson } from '#lib/server/export.ts';
import { listMaintenance } from '#lib/server/maintenance.ts';
import { QUOTAS } from '#lib/server/quotas.ts';
import { restoreExport } from '#lib/server/restore.ts';
import { deleteServiceProvider } from '#lib/server/service-providers.ts';
import { getTask, listTasks, setDone } from '#lib/server/tasks.ts';
import {
	contextA,
	contextB,
	integrityProblems,
	memoryStorage,
	outcome,
	routeEvent,
	seedUnit,
	testDatabase
} from '#lib/server/testing.ts';
import { actions as taskActions } from '../../../aufgaben/+page.server';
import { load as appointmentLoad } from '../../../fristen/termine/+page.server';
import { actions, load } from './+page.server';

const storage = vi.hoisted(() => ({ current: undefined as unknown }));
vi.mock('#lib/server/storage/index.ts', async (original) => ({
	...(await original<typeof import('#lib/server/storage/index.ts')>()),
	getStorage: async () => storage.current
}));

let db: Database;
let propertyId: string;
let unitId: string;
let provider: string;
const device = {
	name: 'Melder Flur',
	kind: 'smoke_alarm',
	serialNumber: 'M123',
	installedOn: '2024-01-01'
};
const schedule = { dueDate: '2026-01-31', repeatMonths: '1' };
const file = () => new File(['%PDF-1.4 Test'], 'Nachweis.pdf', { type: 'application/pdf' });

beforeEach(async () => {
	storage.current = memoryStorage();
	db = await testDatabase();
	({ propertyId, unitId } = await seedUnit(db, 'a'));
	provider = crypto.randomUUID();
	await db.insert(serviceProviders).values([
		{ accountId: 'a', id: provider, name: 'Prüfdienst' },
		{ accountId: 'b', id: 'foreign', name: 'Fremd' }
	]);
});

function run(
	handler: (event: never) => unknown,
	form?: Record<string, string | File>,
	property = propertyId
) {
	return outcome(() =>
		handler(
			routeEvent(db, { params: { id: property }, form, parent: { property: { id: property } } })
		)
	);
}

async function create() {
	expect(
		await run(actions.create, {
			...device,
			...schedule,
			unitId,
			serviceProviderId: provider,
			contractNumber: 'W-12',
			contractReviewOn: '2026-03-15'
		})
	).toEqual({ redirect: '/objekte/' + propertyId + '/wartung' });
	const [item] = (await listMaintenance(db, 'a', propertyId)).devices;
	return { id: item.id, taskId: item.visits[0].id };
}

describe('maintenance at a property', () => {
	it('calculates the contract reminder separately and keeps just one source for the recurring task', async () => {
		const { id, taskId } = await create();
		expect(await run(load)).toMatchObject({
			data: {
				devices: [
					{
						...device,
						contractNumber: 'W-12',
						visits: [
							{
								id: taskId,
								category: 'inspection',
								dueDate: schedule.dueDate,
								repeatMonths: 1,
								serviceProvider: { name: 'Prüfdienst' }
							}
						]
					}
				],
				units: [{ id: unitId }],
				providers: [{ id: provider }]
			}
		});
		const entries = await calendarEntries(db, 'a', 'https://example.org', '2026-03-16');
		expect(entries).toMatchObject([
			{
				kind: 'maintenance_contract',
				overdue: true,
				date: '2026-03-15',
				url: expect.stringContaining('#geraet-' + id)
			},
			{ kind: 'task', date: '2026-01-31' }
		]);
		expect(
			await outcome(() =>
				appointmentLoad(routeEvent(db, { url: '/fristen/termine?neu&wartung=' + taskId }))
			)
		).toMatchObject({ data: { maintenancePropertyId: propertyId } });
		expect(
			await run(actions.update, { id, ...device, ...schedule, location: 'Flur' })
		).toHaveProperty('redirect');
		expect((await listTasks(db, 'a')).open).toHaveLength(1);
		expect(await calendarEntries(db, 'a', 'https://example.org', '2026-03-16')).toMatchObject([
			{ kind: 'task' }
		]);
		expect(await db.select().from(auditLog)).toMatchObject([
			{ entity: 'equipment', action: 'create' },
			{ entity: 'task', action: 'create' },
			{ entity: 'equipment', action: 'update' }
		]);
	});

	it('keeps orders and documents on their occurrence, even across a reopen and a restore', async () => {
		const ids = await create();
		const record = {
			serviceProviderId: provider,
			orderedOn: '2025-12-30',
			performedOn: '2026-01-28',
			report: 'In Ordnung'
		};
		expect(await run(actions.visit, { ...ids, ...record })).toHaveProperty('redirect');
		expect(await run(actions.upload, { id: ids.id, file: file(), name: 'Vertrag' })).toHaveProperty(
			'redirect'
		);
		expect(await run(actions.upload, { ...ids, file: file() })).toHaveProperty('redirect');
		await setDone(db, contextA, ids.taskId, true, '2026-01-31');
		const [item] = (await listMaintenance(db, 'a', propertyId)).devices;
		expect(item).toMatchObject({
			contracts: [{ name: 'Vertrag.pdf' }],
			visits: [
				{
					done: false,
					dueDate: '2026-02-28',
					equipmentId: ids.id,
					orderedOn: null,
					performedOn: null,
					report: null,
					proofs: [],
					serviceProviderId: provider
				},
				{ ...record, done: true, proofs: [{ name: 'Nachweis.pdf' }] }
			]
		});
		for (const doc of [item.contracts[0], item.visits[1].proofs[0]]) {
			expect(await getDocument(db, 'b', doc.id)).toBeUndefined();
			expect(await updateDocumentLinks(db, contextA, doc.id, {})).toEqual({
				ok: false,
				reason: 'unknown-link'
			});
		}
		const nextId = item.visits[0].id;
		await run(actions.upload, { id: ids.id, taskId: nextId, file: file() });
		await run(actions.done, { ...ids, done: 'false' });
		expect((await listTasks(db, 'a')).open).toHaveLength(2);
		await run(actions.done, { ...ids, done: 'true' });
		expect((await listTasks(db, 'a')).open.map((task) => task.id)).toEqual([nextId]);
		let json = '';
		for await (const part of exportJson(db, 'a')) json += part;
		const restored = await testDatabase();
		expect(await restoreExport(restored, contextB, JSON.parse(json))).toMatchObject({
			ok: true,
			documents: 3
		});
		expect((await listMaintenance(restored, 'b', propertyId)).devices[0]).toMatchObject({
			contractNumber: 'W-12',
			contracts: [{ name: 'Vertrag.pdf' }],
			visits: [{ id: nextId, proofs: [{ name: 'Nachweis.pdf' }] }, record]
		});
		expect(await integrityProblems(restored)).toEqual([]);
	});

	it('uses the current contract for the next visit and keeps past contractors', async () => {
		const ids = await create();
		await run(actions.visit, { ...ids, serviceProviderId: provider, orderedOn: '2025-12-30' });
		const replacement = crypto.randomUUID();
		await db
			.insert(serviceProviders)
			.values({ accountId: 'a', id: replacement, name: 'Neue Firma' });
		await run(actions.update, { ...device, id: ids.id, serviceProviderId: replacement });
		await setDone(db, contextA, ids.taskId, true, '2026-01-31');
		const [next] = (await listTasks(db, 'a')).open;
		expect(next.serviceProviderId).toBe(replacement);
		expect((await getTask(db, 'a', ids.taskId))?.serviceProviderId).toBe(provider);

		await run(actions.update, { ...device, id: ids.id, serviceProviderId: '' });
		await setDone(db, contextA, next.id, true, '2026-02-28');
		expect((await listTasks(db, 'a')).open).toMatchObject([{ serviceProviderId: null }]);
	});

	it('requires the contractor on an order but allows recording results after deletion', async () => {
		const ids = await create();
		const orderedOn = '2025-12-30';
		await run(actions.visit, { ...ids, serviceProviderId: provider, orderedOn });
		const missingProvider = {
			fail: 400,
			data: { errors: { serviceProviderId: expect.any(String) } }
		};
		expect(await run(actions.visit, { ...ids, orderedOn })).toMatchObject(missingProvider);
		expect(
			await run(taskActions.update, {
				id: ids.taskId,
				title: 'Prüfung',
				link: 'property:' + propertyId,
				serviceProviderId: ''
			})
		).toMatchObject(missingProvider);
		await deleteServiceProvider(db, contextA, provider);
		const record = { ...ids, performedOn: '2026-01-28', report: 'In Ordnung' };
		expect(await run(actions.visit, { ...record, orderedOn: '2025-12-31' })).toMatchObject(
			missingProvider
		);
		expect(await run(actions.visit, { ...record, orderedOn })).toHaveProperty('redirect');
		expect(await getTask(db, 'a', ids.taskId)).toMatchObject({
			orderedOn,
			serviceProviderId: null,
			report: record.report
		});
	});

	it('keeps a follow-up linked to equipment after the series was started in Tasks', async () => {
		await run(actions.create, device);
		const [item] = await db.select().from(equipment);
		await db.insert(tasks).values({
			id: 'previous',
			title: 'Prüfung',
			accountId: 'a',
			propertyId,
			dueDate: '2026-01-31',
			repeatMonths: 12
		});
		await setDone(db, contextA, 'previous', true, '2026-01-31');
		const [next] = (await listTasks(db, 'a')).open;
		await run(actions.link, { id: item.id, taskId: next.id });
		await setDone(db, contextA, 'previous', false);
		await setDone(db, contextA, 'previous', true, '2026-01-31');
		expect((await listTasks(db, 'a')).open).toMatchObject([{ id: next.id, equipmentId: item.id }]);
	});

	it('protects an order on the open follow-up without duplicating the series', async () => {
		const ids = await create();
		await setDone(db, contextA, ids.taskId, true, '2026-01-31');
		const next = (await listTasks(db, 'a')).open[0];
		await run(actions.visit, {
			id: ids.id,
			taskId: next.id,
			orderedOn: '2026-01-30',
			serviceProviderId: provider
		});
		await setDone(db, contextA, ids.taskId, false);
		await setDone(db, contextA, ids.taskId, true, '2026-01-31');
		expect((await listTasks(db, 'a')).open).toMatchObject([
			{ id: next.id, orderedOn: '2026-01-30' }
		]);
		await setDone(db, contextA, next.id, true, '2026-02-28');
		expect((await listTasks(db, 'a')).open).toMatchObject([{ dueDate: '2026-03-31' }]);
	});

	it('keeps the cost of a later inspection on that visit when reopening the first', async () => {
		const ids = await create();
		await setDone(db, contextA, ids.taskId, true, '2026-01-31');
		const next = (await listTasks(db, 'a')).open[0];
		await db.insert(expenses).values({
			accountId: 'a',
			propertyId,
			taskId: next.id,
			description: 'Zweite Prüfung',
			date: '2026-02-20',
			category: 'maintenance',
			amount: 4200
		});
		await setDone(db, contextA, ids.taskId, false);
		expect((await listTasks(db, 'a')).open).toMatchObject([
			{ id: ids.taskId, costs: { count: 0 } },
			{ id: next.id, costs: { count: 1, total: 4200 } }
		]);
	});

	it('shows paid costs and sets the contractor on a bill without a provider', async () => {
		const ids = await create();
		await db.insert(expenses).values({
			accountId: 'a',
			propertyId,
			taskId: ids.taskId,
			description: 'Prüfung',
			date: '2026-01-30',
			category: 'maintenance',
			amount: 3950
		});
		expect(await run(actions.visit, { ...ids, performedOn: '2023-12-31' })).toMatchObject({
			fail: 400,
			data: { errors: { performedOn: expect.stringContaining('Einbau') } }
		});
		await run(actions.visit, { ...ids, serviceProviderId: provider, performedOn: '2026-01-28' });
		expect(await db.select().from(expenses)).toMatchObject([{ serviceProviderId: provider }]);
		expect(await run(load)).toMatchObject({
			data: { devices: [{ visits: [{ costs: { count: 1, total: 3950 } }] }] }
		});
	});

	it('can take over an existing property task, rejects a second link and accepts more plans', async () => {
		await run(actions.create, device);
		const [item] = await db.select().from(equipment);
		expect((await listTasks(db, 'a')).open).toEqual([]);
		await db.insert(tasks).values({ id: 'job', title: 'Wartung', accountId: 'a', propertyId });
		const ids = { id: item.id, taskId: 'job' };
		expect(await run(load)).toMatchObject({ data: { unassigned: [{ id: 'job' }] } });
		expect(await run(actions.link, ids)).toHaveProperty('redirect');
		expect(await run(actions.link, ids)).toMatchObject({ error: 404 });
		expect(
			await run(actions.plan, { id: item.id, title: 'Austausch', dueDate: '2030-10-10' })
		).toHaveProperty('redirect');
		expect(await run(load)).toMatchObject({
			data: {
				unassigned: [],
				devices: [{ visits: [{ title: 'Austausch' }, { title: 'Wartung' }] }]
			}
		});
		expect(
			await run(taskActions.update, { id: 'job', title: 'Verschieben', link: '' })
		).toMatchObject({ fail: 400, data: { errors: { link: expect.any(String) } } });
		expect(
			await run(taskActions.update, { id: 'job', title: 'Neu', link: 'property:' + propertyId })
		).toHaveProperty('redirect');
		expect((await getTask(db, 'a', 'job'))?.equipmentId).toBe(item.id);
	});

	it('checks the installation date when linking a task or correcting dates later', async () => {
		const ids = await create();
		const dueDate = '2023-12-31';
		await db.insert(tasks).values({
			id: 'old',
			title: 'Alte Prüfung',
			accountId: 'a',
			propertyId,
			dueDate
		});
		expect(await run(actions.link, { id: ids.id, taskId: 'old' })).toMatchObject({
			fail: 400,
			data: { errors: { taskId: expect.stringContaining('Einbau') } }
		});
		expect(
			await run(taskActions.update, {
				id: ids.taskId,
				title: 'Prüfung',
				link: 'property:' + propertyId,
				dueDate
			})
		).toMatchObject({
			fail: 400,
			data: { errors: { dueDate: expect.stringContaining('Einbau') } }
		});

		await run(actions.visit, { ...ids, performedOn: '2025-11-15', report: 'In Ordnung' });
		expect(
			await run(actions.update, { ...device, id: ids.id, installedOn: '2025-11-16' })
		).toMatchObject({
			fail: 400,
			data: { errors: { installedOn: expect.stringContaining('Einbau') } }
		});
		expect(
			await run(actions.update, { ...device, id: ids.id, installedOn: '2025-11-15' })
		).toHaveProperty('redirect');
	});

	it('validates dates, intervals, orders and files without starting a series', async () => {
		const invalidDevices: Record<string, string>[] = [
			{ kind: 'unknown' },
			{ repeatMonths: '12' },
			{ dueDate: '2023-02-28' },
			{ dueDate: '2026-02-30' },
			{ repeatMonths: '7', dueDate: '2027-01-01' }
		];
		for (const bad of invalidDevices) {
			expect(await run(actions.create, { ...device, ...bad })).toMatchObject({ fail: 400 });
		}
		expect(await db.select().from(equipment)).toHaveLength(0);
		const ids = await create();
		const invalidVisits: Record<string, string>[] = [
			{ report: 'ohne Datum' },
			{ orderedOn: '2025-06-02' },
			{ orderedOn: '2090-01-01', serviceProviderId: provider },
			{ performedOn: '2090-01-01' },
			{ orderedOn: '2025-04-03', performedOn: '2025-04-02', serviceProviderId: provider }
		];
		for (const bad of invalidVisits) {
			expect(await run(actions.visit, { ...ids, ...bad })).toMatchObject({ fail: 400 });
		}
		expect(await run(actions.plan, { id: ids.id, title: 'Reparatur' })).toMatchObject({
			fail: 400
		});
		expect(
			await run(actions.plan, { id: ids.id, title: 'Reparatur', dueDate: '2022-01-01' })
		).toMatchObject({ fail: 400 });
		expect(await run(actions.upload, ids)).toMatchObject({ fail: 400 });
		expect((await listTasks(db, 'a')).open).toHaveLength(1);
	});

	it('rejects references across properties, accounts and devices', async () => {
		const ids = await create();
		const other = await seedUnit(db, 'a');
		const foreign = await seedUnit(db, 'b');
		for (const outside of [other, foreign]) {
			expect(await run(actions.create, { ...device, unitId: outside.unitId })).toMatchObject({
				fail: 400
			});
			for (const handler of [
				actions.update,
				actions.delete,
				actions.plan,
				actions.visit,
				actions.link,
				actions.done,
				actions.upload
			]) {
				expect(
					await run(handler, { ...ids, ...device, file: file() }, outside.propertyId)
				).toMatchObject({ error: 404 });
			}
		}
		expect(await run(actions.create, device, foreign.propertyId)).toMatchObject({ error: 404 });
		expect(await run(actions.create, { ...device, serviceProviderId: 'foreign' })).toMatchObject({
			fail: 400
		});
		expect(await run(actions.visit, { ...ids, serviceProviderId: 'foreign' })).toMatchObject({
			fail: 400
		});
		expect(await run(actions.update, { ...device })).toMatchObject({ error: 404 });
		await run(actions.create, { ...device, name: 'Zweiter Melder' });
		const second = (
			await db.select().from(equipment).where(eq(equipment.name, 'Zweiter Melder'))
		)[0];
		expect(await run(actions.upload, { ...ids, id: second.id, file: file() })).toMatchObject({
			error: 404
		});
		expect(await db.select().from(documents)).toEqual([]);
		expect((await listMaintenance(db, 'b', propertyId)).devices).toEqual([]);
	});

	it('does not save a device without the requested task if the task quota is exhausted', async () => {
		const max = QUOTAS.tasks.max;
		try {
			QUOTAS.tasks.max = 0;
			expect(await run(actions.create, { ...device, ...schedule })).toMatchObject({ error: 409 });
		} finally {
			QUOTAS.tasks.max = max;
		}
		expect(await db.select().from(equipment)).toEqual([]);
	});

	it('keeps the files and tasks on the property when equipment, a unit or a contractor goes', async () => {
		const ids = await create();
		await run(actions.upload, { id: ids.id, file: file() });
		expect((await unitDeletion(db, 'a', unitId)).unlinks).toEqual([
			'1\u00a0Gerät bleibt am Objekt'
		]);
		await deleteUnit(db, contextA, unitId);
		await deleteServiceProvider(db, contextA, provider);
		expect((await listMaintenance(db, 'a', propertyId)).devices[0]).toMatchObject({
			unitId: null,
			serviceProviderId: null
		});
		expect(await run(actions.delete, ids)).toHaveProperty('redirect');
		expect(await db.select().from(equipment)).toEqual([]);
		expect(await db.select().from(documents)).toMatchObject([{ equipmentId: null, propertyId }]);
		expect(await getTask(db, 'a', ids.taskId)).toMatchObject({ equipmentId: null, propertyId });
		expect(await integrityProblems(db)).toEqual([]);
	});

	it('counts devices on deletion and keeps completed tasks and their proof', async () => {
		const ids = await create();
		await run(actions.upload, { ...ids, file: file() });
		await run(actions.upload, { id: ids.id, file: file() });
		await run(actions.done, { ...ids, done: 'true' });
		expect((await propertyDeletion(db, 'a', propertyId)).removes).toContain('1\u00a0Gerät');
		expect(await deleteProperty(db, contextA, propertyId)).toBe('deleted');
		expect(await db.select().from(equipment)).toEqual([]);
		expect(await db.select().from(documents)).toMatchObject([
			{ taskId: ids.taskId, propertyId: null }
		]);
		expect(await integrityProblems(db)).toEqual([]);
	});
});
