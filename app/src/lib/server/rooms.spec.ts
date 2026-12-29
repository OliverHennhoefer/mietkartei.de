import { describe, it, expect } from 'vitest';
import { testDatabase, contextA, integrityProblems, seedUnit, leaseInput } from './testing';
import { createLease, getLease, leaseInputOf, updateLease, endLease } from './leases';
import { saveRoom, listRooms } from './rooms';
import { nextTenancy } from './tenant-turnover';

const room = { name: 'Nord', floorArea: 15, startDate: '2025-01-01', endDate: null };
async function setup() {
	const db = await testDatabase();
	const { unitId } = await seedUnit(db, 'a', { floorArea: 40 });
	const first = await saveRoom(db, contextA, unitId, room);
	const second = await saveRoom(db, contextA, unitId, { ...room, name: 'Süd' });
	if (!first.ok || !second.ok) throw Error('setup');
	return { db, unitId, north: first.id, south: second.id };
}
describe('room leases', () => {
	it('isolates rooms by account and validates use periods, areas and names', async () => {
		const { db, unitId, north } = await setup();
		const { unitId: other } = await seedUnit(db, 'b');
		expect(await listRooms(db, 'b', unitId)).toEqual([]);
		expect((await saveRoom(db, contextA, other, room)).ok).toBe(false);
		for (const invalid of [
			{ name: '' },
			{ floorArea: 0 },
			{ name: 'West', floorArea: 11 },
			{ startDate: '2025-02-31' },
			{ name: 'nord' },
			{ endDate: '2024-12-31' }
		]) {
			expect((await saveRoom(db, contextA, unitId, { ...room, ...invalid })).ok).toBe(false);
		}
		expect((await saveRoom(db, contextA, unitId, room, 'missing')).ok).toBe(false);
		const { unitId: second } = await seedUnit(db, 'a');
		expect((await createLease(db, contextA, leaseInput(second, { roomId: north }))).ok).toBe(false);
		expect(
			(
				await createLease(
					db,
					contextA,
					leaseInput(unitId, { roomId: north, startDate: '2024-12-31' })
				)
			).ok
		).toBe(false);
		expect(
			(await saveRoom(db, contextA, unitId, { ...room, endDate: '2025-12-31' }, north)).ok
		).toBe(true);
		expect((await createLease(db, contextA, leaseInput(unitId, { roomId: north }))).ok).toBe(false);
	});
	it('allows parallel room leases and protects the whole apartment and any extra unit', async () => {
		const { db, unitId, north, south } = await setup();
		const { unitId: garage } = await seedUnit(db, 'a');
		const first = await createLease(
			db,
			contextA,
			leaseInput(unitId, { roomId: north, extraUnitIds: [garage] })
		);
		if (!first.ok) throw Error('setup');
		expect(
			await createLease(db, contextA, leaseInput(unitId, { roomId: south, extraUnitIds: [garage] }))
		).toMatchObject({ reason: 'overlap' });
		expect((await createLease(db, contextA, leaseInput(unitId, { roomId: south }))).ok).toBe(true);
		expect(
			(await saveRoom(db, contextA, unitId, { ...room, endDate: '2025-05-30' }, north)).ok
		).toBe(false);
		expect(await createLease(db, contextA, leaseInput(unitId))).toMatchObject({
			reason: 'overlap'
		});
		const lease = (await getLease(db, 'a', first.id))!;
		expect(lease.unit.name).toContain('Nord');
		expect(
			await updateLease(db, contextA, first.id, { ...leaseInputOf(lease), baseRent: 65000 })
		).toEqual({ ok: true });
		expect(
			await endLease(db, contextA, first.id, {
				terminatedAt: '2025-02-01',
				terminatedBy: 'tenant',
				endDate: '2025-05-31'
			})
		).toBe('ended');
		expect(
			await createLease(
				db,
				contextA,
				leaseInput(unitId, { roomId: north, startDate: '2025-05-31' })
			)
		).toMatchObject({ reason: 'overlap' });
		expect(
			(
				await createLease(
					db,
					contextA,
					leaseInput(unitId, { roomId: north, startDate: '2025-07-01' })
				)
			).ok
		).toBe(true);
		expect((await nextTenancy(db, 'a', unitId, '2025-05-31', north))?.vacantDays).toBe(30);
		expect(await integrityProblems(db)).toEqual([]);
	});
	it('protects against simultaneous writes and a room lease inside a whole lease', async () => {
		const { db, unitId, north } = await setup();
		await createLease(db, contextA, leaseInput(unitId, { endDate: '2025-01-31' }));
		expect(await createLease(db, contextA, leaseInput(unitId, { roomId: north }))).toMatchObject({
			reason: 'overlap'
		});
		const results = await Promise.all(
			[1, 2].map(() =>
				createLease(db, contextA, leaseInput(unitId, { roomId: north, startDate: '2025-02-01' }))
			)
		);
		expect(results.filter((x) => x.ok)).toHaveLength(1);
		expect(await integrityProblems(db)).toEqual([]);
	});
});
