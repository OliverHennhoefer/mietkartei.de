import { expect, it, vi } from 'vitest';
import { unitRooms, units } from '../db/schema';
import { ownerA, seedLease, seedUnit, testDatabase } from '../testing';
import { operationByName } from './operations';
import { runOperation } from './request';

it('restricts a read key to its own account and labels only the main unit with the room', async ({
	onTestFinished
}) => {
	vi.useFakeTimers({ toFake: ['Date'] });
	vi.setSystemTime(new Date('2025-07-01T10:00:00Z'));
	onTestFinished(() => {
		vi.useRealTimers();
	});
	const db = await testDatabase();
	const { unitId, propertyId } = await seedUnit(db, 'a', { name: 'EG' });
	const other = await seedUnit(db, 'b', { name: 'EG' });
	await db.insert(units).values({
		id: 'parking',
		name: 'Stellplatz',
		kind: 'parking',
		accountId: 'a',
		propertyId
	});
	const room = { name: 'Nord', floorArea: 15, startDate: '2025-01-01' };
	await db.insert(unitRooms).values([
		{ ...room, accountId: 'a', unitId, id: 'north' },
		{ ...room, accountId: 'b', unitId: other.unitId, id: 'foreign' }
	]);
	const whole = await seedLease(db, 'a', unitId, { endDate: '2025-06-30' });
	const id = await seedLease(db, 'a', unitId, {
		startDate: '2025-07-01',
		roomId: 'north',
		extraUnitIds: ['parking']
	});
	await seedLease(db, 'b', other.unitId, { roomId: 'foreign' });

	const read = (operation: string, input = {}) =>
		runOperation(
			db,
			{ user: ownerA, keyId: 'reader', scope: 'read' },
			operationByName.get(operation)!,
			input
		);
	await expect(read('create_room', { ...room, id: unitId, name: 'West' })).rejects.toMatchObject({
		status: 403,
		code: 'forbidden'
	});
	await expect(read('get_property', { id: other.propertyId })).rejects.toMatchObject({
		status: 404
	});
	const leases = await read('list_leases');
	expect(leases).toMatchObject([
		{ id, unitId, roomId: 'north', extraUnitIds: ['parking'], active: true },
		{ id: whole, unitId, active: false }
	]);
	expect(leases).not.toHaveProperty('1.roomId');
	const property = await read('get_property', { id: propertyId });
	expect(property).toMatchObject({
		units: [
			{
				id: unitId,
				rentableRooms: [{ id: 'north' }],
				occupancies: [{ leaseId: id, main: true, roomId: 'north', roomName: 'Nord' }]
			},
			{ id: 'parking', rentableRooms: [], occupancies: [{ leaseId: id, main: false }] }
		]
	});
	expect(property).not.toHaveProperty('units.1.occupancies.0.roomId');
	expect(property).not.toHaveProperty('units.1.occupancies.0.roomName');
});
