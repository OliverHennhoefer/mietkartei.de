import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { addDays, today } from '#lib/dates.ts';
import type { Database } from '#lib/server/db/index.ts';
import {
	lettings,
	meterReadings,
	meters,
	operatingCostStatements,
	properties,
	statementResults,
	tenants
} from '#lib/server/db/schema.ts';
import { createSettlement, deleteSettlement } from '#lib/server/deposit-settlements.ts';
import { listDeadlines } from '#lib/server/deadlines.ts';
import { addDepositMovement } from '#lib/server/deposits.ts';
import { deleteHandover, saveHandover } from '#lib/server/handovers.ts';
import { getLease, updateLeaseParty } from '#lib/server/leases.ts';
import { saveRoom } from '#lib/server/rooms.ts';
import {
	contextA,
	outcome,
	routeEvent,
	seedLease,
	seedTenant,
	seedUnit,
	testDatabase
} from '#lib/server/testing.ts';
import { load } from './+page.server';

let db: Database;
let unitId: string;
let propertyId: string;
const endDate = '2025-06-30';
const handover = {
	date: endDate,
	attendees: null,
	rooms: [{ name: 'Bad', condition: 'damaged' as const, note: null }],
	keys: [{ label: 'Haustür', count: 2 }],
	readings: {},
	notes: null
};

beforeEach(async () => {
	db = await testDatabase();
	({ unitId, propertyId } = await seedUnit(db, 'a'));
});

async function page(id: string) {
	const lease = await getLease(db, 'a', id);
	return outcome(() => load(routeEvent(db, { params: { id }, parent: { lease } })));
}

describe('Mieterwechsel', () => {
	it('requires an end date and omits deposit, meters and statements when not applicable', async () => {
		const id = await seedLease(db, 'a', unitId, {
			endDate,
			securityDeposit: 0,
			operatingCostModel: 'flat',
			heatingCostModel: 'tenant_contract',
			heatingCostPrepayment: 0
		});
		expect(await page(id)).toMatchObject({
			data: {
				freeFrom: '2025-07-01',
				meters: [],
				statements: [],
				deposit: null,
				moveOut: null,
				next: null,
				lettingId: null
			}
		});
		const open = await seedLease(db, 'a', unitId, { startDate: '2025-07-01' });
		expect(await page(open)).toEqual({ redirect: `/vertraege/${open}` });
	});

	it('follows the open letting and then only the immediate successor, including its own move-in', async () => {
		const space = await seedUnit(db, 'a');
		const id = await seedLease(db, 'a', unitId, { endDate, extraUnitIds: [space.unitId] });
		await seedLease(db, 'a', space.unitId, { startDate: '2025-07-01' });
		await db.insert(lettings).values([
			{ accountId: 'a', unitId, closedAt: endDate },
			{ id: 'open', accountId: 'a', unitId }
		]);
		expect(await page(id)).toMatchObject({ data: { next: null, lettingId: 'open' } });
		const next = await seedLease(db, 'a', unitId, {
			startDate: '2025-07-04',
			endDate: '2025-09-30'
		});
		await seedLease(db, 'a', unitId, { startDate: '2025-10-01' });
		await saveHandover(db, contextA, id, 'move_in', { ...handover, date: '2025-01-01' });
		expect(await page(id)).toMatchObject({
			data: { next: { id: next, vacantDays: 3, moveIn: null }, lettingId: null }
		});
		await saveHandover(db, contextA, next, 'move_in', { ...handover, date: '2025-07-04' });
		expect(await page(id)).toMatchObject({ data: { next: { id: next, moveIn: '2025-07-04' } } });
	});

	it('recognizes a unit included as an extra in the new lease without a vacancy', async () => {
		const id = await seedLease(db, 'a', unitId, { endDate });
		const other = await seedUnit(db, 'a');
		const next = await seedLease(db, 'a', other.unitId, {
			extraUnitIds: [unitId],
			startDate: '2025-07-01'
		});
		expect(await page(id)).toMatchObject({ data: { next: { id: next, vacantDays: 0 } } });
	});

	it('previews the main parties and contact of the departing room on the last day', async () => {
		const startDate = today();
		const end = addDays(startDate, 30);
		const room = await saveRoom(db, contextA, unitId, {
			name: 'Nord',
			floorArea: 20,
			startDate,
			endDate: null
		});
		if (!room.ok) throw new Error(room.message);
		const former = await seedTenant(db, 'a', { lastName: 'Alt', street: 'Alter Weg 1' });
		const main = await seedTenant(db, 'a', { firstName: 'Doğa', lastName: 'Yılmaz' });
		const second = await seedTenant(db, 'a', { firstName: 'Lena', lastName: 'Berg' });
		const contact = await seedTenant(db, 'a', { firstName: 'Kim', street: 'Am See 2' });
		const id = await seedLease(db, 'a', unitId, {
			roomId: room.id,
			startDate,
			endDate: end,
			tenantIds: [former, main, second, contact],
			mainTenantIds: [former, main, second],
			contactTenantId: contact
		});
		await updateLeaseParty(db, contextA, id, former, { joinedOn: null, leftOn: addDays(end, -1) });
		await updateLeaseParty(db, contextA, id, main, { joinedOn: end, leftOn: null });
		const successor = await seedTenant(db, 'a', { lastName: 'Neu' });
		await seedLease(db, 'a', unitId, {
			roomId: room.id,
			startDate: addDays(end, 1),
			tenantIds: [successor]
		});
		const names = ['Lena Berg', 'Doğa Yılmaz'];
		expect(await page(id)).toMatchObject({
			data: {
				statements: [
					{
						recipient: {
							leaseId: id,
							tenantId: contact,
							tenantName: 'Kim Mustermann',
							lines: [...names, 'Am See 2'],
							reviewReason: 'incomplete'
						}
					}
				]
			}
		});
		await db
			.update(tenants)
			.set({ postalCode: '01067', city: 'Dresden' })
			.where(eq(tenants.id, contact));
		expect(await page(id)).toMatchObject({
			data: {
				statements: [
					{
						recipient: {
							tenantId: contact,
							lines: [...names, 'Am See 2', '01067 Dresden'],
							reviewReason: null
						}
					}
				]
			}
		});
	});

	it('compares the postal address with each billing property even before the first draft', async () => {
		const extra = await seedUnit(db, 'a', { name: 'Garage' });
		await db
			.update(properties)
			.set({ street: 'Markt 2' })
			.where(eq(properties.id, extra.propertyId));
		const tenantId = await seedTenant(db, 'a');
		const id = await seedLease(db, 'a', unitId, {
			endDate,
			tenantIds: [tenantId],
			extraUnitIds: [extra.unitId]
		});
		expect(await page(id)).toMatchObject({
			data: {
				statements: [
					{
						propertyId,
						recipient: {
							tenantId,
							reviewReason: 'property',
							lines: ['Erika Mustermann', 'Lindenstraße 4', '10115 Berlin']
						}
					},
					{
						propertyId: extra.propertyId,
						recipient: {
							tenantId,
							reviewReason: 'property',
							lines: ['Erika Mustermann', 'Markt 2', '10115 Berlin']
						}
					}
				]
			}
		});
		await db
			.update(tenants)
			.set({ street: 'Lindenstr. 4', postalCode: '10115', city: 'Berlin' })
			.where(eq(tenants.id, tenantId));
		expect(await page(id)).toMatchObject({
			data: {
				statements: [
					{ propertyId, recipient: { reviewReason: 'same' } },
					{ propertyId: extra.propertyId, recipient: { reviewReason: null } }
				]
			}
		});
	});

	it('checks only meters in service at lease end, independent of the protocol and its deletion', async () => {
		const other = await seedUnit(db, 'a');
		const id = await seedLease(db, 'a', unitId, { endDate, extraUnitIds: [other.unitId] });
		const meter = { accountId: 'a', propertyId, unitId, kind: 'cold_water' as const, unit: 'm³' };
		await db.insert(meters).values([
			{ ...meter, id: 'flat' },
			{ ...meter, id: 'old', removedAt: '2025-06-29' },
			{ ...meter, id: 'future', installedAt: '2025-07-01' },
			{ ...meter, id: 'house', unitId: null },
			{ ...meter, id: 'extra', ...other }
		]);
		await db.insert(meterReadings).values([
			{ accountId: 'a', meterId: 'flat', value: 1, readAt: '2025-06-26' },
			{ accountId: 'a', meterId: 'extra', value: 4, readAt: '2025-07-03', estimated: true }
		]);
		expect(await page(id)).toMatchObject({
			data: {
				meters: expect.arrayContaining([
					expect.objectContaining({ id: 'flat', reading: null }),
					expect.objectContaining({
						id: 'extra',
						propertyId: other.propertyId,
						reading: expect.objectContaining({ estimated: true })
					})
				])
			}
		});
		await saveHandover(db, contextA, id, 'move_out', { ...handover, readings: { flat: 2 } });
		expect(await page(id)).toMatchObject({
			data: {
				meters: [{}, {}],
				moveOut: { date: endDate, damage: ['Bad'], photos: 0, keys: 2 },
				statements: [{ propertyId }, { propertyId: other.propertyId }]
			}
		});
		await deleteHandover(db, contextA, id, 'move_out');
		expect(await page(id)).toMatchObject({
			data: {
				moveOut: null,
				meters: expect.arrayContaining([
					expect.objectContaining({ id: 'flat', reading: expect.objectContaining({ value: 2 }) })
				])
			}
		});
	});

	it('keeps the reading reminder until the billing cut is covered, including a non-calendar year', async () => {
		const id = await seedLease(db, 'a', unitId, { endDate });
		const accountId = 'a';
		await db
			.insert(meters)
			.values({ accountId, propertyId, unitId, id: 'm', kind: 'heat', unit: 'kWh' });
		await db
			.insert(meterReadings)
			.values({ accountId, meterId: 'm', value: 10, readAt: '2025-06-27' });
		const pending = async () =>
			(await listDeadlines(db, accountId)).some((row) => row.kind === 'meter_reading');
		// 27 June is four days before the new occupancy or vacancy on 1 July.
		expect(await page(id)).toMatchObject({
			data: { meters: [{ date: '2025-07-01', reading: null }] }
		});
		expect(await pending()).toBe(true);
		// In a July–June billing cycle the final day itself is the bound.
		await db
			.insert(operatingCostStatements)
			.values({ accountId, propertyId, periodStart: '2024-07-01', periodEnd: endDate });
		expect(await page(id)).toMatchObject({
			data: { meters: [{ date: endDate, reading: { value: 10 } }] }
		});
		expect(await pending()).toBe(false);
	});

	it('updates the ledger and deposit when a settlement is made or undone', async () => {
		const leaseId = await seedLease(db, 'a', unitId, { startDate: '2025-06-01', endDate });
		await addDepositMovement(db, contextA, {
			leaseId,
			date: '2025-06-01',
			kind: 'received',
			amount: 180000
		});
		const initial = {
			data: { balance: 80000, deposit: { held: 180000, settledOn: null, reviewBy: '2025-12-30' } }
		};
		expect(await page(leaseId)).toMatchObject(initial);
		await createSettlement(db, contextA, leaseId, {
			date: '2025-07-02',
			interest: 0,
			deductions: [],
			offsetArrears: true
		});
		expect(await page(leaseId)).toMatchObject({
			data: {
				balance: 0,
				deposit: { held: 0, settledOn: '2025-07-02', payout: 100000, balanced: true }
			}
		});
		await deleteSettlement(db, contextA, leaseId);
		expect(await page(leaseId)).toMatchObject(initial);
	});

	it('continues a non-calendar year and checks the result and delivery of this lease on corrections', async () => {
		const leaseId = await seedLease(db, 'a', unitId, { endDate });
		const next = await seedLease(db, 'a', unitId, { startDate: '2025-07-01' });
		const previous = {
			accountId: 'a',
			propertyId,
			periodStart: '2024-04-01',
			periodEnd: '2025-03-31'
		};
		await db.insert(operatingCostStatements).values(previous);
		expect(await page(leaseId)).toMatchObject({
			data: {
				statements: [
					{
						period: { start: '2025-04-01', end: '2026-03-31' },
						deadline: '2027-03-31',
						latest: null
					}
				]
			}
		});
		const final = {
			...previous,
			id: 'final',
			periodStart: '2025-04-01',
			periodEnd: '2026-03-31',
			status: 'approved' as const
		};
		await db.insert(operatingCostStatements).values(final);
		const result = {
			accountId: 'a',
			statementId: 'final',
			balance: 7000,
			deliveredOn: '2026-04-05',
			result: '{}'
		};
		await db.insert(statementResults).values({ ...result, leaseId: next });
		expect(await page(leaseId)).toMatchObject({
			data: {
				statements: [
					{ deadline: '2027-03-31', latest: { balance: null, deliveredOn: null }, recipient: null }
				]
			}
		});
		await db.insert(statementResults).values({ ...result, leaseId, balance: 0 });
		expect(await page(leaseId)).toMatchObject({
			data: { statements: [{ deadline: null, latest: { balance: 0, deliveredOn: '2026-04-05' } }] }
		});
		await db
			.insert(operatingCostStatements)
			.values({ ...final, id: 'fix', correctsId: 'final', version: 2, status: 'draft' });
		expect(await page(leaseId)).toMatchObject({
			data: {
				statements: [
					{
						deadline: null,
						latest: { id: 'fix', status: 'draft' },
						recipient: { leaseId, reviewReason: 'property' }
					}
				]
			}
		});
		await db
			.update(operatingCostStatements)
			.set({ status: 'approved' })
			.where(eq(operatingCostStatements.id, 'fix'));
		await db
			.insert(statementResults)
			.values({ ...result, leaseId, statementId: 'fix', balance: -2000, deliveredOn: null });
		expect(await page(leaseId)).toMatchObject({
			data: {
				statements: [
					{
						deadline: null,
						latest: { id: 'fix', balance: -2000, deliveredOn: null },
						recipient: null
					}
				]
			}
		});
	});
});
