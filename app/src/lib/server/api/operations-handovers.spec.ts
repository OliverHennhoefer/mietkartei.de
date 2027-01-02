import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ApiCaller } from '../api-keys';
import type { Database } from '../db';
import { auditLog, documents, meterReadings, meters, units } from '../db/schema';
import { listHandovers } from '../handovers';
import {
	memoryStorage,
	ownerA,
	seedCostItem,
	seedLease,
	seedTenant,
	seedUnit,
	testDatabase
} from '../testing';
import { handleMessage, listTools } from './mcp';
import { operationByName } from './operations';
import { runOperation } from './request';

vi.mock('#lib/server/storage/index.ts', async (original) => ({
	...(await original<typeof import('#lib/server/storage/index.ts')>()),
	getStorage: async () => storage
}));

let storage: ReturnType<typeof memoryStorage>;
let db: Database;
let unitId: string;
let propertyId: string;
let id: string;
let meterId: string;
const writer: ApiCaller = { user: ownerA, scope: 'write', keyId: 'key-a' };
const reader: ApiCaller = { ...writer, scope: 'read' };
const call = (name: string, input: Record<string, unknown>, caller = writer) =>
	runOperation(db, caller, operationByName.get(name)!, input);
const read = (kind = 'move_in', date?: string) => call('get_handover', { id, kind, date }, reader);
const save = (fields: Record<string, unknown>) =>
	call('save_handover', { id, kind: 'move_in', ...fields });
const moveIn = {
	date: '2024-01-02',
	attendees: 'Vermieterin und Mieter',
	rooms: [
		{ name: 'Küche', condition: 'good' },
		{ name: 'Bad', condition: 'worn', note: 'Fuge am Waschbecken' }
	],
	keys: [{ label: 'Wohnungstür', count: 2 }],
	notes: 'Neue Fuge bis Ende des Monats'
};

async function meter(unit: string, installedAt?: string) {
	const [row] = await db
		.insert(meters)
		.values({
			accountId: 'a',
			propertyId,
			unitId: unit,
			kind: 'cold_water',
			serialNumber: '123',
			unit: 'm³',
			installedAt
		})
		.returning();
	return row.id;
}

beforeEach(async () => {
	vi.useFakeTimers({ toFake: ['Date'] });
	vi.setSystemTime(new Date('2026-10-01T10:00:00Z'));
	storage = memoryStorage();
	db = await testDatabase();
	({ unitId, propertyId } = await seedUnit(db, 'a'));
	const [garage] = await db
		.insert(units)
		.values({ accountId: 'a', propertyId, name: 'Garage', kind: 'parking' })
		.returning();
	id = await seedLease(db, 'a', unitId, {
		startDate: '2024-01-01',
		endDate: '2026-06-30',
		tenantIds: [await seedTenant(db, 'a')],
		extraUnitIds: [garage.id]
	});
	meterId = await meter(unitId);
	await meter(garage.id, '2024-03-01');
});

afterEach(() => {
	vi.useRealTimers();
});

describe('Übergabeprotokoll tools', () => {
	it('shows dated meters and nearby estimates, without copying suggestions to a new protocol', async () => {
		await db
			.insert(meterReadings)
			.values({ accountId: 'a', meterId, readAt: '2024-01-03', value: 1.75, estimated: true });
		const [other] = await db
			.insert(units)
			.values({ accountId: 'a', propertyId, name: 'OG', kind: 'apartment' })
			.returning();
		await meter(other.id);
		const draft = await read();
		expect(draft).toMatchObject({
			leaseId: id,
			kind: 'move_in',
			date: '2024-01-01',
			protocol: null,
			photos: [],
			conflicts: [],
			moveInDate: null,
			moveOutDate: null,
			suggestions: {
				rooms: expect.arrayContaining([{ name: 'Flur', condition: 'good', note: null }]),
				keys: expect.arrayContaining([{ label: 'Haustür', count: 2 }])
			},
			meters: [
				{
					id: meterId,
					unitId,
					label: 'Kaltwasser 123',
					unit: 'm³',
					nearby: { readAt: '2024-01-03', estimated: true, value: 1.75 }
				}
			]
		});
		expect(await read('move_in', '2024-03-01')).toMatchObject({
			meters: [{ nearby: null }, { nearby: null }]
		});
		const saved = await save(moveIn);
		expect(saved).toEqual({
			ok: true,
			handoverId: expect.any(String),
			leaseId: id,
			kind: 'move_in'
		});
		expect(await read()).toMatchObject({ protocol: { ...moveIn, readings: [] } });
		expect(JSON.stringify(await read())).not.toContain('accountId');
		expect(await read('move_out')).toMatchObject({
			date: '2026-06-30',
			protocol: null,
			moveInDate: moveIn.date,
			suggestions: {
				rooms: [
					{ name: 'Küche', condition: 'good', note: null },
					{ name: 'Bad', condition: 'good', note: null }
				],
				keys: moveIn.keys
			}
		});
	});

	it('preserves omitted fields on edits and requires a decision for a changed reading date', async () => {
		const readings = [{ meterId, value: 0 }];
		const result = await save({ ...moveIn, readings });
		expect(await save({ notes: 'Besprochen' })).toEqual(result);
		expect(await read()).toMatchObject({ protocol: { ...moveIn, notes: 'Besprochen', readings } });
		await expect(save({ date: '2024-01-05' })).rejects.toMatchObject({ code: 'invalid_input' });
		await expect(save({ clearNotes: true, notes: 'Weiter' })).rejects.toMatchObject({
			code: 'invalid_input'
		});
		expect(await db.select().from(meterReadings)).toMatchObject([
			{ meterId, value: 0, readAt: moveIn.date }
		]);
		const date = '2024-01-05';
		await save({
			date,
			clearNotes: true,
			clearAttendees: true,
			keys: [],
			readings: [{ meterId, value: 1.125 }]
		});
		await save({ rooms: [{ name: 'Keller', condition: 'damaged' }], readings: [] });
		expect(await read()).toMatchObject({
			protocol: {
				date,
				attendees: null,
				notes: null,
				keys: [],
				readings: [],
				rooms: [{ name: 'Keller', condition: 'damaged', note: null }]
			}
		});
		expect(await db.select().from(meterReadings)).toHaveLength(2);
		expect(await db.select().from(auditLog).where(eq(auditLog.entityId, id))).toContainEqual(
			expect.objectContaining({ userId: ownerA.id, action: 'update', entity: 'lease' })
		);
	});

	it('keeps the original snapshot and does not recreate a removed reading when only notes change', async () => {
		await save({ ...moveIn, readings: [{ meterId, value: 4.7 }] });
		const [{ id: readingId }] = await db.select().from(meterReadings);
		await call('delete_meter_reading', { id: meterId, readingId });
		await db.update(meters).set({ serialNumber: 'NEU' }).where(eq(meters.id, meterId));
		await save({ notes: 'Schlüssel nachgereicht' });
		expect(await db.select().from(meterReadings)).toEqual([]);
		expect(await read()).toMatchObject({
			protocol: {
				notes: 'Schlüssel nachgereicht',
				readings: [{ meterId, value: 4.7, label: 'Kaltwasser 123', unit: 'm³' }]
			}
		});
	});

	it('keeps meter corrections separate and reports discrepancies without changing the saved protocol', async () => {
		const readings = [{ meterId, value: 4.7 }];
		await save({ ...moveIn, readings });
		await db.update(meterReadings).set({ estimated: true });
		await expect(save({ notes: 'Neu' })).rejects.toMatchObject({
			code: 'refused',
			message: expect.stringContaining('geschätzt')
		});
		await db.update(meterReadings).set({ value: 5, estimated: false });
		expect(await read()).toMatchObject({
			protocol: { readings, notes: moveIn.notes },
			conflicts: ['Kaltwasser 123'],
			meters: [{ nearby: { value: 5 } }]
		});
		await expect(save({ readings })).rejects.toMatchObject({ code: 'refused' });
		await save({ readings: [{ meterId, value: 5 }] });
		expect(await read()).toMatchObject({ conflicts: [] });
		expect(await db.select().from(meterReadings)).toHaveLength(1);
	});

	it('rejects invalid rooms, keys, dates and readings before changing a meter or protocol', async () => {
		const other = await seedUnit(db, 'b');
		const [foreign] = await db
			.insert(meters)
			.values({ accountId: 'b', ...other, kind: 'heat', unit: 'kWh' })
			.returning();
		const reading = { meterId, value: 12 };
		for (const fields of [
			{ date: moveIn.date },
			{ rooms: moveIn.rooms },
			{ ...moveIn, rooms: [] },
			{ ...moveIn, rooms: [{ name: 'Flur' }] },
			{ ...moveIn, rooms: [{ name: 'Flur', condition: 'unklar' }] },
			{ ...moveIn, keys: [{ label: 'Tor', count: -1 }] },
			{ ...moveIn, readings: [reading, reading] },
			{ ...moveIn, readings: [{ meterId, value: -1 }] },
			{ ...moveIn, readings: [reading, { meterId: foreign.id, value: 3 }] },
			{ ...moveIn, date: '2027-01-01' },
			{ ...moveIn, kind: 'other' }
		]) {
			await expect(save(fields)).rejects.toMatchObject({ status: 400 });
		}
		expect(await listHandovers(db, 'a', id)).toEqual({});
		expect(await db.select().from(meterReadings)).toEqual([]);
		await save(moveIn);
		await expect(save({ ...moveIn, kind: 'move_out', date: '2024-01-01' })).rejects.toMatchObject({
			code: 'refused'
		});
		await save({ ...moveIn, kind: 'move_out', date: '2026-06-30' });
		await expect(save({ date: '2026-07-01' })).rejects.toMatchObject({ code: 'refused' });
		expect(await read()).toMatchObject({ moveInDate: moveIn.date, moveOutDate: '2026-06-30' });
	});

	it('accepts only actual handover photos for the right lease and leaves the archive and readings intact on deletion', async () => {
		const { handoverId } = (await save({ ...moveIn, readings: [{ meterId, value: 3 }] })) as {
			handoverId: string;
		};
		const photo = {
			leaseId: id,
			handoverId,
			fileName: 'Bad.jpg',
			mimeType: 'image/jpeg',
			contentBase64: '/9j/AQ==',
			category: 'Übergabe',
			requestId: crypto.randomUUID()
		};
		const another = await seedUnit(db, 'a');
		const otherId = await seedLease(db, 'a', another.unitId);
		for (const patch of [
			{ leaseId: null },
			{ costItemIds: [await seedCostItem(db, 'a', propertyId)] },
			{ unitId },
			{ contentBase64: 'JVBERi0=' },
			{ mimeType: 'image/gif', contentBase64: 'R0lGODlh' }
		]) {
			await expect(call('upload_document_content', { ...photo, ...patch })).rejects.toMatchObject({
				status: 400
			});
		}
		for (const patch of [
			{ propertyId: another.propertyId },
			{ leaseId: otherId },
			{ handoverId: 'unknown' }
		]) {
			await expect(call('upload_document_content', { ...photo, ...patch })).rejects.toMatchObject({
				status: 404
			});
		}
		expect(await db.select().from(documents)).toEqual([]);
		const reply = await handleMessage(db, writer, {
			jsonrpc: '2.0',
			id: 1,
			method: 'tools/call',
			params: { name: 'upload_document_content', arguments: photo }
		});
		expect(reply).toMatchObject({
			result: {
				structuredContent: {
					id: photo.requestId,
					propertyId,
					leaseId: id,
					handoverId,
					category: 'Übergabe'
				}
			}
		});
		await call('upload_document_content', photo);
		// Reserved handover signature categories cannot be uploaded or assigned via API.
		await expect(
			call('upload_document_content', {
				...photo,
				requestId: crypto.randomUUID(),
				category: 'Unterschrift Vermieter'
			})
		).rejects.toMatchObject({ status: 400 });
		await expect(
			call('assign_document', {
				id: photo.requestId,
				leaseId: id,
				category: 'Unterschrift Mieter'
			})
		).rejects.toMatchObject({ status: 400 });
		expect(await read()).toMatchObject({
			photos: [{ id: photo.requestId, handoverId, name: 'Bad.jpg' }],
			signatures: []
		});
		const { saveHandoverSignature } = await import('../handovers');
		const tinyPng = Uint8Array.from(
			atob(
				'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='
			),
			(char) => char.charCodeAt(0)
		);
		const sig = await saveHandoverSignature(
			db,
			{ accountId: 'a', userId: ownerA.id },
			id,
			'move_in',
			'landlord',
			tinyPng
		);
		expect(sig).toMatchObject({ ok: true });
		expect(await read()).toMatchObject({
			signatures: [
				{ role: 'landlord', name: 'Unterschrift Vermieter Übergabeprotokoll Einzug.png' }
			]
		});
		await save({ notes: 'Geändert nach Unterschrift' });
		expect(await read()).toMatchObject({ signatures: [] });
		expect(await read('move_out')).toMatchObject({ photos: [], signatures: [] });
		expect(await call('delete_handover', { id, kind: 'move_in' })).toEqual({ ok: true });
		expect(await read()).toMatchObject({ protocol: null, photos: [], signatures: [] });
		expect(await db.select().from(meterReadings)).toMatchObject([{ meterId, value: 3 }]);
		expect(await db.select().from(documents)).toMatchObject([
			{ id: photo.requestId, handoverId: null, leaseId: id }
		]);
	});

	it('keeps all protocols and files in the right account and exposes only reads to read keys', async () => {
		const other = await seedUnit(db, 'b');
		const foreignId = await seedLease(db, 'b', other.unitId);
		const target = { id: foreignId, kind: 'move_in' };
		const readable = listTools(reader).map((tool) => tool.name);
		expect(readable).toContain('get_handover');
		for (const name of ['save_handover', 'delete_handover']) {
			expect(readable).not.toContain(name);
			expect(listTools(writer).find((tool) => tool.name === name)).toMatchObject({
				annotations: { destructiveHint: true, readOnlyHint: false }
			});
			const input = name === 'save_handover' ? { ...target, ...moveIn } : target;
			await expect(call(name, input, reader)).rejects.toMatchObject({ status: 403 });
			await expect(call(name, input)).rejects.toMatchObject({ status: 404 });
		}
		expect(listTools(writer).map((tool) => tool.name)).not.toContain('download_handover_pdf');
		await expect(call('download_handover_pdf', target)).rejects.toMatchObject({ status: 404 });
		await expect(call('get_handover', target)).rejects.toMatchObject({ status: 404 });
	});
});
