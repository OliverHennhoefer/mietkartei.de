import { describe, expect, it } from 'vitest';
import { addDays } from '../dates';
import { meterReadings, meters } from './db/schema';
import { getLease } from './leases';
import { portalConsumption } from './portal-consumption';
import { seedLease, seedUnit, testDatabase } from './testing';

async function setup() {
	const db = await testDatabase();
	const { propertyId, unitId } = await seedUnit(db, 'a');
	const leaseId = await seedLease(db, 'a', unitId, {
		startDate: '2025-01-01',
		endDate: '2025-12-31'
	});
	const lease = (await getLease(db, 'a', leaseId))!;
	const meter = { accountId: 'a', propertyId, unitId, kind: 'cold_water' as const, unit: 'm³' };
	const read = (meterId: string, readAt: string, value: number, estimated = false) =>
		db
			.insert(meterReadings)
			.values({ accountId: 'a', meterId, readAt, value, estimated, note: 'Privat' });
	const view = (day = '2026-02-01') => portalConsumption(db, { accountId: 'a', lease }, day);
	return { db, meter, read, view };
}

describe('consumption in the tenant portal', () => {
	it('shows only this lease’s stored readings, through today or move-out, with no internal notes', async () => {
		const { db, meter, read, view } = await setup();
		const other = await seedUnit(db, 'a');
		await db.insert(meters).values([
			{ ...meter, id: 'own', serialNumber: 'KW-1', location: 'Bad' },
			{ ...meter, id: 'house', unitId: null },
			{ ...meter, id: 'other', unitId: other.unitId, propertyId: other.propertyId }
		]);
		await read('house', '2025-03-01', 999);
		await read('other', '2025-03-01', 999);
		await read('own', '2024-12-31', 10);
		await read('own', '2026-01-01', 500);
		expect(await view()).toEqual([]);
		await read('own', '2025-01-01', 12.5);
		await read('own', '2025-12-31', 22, true);
		expect(await view('2025-12-30')).toMatchObject([{ intervals: [], latest: { value: 12.5 } }]);
		const start = { readAt: '2025-01-01', value: 12.5, estimated: false };
		const end = { readAt: '2025-12-31', value: 22, estimated: true };
		expect(await view()).toEqual([
			{
				id: 'own',
				label: 'Kaltwasser KW-1 · Bad',
				unit: 'm³',
				latest: end,
				intervals: [{ start, end, estimated: true, amount: 9.5 }]
			}
		]);
	});

	it('keeps replacements apart, marks estimates at either end and refuses a negative difference', async () => {
		const { db, meter, read, view } = await setup();
		await db.insert(meters).values([
			{ ...meter, id: 'old', removedAt: '2025-05-01' },
			{ ...meter, id: 'new', installedAt: '2025-05-01' }
		]);
		await read('old', '2025-04-01', 100, true);
		await read('old', '2025-05-01', 102);
		await read('old', '2025-05-02', 200);
		await read('new', '2025-04-30', 0);
		await read('new', '2025-05-01', 8);
		await read('new', '2025-06-01', 7);
		expect(await view()).toMatchObject([
			{ id: 'new', intervals: [{ amount: null }] },
			{ id: 'old', intervals: [{ amount: 2, estimated: true }] }
		]);
	});

	it('keeps at most twelve intervals per meter, newest first, including zero consumption', async () => {
		const { db, meter, read, view } = await setup();
		await db.insert(meters).values({ ...meter, id: 'own' });
		for (let day = 0; day < 15; day++) await read('own', addDays('2025-01-01', day), 10);
		const [result] = await view();
		expect(result.intervals).toHaveLength(12);
		expect(result.intervals[0]).toMatchObject({ amount: 0, end: { readAt: '2025-01-15' } });
		expect(result.intervals[11].start.readAt).toBe('2025-01-03');
	});
});
