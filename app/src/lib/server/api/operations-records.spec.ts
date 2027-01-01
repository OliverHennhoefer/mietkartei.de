import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ApiCaller } from '../api-keys';
import { listAuditLog } from '../audit';
import type { Database } from '../db';
import { getLease } from '../leases';
import { getProperty, getUnit, listUnits } from '../properties';
import { getTenant } from '../tenants';
import { ownerA, seedLease, seedTenant, seedUnit, testDatabase } from '../testing';
import { operationByName } from './operations';
import { runOperation } from './request';

vi.mock(import('$app/env/private'), async (importOriginal) => ({
	...(await importOriginal()),
	GEOCODER_URL: 'off'
}));

let db: Database;
const writer: ApiCaller = { user: ownerA, scope: 'write', keyId: 'key-a' };

const write = (name: string, input: Record<string, unknown> = {}) =>
	runOperation(db, writer, operationByName.get(name)!, input) as Promise<Record<string, unknown>>;

beforeEach(async () => {
	db = await testDatabase();
});

describe('tenant tools', () => {
	it('create, change only the given fields, archive and restore a tenant', async () => {
		const { id } = await write('create_tenant', {
			firstName: 'Erika',
			lastName: 'Mustermann',
			email: 'erika@example.org'
		});
		expect(await getTenant(db, 'a', String(id))).toMatchObject({
			lastName: 'Mustermann',
			email: 'erika@example.org'
		});
		await write('update_tenant', { id, phone: '030 123' });
		expect(await getTenant(db, 'a', String(id))).toMatchObject({
			email: 'erika@example.org',
			phone: '030 123'
		});
		await write('archive_tenant', { id });
		expect((await getTenant(db, 'a', String(id)))?.archivedAt).toBeTruthy();
		await write('restore_tenant', { id });
		expect((await getTenant(db, 'a', String(id)))?.archivedAt).toBeNull();
		const log = await listAuditLog(db, 'a');
		expect(log[0]).toMatchObject({ entityId: id });
	});

	it('answer a refused form with its messages', async () => {
		await expect(
			write('create_tenant', { firstName: 'Erika', lastName: 'M', email: 'nope' })
		).rejects.toMatchObject({
			status: 400,
			code: 'refused',
			message: expect.stringContaining('email:')
		});
	});

	it('refuse to archive a tenant whose lease runs', async () => {
		const { unitId } = await seedUnit(db, 'a');
		const tenantId = await seedTenant(db, 'a');
		await seedLease(db, 'a', unitId, { tenantIds: [tenantId] });
		await expect(write('archive_tenant', { id: tenantId })).rejects.toMatchObject({
			status: 400
		});
	});

	it('do not reach a tenant of another account', async () => {
		const other = await seedTenant(db, 'b');
		await expect(write('update_tenant', { id: other, phone: '1' })).rejects.toMatchObject({
			status: 404
		});
		await expect(write('archive_tenant', { id: other })).rejects.toMatchObject({ status: 404 });
	});
});

describe('property and unit tools', () => {
	it('create a property with a unit and change both', async () => {
		const { id: propertyId } = await write('create_property', {
			name: 'Lindenstraße 5',
			street: 'Lindenstraße 5',
			postalCode: '10115',
			city: 'Berlin',
			cappingPercent: '15',
			acquisitionDate: '2026-01-01'
		});
		const { id: unitId } = await write('create_unit', {
			id: propertyId,
			name: 'EG links',
			kind: 'apartment',
			floorArea: 72.5,
			heatedArea: 70
		});
		expect(await listUnits(db, 'a', String(propertyId))).toHaveLength(1);
		await write('update_unit', { id: unitId, rooms: 3 });
		expect(await getUnit(db, 'a', String(unitId))).toMatchObject({
			floorArea: 72.5,
			heatedArea: 70,
			rooms: 3
		});
		await write('update_property', { id: propertyId, city: 'Potsdam', postalCode: '14467' });
		expect(await getProperty(db, 'a', String(propertyId))).toMatchObject({
			name: 'Lindenstraße 5',
			city: 'Potsdam',
			cappingPercent: 15,
			acquisitionDate: '2026-01-01'
		});
		await write('delete_unit', { id: unitId });
		expect(await listUnits(db, 'a', String(propertyId))).toHaveLength(0);
	});
});

describe('lease tools', () => {
	it('keeps the v1 total on reads and round trips the unit rent without adding parking twice', async () => {
		const { unitId } = await seedUnit(db, 'a');
		const tenantId = await seedTenant(db, 'a');
		const { id } = await write('create_lease', {
			unitId,
			tenantIds: tenantId,
			startDate: '2025-01-01',
			kind: 'residential',
			rentModel: 'fixed',
			operatingCostModel: 'prepayment',
			heatingCostModel: 'prepayment',
			baseRent: 65000,
			parkingRent: 5000
		});
		const initial = {
			baseRent: 70000,
			parkingRent: 5000,
			baseRentIncludingParking: 70000,
			baseRentExcludingParking: 65000
		};
		const current = {
			baseRent: 74000,
			parkingRent: 5000,
			baseRentIncludingParking: 74000,
			baseRentExcludingParking: 69000
		};
		await write('record_rent_change', {
			id,
			validFrom: '2025-07-01',
			reason: 'manual',
			baseRent: current.baseRentExcludingParking,
			parkingRent: current.parkingRent
		});
		const lease = await write('get_lease', { id });
		expect(lease).toMatchObject({
			...initial,
			currentRent: current,
			rentChanges: [initial, current]
		});
		await write('update_lease', {
			id,
			baseRent: lease.baseRentExcludingParking,
			parkingRent: lease.parkingRent
		});
		await write('update_lease', { id, notes: 'Garage' });
		expect(await getLease(db, 'a', String(id))).toMatchObject({
			baseRent: 70000,
			parkingRent: 5000,
			currentRent: { baseRent: 74000, parkingRent: 5000 }
		});
		expect(await write('list_leases')).toMatchObject([{ id, currentRent: current }]);
		expect(await write('get_tenant', { id: tenantId })).toMatchObject({
			leases: [{ id, currentRent: current }]
		});
		expect(await write('get_rent_increase_options', { id })).toMatchObject({
			rentToday: current
		});
	});

	it('creates, reads and edits the index reminder threshold through the REST and MCP operations', async () => {
		const { unitId } = await seedUnit(db, 'a');
		const { id } = await write('create_lease', {
			unitId,
			tenantIds: await seedTenant(db, 'a'),
			startDate: '2025-01-01',
			kind: 'residential',
			rentModel: 'indexed',
			operatingCostModel: 'prepayment',
			heatingCostModel: 'prepayment',
			baseRent: 80000,
			indexBaseMonth: '2025-01',
			indexBaseValue: 120,
			indexThresholdPercent: 2.5
		});
		await write('update_lease', { id, notes: 'Index' });
		expect(await write('get_lease', { id })).toMatchObject({ indexThresholdPercent: 2.5 });
		for (const indexThresholdPercent of [0, -1, 100.01, 2.555, '2,5']) {
			await expect(write('update_lease', { id, indexThresholdPercent })).rejects.toMatchObject({
				status: 400
			});
		}
		await write('update_lease', { id, indexThresholdPercent: 1.75 });
		expect(await write('get_lease', { id })).toMatchObject({ indexThresholdPercent: 1.75 });
		await expect(
			write('update_lease', { id, resetIndexThreshold: true, indexThresholdPercent: 1 })
		).rejects.toMatchObject({ status: 400 });
		await write('update_lease', { id, resetIndexThreshold: true });
		expect(await write('get_lease', { id })).toMatchObject({
			rentModel: 'indexed',
			indexThresholdPercent: null
		});
		await write('update_lease', { id, indexThresholdPercent: 2 });
		await write('update_lease', { id, rentModel: 'fixed' });
		expect(await write('get_lease', { id })).toMatchObject({ indexThresholdPercent: null });
	});

	it('accepts named parties and a separate contact and keeps both on partial writes', async () => {
		const { unitId } = await seedUnit(db, 'a');
		const contact = await seedTenant(db, 'a', { firstName: 'Ada' });
		const ben = await seedTenant(db, 'a', { firstName: 'Ben' });
		const clara = await seedTenant(db, 'a', { firstName: 'Clara' });
		const { id } = await write('create_lease', {
			unitId,
			tenantIds: [contact, ben, clara].join(','),
			mainTenantIds: [clara, ben].join(','),
			contactTenantId: contact,
			letterLanguage: 'en',
			startDate: '2025-01-01',
			kind: 'residential',
			rentModel: 'fixed',
			operatingCostModel: 'prepayment',
			heatingCostModel: 'prepayment',
			baseRent: 65000
		});
		await write('update_lease', { id, notes: 'WG' });
		expect(await getLease(db, 'a', String(id))).toMatchObject({
			letterLanguage: 'en',
			tenants: [
				{ id: contact, isContact: true, isMainTenant: false },
				{ id: ben, isMainTenant: true },
				{ id: clara, isMainTenant: true }
			]
		});
		await write('update_lease', { id, mainTenantIds: ben, contactTenantId: clara });
		expect(await getLease(db, 'a', String(id))).toMatchObject({
			tenants: [
				{ id: contact },
				{ id: ben, isMainTenant: true },
				{ id: clara, isContact: true, isMainTenant: false }
			]
		});
	});

	it('creates an apartment room and preserves the room on lease edits', async () => {
		const { unitId, propertyId } = await seedUnit(db, 'a');
		await write('create_room', {
			id: unitId,
			name: 'Süd',
			floorArea: 15.5,
			startDate: '2025-01-01'
		});
		const property = await write('get_property', { id: propertyId });
		const [unit] = property.units as { rentableRooms: { id: string; name: string }[] }[];
		const [{ id: roomId }] = unit.rentableRooms;
		const { id } = await write('create_lease', {
			unitId,
			roomId,
			tenantIds: await seedTenant(db, 'a'),
			startDate: '2025-01-01',
			kind: 'residential',
			rentModel: 'fixed',
			operatingCostModel: 'prepayment',
			heatingCostModel: 'prepayment',
			baseRent: 50000
		});
		await write('update_lease', { id, notes: 'OK' });
		expect(await getLease(db, 'a', String(id))).toMatchObject({ roomId, notes: 'OK' });
	});
	it('create a lease in cents, change it, add persons and a deposit, and end it', async () => {
		const { unitId } = await seedUnit(db, 'a');
		const tenantId = await seedTenant(db, 'a');
		const { id } = await write('create_lease', {
			unitId,
			tenantIds: tenantId,
			startDate: '2024-01-01',
			kind: 'residential',
			rentModel: 'fixed',
			operatingCostModel: 'prepayment',
			heatingCostModel: 'prepayment',
			baseRent: 65050,
			operatingCostPrepayment: 15000,
			securityDeposit: 195000
		});
		const leaseId = String(id);
		expect(await getLease(db, 'a', leaseId)).toMatchObject({
			baseRent: 65050,
			operatingCostPrepayment: 15000,
			securityDeposit: 195000
		});
		await write('update_lease', { id: leaseId, notes: 'Hund erlaubt' });
		expect(await getLease(db, 'a', leaseId)).toMatchObject({
			baseRent: 65050,
			notes: 'Hund erlaubt'
		});
		// The dialog redirects must not add the lease id to these operation results.
		expect(
			await write('add_lease_tenant', { id: leaseId, tenantId: await seedTenant(db, 'a') })
		).toEqual({ ok: true });
		expect(
			await write('add_lease_persons', { id: leaseId, validFrom: '2025-03-01', persons: 2 })
		).toEqual({ ok: true });
		await write('record_deposit_movement', {
			id: leaseId,
			date: '2024-01-02',
			kind: 'received',
			amount: 195000
		});
		// Notice in January ends a residential lease at the end of April at the earliest.
		await expect(
			write('end_lease', {
				id: leaseId,
				terminatedAt: '2026-01-10',
				terminatedBy: 'tenant',
				endDate: '2026-01-31'
			})
		).rejects.toMatchObject({ status: 400, message: expect.stringContaining('573c') });
		expect(
			await write('end_lease', {
				id: leaseId,
				terminatedAt: '2026-01-10',
				terminatedBy: 'tenant',
				endDate: '2026-04-30'
			})
		).toEqual({ ok: true });
		expect((await getLease(db, 'a', leaseId))?.endDate).toBe('2026-04-30');
	});
});
