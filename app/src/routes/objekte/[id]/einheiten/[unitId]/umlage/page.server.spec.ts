import { beforeEach, describe, expect, it } from 'vitest';
import type { Database } from '#lib/server/db/index.ts';
import { costCategories } from '#lib/server/db/schema.ts';
import { createLease } from '#lib/server/leases.ts';
import { roomLayouts } from '#lib/server/room-plans.ts';
import { saveRoom } from '#lib/server/rooms.ts';
import {
	contextA,
	leaseInput,
	outcome,
	routeEvent,
	seedUnit,
	testDatabase
} from '#lib/server/testing.ts';
import { actions, load } from './+page.server';

let db: Database;
let propertyId: string;
let unitId: string;
let northId: string;
let southId: string;
let leaseId: string;

beforeEach(async () => {
	db = await testDatabase();
	({ propertyId, unitId } = await seedUnit(db, 'a', { floorArea: 60 }));
	const n = await saveRoom(db, contextA, unitId, {
		name: 'Nord',
		floorArea: 20,
		startDate: '2025-01-01',
		endDate: null
	});
	const s = await saveRoom(db, contextA, unitId, {
		name: 'Süd',
		floorArea: 20,
		startDate: '2025-01-01',
		endDate: null
	});
	if (!n.ok || !s.ok) throw new Error('setup');
	northId = n.id;
	southId = s.id;
	const lease = await createLease(db, contextA, leaseInput(unitId, { roomId: northId }));
	if (!lease.ok) throw new Error('setup');
	leaseId = lease.id;
	await db.insert(costCategories).values({
		id: 'care',
		accountId: 'a',
		name: 'Hauswart',
		betrkvItem: 14,
		allocable: true
	});
});

function run(handler: (event: never) => unknown, options: Parameters<typeof routeEvent>[1] = {}) {
	return outcome(() => handler(routeEvent(db, options)));
}

describe('objekte/[id]/einheiten/[unitId]/umlage', () => {
	it('loads the room layout, contracts and categories and rejects invalid units or units without rooms', async () => {
		const loaded = await run(load, { params: { id: propertyId, unitId } });
		expect(loaded).toMatchObject({
			data: {
				unit: { id: unitId },
				contracts: [{ id: leaseId }],
				categories: [{ id: 'care', name: 'Hauswart' }]
			}
		});
		expect(await run(load, { params: { id: 'wrong', unitId } })).toMatchObject({ error: 404 });
		const empty = await seedUnit(db, 'a', { floorArea: 50 });
		expect(
			await run(load, { params: { id: empty.propertyId, unitId: empty.unitId } })
		).toMatchObject({ error: 404 });
	});

	it('saves plans and agreements, preserves failed values and deletes saved rules', async () => {
		const invalid = await run(actions.save, {
			params: { id: propertyId, unitId },
			form: {
				rule: 'plan',
				validFrom: '2025-01-01',
				sharedKey: 'equal',
				costKey: 'fixed',
				vacancyPersons: '1',
				['share-' + northId]: '40',
				['share-' + southId]: '50'
			}
		});
		expect(invalid).toMatchObject({
			fail: 400,
			data: {
				message: expect.stringContaining('100 %'),
				values: { rule: 'plan', validFrom: '2025-01-01' }
			}
		});

		const savedPlan = await run(actions.save, {
			params: { id: propertyId, unitId },
			form: {
				rule: 'plan',
				validFrom: '2025-01-01',
				sharedKey: 'equal',
				costKey: 'area',
				vacancyPersons: '1'
			}
		});
		expect(savedPlan).toEqual({
			redirect: `/objekte/${propertyId}/einheiten/${unitId}/umlage#vereinbarungen`
		});

		const savedAgreement = await run(actions.save, {
			params: { id: propertyId, unitId },
			form: {
				rule: 'agreement',
				leaseId,
				categoryId: 'care',
				validFrom: '2025-01-01',
				billing: 'flat',
				costKey: 'plan'
			}
		});
		expect(savedAgreement).toEqual({
			redirect: `/objekte/${propertyId}/einheiten/${unitId}/umlage#vereinbarungen`
		});

		const layout = (await roomLayouts(db, 'a', propertyId)).get(unitId)!;
		expect(layout.plans).toHaveLength(1);
		expect(layout.agreements).toHaveLength(1);

		expect(
			await run(actions.delete, {
				params: { id: propertyId, unitId },
				form: { rule: 'plan', id: 'missing' }
			})
		).toMatchObject({ fail: 400 });

		expect(
			await run(actions.delete, {
				params: { id: propertyId, unitId },
				form: { rule: 'agreement', id: layout.agreements[0].id! }
			})
		).toEqual({
			redirect: `/objekte/${propertyId}/einheiten/${unitId}/umlage#vereinbarungen`
		});

		expect(
			await run(actions.delete, {
				params: { id: propertyId, unitId },
				form: { rule: 'plan', id: layout.plans[0].id! }
			})
		).toEqual({
			redirect: `/objekte/${propertyId}/einheiten/${unitId}/umlage#vereinbarungen`
		});

		const after = (await roomLayouts(db, 'a', propertyId)).get(unitId)!;
		expect(after.plans).toEqual([]);
		expect(after.agreements).toEqual([]);

		// Wrong property fails with 404 on actions.
		expect(
			await run(actions.save, { params: { id: 'wrong', unitId }, form: { rule: 'plan' } })
		).toMatchObject({ error: 404 });
		expect(
			await run(actions.delete, {
				params: { id: 'wrong', unitId },
				form: { rule: 'plan', id: 'x' }
			})
		).toMatchObject({ error: 404 });
	});
});
