import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import type { HeatingSystem } from '#lib/domain/heating.ts';
import {
	costItems,
	meters,
	meterReadings,
	operatingCostStatements
} from '#lib/server/db/schema.ts';
import { ensureDefaults, listCategories } from '#lib/server/operating-costs.ts';
import {
	approveStatement,
	createStatement,
	createCorrection,
	getStatement,
	heatingDraft
} from '#lib/server/statements.ts';
import {
	contextA,
	ownerA,
	outcome,
	routeEvent,
	seedCostItem,
	seedLease,
	seedUnit,
	testDatabase
} from '#lib/server/testing.ts';
import { actions, load } from './+page.server';

async function setup() {
	const db = await testDatabase();
	const { propertyId, unitId } = await seedUnit(db, 'a');
	await seedLease(db, 'a', unitId, { startDate: '2025-01-01' });
	await ensureDefaults(db, 'a');
	const category = (await listCategories(db, 'a')).find((c) => c.betrkvItem === 4)!;
	const itemId = await seedCostItem(db, 'a', propertyId, {
		description: 'Heizöl',
		categoryId: category.id,
		allocationKeyId: category.allocationKeyId!,
		amount: 120000,
		fuel: 'oil',
		co2Kg: 2600,
		co2Cost: 10000
	});
	const [meter] = await db
		.insert(meters)
		.values({ unitId, propertyId, accountId: 'a', kind: 'heat', unit: 'kWh' })
		.returning();
	const start = '2025-01-01',
		end = '2025-12-31';
	await db.insert(meterReadings).values([
		{ accountId: 'a', meterId: meter.id, readAt: start, value: 0 },
		{ accountId: 'a', meterId: meter.id, readAt: end, value: 8000 }
	]);
	async function create(year: number) {
		const created = await createStatement(db, contextA, {
			propertyId,
			periodStart: `${year}-01-01`,
			periodEnd: `${year}-12-31`
		});
		if (!created.ok) throw new Error(created.message);
		return created.id;
	}
	const id = await create(2025);
	const system: HeatingSystem = {
		name: 'Ölkessel',
		start,
		end,
		source: 'oil',
		method: 'none',
		circleId: '',
		heatKey: category.allocationKeyId!,
		waterKey: '',
		totalKwh: '',
		meterId: '',
		waterKwh: '',
		volume: '',
		temperature: '',
		reason: '',
		heatingValue: '10',
		opening: [],
		closing: '200',
		bills: [{ itemId, role: 'fuel', date: '2025-01-03', quantity: '1000' }]
	};
	const systems = JSON.stringify([system]);
	const act = (raw = systems, previous = '', user = ownerA) =>
		outcome(() =>
			actions.default(routeEvent(db, { params: { id }, form: { systems: raw, previous }, user }))
		);
	const approve = (expectedHeating?: string | null) =>
		approveStatement(
			db,
			contextA,
			id,
			{ lateApprovalJustified: false, note: null, expectedHeating },
			{ today: '2026-03-01' }
		);
	return { db, id, itemId, system, systems, act, create, approve };
}

describe('heating in a draft', () => {
	it('keeps DATEV amounts in euros when the next editor uses a decimal comma', async () => {
		const { db, id, system, act } = await setup();
		system.opening = [{ quantity: '200', cost: '18000', co2Kg: '500', co2Cost: '2000' }];
		expect(
			await act(JSON.stringify([system]), '', { ...ownerA, amountInput: 'datev' })
		).toHaveProperty('redirect');
		// 200 l from stock for €180 plus 800 l of the new delivery at €1.20/l.
		expect((await getStatement(db, 'a', id))!.result.property.costsTotal).toBe(114000);
		const draft = (await heatingDraft(db, 'a', id))!;
		expect(draft.systems[0].opening[0]).toEqual({
			quantity: '200',
			cost: '180,00',
			co2Kg: '500',
			co2Cost: '20,00'
		});
		expect(await act(JSON.stringify(draft.systems), draft.previous!)).toHaveProperty('redirect');
		expect((await getStatement(db, 'a', id))!.result.property.costsTotal).toBe(114000);
	});

	it('checks account, inputs and stale pages, recomputes receipts and allows a reset', async () => {
		const { db, id, itemId, act, systems, approve } = await setup();
		const user = { ...ownerA, accountId: 'b', id: 'user-b' };
		expect(await outcome(() => load(routeEvent(db, { params: { id }, user })))).toMatchObject({
			error: 404
		});
		expect(await act(systems, '', user)).toMatchObject({ error: 404 });
		expect(await outcome(() => load(routeEvent(db, { params: { id } })))).toMatchObject({
			data: { input: { items: [{ id: itemId }] }, systems: [] }
		});
		expect(await act('{')).toMatchObject({ fail: 400 });
		expect(await act(systems.replace(itemId, 'unknown'))).toMatchObject({ fail: 400 });
		expect(await act()).toEqual({ redirect: `/betriebskosten/abrechnungen/${id}` });
		expect(await act('[]')).toMatchObject({ fail: 400 });
		await db.update(costItems).set({ amount: 100000 }).where(eq(costItems.id, itemId));
		expect((await getStatement(db, 'a', id))!.result.property.costsTotal).toBe(80000);
		await db.update(costItems).set({ allocable: false }).where(eq(costItems.id, itemId));
		expect((await approve()).ok).toBe(false);
		expect(await act('[]', systems)).toHaveProperty('redirect');
		expect((await heatingDraft(db, 'a', id))?.previous).toBeNull();
	});
	it('freezes values on approval, copies the setup to corrections and carries stock forward', async () => {
		const { db, id, itemId, systems, act, create, approve } = await setup();
		await act();
		expect(await approve(null)).toMatchObject({
			ok: false,
			message: expect.stringContaining('inzwischen')
		});
		expect(await approve(systems)).toMatchObject({ ok: true });
		expect(await act('[]', systems)).toMatchObject({ fail: 400 });
		expect(await heatingDraft(db, 'a', id)).toBeUndefined();
		await db.update(costItems).set({ amount: 100000 }).where(eq(costItems.id, itemId));
		const view = (await getStatement(db, 'a', id))!;
		expect(view.result.property.costsTotal).toBe(96000);
		expect(view.result.leases[0].heatingNotes?.join(' ')).toContain('800 von 1.000 l');
		const next = await heatingDraft(db, 'a', await create(2026));
		expect(next?.stocks).toMatchObject([
			{
				source: 'oil',
				closing: [{ quantity: '200', cost: '240,00', co2Kg: '520', co2Cost: '20,00' }]
			}
		]);
		const corrected = await createCorrection(db, contextA, id);
		if (!corrected.ok) throw new Error(corrected.message);
		expect((await heatingDraft(db, 'a', corrected.id))?.previous).toBe(systems);
		expect((await getStatement(db, 'a', corrected.id))?.result.property.costsTotal).toBe(80000);
	});
	it('lets the landlord replace invalid restored data and blocks approval until then', async () => {
		const { db, id, act, systems, approve } = await setup();
		await db
			.update(operatingCostStatements)
			.set({ heating: 'bad' })
			.where(eq(operatingCostStatements.id, id));
		expect((await approve()).ok).toBe(false);
		expect(await act(systems, 'bad')).toHaveProperty('redirect');
	});
});
