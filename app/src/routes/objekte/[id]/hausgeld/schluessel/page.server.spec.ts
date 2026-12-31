import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { listAssociationKeys } from '#lib/server/association-keys.ts';
import { listAuditLog } from '#lib/server/audit.ts';
import type { Database } from '#lib/server/db/index.ts';
import { properties } from '#lib/server/db/schema.ts';
import { deleteProperty, propertyDeletion } from '#lib/server/deletion.ts';
import { exportJson } from '#lib/server/export.ts';
import { getProperty } from '#lib/server/properties.ts';
import { restoreExport } from '#lib/server/restore.ts';
import {
	contextA,
	contextB,
	integrityProblems,
	outcome,
	ownerA,
	routeEvent,
	seedUnit,
	testDatabase
} from '#lib/server/testing.ts';
import { actions, load } from './+page.server';

let db: Database;
let propertyId: string;
const fields = { name: 'Wohnfläche', fromYear: '2024', share: '72,345', total: '900' };

async function condominium(accountId: string, propertyName: string) {
	const { propertyId } = await seedUnit(db, accountId, { propertyName });
	await db.update(properties).set({ kind: 'condominium' }).where(eq(properties.id, propertyId));
	return propertyId;
}

beforeEach(async () => {
	db = await testDatabase();
	propertyId = await condominium('a', 'ETW');
});

function save(overrides: Record<string, string> = {}, id = propertyId) {
	return outcome(() =>
		actions.save(routeEvent(db, { params: { id }, form: { ...fields, ...overrides } }))
	);
}

describe('WEG key versions on a property', () => {
	it('creates effective years and separate names, corrects and deletes just one version with an audit trail', async () => {
		const path = '/objekte/' + propertyId + '/hausgeld/schluessel';
		expect(await save()).toEqual({ redirect: path });
		expect(await save({ fromYear: '2025', total: '1000' })).toEqual({ redirect: path });
		expect(await save({ name: 'Rauchmelder', share: '3', total: '240' })).toEqual({
			redirect: path
		});
		const [smoke, next, prior] = await listAssociationKeys(db, 'a', propertyId);
		expect(prior).toMatchObject({ name: 'Wohnfläche', fromYear: 2024, share: 72.345, total: 900 });
		expect(next).toMatchObject({ name: 'Wohnfläche', fromYear: 2025, total: 1000 });
		expect(await save({ id: smoke.id, name: 'Rauchmelder', share: '3', total: '250' })).toEqual({
			redirect: path
		});
		const property = await getProperty(db, 'a', propertyId);
		expect(await outcome(() => load(routeEvent(db, { parent: { property } })))).toMatchObject({
			data: { versions: [{ ...smoke, total: 250 }, next, prior] }
		});
		expect(
			await outcome(() =>
				actions.delete(routeEvent(db, { params: { id: propertyId }, form: { id: next.id } }))
			)
		).toEqual({ redirect: path });
		expect(await listAssociationKeys(db, 'a')).toEqual([{ ...smoke, total: 250 }, prior]);
		expect(
			(await listAuditLog(db, 'a', { entity: 'association_key' })).map((entry) => entry.action)
		).toEqual(['delete', 'update', 'create', 'create', 'create']);
		expect(await integrityProblems(db)).toEqual([]);
	});

	it('validates year, figures and name, and keeps submitted values on a duplicate, even with German case differences', async () => {
		await save();
		for (const [field, value] of [
			['name', ''],
			['name', 'a'.repeat(51)],
			['fromYear', '1899'],
			['fromYear', '2101'],
			['fromYear', '2025,5'],
			['total', '0'],
			['share', '901'],
			['share', '-1'],
			['share', 'NaN']
		]) {
			expect(await save({ [field]: value })).toMatchObject({
				fail: 400,
				data: { errors: { [field]: expect.any(String) } }
			});
		}
		expect(await save({ name: 'WOHNFLÄCHE' })).toMatchObject({
			fail: 400,
			data: { errors: { fromYear: expect.any(String) }, values: { name: 'WOHNFLÄCHE' } }
		});
		expect(await save({ id: '' })).toMatchObject({ error: 404 });
		expect(await save({ id: 'invalid' })).toMatchObject({ error: 404 });
		expect(await listAssociationKeys(db, 'a')).toHaveLength(1);
		expect(await listAuditLog(db, 'a', { entity: 'association_key' })).toHaveLength(1);
	});

	it('requires the correct account, property, condominium kind and write access', async () => {
		const building = await seedUnit(db, 'a', { propertyName: 'Haus' });
		const other = await condominium('a', 'Zweite Wohnung');
		const foreign = await condominium('b', 'Wohnung B');
		expect(await save({}, building.propertyId)).toMatchObject({ error: 404 });
		expect(await save({}, foreign)).toMatchObject({ error: 404 });
		const property = await getProperty(db, 'a', building.propertyId);
		expect(await outcome(() => load(routeEvent(db, { parent: { property } })))).toMatchObject({
			error: 404
		});
		await save();
		const [{ id }] = await listAssociationKeys(db, 'a');
		expect(await save({ id }, other)).toMatchObject({ error: 404 });
		expect(await save({ id }, foreign)).toMatchObject({ error: 404 });
		for (const target of [other, foreign]) {
			expect(
				await outcome(() =>
					actions.delete(routeEvent(db, { params: { id: target }, form: { id } }))
				)
			).toMatchObject({ error: 404 });
		}
		for (const handler of [actions.save, actions.delete]) {
			expect(
				await outcome(() =>
					handler(
						routeEvent(db, {
							user: { ...ownerA, role: 'viewer' },
							params: { id: propertyId },
							form: { ...fields, id }
						})
					)
				)
			).toMatchObject({ error: 403 });
		}
		expect(await listAssociationKeys(db, 'a', other)).toEqual([]);
		expect(await listAssociationKeys(db, 'b')).toEqual([]);
		expect(await listAssociationKeys(db, 'a')).toHaveLength(1);
	});

	it('exports and restores versions with remapped account and property ownership, then deletes them with the property', async () => {
		await save();
		const keys = await listAssociationKeys(db, 'a');
		let json = '';
		for await (const part of exportJson(db, 'a')) json += part;
		const restored = await testDatabase();
		for (const [field, change] of [
			['name', { nameKey: 'something' }],
			['fromYear', { fromYear: 1800 }],
			['share', { share: 1200 }],
			['total', { total: 0 }]
		] as const) {
			const invalid = JSON.parse(json);
			Object.assign(invalid.tables.association_keys[0], change);
			expect(await restoreExport(restored, contextB, invalid)).toMatchObject({
				reason: 'malformed',
				fields: ['association_keys.' + field]
			});
		}
		const foreign = JSON.parse(json);
		foreign.tables.association_keys[0].propertyId = (await seedUnit(restored, 'a')).propertyId;
		expect(await restoreExport(restored, contextB, foreign)).toMatchObject({ reason: 'invalid' });
		expect(await restoreExport(restored, contextB, JSON.parse(json))).toMatchObject({ ok: true });
		expect(await listAssociationKeys(restored, 'b', propertyId)).toEqual(keys);
		expect(await listAssociationKeys(restored, 'a')).toEqual([]);
		expect(await integrityProblems(restored)).toEqual([]);
		expect((await propertyDeletion(db, 'a', propertyId)).removes).toContainEqual(
			expect.stringMatching(/^1\sWEG-Schlüssel$/)
		);
		expect(await deleteProperty(db, contextA, propertyId)).toBe('deleted');
		expect(await listAssociationKeys(db, 'a')).toEqual([]);
		expect(await integrityProblems(db)).toEqual([]);
	});
});
