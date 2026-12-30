import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Database } from '#lib/server/db/index.ts';
import { createLease } from '#lib/server/leases.ts';
import { listRooms, saveRoom } from '#lib/server/rooms.ts';
import { saveSelfUse } from '#lib/server/tax-allocation.ts';
import {
	contextA,
	leaseInput,
	outcome,
	routeEvent,
	seedLease,
	seedUnit,
	testDatabase
} from '#lib/server/testing.ts';
import { actions, load } from './+page.server';
import { actions as editActions, load as loadEdit } from './bearbeiten/+page.server';

let db: Database;
let propertyId: string;
let unitId: string;

beforeEach(async () => {
	db = await testDatabase();
	({ propertyId, unitId } = await seedUnit(db, 'a', { floorArea: 60 }));
});

function run(handler: (event: never) => unknown, options: Parameters<typeof routeEvent>[1] = {}) {
	return outcome(() => handler(routeEvent(db, options)));
}

describe('objekte/[id]/einheiten/[unitId]', () => {
	it('loads rooms and leases and refuses units of another property or account', async () => {
		const saved = await saveRoom(db, contextA, unitId, {
			name: 'Nord',
			floorArea: 20,
			startDate: '2025-01-01',
			endDate: null
		});
		if (!saved.ok) throw new Error(saved.message);
		const loaded = await run(load, { params: { id: propertyId, unitId } });
		expect(loaded).toMatchObject({
			data: {
				unit: { id: unitId },
				rooms: [{ id: saved.id, name: 'Nord', floorArea: 20 }]
			}
		});
		expect(await run(load, { params: { id: 'wrong-property', unitId } })).toMatchObject({
			error: 404
		});
		const other = await seedUnit(db, 'b');
		expect(
			await run(load, { params: { id: other.propertyId, unitId: other.unitId } })
		).toMatchObject({ error: 404 });
	});

	it('offers no new letting when self-use follows the lease and resumes after its last day', async ({
		onTestFinished
	}) => {
		vi.useFakeTimers({ toFake: ['Date'] });
		onTestFinished(() => {
			vi.useRealTimers();
		});
		vi.setSystemTime(new Date('2026-03-14T10:00:00Z'));
		const page = () => run(load, { params: { id: propertyId, unitId } });
		await seedLease(db, 'a', unitId, { endDate: '2026-03-14' });
		expect(await page()).toMatchObject({ data: { selfUsed: false, suggestLetting: true } });
		expect(
			await saveSelfUse(db, contextA, propertyId, {
				id: null,
				unitId,
				startDate: '2026-03-15',
				endDate: '2026-03-17'
			})
		).toBe('saved');
		expect(await page()).toMatchObject({ data: { selfUsed: false, suggestLetting: false } });
		for (const day of ['15', '17']) {
			vi.setSystemTime(new Date(`2026-03-${day}T10:00:00Z`));
			expect(await page()).toMatchObject({ data: { selfUsed: true, suggestLetting: false } });
		}
		vi.setSystemTime(new Date('2026-03-18T10:00:00Z'));
		expect(await page()).toMatchObject({ data: { selfUsed: false, suggestLetting: true } });
	});

	it('creates, updates, preserves failed inputs and deletes unused rooms', async () => {
		const created = await run(actions.room, {
			params: { id: propertyId, unitId },
			form: { name: 'Nord', floorArea: '20,5', startDate: '2025-01-01', endDate: '' }
		});
		expect(created).toEqual({ redirect: `/objekte/${propertyId}/einheiten/${unitId}#zimmer` });
		const [room] = await listRooms(db, 'a', unitId);
		expect(room).toMatchObject({ name: 'Nord', floorArea: 20.5, startDate: '2025-01-01' });

		// Validation error preserves typed values.
		const invalid = await run(actions.room, {
			params: { id: propertyId, unitId },
			form: { name: 'Süd', floorArea: '50', startDate: '2025-01-01', endDate: '' }
		});
		expect(invalid).toMatchObject({
			fail: 400,
			data: {
				roomError: expect.stringContaining('größer als die Wohnung'),
				roomValues: { name: 'Süd', floorArea: '50', startDate: '2025-01-01', endDate: '' }
			}
		});

		// Deleting an unused room works; deleting a missing or in-use room fails cleanly.
		const deleted = await run(actions.deleteRoom, {
			params: { id: propertyId, unitId },
			form: { roomId: room.id }
		});
		expect(deleted).toEqual({ redirect: `/objekte/${propertyId}/einheiten/${unitId}#zimmer` });
		expect(await listRooms(db, 'a', unitId)).toEqual([]);

		expect(
			await run(actions.deleteRoom, {
				params: { id: propertyId, unitId },
				form: { roomId: 'missing' }
			})
		).toMatchObject({ fail: 400, data: { roomError: expect.stringContaining('nicht') } });

		const created2 = await saveRoom(db, contextA, unitId, {
			name: 'West',
			floorArea: 20,
			startDate: '2025-01-01',
			endDate: null
		});
		if (!created2.ok) throw new Error(created2.message);
		await createLease(db, contextA, leaseInput(unitId, { roomId: created2.id }));
		expect(
			await run(actions.deleteRoom, {
				params: { id: propertyId, unitId },
				form: { roomId: created2.id }
			})
		).toMatchObject({ fail: 400, data: { roomError: expect.stringContaining('Mietvertrag') } });
	});

	it('refuses shrinking the apartment below its rooms when editing the unit', async () => {
		await saveRoom(db, contextA, unitId, {
			name: 'Nord',
			floorArea: 25,
			startDate: '2025-01-01',
			endDate: null
		});
		await saveRoom(db, contextA, unitId, {
			name: 'Süd',
			floorArea: 20,
			startDate: '2025-01-01',
			endDate: null
		});
		expect(await run(loadEdit, { params: { id: propertyId, unitId } })).toMatchObject({
			data: { unit: { id: unitId } }
		});
		const shrunk = await run(editActions.update, {
			params: { id: propertyId, unitId },
			form: { name: 'WG', kind: 'apartment', floorArea: '40' }
		});
		expect(shrunk).toMatchObject({
			fail: 400,
			data: {
				errors: { floorArea: expect.stringContaining('WG-Zimmern') },
				values: { name: 'WG', kind: 'apartment', floorArea: '40' }
			}
		});
		const ok = await run(editActions.update, {
			params: { id: propertyId, unitId },
			form: { name: 'WG', kind: 'apartment', floorArea: '55' }
		});
		expect(ok).toEqual({ redirect: `/objekte/${propertyId}/einheiten/${unitId}` });
	});
});
