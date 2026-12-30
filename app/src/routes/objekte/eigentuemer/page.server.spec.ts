import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { today } from '#lib/dates.ts';
import type { Database } from '#lib/server/db/index.ts';
import { auditLog, properties } from '#lib/server/db/schema.ts';
import { exportJson } from '#lib/server/export.ts';
import { listCoOwners, ownershipHistory, removeShares, saveShares } from '#lib/server/ownership.ts';
import { QUOTAS } from '#lib/server/quotas.ts';
import { restoreExport } from '#lib/server/restore.ts';
import {
	contextA,
	contextB,
	integrityProblems,
	managerA,
	outcome,
	ownerA,
	routeEvent,
	seedUnit,
	testDatabase,
	type RouteEventOptions
} from '#lib/server/testing.ts';
import { actions as inline, load as propertyPage } from '../[id]/eigentum/+page.server';
import { actions, load } from './+page.server';

let db: Database;
const path = '/objekte/eigentuemer?jahr=2025';
const ownerB = { ...ownerA, id: 'user-b', accountId: 'b' };
const profile = {
	name: 'Anna Beispiel',
	iban: 'DE89370400440532013000',
	taxNumber: '12/345/67890',
	advisorNumber: '1001',
	clientNumber: '00009'
};

beforeEach(async () => {
	db = await testDatabase();
});

function run(handler: (event: never) => unknown, options: RouteEventOptions = {}) {
	return outcome(() => handler(routeEvent(db, { url: path, ...options })));
}

describe('co-owner profiles', () => {
	it('creates a profile before the first property and exports it without any shares', async () => {
		expect(await run(load, { url: '/' })).toMatchObject({
			data: { year: Number(today().slice(0, 4)), profiles: [], editing: null }
		});
		expect(await run(actions.create, { form: profile })).toEqual({ redirect: path });
		const [anna] = await listCoOwners(db, 'a');
		expect(anna).toMatchObject({
			iban: profile.iban,
			taxNumber: profile.taxNumber,
			datevAdvisorNumber: '1001',
			datevClientNumber: '9'
		});
		expect(await run(load)).toMatchObject({
			data: { profiles: [{ id: anna.id, name: profile.name, used: false, shares: [] }] }
		});
		expect(await ownershipHistory(db, 'a')).toEqual([]);
		let json = '';
		for await (const part of exportJson(db, 'a')) json += part;
		const restored = await testDatabase();
		expect(await restoreExport(restored, contextB, JSON.parse(json))).toMatchObject({ ok: true });
		expect(await listCoOwners(restored, 'b')).toEqual([{ ...anna, accountId: 'b' }]);
		expect(await integrityProblems(restored)).toEqual([]);
		expect(await run(actions.delete, { form: { id: anna.id } })).toEqual({ redirect: path });
		expect(await listCoOwners(db, 'a')).toEqual([]);
		const log = await db.select().from(auditLog);
		expect(log).toMatchObject([
			{ entity: 'co_owner', entityId: anna.id, action: 'create' },
			{ entity: 'co_owner', entityId: anna.id, action: 'delete' }
		]);
		for (const value of [profile.name, profile.iban, profile.taxNumber, profile.advisorNumber]) {
			expect(log.map((entry) => entry.summary).join(' ')).not.toContain(value);
		}
	});

	it('keeps the page, private details and every action scoped to the account owner', async () => {
		await run(actions.create, { form: profile });
		await run(actions.create, { form: { name: 'Jan', taxNumber: '12/345/00000' } });
		const [anna] = await listCoOwners(db, 'a');
		const url = `${path}&bearbeiten=${anna.id}`;
		const form = { id: anna.id, name: 'Anderer Name' };
		for (const handler of [load, ...Object.values(actions)]) {
			for (const user of [managerA, { ...ownerA, role: 'viewer' as const }]) {
				expect(await run(handler, { user, url, form })).toMatchObject({ error: 403 });
			}
			expect(await run(handler, { user: null, url, form })).toEqual({ redirect: '/anmelden' });
		}
		expect(await run(load, { user: ownerB, url })).toMatchObject({
			data: { profiles: [], editing: null }
		});
		expect(await run(actions.update, { user: ownerB, form })).toMatchObject({ error: 404 });
		expect(await run(actions.delete, { user: ownerB, form })).toMatchObject({ error: 409 });
		expect(await run(actions.create, { user: ownerB, form: profile })).toEqual({ redirect: path });
		const list = await load(routeEvent(db));
		expect(list?.profiles).toEqual([
			{ id: anna.id, name: profile.name, used: false, shares: [] },
			{ id: expect.any(String), name: 'Jan', used: false, shares: [] }
		]);
		expect(list?.editing).toBeNull();
		const editing = await load(routeEvent(db, { url }));
		expect(editing?.editing).toMatchObject({ id: anna.id, iban: profile.iban });
		expect(JSON.stringify(editing)).not.toContain('12/345/00000');
	});

	it('checks year, bank and tax details, duplicate names and the account limit', async () => {
		expect(await run(load, { url: '/?jahr=1899' })).toMatchObject({ error: 400 });
		expect(await run(actions.update, { form: profile })).toMatchObject({ error: 400 });
		expect(
			await run(actions.create, {
				form: { ...profile, iban: 'DE12', taxNumber: 'abc', clientNumber: '' }
			})
		).toMatchObject({
			fail: 400,
			data: {
				errors: {
					iban: expect.any(String),
					taxNumber: expect.any(String),
					clientNumber: expect.any(String)
				},
				values: { name: profile.name }
			}
		});
		await run(actions.create, { form: profile });
		const [anna] = await listCoOwners(db, 'a');
		expect(await run(actions.create, { form: { name: ' ANNA  Beispiel ' } })).toMatchObject({
			fail: 400,
			data: { errors: { name: expect.any(String) } }
		});
		const max = QUOTAS.coOwners.max;
		try {
			QUOTAS.coOwners.max = 1;
			expect(await run(actions.create, { form: { name: 'Jan' } })).toMatchObject({ error: 409 });
			expect(await run(actions.update, { form: { id: anna.id, name: 'Anna' } })).toEqual({
				redirect: path
			});
		} finally {
			QUOTAS.coOwners.max = max;
		}
		expect(await listCoOwners(db, 'a')).toMatchObject([
			{
				id: anna.id,
				name: 'Anna',
				iban: null,
				taxNumber: null,
				datevAdvisorNumber: null,
				datevClientNumber: null
			}
		]);
	});

	it('selects the effective distribution per property, but locks deletion across all years', async () => {
		const a = await seedUnit(db, 'a', { propertyName: 'Altes Haus' });
		const b = await seedUnit(db, 'a', { propertyName: 'Bungalow' });
		const c = await seedUnit(db, 'a', { propertyName: 'City' });
		await db
			.update(properties)
			.set({ archivedAt: '2025-12-31' })
			.where(eq(properties.id, a.propertyId));
		const share = (name: string, basisPoints = 10000) => ({ name, coOwnerId: '', basisPoints });
		await saveShares(db, contextA, a.propertyId, 2020, [share('Anna', 6000), share('Ben', 4000)]);
		await saveShares(db, contextA, b.propertyId, 2022, [share('Clara')]);
		await saveShares(db, contextA, c.propertyId, 2030, [share('Dirk')]);
		const [anna, ben, clara, dirk] = await listCoOwners(db, 'a');
		await saveShares(db, contextA, b.propertyId, 2024, [{ ...share(''), coOwnerId: anna.id }]);
		await saveShares(db, contextA, b.propertyId, 2027, [{ ...share(''), coOwnerId: ben.id }]);
		const page = await load(routeEvent(db, { url: path }));
		expect(page?.profiles).toMatchObject([
			{
				name: 'Anna',
				shares: [
					{ name: 'Altes Haus', archived: true, basisPoints: 6000, fromYear: 2020 },
					{ name: 'Bungalow', archived: false, basisPoints: 10000, fromYear: 2024 }
				]
			},
			{ name: 'Ben', shares: [{ name: 'Altes Haus', basisPoints: 4000 }] },
			{ name: 'Clara', used: true, shares: [] },
			{ name: 'Dirk', used: true, shares: [] }
		]);
		for (const { id } of [anna, ben, clara, dirk]) {
			expect(await run(actions.delete, { form: { id } })).toMatchObject({ error: 409 });
		}
		expect(await removeShares(db, contextA, b.propertyId, 2024)).toBe(true);
		const changed = await load(routeEvent(db, { url: path }));
		expect(changed?.profiles[0].shares).toMatchObject([{ name: 'Altes Haus' }]);
		expect(changed?.profiles[2].shares).toMatchObject([{ name: 'Bungalow', fromYear: 2022 }]);
		expect(await run(actions.delete, { form: { id: anna.id } })).toMatchObject({ error: 409 });
		expect(await removeShares(db, contextA, a.propertyId, 2020)).toBe(true);
		expect(await run(actions.delete, { form: { id: anna.id } })).toEqual({ redirect: path });
		expect(await integrityProblems(db)).toEqual([]);
	});

	it('reuses and edits the same profile from both pages without changing the distribution', async () => {
		await run(actions.create, { form: profile });
		const [{ id }] = await listCoOwners(db, 'a');
		const { propertyId } = await seedUnit(db, 'a');
		const params = { id: propertyId };
		expect(await run(propertyPage, { params })).toMatchObject({
			data: { profiles: [{ id, name: profile.name }], active: [] }
		});
		await run(inline.save, { params, form: { coOwnerId: id, name: '', percent: '100' } });
		await run(actions.update, { form: { ...profile, id, name: 'Anna' } });
		expect(await run(propertyPage, { params })).toMatchObject({
			data: { active: [{ id, name: 'Anna', iban: profile.iban }] }
		});
		await run(inline.profile, { params, form: { ...profile, id } });
		expect(await run(load)).toMatchObject({
			data: { profiles: [{ id, name: profile.name, shares: [{ propertyId, basisPoints: 10000 }] }] }
		});
	});
});
