import { beforeEach, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import { today } from '../../dates';
import type { ApiCaller } from '../api-keys';
import { auditEntry, listAuditLog } from '../audit';
import type { Database } from '../db';
import { runBatch } from '../db/batch';
import { accounts, bankAccounts, bankTransactions, units } from '../db/schema';
import { createBankAccount } from '../bank/accounts';
import { assignRentAccount } from '../bank/rent-account';
import { createContraAccount } from '../bank/contra-accounts';
import { assignTransaction, matchHandEntry, undoAssignment } from '../bank/transactions';
import { createExpense } from '../expenses';
import { createPayment, listLedger } from '../ledger';
import { QUOTAS } from '../quotas';
import { createCategory, createCircle, createKey } from '../operating-costs';
import { replaceKeyShares } from '../operating-costs/keys';
import { createMeter, createReading } from '../operating-costs/meters';
import { createServiceProvider } from '../service-providers';
import { approveStatement } from '../statements';
import { createTask } from '../tasks';
import { saveSelfUse } from '../tax-allocation';
import {
	contextA,
	managerA,
	ownerA,
	seedCostItem,
	seedLease,
	seedTenant,
	seedUnit,
	testDatabase
} from '../testing';
import { ApiError, operationByName, operations, permits, toJson } from './operations';
import { runOperation } from './request';

const env = vi.hoisted(() => ({
	ACCOUNT_LIMITS: true,
	HOSTED: false,
	BILLING_REQUIRED: false,
	STRIPE_SECRET_KEY: '',
	STRIPE_PRICE_ID: '',
	STRIPE_YEARLY_PRICE_ID: '',
	FREE_ACCOUNT_EMAILS: '',
	GENESIS_API_TOKEN: ''
}));
vi.mock('$app/env/private', () => env);

let db: Database;
const reader: ApiCaller = { user: ownerA, scope: 'read', keyId: 'key-a' };
const writer: ApiCaller = { ...reader, scope: 'write' };
let ids: { propertyId: string; unitId: string; tenantId: string; leaseId: string };

beforeEach(async () => {
	Object.assign(env, { BILLING_REQUIRED: false, STRIPE_SECRET_KEY: '', STRIPE_PRICE_ID: '' });
	db = await testDatabase();
	const { propertyId, unitId } = await seedUnit(db, 'a');
	const tenantId = await seedTenant(db, 'a');
	const leaseId = await seedLease(db, 'a', unitId, { tenantIds: [tenantId] });
	ids = { propertyId, unitId, tenantId, leaseId };
	await seedCostItem(db, 'a', propertyId);
	await createTask(db, contextA, {
		title: 'Rauchmelder prüfen',
		category: 'other',
		dueDate: '2026-03-01',
		repeatMonths: null,
		propertyId,
		leaseId: null,
		note: null
	});
	// Account b has the same kinds of rows, none of which may show up for account a.
	const other = await seedUnit(db, 'b', { propertyName: 'Fremd' });
	await seedLease(db, 'b', other.unitId, { tenantIds: [await seedTenant(db, 'b')] });
});

const run = (name: string, input: Record<string, unknown> = {}) =>
	runOperation(db, reader, operationByName.get(name)!, input);

describe('operations', () => {
	it('have unique names and paths', () => {
		expect(new Set(operations.map((operation) => operation.name)).size).toBe(operations.length);
		const routes = operations.map((operation) => `${operation.method} ${operation.path}`);
		expect(new Set(routes).size).toBe(routes.length);
		for (const operation of operations) {
			expect(operation.name).toMatch(/^[a-z_]+$/);
			for (const [, name] of operation.path.matchAll(/\{(\w+)\}/g)) {
				expect(operation.input.required, operation.path).toContain(name);
			}
		}
	});

	it('list the account’s properties, tenants and leases', async () => {
		expect(await run('list_properties')).toMatchObject([{ id: ids.propertyId, unitCount: 1 }]);
		expect(await run('list_tenants')).toMatchObject([{ id: ids.tenantId, lastName: 'Mustermann' }]);
		const leases = (await run('list_leases')) as { id: string; tenants: unknown[] }[];
		expect(leases).toHaveLength(1);
		expect(leases[0]).toMatchObject({
			id: ids.leaseId,
			label: 'EG links · Haus',
			tenants: [{ id: ids.tenantId, name: 'Erika Mustermann' }],
			currentRent: { baseRent: 60000 }
		});
		expect(await run('list_leases', { status: 'upcoming' })).toEqual([]);
		expect(await run('list_leases', { status: 'active' })).toHaveLength(1);
		expect(await run('list_leases', { status: 'ended' })).toEqual([]);
		expect(await run('list_leases', { tenantId: ids.tenantId })).toHaveLength(1);
	});

	it('return one property, tenant and lease in detail', async () => {
		expect(await run('get_property', { id: ids.propertyId })).toMatchObject({
			units: [{ id: ids.unitId, occupancies: [{ leaseId: ids.leaseId }] }]
		});
		expect(await run('get_tenant', { id: ids.tenantId })).toMatchObject({
			leases: [{ id: ids.leaseId }]
		});
		expect(await run('get_lease', { id: ids.leaseId })).toMatchObject({
			id: ids.leaseId,
			rentChanges: [{ reason: 'initial', baseRent: 60000 }],
			deposit: { outstanding: 180000, movements: [] }
		});
	});

	it('gives a later lease priority over recorded self-use in both property reads', async () => {
		const { propertyId, unitId } = await seedUnit(db, 'a', { name: 'EG', propertyName: 'Villa' });
		const [parking] = await db
			.insert(units)
			.values({ accountId: 'a', propertyId, name: 'Stellplatz', kind: 'parking' })
			.returning();
		for (const id of [unitId, parking.id]) {
			expect(
				await saveSelfUse(db, contextA, propertyId, {
					id: null,
					unitId: id,
					startDate: today(),
					endDate: null
				})
			).toBe('saved');
		}
		const detail = () => run('get_property', { id: propertyId });
		expect(await detail()).toMatchObject({
			units: [
				{ id: unitId, selfUsed: true, occupancies: [] },
				{ id: parking.id, selfUsed: true, occupancies: [] }
			]
		});
		const leaseId = await seedLease(db, 'a', unitId, {
			startDate: today(),
			extraUnitIds: [parking.id]
		});
		expect(await run('list_properties')).toMatchObject([
			{ id: ids.propertyId },
			{ id: propertyId, activeLeases: 1, vacantUnits: 0, selfUsedUnits: 0 }
		]);
		expect(await detail()).toMatchObject({
			units: [
				{ id: unitId, selfUsed: false, occupancies: [{ leaseId, main: true }] },
				{ id: parking.id, selfUsed: false, occupancies: [{ leaseId, main: false }] }
			]
		});
		const tax = await run('get_tax_overview', {
			id: propertyId,
			year: Number(today().slice(0, 4))
		});
		expect(tax).toMatchObject({
			findings: expect.arrayContaining([
				expect.objectContaining({ code: 'self-use-overlap', blocking: true })
			])
		});
	});

	it('return the rent account and the balances', async () => {
		await createPayment(db, contextA, {
			leaseId: ids.leaseId,
			date: '2025-01-10',
			amount: 80000,
			source: 'manual'
		});
		const ledger = (await run('get_rent_ledger', { id: ids.leaseId, to: '2025-02-28' })) as {
			lines: { kind: string }[];
		};
		expect(ledger.lines).toMatchObject([
			{ kind: 'charge', chargeKind: 'rent', period: '2025-01', dueDate: '2025-01-06' },
			{ kind: 'payment', source: 'manual', bankTransactionId: null },
			{ kind: 'charge', chargeKind: 'rent', period: '2025-02' }
		]);
		const balances = (await run('list_balances')) as { leaseId: string; label: string }[];
		expect(balances).toHaveLength(1);
		expect(balances[0]).toMatchObject({ leaseId: ids.leaseId, label: 'EG links · Haus' });
	});

	it('list cost items, statements, deadlines and tasks', async () => {
		expect(await run('list_cost_items', { year: 2025 })).toMatchObject([
			{ description: 'Grundsteuer', amount: 60000 }
		]);
		expect(await run('list_cost_items', { year: 2024 })).toEqual([]);
		expect(await run('list_statements')).toEqual([]);
		const deadlines = (await run('list_deadlines')) as Record<string, unknown>[];
		for (const deadline of deadlines) {
			expect(deadline).not.toHaveProperty('href');
			expect(deadline).not.toHaveProperty('calendarHrefs');
			expect(deadline).not.toHaveProperty('statementPeriod');
			expect(deadline).toHaveProperty('legalBasis');
		}
		expect(await run('list_tasks')).toMatchObject([{ title: 'Rauchmelder prüfen' }]);
		expect(await run('list_tasks', { status: 'done' })).toEqual([]);
		expect(await run('list_tasks', { status: 'all' })).toHaveLength(1);
	});

	it('shows the checks of a full draft, including recurring expenses with no bill in its property and period', async () => {
		const { propertyId } = ids;
		const other = await seedUnit(db, 'a', { propertyName: 'Anderes Objekt' });
		for (const id of [propertyId, other.propertyId]) {
			for (const date of ['2025-03-01', '2025-04-01', '2026-03-01']) {
				await createExpense(db, contextA, {
					scope: { kind: 'property', id },
					date,
					amount: 8000,
					category: 'operating_costs',
					description: 'Abschlag Gas'
				});
			}
		}
		const { id } = (await write('create_statement', {
			propertyId,
			periodStart: '2025-01-01',
			periodEnd: '2025-12-31'
		})) as { id: string };
		expect(await run('list_statements', { propertyId: other.propertyId })).toEqual([]);
		expect(await run('list_statements', { propertyId })).toMatchObject([{ statements: [{ id }] }]);
		expect(await run('get_statement', { id })).toMatchObject({
			receipts: 0,
			checks: { unbilled: 1, missing: [expect.any(String)] },
			unbilledPayments: [{ propertyId, label: 'Abschlag Gas', count: 2, total: 16000 }],
			recipientVersion: expect.any(String)
		});
	});

	it('return the dunning state, the expenses and the analysis', async () => {
		const state = (await run('get_reminder_state', { id: ids.leaseId })) as {
			items: { open: number }[];
			overdue: number;
			reminders: unknown[];
			suggestedLevel: number;
		};
		expect(state.overdue).toBeGreaterThan(0);
		expect(state.overdue).toBe(state.items.reduce((sum, item) => sum + item.open, 0));
		expect(state).toMatchObject({ reminders: [], suggestedLevel: 1 });

		await createExpense(db, contextA, {
			date: '2025-03-05',
			amount: 125000,
			category: 'maintenance',
			scope: { kind: 'unit', id: ids.unitId },
			description: 'Bad'
		});
		expect(await run('list_expenses', { from: '2025-01-01' })).toMatchObject([
			{ description: 'Bad', amount: 125000, scopeLabel: 'EG links · Haus' }
		]);
		expect(await run('list_expenses', { to: '2024-12-31' })).toEqual([]);

		const year = (await run('get_analysis', { year: 2025 })) as {
			totals: { expenses: number; charged: number };
			series: unknown[];
		};
		expect(year.totals.expenses).toBe(125000);
		expect(year.totals.charged).toBeGreaterThan(0);
		expect(year.series).toHaveLength(12);
		const all = (await run('get_analysis', { allYears: true })) as { totals: { expenses: number } };
		expect(all.totals.expenses).toBe(125000);
		// Without a year, the current one; another property's figures stay out.
		const empty = await seedUnit(db, 'a', { propertyName: 'Leer' });
		const current = (await run('get_analysis', { propertyId: empty.propertyId })) as {
			totals: { expenses: number; charged: number };
		};
		expect(current.totals).toMatchObject({ expenses: 0, charged: 0 });
		await expect(run('get_analysis', { propertyId: 'other' })).rejects.toMatchObject({
			status: 404,
			code: 'not_found'
		});
	});

	it('return the evaluations of the Auswertung pages', async () => {
		const profitability = (await run('get_lease_profitability')) as {
			leases: { leaseId: string; tenants: string[]; charged: number; margin: number | null }[];
		};
		expect(profitability.leases).toHaveLength(1);
		expect(profitability.leases[0]).toMatchObject({ leaseId: ids.leaseId });
		expect(profitability.leases[0].tenants).toHaveLength(1);
		expect(await run('get_lease_profitability', { allYears: true })).toMatchObject({
			leases: [{ leaseId: ids.leaseId }]
		});
		expect(await run('get_returns', { propertyId: ids.propertyId })).toMatchObject({
			properties: [{ id: ids.propertyId }]
		});
		expect(await run('get_forecast')).toMatchObject({ months: expect.any(Array) });
		expect(await run('get_cost_benchmark', { year: 2025 })).toMatchObject({ year: 2025 });
		expect(await run('get_rent_increase_options', { id: ids.leaseId })).toMatchObject({
			leaseId: ids.leaseId,
			comparative: expect.any(Object)
		});
		// An Indexmiete gets its index situation, a Staffelmiete whether a next step may follow.
		const indexed = await seedLease(db, 'a', (await seedUnit(db, 'a')).unitId, {
			rentModel: 'indexed',
			indexBaseMonth: '2024-10',
			indexBaseValue: 1200
		});
		expect(await run('get_rent_increase_options', { id: indexed })).toMatchObject({
			rentModel: 'indexed',
			index: expect.any(Object)
		});
		const graduated = await seedLease(db, 'a', (await seedUnit(db, 'a')).unitId, {
			rentModel: 'graduated'
		});
		expect(await run('get_rent_increase_options', { id: graduated })).toMatchObject({
			rentModel: 'graduated',
			nextGraduatedStepAllowed: expect.anything()
		});
		await expect(run('get_returns', { year: 2999 })).rejects.toMatchObject({ status: 400 });
		await expect(run('get_forecast', { propertyId: 'other' })).rejects.toMatchObject({
			status: 404
		});
	});

	it('return the law the app applies', async () => {
		const laws = (await run('list_law_sections')) as { abbreviation: string }[];
		expect(laws.map((law) => law.abbreviation)).toContain('BGB');
		expect(await run('get_law_section', { id: '§ 556 Abs. 3 BGB' })).toMatchObject({
			id: 'bgb-556',
			law: 'BGB',
			url: 'https://www.gesetze-im-internet.de/bgb/__556.html'
		});
		await expect(run('get_law_section', { id: '§ 1 ZPO' })).rejects.toMatchObject({
			status: 404
		});
	});

	it('do not find rows of another account', async () => {
		const [otherLease] = (await runOperation(
			db,
			{ ...reader, user: { ...ownerA, id: 'user-b', accountId: 'b' } },
			operationByName.get('list_leases')!,
			{}
		)) as { id: string; propertyId: string; tenants: { id: string }[] }[];
		await expect(run('get_analysis', { propertyId: otherLease.propertyId })).rejects.toMatchObject({
			status: 404,
			code: 'not_found'
		});
		for (const [name, id] of [
			['get_property', otherLease.propertyId],
			['get_tenant', otherLease.tenants[0].id],
			['get_lease', otherLease.id],
			['get_rent_ledger', otherLease.id],
			['get_reminder_state', otherLease.id],
			['get_statement', otherLease.id],
			['get_tax_overview', otherLease.propertyId],
			['get_rent_increase_options', otherLease.id]
		]) {
			await expect(run(name, { id }), name).rejects.toMatchObject({ status: 404 });
		}
	});

	it('refuses invalid input', async () => {
		await expect(run('list_cost_items', { year: 'x' })).rejects.toMatchObject({
			status: 400,
			code: 'invalid_input'
		});
		await expect(run('get_lease')).rejects.toThrow(ApiError);
	});
});

const write = (name: string, input: Record<string, unknown> = {}) =>
	runOperation(db, writer, operationByName.get(name)!, input);

describe('write operations', () => {
	it('are refused to read keys', async () => {
		await expect(
			runOperation(db, reader, operationByName.get('create_task')!, { title: 'x' })
		).rejects.toMatchObject({ status: 403, code: 'forbidden' });
	});

	it('are refused while the account may only read', async () => {
		Object.assign(env, { BILLING_REQUIRED: true, STRIPE_SECRET_KEY: 'sk', STRIPE_PRICE_ID: 'p' });
		await db
			.update(accounts)
			.set({ createdAt: new Date('2020-01-01'), subscriptionStatus: 'none' });
		await expect(write('create_task', { title: 'x' })).rejects.toMatchObject({
			status: 403,
			code: 'read_only'
		});
		// Reading goes on.
		expect(await run('list_tasks')).toHaveLength(1);
	});

	it('answer a reached quota as a refusal', async () => {
		const max = QUOTAS.tasks.max;
		QUOTAS.tasks.max = 1;
		try {
			await expect(write('create_task', { title: 'Noch eine' })).rejects.toMatchObject({
				status: 409,
				code: 'refused'
			});
		} finally {
			QUOTAS.tasks.max = max;
		}
	});

	it('answer a write that lost a race against another user as a conflict', async () => {
		const create = operationByName.get('create_task')!;
		const racing = {
			...create,
			run: async () => {
				throw new Error('Failed query', { cause: new Error('UNIQUE constraint failed') });
			}
		};
		await expect(runOperation(db, writer, racing, { title: 'x' })).rejects.toMatchObject({
			status: 409,
			code: 'conflict'
		});
	});

	it('book a payment on the rent account, audited under the key’s user', async () => {
		const payment = (await write('record_payment', {
			id: ids.leaseId,
			date: '2025-01-05',
			amount: 80000,
			note: 'Miete Januar'
		})) as { id: string };
		const ledger = await listLedger(db, 'a', ids.leaseId, { to: '2025-01-31' });
		expect(ledger.lines).toContainEqual(
			expect.objectContaining({ kind: 'payment', id: payment.id, amount: 80000 })
		);
		const [entry] = await listAuditLog(db, 'a');
		expect(entry).toMatchObject({ entity: 'lease', userEmail: 'a@example.org' });
		await expect(
			write('record_payment', { id: ids.leaseId, date: '2025-01-05', amount: 0 })
		).rejects.toMatchObject({ status: 400 });
		await expect(
			write('record_payment', { id: 'other', date: '2025-01-05', amount: 100 })
		).rejects.toMatchObject({ status: 404 });
	});

	it('write a record once when a call is repeated with the same requestId', async () => {
		const categories = (await run('list_cost_categories')) as {
			id: string;
			allocationKeyId: string | null;
		}[];
		const calls: [string, Record<string, unknown>][] = [
			['record_payment', { id: ids.leaseId, date: '2025-01-05', amount: 80000 }],
			['create_task', { title: 'Heizung warten' }],
			[
				'create_cost_item',
				{
					propertyId: ids.propertyId,
					categoryId: categories.find((row) => row.allocationKeyId)!.id,
					description: 'Versicherung 2026',
					periodStart: '2026-01-01',
					periodEnd: '2026-12-31',
					amount: 45000
				}
			],
			[
				'create_expense',
				{ date: '2026-03-05', amount: 1200, category: 'management', description: 'Kontoführung' }
			]
		];
		for (const [name, input] of calls) {
			const requestId = crypto.randomUUID();
			const first = await write(name, { ...input, requestId });
			expect(first, name).toMatchObject({ id: requestId });
			const entries = (await listAuditLog(db, 'a')).length;
			// The reply was lost and the caller retries, here even with a value it changed.
			const changed = 'amount' in input ? { amount: 100 } : { title: 'Anders' };
			expect(await write(name, { ...input, ...changed, requestId }), name).toEqual(first);
			expect((await listAuditLog(db, 'a')).length, name).toBe(entries);
			// Without a requestId, or with a new one, the same input is a new record.
			expect(await write(name, input), name).not.toMatchObject({ id: requestId });
		}
		const ledger = await listLedger(db, 'a', ids.leaseId, { to: '2025-01-31' });
		expect(ledger.lines.filter((line) => line.kind === 'payment')).toHaveLength(2);
	});

	it('create a task and tick it off, a repeating one with its next copy', async () => {
		const task = (await write('create_task', {
			title: 'Heizung warten',
			category: 'maintenance',
			dueDate: '2026-11-01',
			repeatMonths: 12,
			propertyId: ids.propertyId
		})) as { id: string; property: { id: string } };
		expect(task).toMatchObject({ title: 'Heizung warten', property: { id: ids.propertyId } });
		expect(await write('complete_task', { id: task.id })).toMatchObject({ done: true });
		await expect(write('complete_task', { id: task.id })).rejects.toMatchObject({ status: 409 });
		const open = (await run('list_tasks')) as { title: string; dueDate: string }[];
		expect(open).toContainEqual(
			expect.objectContaining({ title: 'Heizung warten', dueDate: '2027-11-01' })
		);
	});

	it('refuse invalid tasks', async () => {
		for (const input of [
			{ title: '' },
			{ title: 'x', repeatMonths: 7, dueDate: '2026-01-01' },
			{ title: 'x', repeatMonths: 12 },
			{ title: 'x', propertyId: ids.propertyId, leaseId: ids.leaseId }
		]) {
			await expect(write('create_task', input), JSON.stringify(input)).rejects.toMatchObject({
				status: 400
			});
		}
		expect(await write('create_task', { title: 'x', propertyId: ' ', leaseId: '' })).toMatchObject({
			title: 'x',
			property: null,
			lease: null
		});
		await expect(write('create_task', { title: 'x', leaseId: 'other' })).rejects.toMatchObject({
			status: 404,
			message: expect.stringContaining('Lease')
		});
		await expect(write('create_task', { title: 'x', propertyId: 'other' })).rejects.toMatchObject({
			status: 404,
			message: expect.stringContaining('Property')
		});
		await expect(write('complete_task', { id: 'other' })).rejects.toMatchObject({ status: 404 });
	});

	it('record a cost item with the key of its category', async () => {
		const categories = (await run('list_cost_categories')) as {
			id: string;
			name: string;
			allocationKeyId: string | null;
			allocationKeyName: string | null;
		}[];
		const category = categories.find((row) => row.allocationKeyId)!;
		expect(category.allocationKeyName).toBeTruthy();
		const item = await write('create_cost_item', {
			propertyId: ids.propertyId,
			categoryId: category.id,
			description: 'Versicherung 2026',
			periodStart: '2026-01-01',
			periodEnd: '2026-12-31',
			amount: 45000
		});
		expect(item).toMatchObject({
			categoryId: category.id,
			allocationKeyId: category.allocationKeyId,
			amount: 45000,
			categoryName: category.name
		});
		expect(await run('list_allocation_keys')).not.toEqual([]);
	});

	it('create a cost item of a WEG with the figures of the Hausgeldabrechnung', async () => {
		const [category] = (await run('list_cost_categories')) as { id: string }[];
		const base = {
			propertyId: ids.propertyId,
			categoryId: category.id,
			description: 'Hauswart laut Hausgeldabrechnung',
			periodStart: '2026-01-01',
			periodEnd: '2026-12-31',
			amount: 35700
		};
		const item = await write('create_cost_item', {
			...base,
			associationTotal: 420000,
			associationKeyTotal: 1000,
			associationKeyShare: 85.5
		});
		expect(item).toMatchObject({
			associationTotal: 420000,
			associationKey: 'MEA',
			associationKeyTotal: 1000,
			associationKeyShare: 85.5
		});
		await expect(
			write('create_cost_item', { ...base, associationTotal: 420000 })
		).rejects.toMatchObject({ status: 400 });
		await expect(
			write('create_cost_item', {
				...base,
				associationTotal: 420000,
				associationKeyTotal: 1000,
				associationKeyShare: 1001
			})
		).rejects.toMatchObject({ status: 400 });
		const agreedInput = {
			...base,
			associationTotal: 420000,
			associationKeyTotal: 1000,
			associationKeyShare: 85,
			agreedKey: 'Wohnfläche',
			agreedKeyTotal: 900,
			agreedKeyShare: 72.3
		};
		for (const invalid of [{ agreedKeyTotal: 0 }, { agreedKeyShare: 901 }, { agreedKey: ' ' }]) {
			await expect(write('create_cost_item', { ...agreedInput, ...invalid })).rejects.toMatchObject(
				{ status: 400 }
			);
		}
		const withAgreed = await write('create_cost_item', agreedInput);
		expect(withAgreed).toMatchObject({
			associationTotal: 420000,
			associationKey: 'MEA',
			associationKeyTotal: 1000,
			associationKeyShare: 85,
			agreedKey: 'Wohnfläche',
			agreedKeyTotal: 900,
			agreedKeyShare: 72.3
		});
		await expect(
			write('create_cost_item', {
				...base,
				agreedKey: 'Wohnfläche',
				agreedKeyTotal: 900,
				agreedKeyShare: 72.3
			})
		).rejects.toMatchObject({ status: 400 });
		await expect(
			write('create_cost_item', {
				...base,
				associationTotal: 420000,
				associationKeyTotal: 1000,
				associationKeyShare: 85,
				agreedKey: 'Wohnfläche'
			})
		).rejects.toMatchObject({ status: 400 });
	});

	it('create a cost item with its § 35a labor cost', async () => {
		const [category] = (await run('list_cost_categories')) as { id: string }[];
		const base = {
			propertyId: ids.propertyId,
			categoryId: category.id,
			description: 'Gartenpflege 2026',
			periodStart: '2026-01-01',
			periodEnd: '2026-12-31',
			amount: 50000
		};
		expect(
			await write('create_cost_item', {
				...base,
				taxRelief: 'household_service',
				laborCost: 40000
			})
		).toMatchObject({ taxRelief: 'household_service', laborCost: 40000 });
		await expect(
			write('create_cost_item', { ...base, taxRelief: 'craftsman' })
		).rejects.toMatchObject({ status: 400 });
		await expect(
			write('create_cost_item', { ...base, taxRelief: 'craftsman', laborCost: 50001 })
		).rejects.toMatchObject({ status: 400 });
	});

	it('list the Hausgeldabrechnungen with their reconciliation', async () => {
		const fields = {
			periodStart: '2025-01-01',
			periodEnd: '2025-12-31',
			allocableCosts: 180000,
			nonAllocableCosts: 60000,
			associationIncome: 5050,
			reserveContribution: 40000,
			reserveWithdrawal: 0,
			feesDue: 300000
		};
		await write('create_association_statement', { id: ids.propertyId, ...fields });
		const list = () =>
			run('list_association_statements', { propertyId: ids.propertyId }) as Promise<
				{ id: string }[]
			>;
		const [row] = await list();
		expect(row).toMatchObject({
			costsTotal: 280000,
			associationIncome: 5050,
			netCosts: 274950,
			computedBalance: -25050,
			feesPaid: 0,
			feesOutstanding: 300000
		});
		await write('update_association_statement', {
			id: row.id,
			propertyId: ids.propertyId,
			...fields,
			associationIncome: 0
		});
		expect(await list()).toMatchObject([{ associationIncome: 0, computedBalance: -20000 }]);
		expect(await run('list_association_statements', { propertyId: 'other' })).toEqual([]);
	});

	it('return the tax overview of a property and year', async () => {
		expect(await run('get_tax_overview', { id: ids.propertyId, year: 2025 })).toMatchObject({
			year: 2025,
			findings: expect.arrayContaining([expect.objectContaining({ code: 'depreciation-missing' })])
		});
		expect(await run('get_tax_overview', { id: ids.propertyId })).toMatchObject({
			year: Number(today().slice(0, 4)) - 1
		});
		await expect(run('get_tax_overview', { id: 'other' })).rejects.toMatchObject({ status: 404 });
	});

	it('refuse cost items of unknown rows or with a wrong period', async () => {
		const [category] = (await run('list_cost_categories')) as { id: string }[];
		const base = {
			propertyId: ids.propertyId,
			categoryId: category.id,
			description: 'Beleg',
			periodStart: '2026-01-01',
			periodEnd: '2026-12-31',
			amount: 100
		};
		await expect(
			write('create_cost_item', { ...base, periodEnd: '2025-12-31' })
		).rejects.toMatchObject({ status: 400 });
		await expect(write('create_cost_item', { ...base, description: '' })).rejects.toMatchObject({
			status: 400
		});
		const categories = (await run('list_cost_categories')) as {
			id: string;
			allocationKeyId: string | null;
		}[];
		const withoutKey = categories.find((row) => !row.allocationKeyId)!;
		await expect(
			write('create_cost_item', { ...base, categoryId: withoutKey.id })
		).rejects.toMatchObject({ status: 400 });
		await expect(write('create_cost_item', { ...base, propertyId: 'other' })).rejects.toMatchObject(
			{ status: 404 }
		);
		await expect(write('create_cost_item', { ...base, categoryId: 'other' })).rejects.toMatchObject(
			{ status: 404 }
		);
		await expect(
			write('create_cost_item', { ...base, allocationKeyId: 'other' })
		).rejects.toMatchObject({ status: 404 });
	});

	it('applies a category’s property-bound circle and key only to that property', async () => {
		const second = await seedUnit(db, 'a', { propertyName: 'Zweites Haus' });
		const circle = await createCircle(db, contextA, ids.propertyId, {
			name: 'Stellplätze',
			unitIds: [ids.unitId]
		});
		const customKey = await createKey(db, contextA, {
			name: 'Eigene Anteile',
			kind: 'custom',
			propertyId: ids.propertyId,
			meterKind: null,
			consumptionPercent: null,
			heatedArea: false
		});
		if (!circle.ok || !customKey.ok) throw new Error('setup failed');
		const categories = (await run('list_cost_categories')) as {
			id: string;
			allocationKeyId: string | null;
		}[];
		const globalKeyId = categories.find((row) => row.allocationKeyId)!.allocationKeyId!;
		const withCircle = await createCategory(db, contextA, {
			name: 'Stellplätze: Tor',
			betrkvItem: 17,
			allocable: true,
			consumptionBased: false,
			allocationKeyId: globalKeyId,
			billingCircleId: circle.id,
			sortOrder: 20
		});
		const withCustomKey = await createCategory(db, contextA, {
			name: 'Mit eigenem Schlüssel',
			betrkvItem: null,
			allocable: true,
			consumptionBased: false,
			allocationKeyId: customKey.id,
			billingCircleId: null,
			sortOrder: 21
		});
		if (!withCircle.ok || !withCustomKey.ok) throw new Error('setup failed');

		const base = {
			description: 'Torwartung 2026',
			periodStart: '2026-01-01',
			periodEnd: '2026-12-31',
			amount: 16800
		};
		expect(
			await write('create_cost_item', {
				...base,
				propertyId: ids.propertyId,
				categoryId: withCircle.id
			})
		).toMatchObject({ billingCircleId: circle.id });
		expect(
			await write('create_cost_item', {
				...base,
				propertyId: second.propertyId,
				categoryId: withCircle.id
			})
		).toMatchObject({ billingCircleId: null });

		expect(
			await write('create_cost_item', {
				...base,
				propertyId: ids.propertyId,
				categoryId: withCustomKey.id
			})
		).toMatchObject({ allocationKeyId: customKey.id });
		await expect(
			write('create_cost_item', {
				...base,
				propertyId: second.propertyId,
				categoryId: withCustomKey.id
			})
		).rejects.toMatchObject({ status: 400 });
		await expect(
			write('create_cost_item', {
				...base,
				propertyId: 'other',
				categoryId: withCustomKey.id
			})
		).rejects.toMatchObject({ status: 404 });
	});

	it('record an expense for a unit, a property or the portfolio', async () => {
		const providerId = await createServiceProvider(db, contextA, {
			name: 'Klempner Kaya',
			service: 'Sanitär',
			phone: null,
			email: null,
			note: null
		});
		expect(await run('list_service_providers')).toMatchObject([
			{ id: providerId, name: 'Klempner Kaya' }
		]);
		expect(
			await write('create_expense', {
				date: '2026-03-04',
				amount: 48790,
				category: 'maintenance',
				unitId: ids.unitId,
				description: 'Rohrbruch Bad',
				serviceProviderId: providerId
			})
		).toMatchObject({
			amount: 48790,
			unitId: ids.unitId,
			propertyId: ids.propertyId,
			scopeLabel: 'EG links · Haus',
			serviceProviderName: 'Klempner Kaya'
		});
		expect(
			await write('create_expense', {
				date: '2026-03-05',
				amount: 1200,
				category: 'management',
				description: 'Kontoführung'
			})
		).toMatchObject({ propertyId: null, unitId: null, scopeLabel: 'Gesamter Bestand' });
		expect(
			await write('create_expense', {
				date: '2026-03-06',
				amount: -10000,
				category: 'operating_costs',
				propertyId: ids.propertyId,
				description: 'Guthaben Hausgeldabrechnung'
			})
		).toMatchObject({
			amount: -10000,
			propertyId: ids.propertyId,
			unitId: null
		});
		const [entry] = await listAuditLog(db, 'a');
		expect(entry).toMatchObject({ entity: 'expense', userEmail: 'a@example.org' });
		expect(entry.summary).toContain('Erstattung 100,00\u00a0€');

		const base = { date: '2026-03-04', amount: 100, category: 'other', description: 'x' };
		await expect(
			write('create_expense', { ...base, propertyId: ids.propertyId, unitId: ids.unitId })
		).rejects.toMatchObject({ status: 400 });
		await expect(write('create_expense', { ...base, amount: 0 })).rejects.toMatchObject({
			status: 400
		});
		await expect(write('create_expense', { ...base, category: 'party' })).rejects.toMatchObject({
			status: 400
		});
		await expect(write('create_expense', { ...base, unitId: 'other' })).rejects.toMatchObject({
			status: 404
		});
		await expect(
			write('create_expense', { ...base, serviceProviderId: 'other' })
		).rejects.toMatchObject({ status: 404 });
	});

	it('list the meters of a property and record a reading once a day', async () => {
		const meter = await createMeter(db, contextA, ids.propertyId, {
			unitId: ids.unitId,
			kind: 'cold_water',
			serialNumber: 'KW-1',
			unit: 'm³',
			location: 'Bad',
			installedAt: null
		});
		if (!meter.ok) throw new Error('setup failed');
		expect(
			await write('record_meter_reading', { id: meter.id, date: '2026-03-01', value: 123.456 })
		).toMatchObject({ meterId: meter.id, value: 123.456, estimated: false });
		expect(await run('list_meters', { id: ids.propertyId })).toMatchObject([
			{ id: meter.id, unitName: 'EG links', lastReading: { readAt: '2026-03-01', value: 123.456 } }
		]);
		await expect(
			write('record_meter_reading', { id: meter.id, date: '2026-03-01', value: 124 })
		).rejects.toMatchObject({ status: 409, code: 'duplicate_date' });
		await expect(
			write('record_meter_reading', { id: 'other', date: '2026-03-01', value: 1 })
		).rejects.toMatchObject({ status: 404 });
		await expect(run('list_meters', { id: 'other' })).rejects.toMatchObject({ status: 404 });
	});

	it('list open bank transactions with a suggestion and assign them', async () => {
		const bankAccountId = crypto.randomUUID();
		await db.insert(bankAccounts).values({
			id: bankAccountId,
			accountId: 'a',
			name: 'Mietkonto',
			iban: 'DE02120300000000202051',
			holder: 'Vermieter'
		});
		const transaction = (amount: number, counterpartName: string, purpose: string) => ({
			id: crypto.randomUUID(),
			accountId: 'a',
			bankAccountId,
			bookingDate: '2026-03-02',
			amount,
			counterpartName,
			purpose,
			fingerprint: crypto.randomUUID()
		});
		const rent = transaction(80000, 'Erika Mustermann', 'Miete März');
		const repair = transaction(-48790, 'Klempner Kaya', 'Rechnung 4711');
		const deposit = {
			...transaction(60000, 'Unbekannt', 'Kaution Rate 1'),
			bookingDate: '2026-02-27'
		};
		await db.insert(bankTransactions).values([rent, repair, deposit]);

		const idsOf = (page: unknown) =>
			(page as { transactions: { id: string }[] }).transactions.map((row) => row.id);
		const first = await run('list_bank_transactions', { limit: 2 });
		expect(first).toMatchObject({ more: true });
		const second = await run('list_bank_transactions', { limit: 2, offset: 2 });
		expect(second).toMatchObject({ more: false });
		expect(idsOf(second)).toEqual([deposit.id]);
		expect(new Set([...idsOf(first), ...idsOf(second)]).size).toBe(3);
		expect(idsOf(await run('list_bank_transactions', { to: '2026-02-28' }))).toEqual([deposit.id]);
		expect(idsOf(await run('list_bank_transactions', { from: '2026-03-01' })).sort()).toEqual(
			[rent.id, repair.id].sort()
		);

		const listed = (await run('list_bank_transactions')) as {
			transactions: { id: string; suggestedLeaseId: string | null }[];
		};
		expect(listed.transactions).toHaveLength(3);
		expect(listed.transactions.find((row) => row.id === rent.id)).toMatchObject({
			amount: 80000,
			counterpartName: 'Erika Mustermann',
			suggestedLeaseId: ids.leaseId,
			suggestedLeaseSource: 'name',
			assignments: []
		});
		expect(listed.transactions.find((row) => row.id === repair.id)?.suggestedLeaseId).toBeNull();

		expect(await write('assign_bank_transaction', { id: rent.id, leaseId: ids.leaseId })).toEqual({
			id: rent.id,
			status: 'matched'
		});
		const ledger = await listLedger(db, 'a', ids.leaseId, { to: '2026-03-31' });
		expect(ledger.lines).toContainEqual(
			expect.objectContaining({ kind: 'payment', amount: 80000, date: '2026-03-02' })
		);
		await expect(
			write('assign_bank_transaction', { id: rent.id, leaseId: ids.leaseId })
		).rejects.toMatchObject({ status: 409, code: 'not_open' });
		await expect(
			write('assign_bank_transaction', { id: deposit.id, leaseId: 'other' })
		).rejects.toMatchObject({ status: 404 });
		await expect(
			write('assign_bank_transaction', { id: 'other', leaseId: ids.leaseId })
		).rejects.toMatchObject({ status: 404 });
		const unassignable = {
			...transaction(80000, 'Erika Mustermann', 'Miete Januar 2020'),
			bookingDate: '2019-12-30'
		};
		await db.insert(bankTransactions).values(unassignable);
		await expect(
			write('assign_bank_transaction', { id: unassignable.id, leaseId: ids.leaseId })
		).rejects.toMatchObject({ status: 400 });
		await db.delete(bankTransactions).where(eq(bankTransactions.id, unassignable.id));
		const nothing = transaction(0, 'Bank', 'Abschluss');
		await db.insert(bankTransactions).values(nothing);
		await expect(
			write('assign_bank_transaction', { id: nothing.id, leaseId: ids.leaseId })
		).rejects.toMatchObject({ status: 400 });
		await db.delete(bankTransactions).where(eq(bankTransactions.id, nothing.id));
		expect(
			await write('assign_bank_transaction', {
				id: deposit.id,
				leaseId: ids.leaseId,
				target: 'deposit'
			})
		).toMatchObject({ status: 'matched' });

		const repairAs = (input: Record<string, unknown>) =>
			write('assign_bank_transaction_as_expense', {
				id: repair.id,
				category: 'maintenance',
				description: 'Rohrbruch Bad',
				...input
			});
		await expect(repairAs({ propertyId: 'other' })).rejects.toMatchObject({ status: 404 });
		await expect(repairAs({ serviceProviderId: 'other' })).rejects.toMatchObject({ status: 404 });
		expect(
			await write('assign_bank_transaction_as_expense', {
				id: repair.id,
				category: 'maintenance',
				propertyId: ids.propertyId,
				description: 'Rohrbruch Bad'
			})
		).toMatchObject({ status: 'matched' });
		expect(await run('list_expenses')).toMatchObject([
			{ amount: 48790, category: 'maintenance', bankTransactionId: repair.id }
		]);
		expect(await run('list_bank_transactions')).toEqual({ transactions: [], more: false });
		expect(await run('list_bank_transactions', { status: 'matched', bankAccountId })).toMatchObject(
			{
				transactions: expect.arrayContaining([
					expect.objectContaining({
						id: deposit.id,
						bankAccountId,
						assignments: [
							expect.objectContaining({
								kind: 'deposit',
								leaseId: ids.leaseId,
								amount: 60000,
								contraAccountId: null
							})
						]
					}),
					expect.objectContaining({
						id: rent.id,
						suggestedLeaseId: null,
						assignments: [
							expect.objectContaining({ kind: 'rent', leaseId: ids.leaseId, amount: 80000 })
						]
					})
				])
			}
		);
		const manager = (input: Record<string, unknown>) =>
			runOperation(
				db,
				{ ...reader, user: managerA },
				operationByName.get('list_bank_transactions')!,
				input
			);
		await expect(manager({ bankAccountId })).rejects.toMatchObject({ status: 403 });
		const managed = await manager({ transactionId: rent.id });
		expect(managed).toMatchObject({ transactions: [{ id: rent.id }] });
		expect(JSON.stringify(managed)).not.toContain(bankAccountId);
		await expect(
			write('assign_bank_transaction_as_expense', {
				id: 'other',
				category: 'other',
				description: 'x'
			})
		).rejects.toMatchObject({ status: 404 });
	});

	it('books bank transactions on Gegenkonten and as other bookings', async () => {
		const bankAccountId = crypto.randomUUID();
		await db.insert(bankAccounts).values({
			id: bankAccountId,
			accountId: 'a',
			name: 'Mietkonto',
			iban: 'DE02120300000000202051',
			holder: 'Vermieter'
		});
		const transaction = (amount: number, counterpartName: string, purpose: string) => ({
			id: crypto.randomUUID(),
			accountId: 'a',
			bankAccountId,
			bookingDate: '2026-03-02',
			amount,
			counterpartName,
			purpose,
			fingerprint: crypto.randomUUID()
		});
		const tax = transaction(-21000, 'Stadtkasse', 'Grundsteuer');
		const interest = transaction(312, 'Bank', 'Zinsen');
		const withdrawal = transaction(-50000, 'Vermieter', 'Umbuchung');
		await db.insert(bankTransactions).values([tax, interest, withdrawal]);
		const taxAccount = await createContraAccount(db, contextA, {
			number: '4401',
			name: 'Grundsteuer',
			kind: 'expense',
			expenseCategory: 'operating_costs',
			propertyId: ids.propertyId
		});
		const capital = await createContraAccount(db, contextA, {
			number: '1890',
			name: 'Kapitalerträge',
			kind: 'capital_income',
			expenseCategory: null,
			propertyId: null
		});
		if (!taxAccount.ok || !capital.ok) throw new Error('setup failed');
		expect(await run('list_contra_accounts')).toMatchObject([
			{ number: '1890', kind: 'capital_income' },
			{ number: '4401', kind: 'expense' }
		]);

		await expect(
			write('assign_bank_transaction_as_expense', { id: tax.id, description: 'Grundsteuer' })
		).rejects.toMatchObject({ status: 400 });
		await expect(
			write('assign_bank_transaction_as_expense', {
				id: tax.id,
				description: 'Grundsteuer',
				contraAccountId: 'other'
			})
		).rejects.toMatchObject({ status: 404 });
		expect(
			await write('assign_bank_transaction_as_expense', {
				id: tax.id,
				description: 'Grundsteuer',
				contraAccountId: taxAccount.id
			})
		).toMatchObject({ status: 'matched' });
		expect(await run('list_expenses')).toMatchObject([
			{
				amount: 21000,
				category: 'operating_costs',
				contraAccountId: taxAccount.id,
				propertyId: ids.propertyId
			}
		]);

		const other = (input: Record<string, unknown>) =>
			write('assign_bank_transaction_as_other', input);
		await expect(other({ id: interest.id })).rejects.toMatchObject({ status: 400 });
		await expect(other({ id: interest.id, contraAccountId: 'other' })).rejects.toMatchObject({
			status: 404
		});
		await expect(
			other({ id: interest.id, kind: 'private', propertyId: 'other' })
		).rejects.toMatchObject({ status: 404 });
		expect(
			await other({ id: interest.id, contraAccountId: capital.id, description: 'Zinsen' })
		).toMatchObject({ status: 'matched' });
		expect(await run('list_bank_transactions', { transactionId: interest.id })).toMatchObject({
			transactions: [
				{
					id: interest.id,
					assignments: [
						{
							kind: 'other',
							otherKind: 'capital_income',
							amount: 312,
							contraAccountId: capital.id,
							description: 'Zinsen'
						}
					]
				}
			]
		});
		expect(await other({ id: withdrawal.id, kind: 'private' })).toMatchObject({
			status: 'matched'
		});
		// The payee of the expense is remembered, so a new letter from the Stadtkasse is suggested.
		const next = transaction(-21000, 'Stadtkasse', 'Grundsteuer Q2');
		await db.insert(bankTransactions).values(next);
		const listed = (await run('list_bank_transactions')) as {
			transactions: { id: string; suggestedContraAccountId: string | null }[];
		};
		expect(listed.transactions).toEqual([
			expect.objectContaining({ id: next.id, suggestedContraAccountId: taxAccount.id })
		]);
	});

	async function expenseTransactions() {
		const bankAccountId = crypto.randomUUID();
		await db.insert(bankAccounts).values({
			id: bankAccountId,
			accountId: 'a',
			name: 'Mietkonto',
			iban: 'DE02120300000000202051',
			holder: 'Vermieter'
		});
		const tx = (amount: number, counterpartName: string, purpose: string) => ({
			id: crypto.randomUUID(),
			accountId: 'a',
			bankAccountId,
			bookingDate: '2026-11-01',
			amount,
			counterpartName,
			purpose,
			fingerprint: crypto.randomUUID()
		});
		const loan = tx(-60000, 'Sparkasse', 'Darlehen Zinsen 309,64 Tilgung 290,36');
		const fee = tx(-15000, 'WEG Verwaltung', 'Hausgeld');
		const refund = tx(15000, 'WEG Verwaltung', 'Hausgeld Erstattung');
		await db.insert(bankTransactions).values([loan, fee, refund]);
		return { loan, fee, refund };
	}

	it('links both rent payments of a split bank transaction to their respective ledgers', async () => {
		const { refund } = await expenseTransactions();
		const other = await seedLease(db, 'a', (await seedUnit(db, 'a')).unitId);
		const parts = [
			{ leaseId: ids.leaseId, amount: 9000 },
			{ leaseId: other, amount: 6000 }
		];
		expect(
			await assignTransaction(db, contextA, refund.id, {
				target: 'rent',
				parts,
				rentPeriod: '2025-03'
			})
		).toBe('assigned');
		const assignments = [];
		for (const { leaseId, amount } of parts) {
			const ledger = (await run('get_rent_ledger', {
				id: leaseId,
				from: refund.bookingDate,
				to: refund.bookingDate
			})) as {
				lines: { kind: string; id: string }[];
			};
			const payment = ledger.lines.find((line) => line.kind === 'payment')!;
			expect(payment).toMatchObject({
				source: 'bank',
				bankTransactionId: refund.id,
				amount,
				rentPeriod: '2025-03'
			});
			assignments.push({ kind: 'rent', id: payment.id, leaseId, amount, rentPeriod: '2025-03' });
		}
		expect(await run('list_bank_transactions', { transactionId: refund.id })).toMatchObject({
			transactions: [
				{
					id: refund.id,
					assignments,
					suggestedLeaseId: null,
					handEntries: [],
					costItemSuggestions: []
				}
			]
		});
		expect(
			await run('list_bank_transactions', { transactionId: refund.id, status: 'unmatched' })
		).toEqual({ transactions: [], more: false });
	});

	it('distinguishes candidate expenses and cost items from a confirmed hand entry, including undo', async () => {
		const { fee } = await expenseTransactions();
		const costItemId = await seedCostItem(db, 'a', ids.propertyId, {
			periodStart: '2026-01-01',
			periodEnd: '2026-12-31',
			amount: 15000
		});
		const entered = await createExpense(db, contextA, {
			amount: 15000,
			date: fee.bookingDate,
			category: 'operating_costs',
			description: 'Abschlag',
			scope: { kind: 'unit', id: ids.unitId }
		});
		if (!entered.ok) throw new Error(entered.reason);
		const transaction = () => run('list_bank_transactions', { transactionId: fee.id });
		const open = await transaction();
		expect(open).toMatchObject({
			transactions: [
				{
					assignments: [],
					handEntries: [{ id: entered.id }],
					costItemSuggestions: [{ id: costItemId, exact: true }]
				}
			]
		});
		expect(await matchHandEntry(db, contextA, fee.id, entered.id)).toBe('matched');
		expect(await transaction()).toMatchObject({
			transactions: [
				{
					handEntries: [],
					costItemSuggestions: [],
					assignments: [
						{
							kind: 'expense',
							id: entered.id,
							bankTransactionId: fee.id,
							unitId: ids.unitId,
							propertyId: ids.propertyId,
							amount: 15000,
							enteredByHand: true
						}
					]
				}
			]
		});
		expect(await undoAssignment(db, contextA, fee.id)).toBe('undone');
		expect(await transaction()).toEqual(open);
		await write('assign_bank_transaction_as_expense', {
			id: fee.id,
			costItemId,
			category: 'operating_costs',
			description: 'Abschlag'
		});
		expect(await transaction()).toMatchObject({
			transactions: [
				{
					assignments: [{ kind: 'expense', enteredByHand: false, costItemId }]
				}
			]
		});
		expect(await run('list_cost_items', { id: costItemId })).toMatchObject([
			{ paid: 15000, open: 0 }
		]);
		expect(
			await runOperation(
				db,
				{ ...reader, user: { ...ownerA, id: 'user-b', accountId: 'b' } },
				operationByName.get('list_bank_transactions')!,
				{ transactionId: fee.id }
			)
		).toEqual({ transactions: [], more: false });
	});

	it('splits a bank transaction across multiple contra accounts or categories', async () => {
		const { loan, refund } = await expenseTransactions();
		const interestAccount = await createContraAccount(db, contextA, {
			number: '212000',
			name: 'Darlehenszinsen',
			kind: 'expense',
			expenseCategory: 'loan_interest',
			propertyId: null
		});
		const repaymentAccount = await createContraAccount(db, contextA, {
			number: '170500',
			name: 'Tilgung',
			kind: 'expense',
			expenseCategory: 'loan_repayment',
			propertyId: null
		});
		const capitalAccount = await createContraAccount(db, contextA, {
			number: '1890',
			name: 'Kapitalerträge',
			kind: 'capital_income',
			expenseCategory: null,
			propertyId: null
		});
		if (!interestAccount.ok || !repaymentAccount.ok || !capitalAccount.ok) {
			throw new Error('contra account setup failed');
		}
		const bankProvider = await createServiceProvider(db, contextA, {
			name: 'Sparkasse',
			service: 'Bank',
			phone: null,
			email: null,
			note: null
		});

		// Validation failures before booking.
		const splitCall = (input: Record<string, unknown>) =>
			write('assign_bank_transaction_as_expense', {
				id: loan.id,
				description: 'Darlehensrate November 2026',
				propertyId: ids.propertyId,
				...input
			});
		await expect(
			splitCall({
				contraAccountId: interestAccount.id,
				splits: [
					{ contraAccountId: interestAccount.id, amount: 30964 },
					{ contraAccountId: repaymentAccount.id, amount: 29036 }
				]
			})
		).rejects.toMatchObject({ status: 400 });
		await expect(
			splitCall({
				costItemId: 'beleg-1',
				splits: [
					{ contraAccountId: interestAccount.id, amount: 30964 },
					{ contraAccountId: repaymentAccount.id, amount: 29036 }
				]
			})
		).rejects.toMatchObject({ status: 400 });
		await expect(
			splitCall({
				splits: [{ contraAccountId: interestAccount.id, amount: 60000 }]
			})
		).rejects.toMatchObject({ status: 400 });
		await expect(
			splitCall({
				splits: [{ amount: 30964 }, { contraAccountId: repaymentAccount.id, amount: 29036 }]
			})
		).rejects.toMatchObject({ status: 400 });
		await expect(
			splitCall({
				splits: [
					{ contraAccountId: interestAccount.id, category: 'loan_interest', amount: 30964 },
					{ contraAccountId: repaymentAccount.id, amount: 29036 }
				]
			})
		).rejects.toMatchObject({
			status: 400,
			message: '"splits[0]" must pass either "contraAccountId" or "category".'
		});
		await expect(
			splitCall({
				splits: [
					{ contraAccountId: interestAccount.id, amount: 30000 },
					{ contraAccountId: repaymentAccount.id, amount: 29036 }
				]
			})
		).rejects.toMatchObject({ status: 400 });
		await expect(
			splitCall({
				id: 'missing',
				splits: [
					{ contraAccountId: interestAccount.id, amount: 30964 },
					{ contraAccountId: repaymentAccount.id, amount: 29036 }
				]
			})
		).rejects.toMatchObject({ status: 404 });
		await expect(
			splitCall({
				splits: [
					{ contraAccountId: interestAccount.id, amount: 30964 },
					{ contraAccountId: capitalAccount.id, amount: 29036 }
				]
			})
		).rejects.toMatchObject({ status: 404 });

		// Valid split across two expense Gegenkonten.
		expect(
			await splitCall({
				serviceProviderId: bankProvider,
				splits: [
					{ contraAccountId: interestAccount.id, amount: 30964 },
					{ contraAccountId: repaymentAccount.id, amount: 29036 }
				]
			})
		).toEqual({ id: loan.id, status: 'matched' });
		expect(await run('list_bank_transactions', { transactionId: loan.id })).toMatchObject({
			transactions: [
				{
					id: loan.id,
					amount: -60000,
					suggestedContraAccountId: null,
					assignments: [
						{
							kind: 'expense',
							amount: 30964,
							contraAccountId: interestAccount.id,
							serviceProviderId: bankProvider
						},
						{
							kind: 'expense',
							amount: 29036,
							contraAccountId: repaymentAccount.id,
							serviceProviderId: bankProvider
						}
					]
				}
			]
		});

		// Re-assigning the already matched transaction returns 409.
		await expect(
			splitCall({
				splits: [
					{ contraAccountId: interestAccount.id, amount: 30964 },
					{ contraAccountId: repaymentAccount.id, amount: 29036 }
				]
			})
		).rejects.toMatchObject({ status: 409 });

		// Valid split of an incoming refund across categories (negative expense amounts).
		expect(
			await write('assign_bank_transaction_as_expense', {
				id: refund.id,
				description: 'Hausgeld Erstattung',
				propertyId: ids.propertyId,
				splits: [
					{ category: 'operating_costs', amount: 10000 },
					{ category: 'association_fee', amount: 5000 }
				]
			})
		).toEqual({ id: refund.id, status: 'matched' });

		const listed = (await run('list_expenses')) as {
			amount: number;
			category: string;
			contraAccountId: string | null;
			propertyId: string | null;
			serviceProviderId: string | null;
			bankTransactionId: string | null;
		}[];
		expect(listed.filter((row) => row.bankTransactionId === loan.id)).toEqual(
			expect.arrayContaining([
				expect.objectContaining({
					amount: 30964,
					category: 'loan_interest',
					contraAccountId: interestAccount.id,
					propertyId: ids.propertyId,
					serviceProviderId: bankProvider,
					bankTransactionId: loan.id
				}),
				expect.objectContaining({
					amount: 29036,
					category: 'loan_repayment',
					contraAccountId: repaymentAccount.id,
					propertyId: ids.propertyId,
					serviceProviderId: bankProvider,
					bankTransactionId: loan.id
				})
			])
		);
		expect(listed.filter((row) => row.bankTransactionId === refund.id)).toEqual(
			expect.arrayContaining([
				expect.objectContaining({
					amount: -10000,
					category: 'operating_costs',
					contraAccountId: null,
					bankTransactionId: refund.id
				}),
				expect.objectContaining({
					amount: -5000,
					category: 'association_fee',
					contraAccountId: null,
					bankTransactionId: refund.id
				})
			])
		);
	});

	async function expenseAccount(propertyId: string) {
		const account = await createContraAccount(db, contextA, {
			number: null,
			name: 'Hausgeld',
			kind: 'expense',
			expenseCategory: 'association_fee',
			propertyId
		});
		if (!account.ok) throw new Error(account.reason);
		return account.id;
	}

	it('accepts up to four parts and infers the same property in either order', async () => {
		const { fee, refund } = await expenseTransactions();
		const account = await expenseAccount(ids.propertyId);
		const parts = [
			{ category: 'maintenance', amount: 6000 },
			{ category: 'operating_costs', amount: 4000 },
			{ category: 'special_levy_reserve', amount: 3000 },
			{ contraAccountId: account, amount: 2000 }
		];
		const book = (id: string, splits: typeof parts) =>
			write('assign_bank_transaction_as_expense', { id, description: 'Hausgeld', splits });
		await expect(
			book(refund.id, [
				...parts.slice(0, 3),
				{ contraAccountId: account, amount: 1000 },
				{ category: 'other', amount: 1000 }
			])
		).rejects.toMatchObject({ status: 400, message: '"splits" may have at most 4 items.' });
		await book(refund.id, parts);
		await book(fee.id, parts.toReversed());
		const rows = (await run('list_expenses')) as { propertyId: string | null }[];
		expect(rows).toHaveLength(8);
		expect(rows.every((row) => row.propertyId === ids.propertyId)).toBe(true);
	});

	it('defaults to the portfolio when neither the caller nor the parts name a property', async () => {
		const { fee } = await expenseTransactions();
		await write('assign_bank_transaction_as_expense', {
			id: fee.id,
			description: 'Hausgeld',
			splits: [
				{ category: 'operating_costs', amount: 10000 },
				{ category: 'association_fee', amount: 5000 }
			]
		});
		const portfolio = { propertyId: null, unitId: null, bankTransactionId: fee.id };
		expect(await run('list_expenses')).toMatchObject([portfolio, portfolio]);
	});

	it('requires a property or unit when the split accounts name different properties', async () => {
		const { fee, refund } = await expenseTransactions();
		const second = await seedUnit(db, 'a', { propertyName: 'Hinterhaus' });
		const firstId = await expenseAccount(ids.propertyId);
		const secondId = await expenseAccount(second.propertyId);
		const splits = [
			{ contraAccountId: firstId, amount: 10000 },
			{ contraAccountId: secondId, amount: 5000 }
		];
		const book = (input: Record<string, unknown>) =>
			write('assign_bank_transaction_as_expense', {
				id: refund.id,
				description: 'Hausgeld',
				...input
			});
		for (const order of [splits, splits.toReversed()]) {
			await expect(book({ splits: order })).rejects.toMatchObject({
				status: 400,
				code: 'invalid_input',
				message: expect.stringContaining('"propertyId" or "unitId"')
			});
		}
		expect(await run('list_expenses')).toEqual([]);
		await book({ splits, propertyId: second.propertyId });
		await book({ id: fee.id, splits, unitId: ids.unitId });
		const rows = (await run('list_expenses')) as { bankTransactionId: string }[];
		const forTransaction = (id: string) => rows.filter((row) => row.bankTransactionId === id);
		const property = { propertyId: second.propertyId, unitId: null };
		const unit = { propertyId: ids.propertyId, unitId: ids.unitId };
		expect(forTransaction(refund.id)).toMatchObject([property, property]);
		expect(forTransaction(fee.id)).toMatchObject([unit, unit]);
	});

	it('keeps bank details out of non-owner audit pages, property and lease results', async () => {
		const bank = await createBankAccount(db, contextA, {
			name: 'Mietkonto',
			holder: 'Erika Vermieterin',
			iban: 'DE89370400440532013000',
			bic: null
		});
		if (!bank.ok) throw new Error('bank setup failed');
		await assignRentAccount(db, contextA, 'property', ids.propertyId, bank.id);
		await assignRentAccount(db, contextA, 'lease', ids.leaseId, bank.id);
		const managerRead = (name: string, input: Record<string, unknown> = {}) =>
			runOperation(db, { ...reader, user: managerA }, operationByName.get(name)!, input);
		const log = (await run('list_audit_log')) as { id: string; entity: string; summary: string }[];
		const entry = log.find((row) => row.entity === 'bankAccount')!;
		expect(entry.summary).toContain('DE89');
		expect(await managerRead('list_audit_log', { entityId: bank.id })).toEqual([]);
		expect(await managerRead('list_audit_log', { beforeId: entry.id })).toEqual([]);
		expect(await managerRead('list_audit_log', { beforeId: log[1].id, limit: 1 })).toEqual([
			log[3]
		]);
		expect(await run('get_property', { id: ids.propertyId })).toHaveProperty(
			'rentBankAccountId',
			bank.id
		);
		expect(await run('get_lease', { id: ids.leaseId })).toHaveProperty(
			'rentBankAccountId',
			bank.id
		);
		for (const result of [
			await managerRead('list_properties'),
			await managerRead('get_property', { id: ids.propertyId }),
			await managerRead('get_lease', { id: ids.leaseId })
		])
			expect(JSON.stringify(result)).not.toContain(bank.id);
	});

	it('hides owner-only audit entities and non-transfer statement IBANs from non-owners, and caps offset', async () => {
		const bank = await createBankAccount(db, contextA, {
			name: 'Mietkonto',
			holder: 'Erika Vermieterin',
			iban: 'DE89370400440532013000',
			bic: null
		});
		if (!bank.ok) throw new Error('bank setup failed');
		await runBatch(db, [
			auditEntry(db, contextA, 'api_key', 'k1', 'create', 'Schlüssel angelegt'),
			auditEntry(db, contextA, 'invitation', 'i1', 'create', 'Einladung gesendet'),
			auditEntry(db, contextA, 'co_owner', 'co1', 'update', 'Eigentümerprofil geändert')
		]);
		const managerRead = (name: string, input: Record<string, unknown> = {}) =>
			runOperation(db, { ...reader, user: managerA }, operationByName.get(name)!, input);
		const ownerAudit = (await run('list_audit_log')) as { entity: string }[];
		expect(ownerAudit.map((row) => row.entity)).toEqual(
			expect.arrayContaining(['bankAccount', 'api_key', 'invitation', 'co_owner'])
		);
		const managerAudit = (await managerRead('list_audit_log')) as { entity: string }[];
		for (const entity of ['bankAccount', 'bankImport', 'api_key', 'invitation', 'co_owner']) {
			expect(managerAudit.some((row) => row.entity === entity)).toBe(false);
			expect(await managerRead('list_audit_log', { entity })).toEqual([]);
		}

		// Two leases on one property: debtor owes Nachzahlung (> 0), creditor has Guthaben (< 0).
		const { propertyId, unitId: unit1 } = await seedUnit(db, 'a', { propertyName: 'IBAN-Test' });
		const [unit2] = await db
			.insert(units)
			.values({ accountId: 'a', propertyId, name: 'EG rechts', floorArea: 64, kind: 'apartment' })
			.returning({ id: units.id });
		await assignRentAccount(db, contextA, 'property', propertyId, bank.id);
		const debtor = await seedLease(db, 'a', unit1, {
			startDate: '2025-01-01',
			baseRent: 50000,
			operatingCostPrepayment: 10000,
			tenantIds: [await seedTenant(db, 'a', { lastName: 'Schuldner' })]
		});
		const creditor = await seedLease(db, 'a', unit2.id, {
			startDate: '2025-01-01',
			baseRent: 50000,
			operatingCostPrepayment: 10000,
			tenantIds: [await seedTenant(db, 'a', { lastName: 'Guthaben' })]
		});
		await createPayment(db, contextA, {
			leaseId: creditor,
			date: '2025-06-01',
			amount: 12 * 60000,
			source: 'manual',
			note: 'Jahreszahlung'
		});
		await seedCostItem(db, 'a', propertyId, {
			periodStart: '2025-01-01',
			periodEnd: '2025-12-31',
			amount: 60000
		});
		const { id: statementId } = (await write('create_statement', {
			propertyId,
			periodStart: '2025-01-01',
			periodEnd: '2025-12-31'
		})) as { id: string };

		type StatementLease = {
			leaseId: string;
			balance: number;
			landlord: { iban: string | null; paymentHolder?: string | null; bankName: string | null };
		};
		const leasesOf = (view: unknown) =>
			(view as { result: { leases: StatementLease[] } }).result.leases;

		// Draft: owner sees IBAN on both leases; manager sees IBAN only on Nachzahlung (debtor).
		const ownerDraft = leasesOf(await run('get_statement', { id: statementId }));
		expect(ownerDraft.find((l) => l.leaseId === creditor)?.landlord.iban).toBe(
			'DE89370400440532013000'
		);
		const managerDraft = leasesOf(await managerRead('get_statement', { id: statementId }));
		expect(managerDraft.find((l) => l.leaseId === debtor)?.balance).toBeGreaterThan(0);
		expect(managerDraft.find((l) => l.leaseId === debtor)?.landlord.iban).toBe(
			'DE89370400440532013000'
		);
		expect(managerDraft.find((l) => l.leaseId === creditor)?.balance).toBeLessThan(0);
		expect(managerDraft.find((l) => l.leaseId === creditor)?.landlord).toMatchObject({
			iban: null,
			paymentHolder: null,
			bankName: null
		});
		expect(
			leasesOf(await managerRead('get_statement', { id: statementId, leaseId: creditor }))[0]
				.landlord.iban
		).toBeNull();

		// Approved statement keeps the same non-owner boundary.
		expect(
			await approveStatement(
				db,
				contextA,
				statementId,
				{ lateApprovalJustified: false, note: null },
				{ today: '2026-03-01' }
			)
		).toMatchObject({ ok: true });
		const managerApproved = leasesOf(await managerRead('get_statement', { id: statementId }));
		expect(managerApproved.find((l) => l.leaseId === debtor)?.landlord.iban).toBe(
			'DE89370400440532013000'
		);
		expect(managerApproved.find((l) => l.leaseId === creditor)?.landlord.iban).toBeNull();
		expect(
			leasesOf(await run('get_statement', { id: statementId, leaseId: creditor }))[0].landlord.iban
		).toBe('DE89370400440532013000');

		// Offset cap prevents huge OFFSET scans; out-of-range expense pages short-circuit cleanly.
		for (const op of ['list_expenses', 'list_documents', 'list_bank_transactions']) {
			await expect(run(op, { offset: 100_001 })).rejects.toMatchObject({ status: 400 });
		}
		expect(await run('list_expenses', { offset: 500, limit: 10 })).toEqual([]);
	});

	it('reads bank accounts, meter reading history, audit log, custom key shares, and lease handovers', async () => {
		const [bank] = await db
			.insert(bankAccounts)
			.values({
				accountId: 'a',
				name: 'Mietkonto',
				holder: 'Erika Vermieterin',
				iban: 'DE89370400440532013000'
			})
			.returning();
		expect(await run('list_bank_accounts')).toMatchObject([
			{ id: bank.id, name: 'Mietkonto', iban: 'DE89370400440532013000' }
		]);
		// As on /bank/konten, a Mitverwalter does not see the owner's bank accounts.
		await expect(
			runOperation(
				db,
				{ ...reader, user: managerA },
				operationByName.get('list_bank_accounts')!,
				{}
			)
		).rejects.toMatchObject({ status: 403 });

		const meter = await createMeter(db, contextA, ids.propertyId, {
			unitId: ids.unitId,
			kind: 'cold_water',
			serialNumber: 'W-1',
			unit: 'm³',
			location: 'Bad',
			installedAt: null
		});
		if (!meter.ok) throw new Error('meter setup failed');
		await createReading(db, contextA, meter.id, {
			readAt: '2025-12-31',
			value: 123.5,
			estimated: false,
			note: 'Jahresende'
		});
		expect(await run('list_meter_readings', { id: meter.id })).toMatchObject({
			meter: { id: meter.id },
			readings: [{ readAt: '2025-12-31', value: 123.5, note: 'Jahresende' }]
		});
		await expect(run('list_meter_readings', { id: 'other' })).rejects.toMatchObject({
			status: 404
		});

		const log = (await run('list_audit_log', { limit: 5 })) as { entity: string }[];
		expect(log.length).toBeGreaterThan(0);
		expect(log.length).toBeLessThanOrEqual(5);

		const customKey = await createKey(db, contextA, {
			name: 'MEA',
			kind: 'custom',
			propertyId: ids.propertyId,
			meterKind: null,
			consumptionPercent: null,
			heatedArea: false
		});
		if (!customKey.ok) throw new Error('key setup failed');
		await replaceKeyShares(db, contextA, customKey.id, [{ unitId: ids.unitId, share: 85 }]);
		const keys = (await run('list_allocation_keys')) as {
			id: string;
			shares?: { unitId: string; share: number }[];
		}[];
		expect(keys.find((key) => key.id === customKey.id)?.shares).toEqual([
			{ unitId: ids.unitId, share: 85 }
		]);

		expect(await run('get_lease', { id: ids.leaseId })).toMatchObject({
			handovers: {},
			deposit: { settlement: null }
		});
	});

	it('validates mutually exclusive profitability windows and strips UI propertyOptions from analyses', async () => {
		await expect(
			run('get_lease_profitability', { year: 2025, allYears: true })
		).rejects.toMatchObject({ status: 400 });
		expect(await run('get_lease_profitability', { activeOnly: true, limit: 1 })).toMatchObject({
			totalLeases: expect.any(Number)
		});
		expect(await run('get_returns')).not.toHaveProperty('propertyOptions');
		expect(await run('get_forecast')).not.toHaveProperty('propertyOptions');
		expect(await run('get_cost_benchmark')).not.toHaveProperty('propertyOptions');
	});
});

describe('permits', () => {
	it('lets write keys do everything and read keys only read', () => {
		const write = { name: 'x', scope: 'write' } as never;
		const read = { name: 'x', scope: 'read' } as never;
		expect(permits(reader, read)).toBe(true);
		expect(permits(reader, write)).toBe(false);
		expect(permits({ ...reader, scope: 'write' }, write)).toBe(true);
	});
});

describe('toJson', () => {
	it('writes dates as ISO strings and drops the account id at every depth', () => {
		expect(
			toJson({ accountId: 'a', at: new Date(0), rows: [{ accountId: 'a', n: 1 }], none: null })
		).toEqual({ at: '1970-01-01T00:00:00.000Z', rows: [{ n: 1 }], none: null });
	});
});
