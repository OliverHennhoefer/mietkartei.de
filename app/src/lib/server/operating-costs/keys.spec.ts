import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import type { Database } from '../db';
import { allocationKeyShares, auditLog, costCategories, costItems, units } from '../db/schema';
import { contextA, contextB, seedUnit, testDatabase } from '../testing';
import {
	createKey,
	deleteKey,
	getKey,
	listKeyShares,
	listKeys,
	replaceKeyShares,
	updateKey,
	type AllocationKeyInput
} from './keys';

let db: Database;

beforeEach(async () => {
	db = await testDatabase();
});

function input(overrides: Partial<AllocationKeyInput> = {}): AllocationKeyInput {
	return {
		name: 'Miteigentumsanteile',
		kind: 'custom',
		propertyId: null,
		meterKind: null,
		consumptionPercent: null,
		heatedArea: false,
		...overrides
	};
}

async function create(context: typeof contextA, overrides: Partial<AllocationKeyInput> = {}) {
	const result = await createKey(db, context, input(overrides));
	if (!result.ok) throw new Error(`setup failed: ${result.reason}`);
	return result.id;
}

/** A second unit in the property, for shares. */
async function addUnit(accountId: string, propertyId: string, name: string) {
	const [unit] = await db
		.insert(units)
		.values({ accountId, propertyId, name, kind: 'apartment', floorArea: 50 })
		.returning({ id: units.id });
	return unit.id;
}

describe('keys', () => {
	it('creates a key for one property and logs it', async () => {
		const { propertyId } = await seedUnit(db, 'a');
		const id = await create(contextA, { propertyId });
		expect(await getKey(db, 'a', id)).toMatchObject({
			accountId: 'a',
			name: 'Miteigentumsanteile',
			kind: 'custom',
			propertyId,
			propertyName: 'Haus',
			meterKind: null,
			consumptionPercent: null,
			costItemCount: 0
		});
		const audit = await db.select().from(auditLog).where(eq(auditLog.entity, 'allocation_key'));
		expect(audit.map((entry) => [entry.accountId, entry.action, entry.summary])).toEqual([
			['a', 'create', 'Umlageschlüssel Miteigentumsanteile angelegt']
		]);
	});

	it('keeps the meter kind only for consumption and mixed keys, the percent only for mixed', async () => {
		const consumption = await create(contextA, {
			name: 'Kaltwasser',
			kind: 'consumption',
			meterKind: 'cold_water',
			consumptionPercent: 60
		});
		expect(await getKey(db, 'a', consumption)).toMatchObject({
			meterKind: 'cold_water',
			consumptionPercent: null
		});
		const area = await create(contextA, {
			name: 'Fläche',
			kind: 'area',
			meterKind: 'heat',
			consumptionPercent: 60
		});
		expect(await getKey(db, 'a', area)).toMatchObject({
			meterKind: null,
			consumptionPercent: null
		});
		const mixed = await create(contextA, {
			name: 'Heizung 60/40',
			kind: 'mixed',
			meterKind: 'heat',
			consumptionPercent: 60
		});
		expect(await getKey(db, 'a', mixed)).toMatchObject({
			meterKind: 'heat',
			consumptionPercent: 60
		});
		const totalWater = await create(contextA, {
			name: 'Wasser gesamt',
			kind: 'consumption',
			meterKind: 'water',
			consumptionPercent: null
		});
		expect(await getKey(db, 'a', totalWater)).toMatchObject({
			meterKind: 'water',
			consumptionPercent: null
		});
	});

	it('keeps the heated area only for area and heating keys, never for hot water', async () => {
		const heated = (name: string, overrides: Partial<AllocationKeyInput>) =>
			create(contextA, { name, heatedArea: true, ...overrides }).then(
				async (id) => (await getKey(db, 'a', id))?.heatedArea
			);
		expect(await heated('Fläche beheizt', { kind: 'area' })).toBe(true);
		expect(
			await heated('Heizung beheizt', { kind: 'mixed', meterKind: 'heat', consumptionPercent: 70 })
		).toBe(true);
		expect(
			await heated('Warmwasser', { kind: 'mixed', meterKind: 'hot_water', consumptionPercent: 70 })
		).toBe(false);
		expect(await heated('Personen beheizt', { kind: 'persons' })).toBe(false);
	});

	it('refuses a duplicate name and a property of another account', async () => {
		await create(contextA);
		expect(await createKey(db, contextA, input())).toEqual({ ok: false, reason: 'duplicate-name' });
		const { propertyId } = await seedUnit(db, 'b');
		expect(await createKey(db, contextA, input({ name: 'X', propertyId }))).toEqual({
			ok: false,
			reason: 'unknown-property'
		});
	});

	it('lists the keys oldest first with their property and cost item counts', async () => {
		const { propertyId } = await seedUnit(db, 'a');
		const first = await create(contextA, { name: 'Erster', kind: 'area' });
		const second = await create(contextA, { name: 'Zweiter', kind: 'units', propertyId });
		const [category] = await db
			.insert(costCategories)
			.values({ accountId: 'a', name: 'Grundsteuer' })
			.returning({ id: costCategories.id });
		await db.insert(costItems).values({
			accountId: 'a',
			propertyId,
			categoryId: category.id,
			allocationKeyId: second,
			description: 'Grundsteuer 2025',
			periodStart: '2025-01-01',
			periodEnd: '2025-12-31',
			amount: 120000
		});
		const keys = await listKeys(db, 'a');
		expect(keys.map((key) => [key.id, key.propertyName, key.costItemCount])).toEqual([
			[first, null, 0],
			[second, 'Haus', 1]
		]);
	});

	it('updates a key and drops its shares when it stops being a custom key of that property', async () => {
		const { propertyId, unitId } = await seedUnit(db, 'a');
		const id = await create(contextA, { propertyId });
		expect(await replaceKeyShares(db, contextA, id, [{ unitId, share: 250 }])).toBe('updated');

		expect(await updateKey(db, contextA, id, input({ name: 'MEA', propertyId }))).toEqual({
			ok: true
		});
		expect(await listKeyShares(db, 'a', id)).toEqual([{ unitId, share: 250 }]);

		expect(
			await updateKey(db, contextA, id, input({ name: 'MEA', kind: 'area', propertyId }))
		).toEqual({ ok: true });
		expect(await listKeyShares(db, 'a', id)).toEqual([]);
	});

	it('replaces the shares in one batch, only for units of the property', async () => {
		const { propertyId, unitId } = await seedUnit(db, 'a');
		const other = await addUnit('a', propertyId, 'OG');
		const { unitId: foreignUnit } = await seedUnit(db, 'b');
		const id = await create(contextA, { propertyId });

		expect(
			await replaceKeyShares(db, contextA, id, [
				{ unitId, share: 300 },
				{ unitId: other, share: 700 }
			])
		).toBe('updated');
		expect(await listKeyShares(db, 'a', id)).toEqual([
			{ unitId, share: 300 },
			{ unitId: other, share: 700 }
		]);

		expect(await replaceKeyShares(db, contextA, id, [{ unitId: foreignUnit, share: 1 }])).toBe(
			'unknown-unit'
		);
		expect(await listKeyShares(db, 'a', id)).toHaveLength(2);

		// Zero drops the row; the rest is replaced.
		expect(
			await replaceKeyShares(db, contextA, id, [
				{ unitId, share: 0 },
				{ unitId: other, share: 1000 }
			])
		).toBe('updated');
		expect(await listKeyShares(db, 'a', id)).toEqual([{ unitId: other, share: 1000 }]);

		const area = await create(contextA, { name: 'Fläche', kind: 'area' });
		expect(await replaceKeyShares(db, contextA, area, [{ unitId, share: 1 }])).toBe('not-custom');
		const audit = await db.select().from(auditLog).where(eq(auditLog.action, 'update'));
		expect(audit.map((entry) => entry.summary)).toEqual([
			'Anteile des Umlageschlüssels Miteigentumsanteile geändert',
			'Anteile des Umlageschlüssels Miteigentumsanteile geändert'
		]);
	});

	it('deletes a key with its shares; a category that named it keeps no default', async () => {
		const { propertyId, unitId } = await seedUnit(db, 'a');
		const id = await create(contextA, { propertyId });
		await replaceKeyShares(db, contextA, id, [{ unitId, share: 1 }]);
		const [category] = await db
			.insert(costCategories)
			.values({ accountId: 'a', name: 'Grundsteuer', allocationKeyId: id })
			.returning({ id: costCategories.id });

		expect(await deleteKey(db, contextA, id)).toBe('deleted');
		expect(await getKey(db, 'a', id)).toBeUndefined();
		expect(await db.select().from(allocationKeyShares)).toEqual([]);
		const [after] = await db
			.select()
			.from(costCategories)
			.where(eq(costCategories.id, category.id));
		expect(after.allocationKeyId).toBeNull();
		const audit = await db.select().from(auditLog).where(eq(auditLog.action, 'delete'));
		expect(audit.map((entry) => entry.summary)).toEqual([
			'Umlageschlüssel Miteigentumsanteile gelöscht'
		]);
	});

	it('refuses to delete a key that cost items use and deletes an unused one', async () => {
		const { propertyId } = await seedUnit(db, 'a');
		const used = await create(contextA, { name: 'Benutzt', kind: 'area' });
		const unused = await create(contextA, { name: 'Unbenutzt', kind: 'area' });
		const [category] = await db
			.insert(costCategories)
			.values({ accountId: 'a', name: 'Grundsteuer' })
			.returning({ id: costCategories.id });
		await db.insert(costItems).values({
			accountId: 'a',
			propertyId,
			categoryId: category.id,
			allocationKeyId: used,
			description: 'Grundsteuer 2025',
			periodStart: '2025-01-01',
			periodEnd: '2025-12-31',
			amount: 120000
		});
		expect(await deleteKey(db, contextA, used)).toBe('in-use');
		expect(await deleteKey(db, contextA, unused)).toBe('deleted');
		expect(await getKey(db, 'a', unused)).toBeUndefined();
	});

	it('keeps the property and the direct kind of a key that cost items use', async () => {
		const { propertyId } = await seedUnit(db, 'a');
		const other = await seedUnit(db, 'a', { propertyName: 'Anderes Haus' });
		const global = await create(contextA, { name: 'Fläche', kind: 'area' });
		const direct = await create(contextA, { name: 'Messdienst', kind: 'direct', propertyId });
		const [category] = await db
			.insert(costCategories)
			.values({ accountId: 'a', name: 'Grundsteuer' })
			.returning({ id: costCategories.id });
		for (const allocationKeyId of [global, direct]) {
			await db.insert(costItems).values({
				accountId: 'a',
				propertyId,
				categoryId: category.id,
				allocationKeyId,
				description: 'Beleg 2025',
				periodStart: '2025-01-01',
				periodEnd: '2025-12-31',
				amount: 120000
			});
		}

		// A global key used for one property cannot become a key of another one, and back.
		expect(
			await updateKey(
				db,
				contextA,
				global,
				input({ name: 'Fläche', kind: 'custom', propertyId: other.propertyId })
			)
		).toEqual({ ok: false, reason: 'property-in-use' });
		expect(
			await updateKey(db, contextA, direct, input({ name: 'Messdienst', kind: 'direct' }))
		).toEqual({ ok: false, reason: 'property-in-use' });
		// Becoming or stopping being a direct key would hide or miss the per-unit amounts.
		expect(
			await updateKey(db, contextA, global, input({ name: 'Fläche', kind: 'direct' }))
		).toEqual({ ok: false, reason: 'kind-in-use' });
		expect(
			await updateKey(db, contextA, direct, input({ name: 'Messdienst', kind: 'area', propertyId }))
		).toEqual({ ok: false, reason: 'kind-in-use' });
		expect(await getKey(db, 'a', global)).toMatchObject({ kind: 'area', propertyId: null });
		expect(await getKey(db, 'a', direct)).toMatchObject({ kind: 'direct', propertyId });

		// The name and a change between the computed kinds stay open.
		expect(
			await updateKey(db, contextA, global, input({ name: 'Personen', kind: 'persons' }))
		).toEqual({ ok: true });
		expect(await getKey(db, 'a', global)).toMatchObject({ name: 'Personen', kind: 'persons' });

		// An unused key may still move.
		const unused = await create(contextA, { name: 'Frei', kind: 'area' });
		expect(
			await updateKey(
				db,
				contextA,
				unused,
				input({ name: 'Frei', kind: 'direct', propertyId: other.propertyId })
			)
		).toEqual({ ok: true });
	});

	it('does not leak into another account', async () => {
		const { propertyId, unitId } = await seedUnit(db, 'b');
		const foreign = await create(contextB, { propertyId });
		await replaceKeyShares(db, contextB, foreign, [{ unitId, share: 1 }]);

		expect(await listKeys(db, 'a')).toEqual([]);
		expect(await getKey(db, 'a', foreign)).toBeUndefined();
		expect(await listKeyShares(db, 'a', foreign)).toEqual([]);
		expect(await updateKey(db, contextA, foreign, input({ name: 'Neu' }))).toEqual({
			ok: false,
			reason: 'missing'
		});
		expect(await replaceKeyShares(db, contextA, foreign, [])).toBe('missing');
		expect(await deleteKey(db, contextA, foreign)).toBe('missing');
		expect(await getKey(db, 'b', foreign)).toBeDefined();
		expect(await db.select().from(allocationKeyShares)).toHaveLength(1);
		// A key of account a cannot be moved to a property of account b.
		const own = await create(contextA);
		expect(await updateKey(db, contextA, own, input({ propertyId }))).toEqual({
			ok: false,
			reason: 'unknown-property'
		});
		expect(await getKey(db, 'a', own)).toMatchObject({ propertyId: null });
	});
});
