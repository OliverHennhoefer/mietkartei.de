import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { addDays, today } from '../../dates';
import type { ApiCaller } from '../api-keys';
import type { Database } from '../db';
import {
	auditLog,
	bankAccounts,
	discardedFiles,
	documents,
	equipment,
	expenses,
	serviceProviders,
	tasks
} from '../db/schema';
import { getDocument, storeDocument } from '../documents';
import {
	createCircle,
	ensureDefaults,
	getCostItem,
	listCategories,
	listKeys
} from '../operating-costs';
import { getTask, setTaskExpenses } from '../tasks';
import {
	contextA,
	contextB,
	integrityProblems,
	managerA,
	memoryStorage,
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
let propertyId: string;
let unitId: string;
const writer: ApiCaller = { user: ownerA, scope: 'write', keyId: 'a' };
const reader: ApiCaller = { ...writer, scope: 'read' };
const call = (name: string, input: Record<string, unknown>, caller = writer) =>
	runOperation(db, caller, operationByName.get(name)!, input) as Promise<Record<string, unknown>>;
const tool = (name: string, args: Record<string, unknown>, caller = writer) =>
	handleMessage(db, caller, {
		jsonrpc: '2.0',
		id: 1,
		method: 'tools/call',
		params: { name, arguments: args }
	});

beforeEach(async () => {
	db = await testDatabase();
	({ propertyId, unitId } = await seedUnit(db, 'a'));
});

describe('tasks, expenses and receipt links', () => {
	it('records one manual expense per request UUID and requires explicit confirmation for another matching payment', async () => {
		const id = await seedCostItem(db, 'a', propertyId);
		const requestId = crypto.randomUUID();
		const data = { id, date: today(), amount: 12345, requestId };
		const first = await call('record_cost_item_payment', data);
		expect(first).toMatchObject({
			expenseId: requestId,
			paid: 12345,
			open: 47655,
			payments: [{ id: requestId, date: data.date, amount: 12345, fromBank: false }]
		});
		expect(await tool('record_cost_item_payment', data)).toMatchObject({
			result: { structuredContent: first }
		});
		await expect(call('record_cost_item_payment', { ...data, amount: 1 })).rejects.toMatchObject({
			status: 409
		});
		const second = { ...data, requestId: crypto.randomUUID() };
		await expect(call('record_cost_item_payment', second)).rejects.toMatchObject({
			status: 409,
			code: 'possible_duplicate'
		});
		await expect(call('record_cost_item_payment', data, reader)).rejects.toMatchObject({
			status: 403
		});
		const foreign = await seedCostItem(db, 'b', (await seedUnit(db, 'b')).propertyId);
		await expect(call('record_cost_item_payment', { ...data, id: foreign })).rejects.toMatchObject({
			status: 404
		});
		for (const bad of [
			{ requestId: undefined },
			{ requestId: 'old' },
			{ amount: 0 },
			{ amount: 100.5 },
			{ date: '2025-02-31' }
		]) {
			await expect(call('record_cost_item_payment', { ...data, ...bad })).rejects.toMatchObject({
				status: 400
			});
		}
		expect(await db.select().from(expenses)).toMatchObject([
			{ id: requestId, costItemId: id, propertyId, category: 'operating_costs' }
		]);
		expect(
			await call('record_cost_item_payment', { ...second, confirmDuplicate: true })
		).toMatchObject({ paid: 24690, open: 35310 });
		await call('unlink_expense_from_cost_item', { id, expenseId: requestId });
		await expect(call('record_cost_item_payment', data)).rejects.toMatchObject({ status: 409 });
		expect(await db.select().from(expenses)).toHaveLength(2);
	});

	it('does not book the same payment twice when independent submissions overlap', async () => {
		const id = await seedCostItem(db, 'a', propertyId);
		const submit = () =>
			call('record_cost_item_payment', {
				id,
				requestId: crypto.randomUUID(),
				date: today(),
				amount: 60000
			});
		const results = await Promise.allSettled([submit(), submit()]);
		expect(results).toContainEqual(
			expect.objectContaining({
				status: 'rejected',
				reason: expect.objectContaining({ status: 409, code: 'possible_duplicate' })
			})
		);
		expect(await call('get_cost_item_payments', { id })).toMatchObject({ paid: 60000, open: 0 });
		expect(await db.select().from(expenses)).toHaveLength(1);
	});

	it('answers overlapping retries with the same requestId idempotently with 200', async () => {
		const id = await seedCostItem(db, 'a', propertyId);
		const data = { id, requestId: crypto.randomUUID(), date: today(), amount: 15000 };
		const [first, second] = await Promise.all([
			call('record_cost_item_payment', data),
			call('record_cost_item_payment', data)
		]);
		expect(first).toEqual(second);
		expect(first).toMatchObject({ expenseId: data.requestId, paid: 15000, open: 45000 });
		expect(await db.select().from(expenses)).toHaveLength(1);
	});

	it('preserves the other task’s links when two assignments claim the same expense', async () => {
		const task = (title: string) => call('create_task', { title, propertyId });
		const expense = (description: string) =>
			call('create_expense', {
				date: today(),
				amount: 10000,
				category: 'maintenance',
				description,
				unitId
			});
		const a = await task('Dach A'),
			b = await task('Dach B');
		const oldA = await expense('A'),
			oldB = await expense('B'),
			free = await expense('C');
		const set = (id: unknown, expenseId: unknown) =>
			call('set_task_expenses', { id, expenses: [{ id: expenseId }] });
		await set(a.id, oldA.id);
		await set(b.id, oldB.id);
		const results = await Promise.allSettled([set(a.id, free.id), set(b.id, free.id)]);
		expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
		for (const [i, t] of [a, b].entries()) {
			const expected = results[i].status === 'fulfilled' ? free : [oldA, oldB][i];
			expect(await call('get_task', { id: t.id })).toMatchObject({
				expenses: [{ id: expected.id }]
			});
		}
	});

	it('postpones, hides and restores one deadline without changing the contractual date', async () => {
		const endDate = addDays(today(), 30);
		const leaseId = await seedLease(db, 'a', unitId, { endDate });
		const list = async (hidden?: boolean) =>
			(
				(await call('list_deadline_reminders', { hidden }, reader)) as unknown as {
					occurrence: string;
					kind: string;
					leaseId: string;
				}[]
			).find((row) => row.leaseId === leaseId && row.kind === 'lease_end');
		const original = await list();
		expect(original).toMatchObject({
			originalDate: endDate,
			hidden: false,
			note: null,
			remindOn: null
		});
		const occurrence = original!.occurrence;
		const data = {
			occurrence,
			hidden: true,
			note: 'Übergabe prüfen',
			remindOn: addDays(endDate, 5)
		};
		await expect(call('save_deadline_reminder', data, reader)).rejects.toMatchObject({
			status: 403
		});
		for (const bad of [
			{ occurrence: 'unknown' },
			{ remindOn: endDate },
			{ note: 'x'.repeat(501) }
		]) {
			await expect(call('save_deadline_reminder', { ...data, ...bad })).rejects.toMatchObject({
				status: 400
			});
		}
		expect(await tool('save_deadline_reminder', data)).toMatchObject({
			result: { structuredContent: { ok: true } }
		});
		expect(await list(false)).toBeUndefined();
		expect(await list(true)).toMatchObject({ ...data, originalDate: endDate });
		expect(await call('list_deadlines', {}, reader)).toEqual(
			expect.arrayContaining([
				expect.objectContaining({ kind: 'lease_end', date: endDate, leaseId })
			])
		);
		await call('save_deadline_reminder', { occurrence, hidden: false });
		expect(await list(false)).toEqual(original);
		expect(await list(true)).toBeUndefined();
	});

	it('offers account reads to readers and flags every replacement or deletion for confirmation', async () => {
		for (const name of ['get_task', 'list_task_reminders', 'get_cost_item_payments']) {
			expect(listTools(reader).find((t) => t.name === name)).toMatchObject({
				annotations: { readOnlyHint: true }
			});
		}
		for (const name of ['set_task_expenses', 'unlink_expense_from_cost_item', 'delete_document']) {
			expect(listTools(reader).some((t) => t.name === name)).toBe(false);
			expect(listTools(writer).find((t) => t.name === name)).toMatchObject({
				annotations: { readOnlyHint: false, destructiveHint: true }
			});
			await expect(call(name, {}, reader)).rejects.toMatchObject({ status: 403 });
		}
	});

	it('preserves task details and linked expenses on edits, including repeat dates and service providers', async () => {
		const leaseId = await seedLease(db, 'a', unitId);
		await db.insert(serviceProviders).values([
			{ id: 'roofer', accountId: 'a', name: 'Dachbau' },
			{ id: 'plumber', accountId: 'a', name: 'Klempnerei' },
			{ id: 'foreign', accountId: 'b', name: 'Fremd' }
		]);
		const id = crypto.randomUUID();
		const data = {
			title: 'Dach prüfen',
			note: 'Rinne prüfen',
			dueDate: '2027-01-31',
			repeatMonths: 12,
			category: 'inspection',
			leaseId,
			serviceProviderId: 'roofer'
		};
		await expect(
			call('create_task', { ...data, serviceProviderId: 'foreign' })
		).rejects.toMatchObject({ status: 404 });
		expect(await tool('create_task', { ...data, requestId: id })).toMatchObject({
			result: { structuredContent: { ...data, id, serviceProvider: { name: 'Dachbau' } } }
		});
		expect(await call('create_task', { ...data, requestId: id })).toMatchObject({ id });
		expect(await db.select().from(tasks)).toHaveLength(1);
		const expense = {
			date: today(),
			amount: 20000,
			category: 'maintenance',
			description: 'Reparatur',
			unitId
		};
		const first = await call('create_expense', expense);
		const second = await call('create_expense', { ...expense, serviceProviderId: 'plumber' });
		const links = [{ id: first.id }, { id: second.id }];
		expect(await call('get_task', { id }, reader)).not.toHaveProperty('candidates');
		expect(await call('get_task', { id, includeCandidates: true }, reader)).toMatchObject({
			expenses: [],
			candidates: expect.arrayContaining(links.map((row) => expect.objectContaining(row)))
		});
		expect(await tool('set_task_expenses', { id, expenses: links })).toMatchObject({
			result: {
				structuredContent: {
					id,
					expenses: expect.arrayContaining(links.map((row) => expect.objectContaining(row)))
				}
			}
		});
		await call('update_task', { id, title: 'Dach kontrollieren' });
		expect(await call('get_task', { id, includeCandidates: true }, reader)).toMatchObject({
			...data,
			title: 'Dach kontrollieren',
			repeatAnchor: data.dueDate,
			costs: { total: 40000, count: 2 },
			candidates: []
		});
		await expect(call('update_task', { id, propertyId, leaseId })).rejects.toMatchObject({
			status: 400
		});
		const expenseRow = (id: unknown) =>
			db
				.select()
				.from(expenses)
				.where(eq(expenses.id, String(id)))
				.get();
		expect(await expenseRow(first.id)).toMatchObject({ taskId: id, serviceProviderId: 'roofer' });
		expect(await expenseRow(second.id)).toMatchObject({ taskId: id, serviceProviderId: 'plumber' });
		await call('set_task_expenses', { id, expenses: [{ id: second.id }] });
		expect(await expenseRow(first.id)).toMatchObject({ taskId: null, serviceProviderId: 'roofer' });
		expect(await expenseRow(second.id)).toMatchObject({ taskId: id });
		expect(await call('set_task_expenses', { id, expenses: [] })).toEqual({ id, expenses: [] });
		expect(await expenseRow(second.id)).toMatchObject({ taskId: null });
		expect(await getTask(db, 'a', id)).toMatchObject({
			title: 'Dach kontrollieren',
			costs: { count: 0, total: 0 }
		});
		expect(await integrityProblems(db)).toEqual([]);
	});

	it('refuses missing, foreign, malformed or already assigned expenses as a group without losing links', async () => {
		await db.insert(tasks).values([
			{ id: 'one', accountId: 'a', title: 'Dach' },
			{ id: 'two', accountId: 'a', title: 'Fenster' },
			{ id: 'foreign', accountId: 'b', title: 'Wohnung' }
		]);
		await db.insert(expenses).values(
			['linked', 'free', 'taken', 'outside'].map((id) => ({
				id,
				accountId: id === 'outside' ? 'b' : 'a',
				taskId: id === 'linked' ? 'one' : id === 'taken' ? 'two' : null,
				date: today(),
				amount: 100,
				category: 'maintenance' as const,
				description: id
			}))
		);
		await expect(call('get_task', { id: 'foreign' })).rejects.toMatchObject({ status: 404 });
		await expect(
			call('set_task_expenses', { id: 'foreign', expenses: [{ id: 'free' }] })
		).rejects.toMatchObject({ status: 404 });
		for (const invalid of [
			undefined,
			{},
			[{}],
			[{ id: 'free', other: true }],
			...['outside', 'taken', 'missing'].map((id) => [{ id: 'free' }, { id }])
		]) {
			await expect(
				call('set_task_expenses', { id: 'one', expenses: invalid })
			).rejects.toMatchObject({ status: 400 });
		}
		expect(await call('get_task', { id: 'one', includeCandidates: true })).toMatchObject({
			expenses: [{ id: 'linked' }],
			candidates: [{ id: 'free' }]
		});
		expect(await call('get_task', { id: 'two' })).toMatchObject({ expenses: [{ id: 'taken' }] });
		expect(await db.select().from(auditLog).where(eq(auditLog.entity, 'task'))).toHaveLength(0);
	});

	it('shows only role-appropriate automatic reminders without account credentials or foreign rows', async () => {
		await db.insert(bankAccounts).values([
			{
				id: 'bank',
				accountId: 'a',
				name: 'Mietkonto',
				holder: 'Kontoinhaber',
				iban: 'DE000000001'
			},
			{ id: 'other', accountId: 'b', name: 'Geheim', holder: 'Kontoinhaber', iban: 'DE000000002' }
		]);
		await seedLease(db, 'a', unitId);
		await seedUnit(db, 'a', { propertyName: 'Leerstand' });
		await seedUnit(db, 'b', { propertyName: 'Geheim' });
		const own = await call('list_task_reminders', {}, reader);
		expect(own).toEqual(
			expect.arrayContaining([
				expect.objectContaining({ kind: 'bank_import', id: 'bank_import:bank' }),
				expect.objectContaining({ kind: 'vacancy', title: expect.stringContaining('Leerstand') })
			])
		);
		expect(JSON.stringify(own)).not.toMatch(/Geheim|DE00000000|Kontoinhaber|sessionId|accountId/);
		for (const user of [managerA, { ...managerA, role: 'viewer' as const }]) {
			const result = await call('list_task_reminders', {}, { ...reader, user });
			expect(JSON.stringify(result)).not.toMatch(/Mietkonto|bank_import|DE00000000|Geheim/);
			if (user.role === 'viewer') expect(JSON.stringify(result)).not.toContain('Leerstand');
		}
	});

	it('reads paid and open totals, matches candidates and unlinks only the given payment', async () => {
		const id = await seedCostItem(db, 'a', propertyId);
		const expense = {
			date: '2025-03-15',
			category: 'operating_costs',
			description: 'Grundsteuer',
			propertyId
		};
		const { id: first } = await call('create_expense', { ...expense, amount: 10000 });
		const { id: second } = await call('create_expense', { ...expense, amount: 15000 });
		expect(await call('get_cost_item_payments', { id }, reader)).toEqual({
			payments: [],
			paid: 0,
			open: 60000
		});
		expect(
			await tool('get_cost_item_payments', { id, includeCandidates: true }, reader)
		).toMatchObject({
			result: {
				structuredContent: {
					candidates: expect.arrayContaining([
						expect.objectContaining({ id: first, likely: true }),
						expect.objectContaining({ id: second, likely: true })
					])
				}
			}
		});
		await call('link_expenses_to_cost_item', { id, expenseIds: `${first},${second}` });
		expect(await call('get_cost_item_payments', { id, includeCandidates: true })).toMatchObject({
			paid: 25000,
			open: 35000,
			candidates: []
		});
		const foreign = await seedCostItem(db, 'b', (await seedUnit(db, 'b')).propertyId);
		await expect(call('get_cost_item_payments', { id: foreign })).rejects.toMatchObject({
			status: 404
		});
		await expect(
			call('unlink_expense_from_cost_item', { id: foreign, expenseId: first })
		).rejects.toMatchObject({ status: 404 });
		expect(await call('unlink_expense_from_cost_item', { id, expenseId: first })).toMatchObject({
			paid: 15000,
			open: 45000,
			payments: [{ id: second }]
		});
		await expect(
			call('unlink_expense_from_cost_item', { id, expenseId: first })
		).rejects.toMatchObject({ status: 404 });
		expect(await call('get_cost_item_payments', { id, includeCandidates: true })).toMatchObject({
			candidates: [{ id: first, likely: true }]
		});
	});

	it('rejects heating edits that would silently discard CO₂ values or invalidate the allocation', async () => {
		await ensureDefaults(db, 'a');
		const category = (await listCategories(db, 'a')).find((c) => c.name === 'Heizung')!;
		const keys = await listKeys(db, 'a');
		const direct = keys.find((k) => k.kind === 'direct')!.id;
		const area = keys.find((k) => k.kind === 'area')!.id;
		const item = {
			propertyId,
			categoryId: category.id,
			periodStart: '2025-01-01',
			periodEnd: '2025-12-31',
			description: 'Heizung',
			amount: 380000
		};
		const co2 = { co2Cost: 28000, co2Kg: 4912.3, fuelKwh: 25000 };
		const { id } = await call('create_cost_item', {
			...item,
			allocationKeyId: direct,
			fuel: 'gas',
			...co2,
			co2AlreadyDeducted: true,
			unitAmounts: [{ unitId, amount: item.amount }]
		});
		await expect(call('update_cost_item', { id, allocationKeyId: area })).rejects.toMatchObject({
			status: 400
		});
		expect(await getCostItem(db, 'a', String(id))).toMatchObject({
			keyKind: 'direct',
			co2AlreadyDeducted: true
		});
		expect(
			await call('update_cost_item', { id, allocationKeyId: area, co2AlreadyDeducted: false })
		).toMatchObject({ ok: true });
		expect(await getCostItem(db, 'a', String(id))).toMatchObject({
			keyKind: 'area',
			co2AlreadyDeducted: false
		});
		const plain = await call('create_cost_item', { ...item, allocationKeyId: area });
		await expect(call('update_cost_item', { id: plain.id, ...co2 })).rejects.toMatchObject({
			status: 400
		});
		await call('update_cost_item', { id: plain.id, fuel: 'gas', ...co2 });
		expect(await getCostItem(db, 'a', String(plain.id))).toMatchObject(co2);
	});

	it('creates heating bills with a billing circle and applies shared CO₂ defaults and overrides', async () => {
		await ensureDefaults(db, 'a');
		const circle = await createCircle(db, contextA, propertyId, {
			name: 'Haus A',
			unitIds: [unitId]
		});
		if (!circle.ok) throw new Error('test setup');
		const category = (await listCategories(db, 'a')).find((c) => c.name === 'Heizung')!;
		const keys = await listKeys(db, 'a');
		const direct = keys.find((k) => k.kind === 'direct')!.id;
		const area = keys.find((k) => k.kind === 'area')!.id;
		const item = {
			propertyId,
			categoryId: category.id,
			allocationKeyId: area,
			billingCircleId: circle.id,
			description: 'Erdgas',
			amount: 380000,
			periodStart: '2025-01-01',
			periodEnd: '2025-12-31',
			fuel: 'gas',
			fuelKwh: 25000,
			co2Cost: 28000
		};
		const created = await call('create_cost_item', item);
		expect(created).toMatchObject({ ...item, co2Kg: 5025, co2AlreadyDeducted: false });
		const explicit = { ...item, co2Kg: 4912.3, co2AlreadyDeducted: true, allocationKeyId: direct };
		expect(await tool('create_cost_item', explicit)).toMatchObject({
			result: { structuredContent: explicit }
		});
		await call('update_cost_item', { id: created.id, description: 'Erdgas 2025' });
		expect(await getCostItem(db, 'a', String(created.id))).toMatchObject({
			fuelKwh: 25000,
			co2Kg: 5025,
			co2Cost: 28000,
			billingCircleId: circle.id
		});
		await expect(
			call('create_cost_item', { ...item, billingCircleId: 'other' })
		).rejects.toMatchObject({ status: 404 });
		for (const bad of [
			{ fuel: null },
			{ fuel: 'unknown' },
			{ fuelKwh: -1 },
			{ fuelKwh: 1_000_000_001 },
			{ co2Kg: -0.1 },
			{ co2Kg: 1_000_000_001 },
			{ co2Cost: 0.11 },
			{ co2AlreadyDeducted: true },
			{ co2AlreadyDeducted: true, co2Kg: 3000 }
		]) {
			await expect(call('create_cost_item', { ...item, ...bad })).rejects.toMatchObject({
				status: 400
			});
		}
	});

	it('uses ordinary document deletion for both inbox and linked files, preserving the expense and file retention', async () => {
		const storage = memoryStorage();
		const costItemId = await seedCostItem(db, 'a', propertyId);
		const { id: expenseId } = await call('create_expense', {
			propertyId,
			description: 'Dach',
			amount: 500,
			date: today(),
			category: 'maintenance'
		});
		const store = async (context: typeof contextA, attached = false) => {
			const created = await storeDocument(
				db,
				context,
				{
					name: 'Rechnung.pdf',
					mimeType: 'application/pdf',
					bytes: new Uint8Array([37, 80, 68, 70]),
					links: attached ? { propertyId, costItemId, expenseId: String(expenseId) } : {}
				},
				{ storage }
			);
			if (!created.ok) throw new Error(created.reason);
			return created.id;
		};
		const foreign = await store(contextB);
		await expect(call('delete_document', { id: foreign })).rejects.toMatchObject({ status: 404 });
		expect(await getDocument(db, 'b', foreign)).toBeDefined();
		const attached = await store(contextA, true);
		await expect(
			call('delete_document', { id: attached, onlyCostItemId: costItemId })
		).rejects.toMatchObject({ status: 409, code: 'document_shared' });
		expect(await db.select().from(discardedFiles)).toEqual([]);
		for (const id of [await store(contextA), attached]) {
			expect(await tool('delete_document', { id })).toMatchObject({
				result: { structuredContent: { ok: true, id } }
			});
			expect(await getDocument(db, 'a', id)).toBeUndefined();
			expect(storage.files.has(`a/${id}`)).toBe(true);
			await expect(call('delete_document', { id })).rejects.toMatchObject({ status: 404 });
		}
		expect(await db.select().from(discardedFiles)).toHaveLength(2);
		expect(await db.select().from(auditLog).where(eq(auditLog.action, 'delete'))).toHaveLength(2);
		expect(await db.select().from(expenses)).toMatchObject([{ id: expenseId }]);
		expect(await integrityProblems(db)).toEqual([]);
	});

	it('keeps maintenance contracts and visit proofs when deleting the cost item', async () => {
		const costItemId = await seedCostItem(db, 'a', propertyId);
		const owner = { accountId: 'a', propertyId };
		await db
			.insert(equipment)
			.values({ ...owner, id: 'device', kind: 'smoke_alarm', name: 'Melder' });
		await db
			.insert(tasks)
			.values({ ...owner, id: 'visit', equipmentId: 'device', title: 'Prüfung' });
		const file = {
			...owner,
			costItemId,
			name: 'Wartung.pdf',
			mimeType: 'application/pdf',
			size: 10
		};
		await db.insert(documents).values([
			{ ...file, equipmentId: 'device', storageKey: 'contract' },
			{ ...file, taskId: 'visit', storageKey: 'proof' }
		]);
		await call('delete_cost_item', { id: costItemId });
		expect(await getCostItem(db, 'a', costItemId)).toBeUndefined();
		expect(await db.select().from(documents)).toEqual(
			expect.arrayContaining([
				expect.objectContaining({ taskId: 'visit', costItemId: null }),
				expect.objectContaining({ equipmentId: 'device', costItemId: null })
			])
		);
		expect(await db.select().from(discardedFiles)).toEqual([]);
	});

	it('guards shared multi-item receipts with onlyCostItemId and avoids orphan audits on deleted tasks', async () => {
		const storage = memoryStorage();
		const firstItem = await seedCostItem(db, 'a', propertyId, { description: 'Heizung' });
		const secondItem = await seedCostItem(db, 'a', propertyId, { description: 'Warmwasser' });
		const shared = await storeDocument(
			db,
			contextA,
			{
				name: 'Sammelrechnung.pdf',
				mimeType: 'application/pdf',
				bytes: new Uint8Array([37, 80, 68, 70]),
				links: { costItemIds: [firstItem, secondItem] }
			},
			{ storage }
		);
		const solo = await storeDocument(
			db,
			contextA,
			{
				name: 'Einzelrechnung.pdf',
				mimeType: 'application/pdf',
				bytes: new Uint8Array([37, 80, 68, 70]),
				links: { costItemIds: [firstItem] }
			},
			{ storage }
		);
		if (!shared.ok || !solo.ok) throw new Error('document setup failed');

		await expect(
			call('delete_document', { id: shared.id, onlyCostItemId: firstItem })
		).rejects.toMatchObject({ status: 409, code: 'document_shared' });
		expect(await getDocument(db, 'a', shared.id)).toBeDefined();

		await expect(
			call('delete_document', { id: 'missing', onlyCostItemId: firstItem })
		).rejects.toMatchObject({ status: 404 });

		expect(await call('delete_document', { id: solo.id, onlyCostItemId: firstItem })).toEqual({
			ok: true,
			id: solo.id
		});
		expect(await getDocument(db, 'a', solo.id)).toBeUndefined();

		expect(await call('delete_document', { id: shared.id })).toEqual({ ok: true, id: shared.id });
		expect(await getDocument(db, 'a', shared.id)).toBeUndefined();

		// Clearing task expenses while the task is deleted concurrently returns 'missing' with no audit row.
		await db.insert(tasks).values({ id: 'race-task', accountId: 'a', title: 'Rinne' });
		const [outcome] = await Promise.all([
			setTaskExpenses(db, contextA, 'race-task', []),
			db.delete(tasks).where(eq(tasks.id, 'race-task'))
		]);
		expect(outcome).toBe('missing');
		expect(await db.select().from(auditLog).where(eq(auditLog.entityId, 'race-task'))).toEqual([]);
	});
});
