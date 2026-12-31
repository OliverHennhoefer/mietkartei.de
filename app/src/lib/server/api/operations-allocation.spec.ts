import { eq } from 'drizzle-orm';
import { beforeEach, expect, it } from 'vitest';
import type { ApiCaller } from '../api-keys';
import { chatTools } from '../assistant/tools';
import type { Database } from '../db';
import { properties } from '../db/schema';
import { ensureDefaults, listCategories, listKeys, replaceUnitAmounts } from '../operating-costs';
import { saveRoom } from '../rooms';
import {
	contextA,
	ownerA,
	seedCostItem,
	seedLease,
	seedTenant,
	seedUnit,
	testDatabase
} from '../testing';
import { listTools } from './mcp';
import { operationByName, permits } from './operations';
import { runOperation } from './request';
let db: Database;
const writer: ApiCaller = { user: ownerA, keyId: 'owner', scope: 'write' };
async function run<T = unknown>(name: string, input: Record<string, unknown>, caller = writer) {
	return (await runOperation(db, caller, operationByName.get(name)!, input)) as T;
}
beforeEach(async () => {
	db = await testDatabase();
});
const period = { periodStart: '2025-01-01', periodEnd: '2025-12-31' };
const room = { floorArea: 20, startDate: period.periodStart, endDate: null };
it('lists the heating draft only for account editors, even when using a read key', () => {
	const name = 'get_statement_heating';
	for (const role of ['owner', 'manager', 'viewer'] as const) {
		const caller: ApiCaller = { ...writer, user: { ...ownerA, role }, scope: 'read' };
		const visible = role !== 'viewer';
		expect(permits(caller, operationByName.get(name)!)).toBe(visible);
		expect(listTools(caller).some((tool) => tool.name === name)).toBe(visible);
		expect(chatTools('read', role).some((tool) => tool.name === name)).toBe(visible);
	}
});
it('keeps WEG versions scoped to a condominium, validates shares and reports conflicts', async () => {
	const { propertyId: id } = await seedUnit(db, 'a');
	const input = { id, name: 'Miteigentum', fromYear: 2024, share: 75.5, total: 1000 };
	await expect(run('list_association_keys', { id })).rejects.toMatchObject({ status: 404 });
	await db.update(properties).set({ kind: 'condominium' }).where(eq(properties.id, id));
	await expect(run('save_association_key', { ...input, share: 1001 })).rejects.toMatchObject({
		status: 400
	});
	const [key] = await run<{ id: string }[]>('save_association_key', input);
	expect(await run('list_association_keys', { id })).toMatchObject([
		{ name: 'Miteigentum', share: 75.5 }
	]);
	await expect(run('save_association_key', input)).rejects.toMatchObject({ status: 409 });
	expect(await run('save_association_key', { ...input, keyId: key.id, share: 67 })).toMatchObject([
		{ id: key.id, share: 67 }
	]);
	await expect(run('delete_association_key', { id, keyId: 'missing' })).rejects.toMatchObject({
		status: 404
	});
	await run('delete_association_key', { id, keyId: key.id });
	expect(await run('list_association_keys', { id })).toEqual([]);
});
it('limits plans to the exact active rooms, including a signed contract override', async () => {
	const { unitId: id } = await seedUnit(db, 'a', { floorArea: 50 });
	const first = await saveRoom(db, contextA, id, { ...room, name: 'Nord' });
	const second = await saveRoom(db, contextA, id, { ...room, name: 'Süd' });
	if (!first.ok || !second.ok) throw new Error('Rooms missing');
	const plan = {
		id,
		validFrom: period.periodStart,
		sharedKey: 'fixed',
		costKey: 'equal',
		vacancyPersons: 1
	};
	const row = { roomId: first.id, basisPoints: 5000 };
	for (const shares of [
		[row],
		[row, row],
		[row, { ...row, roomId: 'another' }],
		[row, { roomId: second.id, basisPoints: 4000 }]
	])
		await expect(run('set_room_plan', { ...plan, shares })).rejects.toMatchObject({ status: 400 });
	await run('set_room_plan', { ...plan, shares: [row, { ...row, roomId: second.id }] });
	const { plans } = await run<{ plans: { id: string }[] }>('get_room_allocation', { id });
	expect(plans).toMatchObject([{ shares: { [first.id]: 5000, [second.id]: 5000 } }]);
	await ensureDefaults(db, 'a');
	const categoryId = (await listCategories(db, 'a')).find((c) => c.allocable)!.id;
	const leaseId = await seedLease(db, 'a', id, { roomId: first.id });
	const rule = {
		id,
		validFrom: period.periodStart,
		leaseId,
		categoryId,
		costKey: 'fixed',
		billing: 'contract'
	};
	await expect(run('set_room_agreement', rule)).rejects.toMatchObject({ status: 400 });
	await expect(
		run('set_room_agreement', { ...rule, costKey: 'plan', validFrom: '2000-01-01' })
	).rejects.toMatchObject({ status: 400 });
	const result = await run<{ agreements: { id: string }[] }>('set_room_agreement', {
		...rule,
		basisPoints: 4500
	});
	expect(result.agreements).toMatchObject([{ share: 4500, leaseId }]);
	await run('delete_room_rule', { id, rule: 'agreement', ruleId: result.agreements[0].id });
	await run('delete_room_rule', { id, rule: 'plan', ruleId: plans[0].id });
	await expect(run('delete_room', { id, roomId: first.id })).rejects.toMatchObject({ status: 400 });
	expect(await run('delete_room', { id, roomId: second.id })).toMatchObject({ ok: true });
});
it('reviews room amounts by exact row, rejects stale evidence and approves only with the reviewed version', async () => {
	const { propertyId, unitId } = await seedUnit(db, 'a', { floorArea: 60 });
	for (const name of ['Nord', 'Süd']) {
		const result = await saveRoom(db, contextA, unitId, { ...room, name });
		if (!result.ok) throw new Error('Room missing');
		const tenantId = await seedTenant(db, 'a', { lastName: name });
		await seedLease(db, 'a', unitId, {
			roomId: result.id,
			tenantIds: [tenantId],
			operatingCostPrepayment: 0,
			heatingCostPrepayment: 0
		});
	}
	await run('set_room_plan', {
		id: unitId,
		validFrom: period.periodStart,
		sharedKey: 'equal',
		costKey: 'area',
		vacancyPersons: 1
	});
	await ensureDefaults(db, 'a');
	const heat = (await listCategories(db, 'a')).find((c) => c.betrkvItem === 4)!;
	const direct = (await listKeys(db, 'a')).find((k) => k.kind === 'direct')!;
	const item = await seedCostItem(db, 'a', propertyId, {
		categoryId: heat.id,
		allocationKeyId: direct.id,
		amount: 30000
	});
	await replaceUnitAmounts(db, contextA, item, [{ unitId, leaseId: null, amount: 30000 }]);
	const { id } = await run<{ id: string }>('create_statement', { propertyId, ...period });
	expect(await run('get_statement_heating', { id })).toMatchObject({ systems: [], previous: null });
	await expect(
		run('set_statement_heating', { id, systems: [], previous: 'stale' })
	).rejects.toMatchObject({ status: 400 });
	expect(await run('set_statement_heating', { id, systems: [] })).toMatchObject({ ok: true });
	const { reviews } = await run<{
		reviews: { key: string; basis: string; indices: { external: number[] } }[];
	}>('get_statement_allocation_review', { id });
	const [{ key, basis, indices }] = reviews;
	expect(indices.external).toHaveLength(2);
	const values = indices.external.map((index) => ({ index, value: 15000 }));
	const input = {
		id,
		key,
		basis,
		method: 'external',
		note: 'Einzelabrechnung des Messdiensts',
		values
	};
	for (const patch of [
		{ key: 'outdated' },
		{ basis: 'outdated' },
		{ values: [] },
		{ values: [values[0], values[0]] },
		{ values: [{ index: 0, value: 1.5 }] }
	]) {
		await expect(run('set_statement_room_evidence', { ...input, ...patch })).rejects.toMatchObject({
			status: 400
		});
	}
	expect(await run('set_statement_room_evidence', input)).toMatchObject({ ok: true });
	await expect(run('set_statement_room_evidence', input)).rejects.toMatchObject({ status: 400 });
	const { recipientVersion, allocationVersion, previous } = await run<{
		recipientVersion: string;
		allocationVersion: string;
		previous: string;
	}>('get_statement_allocation_review', { id });
	expect(previous).toMatch(/^[a-f0-9]{64}$/);
	await expect(run('approve_statement', { id, recipientVersion })).rejects.toMatchObject({
		status: 400
	});
	await expect(
		run('approve_statement', { id, recipientVersion, allocationVersion })
	).rejects.toMatchObject({ status: 400 });
	await run('set_statement_room_evidence', {
		...input,
		previous,
		note: 'Neue Berechnungsgrundlage'
	});
	await expect(
		run('approve_statement', { id, recipientVersion, allocationVersion, allocationConfirmed: true })
	).rejects.toMatchObject({ status: 409 });
	await expect(run('set_statement_room_evidence', { ...input, previous })).rejects.toMatchObject({
		status: 400
	});
	const updated = await run<{ recipientVersion: string; allocationVersion: string }>(
		'get_statement_allocation_review',
		{ id }
	);
	expect(
		await run('approve_statement', {
			id,
			recipientVersion: updated.recipientVersion,
			allocationVersion: updated.allocationVersion,
			allocationConfirmed: true
		})
	).toMatchObject({ approved: true });
	await expect(run('get_statement_heating', { id })).rejects.toMatchObject({ status: 404 });
	await expect(run('get_statement_allocation_review', { id })).rejects.toMatchObject({
		status: 404
	});
});
