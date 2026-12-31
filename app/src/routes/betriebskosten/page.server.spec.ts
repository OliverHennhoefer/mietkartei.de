import { beforeEach, describe, expect, it } from 'vitest';
import { today } from '#lib/dates.ts';
import type { Database } from '#lib/server/db/index.ts';
import {
	outcome,
	routeEvent,
	seedCostItem,
	seedLease,
	seedUnit,
	testDatabase
} from '#lib/server/testing.ts';
import { actions, load } from './+page.server';

let db: Database;
let propertyId: string;

beforeEach(async () => {
	db = await testDatabase();
	const seeded = await seedUnit(db, 'a');
	propertyId = seeded.propertyId;
	await seedLease(db, 'a', seeded.unitId);
	await seedCostItem(db, 'a', propertyId);
});

function create(form: Record<string, string>) {
	return outcome(() => actions.create(routeEvent(db, { form })));
}

describe('betriebskosten', () => {
	it('prefills a linked billing period only when valid', async () => {
		const linked = (end: string) =>
			outcome(() =>
				load(
					routeEvent(db, {
						url: `/betriebskosten?objekt=${propertyId}&neu&von=2024-07-01&bis=${end}`
					})
				)
			);
		expect(await linked('2025-06-30')).toMatchObject({
			data: { defaults: { propertyId, periodStart: '2024-07-01', periodEnd: '2025-06-30' } }
		});
		expect(await linked('2025-07-31')).toMatchObject({
			data: { defaults: { periodStart: expect.stringMatching(/-01-01$/) } }
		});
	});

	it('suggests last calendar year for a new statement', async () => {
		const lastYear = Number(today().slice(0, 4)) - 1;
		expect(await outcome(() => load(routeEvent(db)))).toMatchObject({
			data: {
				groups: [],
				properties: [{ id: propertyId }],
				defaults: { periodStart: `${lastYear}-01-01`, periodEnd: `${lastYear}-12-31` }
			}
		});
	});

	it('lists the statements still to be made and opens the form on a linked property', async () => {
		const result = await outcome(() =>
			load(routeEvent(db, { url: `/betriebskosten?objekt=${propertyId}` }))
		);
		expect(result).toMatchObject({ data: { defaults: { propertyId } } });
		const due = (result as { data: { due: { propertyId: string; title: string }[] } }).data.due;
		expect(due.length).toBeGreaterThan(0);
		expect(due.every((deadline) => deadline.propertyId === propertyId)).toBe(true);
		expect(due[0].title).toMatch(/^Betriebskostenabrechnung /);
	});

	it('prefills the period linked from a WEG import without changing which years are recent', async () => {
		const url = `/betriebskosten?objekt=${propertyId}&von=2020-07-01&bis=2021-06-30&neu`;
		expect(await outcome(() => load(routeEvent(db, { url })))).toMatchObject({
			data: {
				recentFrom: `${Number(today().slice(0, 4)) - 3}-01-01`,
				defaults: { propertyId, periodStart: '2020-07-01', periodEnd: '2021-06-30' }
			}
		});
	});

	it('creates a draft and opens it', async () => {
		const result = await create({ propertyId, periodStart: '2025-01-01', periodEnd: '2025-12-31' });
		expect(result).toEqual({
			redirect: expect.stringMatching(/^\/betriebskosten\/abrechnungen\/.+/)
		});
		expect(await outcome(() => load(routeEvent(db)))).toMatchObject({
			data: { groups: [expect.anything()] }
		});
	});

	it('refuses a malformed period and a property of another account on the property field', async () => {
		expect(
			await create({ propertyId, periodStart: '2025-12-31', periodEnd: '2025-01-01' })
		).toMatchObject({ fail: 400, data: { errors: { periodEnd: expect.any(String) } } });
		const other = await seedUnit(db, 'b');
		expect(
			await create({
				propertyId: other.propertyId,
				periodStart: '2025-01-01',
				periodEnd: '2025-12-31'
			})
		).toMatchObject({ fail: 400, data: { errors: { propertyId: expect.any(String) } } });
	});
});
