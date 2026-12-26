import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { firstOfMonth, monthOf, today } from '#lib/dates.ts';
import type { Database } from '#lib/server/db/index.ts';
import {
	auditLog,
	costItems,
	leaseTenants,
	leases,
	operatingCostStatements,
	payments,
	properties,
	rentChanges,
	rentCharges,
	tenants,
	units
} from '#lib/server/db/schema.ts';
import { outcome, routeEvent, seedTenant, seedUnit, testDatabase } from '#lib/server/testing.ts';
import { actions, load } from './+page.server';

let db: Database;
beforeEach(async () => {
	db = await testDatabase();
});

const draft = {
	confirmed: 'on',
	mode: 'lease',
	propertyName: 'Kiel',
	propertyKind: 'condominium',
	street: 'Quellenweg 67',
	postalCode: '24103',
	city: 'Kiel',
	unitName: 'DG links',
	floorArea: '71,5',
	tenantIds: 'new:Anna|Quellenbach',
	startDate: '2022-04-01',
	baseRent: '850,00',
	securityDeposit: '2.400,00',
	operatingCostModel: 'prepayment',
	heatingCostModel: 'prepayment',
	persons: '2',
	operatingCostPrepayment: '100,00',
	heatingCostPrepayment: '70,00',
	notes: 'Vorjahr 2025 · 2.040,00 € geleistete Vorauszahlungen · 133,00 € Nachzahlung'
};

function submit(overrides: Record<string, string | string[]> = {}) {
	return outcome(() => actions.default(routeEvent(db, { form: { ...draft, ...overrides } })));
}

describe('document onboarding', () => {
	it('creates one linked set, booking only the current month and ignoring injected fields', async () => {
		const other = await seedUnit(db, 'b');
		const result = await submit({
			openingBalance: '123',
			ledgerStart: draft.startDate,
			extraUnitIds: other.unitId,
			accountId: 'b',
			rentDueDay: '17',
			parkingRent: '50',
			rentModel: 'indexed'
		});
		const [lease] = await db.select().from(leases);
		expect(result).toEqual({ redirect: '/vertraege/' + lease.id });
		const [house] = await db.select().from(properties).where(eq(properties.accountId, 'a'));
		const [unit] = await db.select().from(units).where(eq(units.accountId, 'a'));
		const [person] = await db.select().from(tenants);
		expect(house).toMatchObject({ name: 'Kiel', kind: 'condominium' });
		expect(unit).toMatchObject({
			propertyId: house.id,
			name: 'DG links',
			floorArea: 71.5,
			notes: null
		});
		expect(person).toMatchObject({ firstName: 'Anna', lastName: 'Quellenbach', accountId: 'a' });
		expect(lease).toMatchObject({
			unitId: unit.id,
			mainTenantId: person.id,
			accountId: 'a',
			rentDueDay: 3,
			ledgerStart: firstOfMonth(monthOf(today())),
			startDate: draft.startDate,
			rentModel: 'fixed',
			securityDeposit: 240000,
			notes: draft.notes
		});
		expect(await db.select().from(rentCharges)).toMatchObject([
			{
				leaseId: lease.id,
				period: monthOf(today()),
				amount: 102000,
				kind: 'rent',
				baseRent: 85000,
				operatingCostPrepayment: 10000,
				heatingCostPrepayment: 7000
			}
		]);
		expect(await db.select().from(payments)).toEqual([]);
		expect(await db.select().from(costItems)).toEqual([]);
		expect(await db.select().from(operatingCostStatements)).toEqual([]);
		expect(await db.select().from(auditLog).where(eq(auditLog.action, 'import'))).toHaveLength(1);
		expect(await submit()).toMatchObject({
			fail: 400,
			data: { errors: { propertyId: expect.any(String) } }
		});
		expect(await db.select().from(leases)).toHaveLength(1);
	});

	it('can import just the unit from a statement, then reuse it and the account’s tenants', async () => {
		const person = await seedTenant(db, 'a', { email: 'erika@example.org' });
		const saved = await submit({ mode: 'unit' });
		const [unit] = await db.select().from(units);
		expect(saved).toEqual({ redirect: '/objekte/' + unit.propertyId + '/einheiten/' + unit.id });
		expect(unit.notes).toBe(draft.notes);
		expect(await db.select().from(leases)).toEqual([]);
		expect(await db.select().from(tenants)).toHaveLength(1);
		const selection = { unitId: unit.id, propertyId: unit.propertyId };
		expect(await submit({ ...selection, mode: 'unit' })).toMatchObject({ fail: 400 });
		expect(
			await submit({
				...selection,
				tenantIds: [person, draft.tenantIds, 'new:Jo|Damm'],
				unitName: 'changed',
				propertyName: 'changed',
				notes: '',
				startDate: '2099-12-01'
			})
		).toHaveProperty('redirect');
		expect(await db.select().from(units)).toEqual([unit]);
		expect(await db.select().from(properties)).toMatchObject([{ name: 'Kiel' }]);
		expect(await db.select().from(leases)).toMatchObject([
			{ mainTenantId: person, ledgerStart: '2099-12-01', notes: null }
		]);
		expect(await db.select().from(leaseTenants)).toHaveLength(3);
		expect(await db.select().from(rentCharges)).toEqual([]);
	});

	it('does not leave a person, charges, audit or rent history behind on an overlapping lease', async () => {
		const ids = await seedUnit(db, 'a');
		await submit(ids);
		const before = await db.select().from(auditLog);
		expect(await submit({ ...ids, tenantIds: 'new:Erika|Anders' })).toMatchObject({
			fail: 400,
			data: { errors: { startDate: expect.stringContaining('01.04.2022') } }
		});
		expect(await db.select().from(tenants)).toHaveLength(1);
		expect(await db.select().from(rentChanges)).toHaveLength(1);
		expect(await db.select().from(rentCharges)).toHaveLength(1);
		expect(await db.select().from(auditLog)).toEqual(before);
	});

	it('limits all options and IDs to active records and checks property and unit together', async () => {
		const local = await seedUnit(db, 'a');
		const archived = await seedUnit(db, 'a');
		const foreign = await seedUnit(db, 'b');
		const person = await seedTenant(db, 'a', { email: 'erika@example.org' });
		const old = await seedTenant(db, 'a');
		await db.update(tenants).set({ archivedAt: '2024-01-01' }).where(eq(tenants.id, old));
		const outsider = await seedTenant(db, 'b');
		await db
			.update(properties)
			.set({ archivedAt: '2025-01-01' })
			.where(eq(properties.id, archived.propertyId));
		expect(await outcome(() => load(routeEvent(db)))).toMatchObject({
			data: {
				properties: [{ id: local.propertyId }],
				units: [{ id: local.unitId }],
				tenants: [{ value: person, label: 'Erika Mustermann', hint: 'erika@example.org' }]
			}
		});
		expect(await outcome(() => load(routeEvent(db, { user: null })))).toEqual({
			redirect: '/anmelden'
		});
		for (const values of [
			foreign,
			archived,
			{ ...foreign, propertyId: local.propertyId },
			{ ...archived, propertyId: local.propertyId },
			{ tenantIds: old },
			{ tenantIds: outsider },
			{ tenantIds: [person, person] },
			{ tenantIds: [person, 'x'.repeat(65)] },
			{ tenantIds: 'new:Erika|Mustermann' },
			{ tenantIds: ['new:Max|Schulz', 'new:max|schulz'] }
		]) {
			expect(await submit(values)).toHaveProperty('fail', 400);
		}
		expect(await db.select().from(leases)).toEqual([]);
		expect(await db.select().from(auditLog)).toEqual([]);
	});

	it('keeps separately billed condominiums at one address distinct without allowing duplicates', async () => {
		const first = { mode: 'unit', propertyName: 'WE 1', unitName: 'EG' };
		const second = { mode: 'unit', propertyName: 'WE 2', unitName: 'OG' };
		expect(await submit(first)).toHaveProperty('redirect');
		expect(await submit(second)).toHaveProperty('fail', 400);
		expect(await submit({ ...second, separateCondominium: 'on' })).toHaveProperty('redirect');
		expect(
			await submit({ ...second, propertyName: 'we  2', separateCondominium: 'on' })
		).toHaveProperty('fail', 400);
		expect(await db.select().from(properties)).toHaveLength(2);
		expect(await db.select().from(units)).toHaveLength(2);
	});

	it('detects existing addresses and units even when typed differently', async () => {
		const { propertyId } = await seedUnit(db, 'a');
		const input = { street: 'Lindenstr. 4', postalCode: '10115', city: 'Berlin' };
		expect(await submit(input)).toMatchObject({
			fail: 400,
			data: { errors: { propertyId: expect.stringContaining('schon') } }
		});
		expect(await submit({ propertyId, unitName: 'EG  LINKS' })).toMatchObject({
			fail: 400,
			data: { errors: { unitName: expect.any(String) } }
		});
		expect(await submit({ propertyId })).toHaveProperty('redirect');
		await db
			.update(properties)
			.set({ archivedAt: '2025-01-01' })
			.where(eq(properties.id, propertyId));
		expect(await submit(input)).toMatchObject({
			fail: 400,
			data: { errors: { propertyId: expect.stringContaining('archiviert') } }
		});
	});

	it.each([
		['confirmed', ''],
		['mode', 'something'],
		['propertyName', ''],
		['propertyKind', 'something'],
		['postalCode', '1'],
		['unitName', ''],
		['floorArea', '-1'],
		['tenantIds', 'new:Anna|'],
		['tenantIds', ''],
		['baseRent', '-50'],
		['persons', '22'],
		['startDate', '2025-02-29'],
		['endDate', '2020-03-31'],
		['notes', 'x'.repeat(2001)]
	])('rejects invalid %s without creating any records', async (key, value) => {
		expect(await submit({ [key]: value })).toMatchObject({
			fail: 400,
			data: { errors: { [key]: expect.any(String) } }
		});
		expect(await db.select().from(properties)).toEqual([]);
		expect(await db.select().from(auditLog)).toEqual([]);
	});
});
