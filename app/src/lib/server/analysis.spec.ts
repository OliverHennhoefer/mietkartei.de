import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { loadAnalysis } from './analysis';
import type { Database } from './db';
import { properties, taxSelfUse, units } from './db/schema';
import { seedLease, seedUnit, testDatabase } from './testing';

// The start of the vacancy: a unit entered in November whose only lease began on 15 March.

let db: Database;
let propertyId: string;
let unitId: string;

beforeEach(async () => {
	db = await testDatabase();
	({ propertyId, unitId } = await seedUnit(db, 'a'));
	await db
		.update(units)
		.set({ createdAt: new Date('2026-11-20T10:00:00Z') })
		.where(eq(units.id, unitId));
	await seedLease(db, 'a', unitId, { startDate: '2026-03-15' });
});

const view = (period: number) =>
	loadAnalysis(db, 'a', { period, propertyId: null, today: '2026-12-31' });

describe('loadAnalysis vacancy', () => {
	it('counts from the first lease without a Kaufdatum, and says so', async () => {
		const page = await view(2026);
		expect(page.totals.vacantDays).toBe(0);
		expect(page.units[0]).toMatchObject({
			vacancySince: '2026-03-15',
			vacancySinceSource: 'lease'
		});
		expect(page.properties[0].acquisitionDate).toBeNull();
		expect(page.years).toEqual([2026]);
	});

	it('counts from the Kaufdatum when given, even before the unit was entered', async () => {
		await db
			.update(properties)
			.set({ acquisitionDate: '2025-10-01' })
			.where(eq(properties.id, propertyId));
		const page = await view(2026);
		// 1 January to 14 March.
		expect(page.totals.vacantDays).toBe(73);
		expect(page.units[0]).toMatchObject({
			vacancySince: '2025-10-01',
			vacancySinceSource: 'acquisition'
		});
		expect(page.properties[0].acquisitionDate).toBe('2025-10-01');
		// The history still starts with the first entry, not with the purchase.
		expect(page.years).toEqual([2026]);
	});

	it('counts nothing before a Kaufdatum, even for a lease taken over with the property', async () => {
		await db
			.update(properties)
			.set({ acquisitionDate: '2026-06-01' })
			.where(eq(properties.id, propertyId));
		expect((await view(2026)).totals).toMatchObject({ vacantDays: 0, unitDays: 214 });
	});

	it('counts only the real vacancy between two self-use periods and keeps rent intact', async () => {
		await db
			.update(properties)
			.set({ acquisitionDate: '2026-01-01' })
			.where(eq(properties.id, propertyId));
		const before = await view(2026);
		await db.insert(taxSelfUse).values([
			{ accountId: 'a', unitId, startDate: '2025-12-01', endDate: '2026-01-31' },
			{ accountId: 'a', unitId, startDate: '2026-02-04', endDate: '2026-03-14' }
		]);
		expect((await view(2026)).totals).toMatchObject({
			vacantDays: 3,
			unitDays: 292 + 3,
			vacancyRate: 3 / 295,
			lostRent: Math.round((3 * 60000 * 12) / 365),
			charged: before.totals.charged
		});
	});

	it('excludes taxSelfUse periods from vacancy in loadAnalysis', async () => {
		await db
			.update(properties)
			.set({ acquisitionDate: '2026-01-01' })
			.where(eq(properties.id, propertyId));
		await db.insert(taxSelfUse).values({
			accountId: 'a',
			unitId,
			startDate: '2026-01-01',
			endDate: '2026-03-14'
		});
		expect((await view(2026)).totals).toMatchObject({
			vacantDays: 0,
			unitDays: 292,
			vacancyRate: 0
		});
	});
});
