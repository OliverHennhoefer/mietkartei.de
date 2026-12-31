import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { today } from '../../dates';
import { MAX_OWNERS } from '../../domain/ownership';
import type { ApiCaller } from '../api-keys';
import { chatTools } from '../assistant/tools';
import type { Database } from '../db';
import { auditLog, properties } from '../db/schema';
import { managerA, ownerA, seedUnit, testDatabase } from '../testing';
import { handleMessage, listTools } from './mcp';
import { operationByName } from './operations';
import { ownershipOperations } from './operations-ownership';
import { runOperation } from './request';

let db: Database;
const owner: ApiCaller = { user: ownerA, keyId: 'owner', scope: 'manage' };
const reader: ApiCaller = { ...owner, scope: 'read' };
const other: ApiCaller = { ...owner, user: { ...ownerA, id: 'user-b', accountId: 'b' } };
const call = (name: string, input: Record<string, unknown> = {}, caller = owner) =>
	runOperation(db, caller, operationByName.get(name)!, input);
const profile = {
	name: 'Anna',
	iban: 'DE89370400440532013000',
	taxNumber: '12/345/67890',
	datevAdvisorNumber: '1001',
	datevClientNumber: '8'
};
async function create(name: string, caller = owner) {
	const result = (await call('create_co_owner', { name }, caller)) as { id: string };
	return result.id;
}

beforeEach(async () => {
	db = await testDatabase();
});

describe('co-owner profiles', () => {
	it('limits discovery and execution to the owner, with management required for private details and writes', async () => {
		const reads = ['list_co_owners', 'get_property_ownership'];
		const names = (caller: ApiCaller) => listTools(caller).map((tool) => tool.name);
		const manager = { ...owner, user: managerA };
		const viewer = { ...owner, user: { ...ownerA, role: 'viewer' as const } };
		const chat = chatTools('write', 'owner').map((tool) => tool.name);
		const managerChat = chatTools('write', 'manager').map((tool) => tool.name);
		for (const op of ownershipOperations) {
			expect(names(owner)).toContain(op.name);
			expect(names(manager)).not.toContain(op.name);
			expect(managerChat).not.toContain(op.name);
			expect(chat.includes(op.name)).toBe(reads.includes(op.name));
			for (const caller of [manager, viewer]) {
				await expect(call(op.name, {}, caller)).rejects.toMatchObject({ status: 403 });
			}
			for (const scope of ['read', 'capture', 'finance', 'write', 'export'] as const) {
				const caller = { ...owner, scope };
				expect(names(caller).includes(op.name)).toBe(reads.includes(op.name));
				if (!reads.includes(op.name)) {
					await expect(call(op.name, {}, caller)).rejects.toMatchObject({ status: 403 });
				}
			}
		}
	});

	it('validates private fields, preserves omitted values and never repeats them in the overview or audit log', async () => {
		for (const invalid of [
			{ iban: 'DE12' },
			{ taxNumber: 'abc' },
			{ datevAdvisorNumber: '1001' }
		]) {
			await expect(call('create_co_owner', { name: 'Anna', ...invalid })).rejects.toMatchObject({
				status: 400
			});
		}
		const { id } = (await call('create_co_owner', { ...profile, datevClientNumber: '00008' })) as {
			id: string;
		};
		expect(await call('get_co_owner', { id })).toEqual({ id, ...profile });
		await expect(create('ANNA')).rejects.toMatchObject({ code: 'duplicate' });
		const update = (fields: Record<string, unknown>) => call('update_co_owner', { id, ...fields });
		await expect(update({})).rejects.toMatchObject({ status: 400 });
		await expect(update({ iban: profile.iban, clearIban: true })).rejects.toMatchObject({
			status: 400
		});
		expect(await update({ name: 'Anna   Müller', datevClientNumber: '10' })).toEqual({ id });
		expect(await call('get_co_owner', { id })).toEqual({
			id,
			...profile,
			name: 'Anna Müller',
			datevClientNumber: '10'
		});
		expect(await call('list_co_owners', {}, reader)).toEqual({
			year: Number(today().slice(0, 4)),
			more: false,
			profiles: [{ id, name: 'Anna Müller', used: false, shares: [] }]
		});
		await update({ clearIban: true, clearTaxNumber: true, clearDatevNumbers: true });
		expect(await call('get_co_owner', { id })).toEqual({
			id,
			name: 'Anna Müller',
			iban: null,
			taxNumber: null,
			datevAdvisorNumber: null,
			datevClientNumber: null
		});
		await expect(call('delete_co_owner', { id, confirm: false })).rejects.toMatchObject({
			code: 'confirmation_required'
		});
		expect(await call('delete_co_owner', { id, confirm: true })).toEqual({ id, deleted: true });
		await expect(call('get_co_owner', { id })).rejects.toMatchObject({ status: 404 });
		const events = await db.select().from(auditLog);
		expect(events.map((event) => event.action)).toEqual(['create', 'update', 'update', 'delete']);
		expect(events.every((event) => event.userId === ownerA.id)).toBe(true);
		const summaries = events.map((event) => event.summary).join(' ');
		for (const field of [
			profile.name,
			profile.iban,
			profile.taxNumber,
			profile.datevAdvisorNumber
		]) {
			expect(summaries).not.toContain(field);
		}
	});
});

describe('property ownership', () => {
	it('returns effective shares independently of history pages and preserves earlier and later changes', async () => {
		const { propertyId: id } = await seedUnit(db, 'a');
		const anna = await create('Anna');
		const set = (fromYear: number, shares: unknown[]) =>
			call('set_property_ownership', { id, fromYear, shares, confirm: true });
		const first = (await set(2024, [
			{ coOwnerId: anna, basisPoints: 6667 },
			{ name: 'Jan', basisPoints: 3333 }
		])) as {
			shares: { coOwnerId: string }[];
		};
		const jan = first.shares[1].coOwnerId;
		expect(first.shares).toEqual([
			{ coOwnerId: anna, name: 'Anna', basisPoints: 6667 },
			{ coOwnerId: jan, name: 'Jan', basisPoints: 3333 }
		]);
		await set(2029, [{ coOwnerId: jan, basisPoints: 10000 }]);
		await set(2026, [{ coOwnerId: anna, basisPoints: 10000 }]);
		const updated = (await set(2026, [
			{ coOwnerId: jan, basisPoints: 5000 },
			{ coOwnerId: anna, basisPoints: 5000 }
		])) as {
			shares: unknown[];
		};
		const get = (year: number) => call('get_property_ownership', { id, year }, reader);
		expect(await get(2023)).toMatchObject({ activeFromYear: null, shares: [] });
		expect(await get(2028)).toMatchObject({
			activeFromYear: 2026,
			shares: updated.shares,
			changes: [{ fromYear: 2029 }, { fromYear: 2026 }, { fromYear: 2024, shares: first.shares }]
		});
		expect(
			await runOperation(
				db,
				reader,
				operationByName.get('get_property_ownership')!,
				{
					id,
					year: '2025',
					offset: '1',
					limit: '1'
				},
				true
			)
		).toEqual({
			propertyId: id,
			year: 2025,
			activeFromYear: 2024,
			shares: first.shares,
			changes: [{ fromYear: 2026, shares: updated.shares }],
			more: true
		});
		const remove = { id, fromYear: 2026, confirm: true };
		expect(await call('remove_property_ownership', remove)).toEqual({
			propertyId: id,
			fromYear: 2026,
			removed: true
		});
		await expect(call('remove_property_ownership', remove)).rejects.toMatchObject({ status: 404 });
		expect(await get(2028)).toMatchObject({ activeFromYear: 2024, shares: first.shares });
		expect(await get(2030)).toMatchObject({
			activeFromYear: 2029,
			shares: [{ coOwnerId: jan, basisPoints: 10000 }]
		});
	});

	it('counts archived properties and past or future ownership when filtering and deleting profiles', async () => {
		const { propertyId: id } = await seedUnit(db, 'a');
		const anna = await create('Anna');
		const jan = await create('Jan');
		const unused = await create('Mia');
		for (const [fromYear, coOwnerId] of [
			[2020, anna],
			[2030, jan]
		] as const) {
			await call('set_property_ownership', {
				id,
				fromYear,
				shares: [{ coOwnerId, basisPoints: 10000 }],
				confirm: true
			});
		}
		await db.update(properties).set({ archivedAt: '2025-01-01' }).where(eq(properties.id, id));
		await call('update_co_owner', { id: anna, name: 'Anna Müller' });
		expect(
			await handleMessage(db, reader, {
				jsonrpc: '2.0',
				id: 1,
				method: 'tools/call',
				params: { name: 'list_co_owners', arguments: { year: 2025, limit: 2 } }
			})
		).toMatchObject({
			result: {
				structuredContent: {
					year: 2025,
					more: true,
					profiles: [
						{
							id: anna,
							name: 'Anna Müller',
							used: true,
							shares: [{ propertyId: id, archived: true, basisPoints: 10000 }]
						},
						{ id: jan, used: true, shares: [] }
					]
				}
			}
		});
		expect(await call('list_co_owners', { offset: 2 })).toMatchObject({
			more: false,
			profiles: [{ id: unused }]
		});
		expect(await call('list_co_owners', { unusedOnly: true })).toMatchObject({
			profiles: [{ id: unused }]
		});
		for (const id of [anna, jan]) {
			await expect(call('delete_co_owner', { id, confirm: true })).rejects.toMatchObject({
				status: 409
			});
		}
	});

	it('refuses invalid or ambiguous rows without altering the earlier distribution or adding profiles', async () => {
		const { propertyId: id } = await seedUnit(db, 'a');
		const coOwnerId = await create('Anna');
		const fields = { id, fromYear: 2024, confirm: true };
		const initial = [{ coOwnerId, basisPoints: 10000 }];
		const set = (shares: unknown[]) => call('set_property_ownership', { ...fields, shares });
		await set(initial);
		for (const shares of [
			[],
			Array(MAX_OWNERS + 1).fill(initial[0]),
			[{ coOwnerId, basisPoints: 9999 }],
			[
				{ coOwnerId, basisPoints: 5000 },
				{ coOwnerId, basisPoints: 5000 }
			],
			[{ coOwnerId, name: 'Jan', basisPoints: 10000 }],
			[{ basisPoints: 10000 }],
			[{ name: 'Jan', basisPoints: 1.5 }],
			[{ name: 'Jan', basisPoints: 10000, accountId: 'b' }]
		]) {
			await expect(set(shares)).rejects.toMatchObject({ status: 400 });
		}
		await expect(set([{ name: 'ANNA', basisPoints: 10000 }])).rejects.toMatchObject({
			code: 'duplicate'
		});
		await expect(
			call('set_property_ownership', { ...fields, shares: initial, confirm: false })
		).rejects.toMatchObject({ code: 'confirmation_required' });
		await expect(call('get_property_ownership', { id, year: 1899 })).rejects.toMatchObject({
			status: 400
		});
		expect(await call('get_property_ownership', { id, year: 2024 })).toMatchObject({
			shares: initial
		});
		expect(await call('list_co_owners')).toMatchObject({ profiles: [{ id: coOwnerId }] });
	});

	it('scopes profile and distribution reads and writes to the authenticated account', async () => {
		const { propertyId: id } = await seedUnit(db, 'b');
		const coOwnerId = await create('Anna', other);
		const distribution = {
			id,
			fromYear: 2024,
			confirm: true,
			shares: [{ coOwnerId, basisPoints: 10000 }]
		};
		await call('set_property_ownership', distribution, other);
		expect(await call('list_co_owners')).toMatchObject({ profiles: [] });
		await expect(call('get_co_owner', { id: coOwnerId })).rejects.toMatchObject({ status: 404 });
		await expect(call('update_co_owner', { id: coOwnerId, name: 'Jan' })).rejects.toMatchObject({
			status: 404
		});
		await expect(call('delete_co_owner', { id: coOwnerId, confirm: true })).rejects.toMatchObject({
			status: 409
		});
		await expect(call('get_property_ownership', { id })).rejects.toMatchObject({ status: 404 });
		await expect(call('set_property_ownership', distribution)).rejects.toMatchObject({
			status: 404
		});
		await expect(
			call('remove_property_ownership', { id, fromYear: 2024, confirm: true })
		).rejects.toMatchObject({ status: 404 });
		const own = await seedUnit(db, 'a');
		await expect(
			call('set_property_ownership', { ...distribution, id: own.propertyId })
		).rejects.toMatchObject({ status: 400 });
		expect(await call('get_property_ownership', { id, year: 2024 }, other)).toMatchObject({
			shares: [{ coOwnerId, name: 'Anna', basisPoints: 10000 }]
		});
	});
});
