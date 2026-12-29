import { expect, it } from 'vitest';
import { unitRooms } from '#lib/server/db/schema.ts';
import { getLease } from '#lib/server/leases.ts';
import { routeEvent, seedLease, seedUnit, testDatabase } from '#lib/server/testing.ts';
import { load } from './[id]/mieterwechsel/+page.server';

it('skips the neighbouring room at turnover but recognizes a subsequent whole-apartment lease', async () => {
	const db = await testDatabase();
	const { unitId } = await seedUnit(db, 'a');
	const room = { accountId: 'a', unitId, floorArea: 15, startDate: '2025-01-01' };
	await db.insert(unitRooms).values([
		{ ...room, id: 'north', name: 'Nord' },
		{ ...room, id: 'south', name: 'Süd' }
	]);
	const id = await seedLease(db, 'a', unitId, { roomId: 'north', endDate: '2025-05-31' });
	const lease = await getLease(db, 'a', id);
	const page = () => load(routeEvent(db, { params: { id }, parent: { lease } }));
	await seedLease(db, 'a', unitId, {
		roomId: 'south',
		startDate: '2025-06-01',
		endDate: '2025-06-30'
	});
	expect(await page()).toMatchObject({ freeFrom: '2025-06-01', next: null });
	const successor = await seedLease(db, 'a', unitId, { startDate: '2025-07-01' });
	expect(await page()).toMatchObject({ next: { id: successor, vacantDays: 30 } });
});
