import { eq, sql } from 'drizzle-orm';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ApiCaller } from '../api-keys';
import type { Database } from '../db';
import { insertInChunks, runBatch } from '../db/batch';
import { auditLog, costItems, costItemUnitAmounts, units } from '../db/schema';
import {
	createCategory,
	createCircle,
	ensureDefaults,
	listCategories,
	listKeys,
	listUnitAmounts
} from '../operating-costs';
import {
	contextA,
	integrityProblems,
	ownerA,
	seedCostItem,
	seedLease,
	seedUnit,
	testDatabase
} from '../testing';
import { handleMessage, listTools } from './mcp';
import { operationByName } from './operations';
import { runOperation } from './request';

vi.mock(import('$app/env/private'), async (original) => ({ ...(await original()), HOSTED: false }));

let db: Database;
let unitId: string;
let propertyId: string;
let categoryId: string;
let direct: string;
const writer: ApiCaller = { user: ownerA, scope: 'write', keyId: 'key-a' };
const call = (name: string, input: Record<string, unknown> = {}) =>
	runOperation(db, writer, operationByName.get(name)!, input);
const period = { periodStart: '2025-01-01', periodEnd: '2025-12-31' };
const invoice = () => ({
	...period,
	propertyId,
	categoryId,
	allocationKeyId: direct,
	description: 'Messdienst',
	amount: 66000
});
const audit = () => db.select().from(auditLog).where(eq(auditLog.entity, 'cost_item'));

beforeEach(async () => {
	db = await testDatabase();
	({ propertyId, unitId } = await seedUnit(db, 'a'));
	await ensureDefaults(db, 'a');
	categoryId = (await listCategories(db, 'a')).find((c) => c.name === 'Heizung')!.id;
	direct = (await listKeys(db, 'a')).find((k) => k.kind === 'direct')!.id;
});

describe('direct cost item amounts', () => {
	it('publishes the array on both MCP tools and round-trips a credit note per lease', async () => {
		const tools = listTools(writer);
		for (const name of ['create_cost_item', 'update_cost_item']) {
			const schema = tools.find((tool) => tool.name === name)!.inputSchema;
			expect(schema.properties.unitAmounts).toMatchObject({
				type: 'array',
				items: {
					required: ['unitId', 'amount'],
					additionalProperties: false,
					properties: {
						unitId: { type: 'string' },
						leaseId: { type: 'string' },
						amount: { type: 'integer' }
					}
				}
			});
			expect(schema.required).not.toContain('unitAmounts');
		}
		const tool = (name: string, args: Record<string, unknown>, caller = writer) =>
			handleMessage(db, caller, {
				jsonrpc: '2.0',
				id: 1,
				method: 'tools/call',
				params: { name, arguments: args }
			});
		const a = await seedLease(db, 'a', unitId, { endDate: '2025-04-30' });
		const b = await seedLease(db, 'a', unitId, { startDate: '2025-05-01' });
		const id = crypto.randomUUID();
		const unitAmounts = [
			{ unitId, leaseId: a, amount: -31000 },
			{ unitId, leaseId: b, amount: -35000 }
		];
		const input = { ...invoice(), amount: -66000, unitAmounts, requestId: id };
		expect(await tool('create_cost_item', input)).toMatchObject({
			result: { structuredContent: { id } }
		});
		expect(await tool('create_cost_item', { ...input, unitAmounts: [] })).toMatchObject({
			result: { structuredContent: { id } }
		});
		expect(await audit()).toMatchObject([
			{ action: 'create', summary: expect.stringContaining('Beträgen je Einheit') }
		]);
		const reader: ApiCaller = { ...writer, scope: 'read' };
		expect(await tool('update_cost_item', { id, unitAmounts: [] }, reader)).toMatchObject({
			error: { code: -32602 }
		});
		expect(
			await tool('update_cost_item', {
				id,
				unitAmounts: [unitAmounts[0], { unitId, amount: -35000 }]
			})
		).toMatchObject({ result: { isError: true } });
		const listed = (amounts: unknown) => ({
			result: { structuredContent: { items: [{ id, unitAmounts: amounts }] } }
		});
		expect(await tool('list_cost_items', {}, reader)).toMatchObject(
			listed(expect.arrayContaining(unitAmounts))
		);
		const replacement = [
			{ unitId, leaseId: a, amount: -30000 },
			{ unitId, leaseId: b, amount: -36000 }
		];
		expect(await tool('update_cost_item', { id, unitAmounts: replacement })).toMatchObject({
			result: { structuredContent: { ok: true, id } }
		});
		expect(await tool('list_cost_items', {})).toMatchObject(
			listed(expect.arrayContaining(replacement))
		);
		await tool('update_cost_item', { id, unitAmounts: [] });
		expect(await tool('list_cost_items', {})).toMatchObject(listed([]));
		expect((await audit()).filter((row) => row.action === 'update')).toHaveLength(2);
	});

	it('rejects invalid rows and ids before changing any part of the item', async () => {
		const first = await seedLease(db, 'a', unitId, { endDate: '2025-04-30' });
		const next = await seedLease(db, 'a', unitId, { startDate: '2025-05-01' });
		const earlier = await seedLease(db, 'a', unitId, {
			startDate: '2024-01-01',
			endDate: '2024-12-31'
		});
		const other = await seedUnit(db, 'a');
		const wrong = await seedLease(db, 'a', other.unitId);
		const foreign = await seedUnit(db, 'b');
		const theirs = await seedLease(db, 'b', foreign.unitId);
		const id = crypto.randomUUID();
		const own = { unitId, amount: 50000 };
		const valid = { unitId, leaseId: first, amount: 31000 };
		await call('create_cost_item', { ...invoice(), requestId: id, unitAmounts: [own] });
		for (const unitAmounts of [
			[own, own],
			[valid, valid],
			[valid, own],
			[valid, { unitId, leaseId: next, amount: -500 }],
			[{ unitId, amount: 0 }, own],
			[{ amount: 1 }],
			[{ unitId }],
			[{ ...own, amount: 0.3 }],
			[{ ...own, amount: 100_000_000_01 }],
			[{ ...own, accountId: 'b' }],
			[{ ...own, unitId: other.unitId }],
			[{ ...own, unitId: foreign.unitId }],
			[{ ...valid, leaseId: earlier }],
			[{ ...valid, leaseId: wrong }],
			[{ ...valid, leaseId: theirs }],
			[{ ...valid, leaseId: 'unknown' }],
			[{ unitId: 'unknown', amount: 0 }]
		]) {
			await expect(call('create_cost_item', { ...invoice(), unitAmounts })).rejects.toMatchObject({
				status: 400
			});
			await expect(
				call('update_cost_item', { id, description: 'Änderung', unitAmounts })
			).rejects.toMatchObject({ status: 400 });
		}
		expect(await call('list_cost_items')).toMatchObject([
			{
				id,
				description: 'Messdienst',
				unitAmounts: [{ ...own, leaseId: null }]
			}
		]);
		expect(await audit()).toHaveLength(1);
	});

	it('uses category defaults, the final circle and the leases of an extra unit during the new period', async () => {
		const [extra] = await db
			.insert(units)
			.values({ accountId: 'a', propertyId, name: 'Garage', kind: 'parking' })
			.returning();
		const leaseId = await seedLease(db, 'a', unitId, {
			extraUnitIds: [extra.id],
			startDate: '2025-05-01'
		});
		const circle = await createCircle(db, contextA, propertyId, {
			name: 'Garage',
			unitIds: [extra.id]
		});
		if (!circle.ok) throw new Error(circle.reason);
		const category = await createCategory(db, contextA, {
			name: 'Ablesung',
			betrkvItem: 4,
			allocable: true,
			consumptionBased: true,
			allocationKeyId: direct,
			billingCircleId: circle.id,
			sortOrder: 1
		});
		if (!category.ok) throw new Error(category.reason);
		const id = crypto.randomUUID();
		const defaults = {
			...invoice(),
			categoryId: category.id,
			allocationKeyId: undefined,
			requestId: id
		};
		const own = { unitId, amount: 50000 };
		const row = { unitId: extra.id, leaseId, amount: 42000 };
		await expect(
			call('create_cost_item', { ...defaults, unitAmounts: [own] })
		).rejects.toMatchObject({ status: 400 });
		const unitAmounts = [row, { unitId: extra.id, amount: 0 }];
		await call('create_cost_item', { ...defaults, unitAmounts });
		expect(await listUnitAmounts(db, 'a', id)).toEqual([row]);
		// Once the lease spans the entire period, the form only accepts a whole-unit amount.
		const patch = { id, periodStart: '2025-05-01' };
		await expect(call('update_cost_item', patch)).rejects.toMatchObject({ status: 400 });
		await expect(call('update_cost_item', { ...patch, unitAmounts })).rejects.toMatchObject({
			status: 400
		});
		const second = await createCircle(db, contextA, propertyId, {
			name: 'Wohnung',
			unitIds: [unitId]
		});
		if (!second.ok) throw new Error(second.reason);
		await expect(
			call('update_cost_item', { id, billingCircleId: second.id })
		).rejects.toMatchObject({ status: 400 });
		expect(await call('list_cost_items')).toMatchObject([
			{ ...period, billingCircleId: circle.id, unitAmounts: [row] }
		]);
		await call('update_cost_item', { ...patch, billingCircleId: second.id, unitAmounts: [own] });
		expect(await listUnitAmounts(db, 'a', id)).toEqual([{ ...own, leaseId: null }]);
	});

	it('accepts amounts only for the final direct key and drops old amounts on a move or a different key', async () => {
		const id = crypto.randomUUID();
		const unitAmounts = [{ unitId, amount: 12000 }];
		const allocationKeyId = (await listKeys(db, 'a')).find((k) => k.kind === 'area')!.id;
		const item = { ...invoice(), allocationKeyId, requestId: id };
		await expect(call('create_cost_item', { ...item, unitAmounts })).rejects.toMatchObject({
			status: 400
		});
		await call('create_cost_item', item);
		await call('update_cost_item', { id, allocationKeyId: direct, unitAmounts });
		await expect(
			call('update_cost_item', { id, allocationKeyId, unitAmounts })
		).rejects.toMatchObject({ status: 400 });
		expect(await listUnitAmounts(db, 'a', id)).toHaveLength(1);
		await call('update_cost_item', { id, allocationKeyId });
		expect(await listUnitAmounts(db, 'a', id)).toEqual([]);
		expect(await call('list_cost_items')).toEqual([
			expect.not.objectContaining({ unitAmounts: expect.anything() })
		]);
		await call('update_cost_item', { id, allocationKeyId: direct, unitAmounts });
		const other = await seedUnit(db, 'a');
		await call('update_cost_item', { id, propertyId: other.propertyId });
		expect(await listUnitAmounts(db, 'a', id)).toEqual([]);
		await call('update_cost_item', { id, propertyId, unitAmounts });
		expect(await listUnitAmounts(db, 'a', id)).toHaveLength(1);
	});

	it('lists amounts by item across query chunks and only for the caller', async () => {
		const foreign = await seedUnit(db, 'b');
		await seedCostItem(db, 'b', foreign.propertyId);
		const id = crypto.randomUUID();
		await call('create_cost_item', { ...invoice(), requestId: id });
		const [template] = await db.select().from(costItems).where(eq(costItems.id, id));
		const items = Array.from({ length: 91 }, () => ({ ...template, id: crypto.randomUUID() }));
		const amounts = items.map((item, index) => ({
			accountId: 'a',
			costItemId: item.id,
			unitId,
			amount: index + 1
		}));
		await runBatch(db, [
			...insertInChunks(db, costItems, items),
			...insertInChunks(db, costItemUnitAmounts, amounts)
		]);
		const result = await call('list_cost_items');
		expect(result).toHaveLength(92);
		expect(result).toEqual(
			expect.arrayContaining([
				expect.objectContaining({ id, unitAmounts: [] }),
				...amounts.map(({ costItemId, amount }) =>
					expect.objectContaining({
						id: costItemId,
						unitAmounts: [{ unitId, leaseId: null, amount }]
					})
				)
			])
		);
	});

	it('rolls back both writes even if the last audit insert fails after several chunks', async () => {
		const more = Array.from({ length: 100 }, (_, i) => ({
			id: crypto.randomUUID(),
			accountId: 'a',
			propertyId,
			name: `Wohnung ${i}`,
			kind: 'apartment' as const
		}));
		await runBatch(db, insertInChunks(db, units, more));
		const unitAmounts = more.map(({ id }) => ({ unitId: id, leaseId: null, amount: 660 }));
		const id = crypto.randomUUID();
		await call('create_cost_item', { ...invoice(), requestId: id, unitAmounts });
		const before = await call('list_cost_items');
		expect(before).toMatchObject([{ id, unitAmounts: expect.arrayContaining(unitAmounts) }]);
		const originalAudit = await audit();
		await db.run(sql`create trigger refuse_audit before insert on audit_log
			when new.entity = 'cost_item' begin select raise(abort, 'refused'); end`);
		await expect(call('create_cost_item', { ...invoice(), unitAmounts })).rejects.toThrow(
			'refused'
		);
		const changed = unitAmounts.map((row) => ({ ...row, amount: 600 }));
		await expect(
			call('update_cost_item', { id, description: 'Änderung', unitAmounts: changed })
		).rejects.toThrow('refused');
		expect(await call('list_cost_items')).toEqual(before);
		expect(await db.select().from(costItems)).toHaveLength(1);
		expect(await db.select().from(costItemUnitAmounts)).toHaveLength(100);
		expect(await audit()).toEqual(originalAudit);
		expect(await integrityProblems(db)).toEqual([]);
	});
});
