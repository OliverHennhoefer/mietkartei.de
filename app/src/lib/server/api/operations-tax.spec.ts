import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ApiCaller } from '../api-keys';
import { actionLabelFor, chatTools, searchTools } from '../assistant/tools';
import type { Database } from '../db';
import {
	associationStatements,
	auditLog,
	bankAccounts,
	bankTransactions,
	expenses,
	payments,
	taxSelfUse
} from '../db/schema';
import { getProperty } from '../properties';
import { managerA, ownerA, seedLease, seedMember, seedUnit, testDatabase } from '../testing';
import { handleMessage, listTools } from './mcp';
import { operationByName } from './operations';
import { taxOperations } from './operations-tax';
import { runOperation } from './request';

let db: Database;
let id: string;
let unitId: string;
const year = 2025;
const manager: ApiCaller = { scope: 'write', user: managerA, keyId: 'manager' };
const reader: ApiCaller = { ...manager, scope: 'read' };
const call = (name: string, input: Record<string, unknown>, caller = manager) =>
	runOperation(db, caller, operationByName.get(name)!, input);
const overview = (selected = year) => call('get_tax_overview', { id, year: selected }, reader);

beforeEach(async () => {
	vi.useFakeTimers({ toFake: ['Date'] });
	vi.setSystemTime(new Date('2026-03-16T12:00:00Z'));
	db = await testDatabase();
	await seedMember(db, { id: managerA.id, accountId: 'a', email: 'manager@example.org' });
	({ propertyId: id, unitId } = await seedUnit(db, 'a'));
});
afterEach(() => {
	vi.useRealTimers();
});

describe('tax actions', () => {
	it('limits all seven writes to write keys and offers the review in chat and MCP', async () => {
		const writes = taxOperations.filter((op) => !op.readOnly);
		expect(writes).toHaveLength(7);
		expect(chatTools('read', 'manager').map((tool) => tool.name)).toContain('list_january_rents');
		expect(searchTools(manager, 'Januarmiete')[0].name).toBe('set_january_rent_year');
		const tools = listTools(manager);
		for (const { name, pageAction } of writes) {
			expect(pageAction).toBeUndefined();
			expect(actionLabelFor(name)).not.toContain(name);
			expect(tools.find((tool) => tool.name === name)).toMatchObject({
				annotations: { readOnlyHint: false, destructiveHint: true }
			});
			for (const scope of ['read', 'finance', 'capture', 'manage', 'export'] as const) {
				await expect(call(name, { id }, { ...manager, scope, user: ownerA })).rejects.toMatchObject(
					{ status: 403 }
				);
			}
			await expect(
				call(name, { id }, { ...manager, user: { ...managerA, role: 'viewer' } })
			).rejects.toMatchObject({ status: 403 });
		}
	});

	it('preserves purchase data on AfA edits and requires explicit removal of each shared value', async () => {
		const save = (fields: Record<string, unknown>) => call('set_depreciation', { id, ...fields });
		const acquisition = { acquisitionDate: '2020-04-01', acquisitionCost: 300_001_23 };
		await expect(save({ buildingShare: 80 })).rejects.toMatchObject({ code: 'invalid_input' });
		expect(await save({ ...acquisition, buildingShare: 80, depreciationRate: 2 })).toEqual({
			ok: true,
			id
		});
		await save({ depreciationRate: 2.5 });
		await expect(save({ clearAcquisitionCost: true })).rejects.toMatchObject({ status: 400 });
		expect(await getProperty(db, 'a', id)).toMatchObject({
			...acquisition,
			buildingShare: 80,
			depreciationRate: 2.5
		});
		await save({ clearDepreciation: true });
		expect(await getProperty(db, 'a', id)).toMatchObject({
			...acquisition,
			buildingShare: null,
			depreciationRate: null
		});
		await save({ clearAcquisitionCost: true, clearAcquisitionDate: true });
		expect(await getProperty(db, 'a', id)).toMatchObject({
			acquisitionDate: null,
			acquisitionCost: null
		});
	});

	it('distinguishes zero from automatic allocation and never clears the other annual field', async () => {
		await call('set_loan_interest', { id, year, loanInterest: 123456 });
		await call('set_rental_share', { id, year, rentalShare: 52.25 });
		expect(await overview()).toMatchObject({ loanInterest: 123456, usage: { manualShare: 52.25 } });
		await expect(call('set_rental_share', { id, year, rentalShare: 1.123 })).rejects.toMatchObject({
			status: 400
		});
		await expect(
			call('set_rental_share', { id, year, rentalShare: 0, clearRentalShare: true })
		).rejects.toMatchObject({ status: 400 });
		await expect(call('set_loan_interest', { id, year })).rejects.toMatchObject({ status: 400 });
		await call('set_rental_share', { id, year, rentalShare: 0 });
		await call('set_loan_interest', { id, year, loanInterest: 0 });
		expect(await overview()).toMatchObject({ loanInterest: 0, usage: { manualShare: 0 } });
		await call('set_rental_share', { id, year, clearRentalShare: true });
		expect(await overview()).toMatchObject({ loanInterest: 0, usage: { manualShare: null } });
		await call('set_loan_interest', { id, year, clearLoanInterest: true });
		expect(await overview()).toMatchObject({ loanInterest: null });
		expect(await db.select().from(auditLog)).toContainEqual(
			expect.objectContaining({ userId: managerA.id, entity: 'tax_year' })
		);
	});

	it('creates, patches and deletes private use while protecting dates, units and existing leases', async () => {
		const startDate = '2025-02-01',
			endDate = '2025-03-01';
		const save = (fields: Record<string, unknown>) =>
			call('save_self_use', { id, unitId, ...fields });
		const { periodId } = (await save({ startDate, endDate })) as { periodId: string };
		await expect(save({ startDate: endDate })).rejects.toMatchObject({ code: 'refused' });
		await expect(save({ periodId, endDate: '2024-01-01' })).rejects.toMatchObject({ status: 400 });
		const other = await seedUnit(db, 'a');
		await expect(save({ periodId, unitId: other.unitId })).rejects.toMatchObject({ status: 404 });
		await expect(call('delete_self_use', { id: other.propertyId, periodId })).rejects.toMatchObject(
			{ status: 404 }
		);
		await save({ periodId, startDate: '2025-01-01' });
		expect(await overview()).toMatchObject({
			selfUse: [{ id: periodId, unitId, startDate: '2025-01-01', endDate }]
		});
		await save({ periodId, clearEndDate: true });
		expect(await overview()).toMatchObject({ selfUse: [{ id: periodId, endDate: null }] });
		await call('delete_self_use', { id, periodId });
		await seedLease(db, 'a', unitId);
		await expect(save({ startDate })).rejects.toMatchObject({
			code: 'refused',
			message: expect.stringContaining('Mietvertrag')
		});
		expect(await db.select().from(taxSelfUse)).toEqual([]);
	});

	it('edits a unit expense in its payment year without losing instalments or the early deduction', async () => {
		const [repair, fee] = await db
			.insert(expenses)
			.values([
				{
					accountId: 'a',
					unitId,
					date: '2025-02-01',
					category: 'maintenance',
					description: 'Dach',
					amount: 100_00
				},
				{
					accountId: 'a',
					propertyId: id,
					date: '2025-03-01',
					category: 'management',
					description: 'Post',
					amount: 1200
				}
			])
			.returning();
		const set = (fields: Record<string, unknown>) =>
			call('set_tax_treatment', { id, year, kind: 'expense', sourceId: repair.id, ...fields });
		await expect(set({ year: 2024, maintenanceYears: 3 })).rejects.toMatchObject({ status: 404 });
		await expect(set({ sourceId: fee.id, maintenanceYears: 3 })).rejects.toMatchObject({
			code: 'refused'
		});
		await expect(set({ maintenanceYears: 3, maintenanceEndYear: 2027 })).rejects.toMatchObject({
			status: 400
		});
		await set({ maintenanceYears: 3, maintenanceEndYear: 2026 });
		await set({ rentalShare: 75 });
		expect(await overview(2026)).toMatchObject({
			maintenancePlans: [{ id: repair.id, current: 5000, years: 3, remaining: 0 }]
		});
		await expect(set({ rentalShare: 0 })).rejects.toMatchObject({ status: 400 });
		await set({ clearMaintenanceEndYear: true });
		expect(await overview(2026)).toMatchObject({
			maintenancePlans: [{ current: 2500, remaining: 2500 }]
		});
		await set({ clearRentalShare: true, clearMaintenanceYears: true });
		expect(await overview(2026)).toMatchObject({ maintenancePlans: [] });
		expect(await db.select().from(expenses).where(eq(expenses.id, repair.id))).toMatchObject([
			{ taxRentalShare: null, maintenanceYears: null, maintenanceEndYear: null }
		]);
	});

	it('treats a WEG withdrawal as a distinct source and checks its property and amount', async () => {
		const [row, empty] = await db
			.insert(associationStatements)
			.values(
				[10000, 0].map((reserveWithdrawal, index) => ({
					accountId: 'a',
					propertyId: id,
					periodStart: `2025-0${index + 1}-01`,
					periodEnd: `2025-0${index + 1}-28`,
					allocableCosts: 0,
					nonAllocableCosts: 0,
					reserveContribution: 0,
					feesDue: 0,
					reserveWithdrawal
				}))
			)
			.returning();
		const data = { id, year, sourceId: row.id, kind: 'withdrawal', maintenanceYears: 2 };
		await expect(call('set_tax_treatment', { ...data, sourceId: empty.id })).rejects.toMatchObject({
			status: 400
		});
		await expect(
			call('set_tax_treatment', {
				id,
				year,
				sourceId: empty.id,
				kind: 'withdrawal',
				rentalShare: 75
			})
		).rejects.toMatchObject({ message: expect.stringContaining('Vermietungsanteil') });
		await expect(
			call('set_tax_treatment', { ...data, id: (await seedUnit(db, 'a')).propertyId })
		).rejects.toMatchObject({ status: 404 });
		await call('set_tax_treatment', data);
		expect(await overview(2026)).toMatchObject({
			maintenancePlans: [{ id: row.id, category: 'withdrawal', current: 5000 }]
		});
	});

	it('reviews one split bank transfer without bank details and confirms or undoes it for the whole lease', async () => {
		const leaseId = await seedLease(db, 'a', unitId);
		const date = '2025-12-30';
		await db
			.insert(bankAccounts)
			.values({ id: 'bank', accountId: 'a', name: 'Mieten', iban: 'DE001', holder: 'Erika' });
		await db.insert(bankTransactions).values({
			id: 'private-bank-id',
			bankAccountId: 'bank',
			accountId: 'a',
			bookingDate: date,
			amount: 80000,
			purpose: 'privat',
			fingerprint: 'incoming'
		});
		await db.insert(payments).values(
			[60000, 20000].map((amount, index) => ({
				id: 'p' + index,
				accountId: 'a',
				leaseId,
				date,
				amount,
				bankTransactionId: 'private-bank-id',
				source: 'bank' as const
			}))
		);
		const rows = await call('list_january_rents', { id }, reader);
		expect(rows).toMatchObject([
			{ id: 'p0', amount: 80000, january: 2026, bankTransfer: true, confirmed: false }
		]);
		expect(JSON.stringify(rows)).not.toMatch(/private-bank-id|bankId|privat|DE001/);
		const data = { id, paymentId: 'p0', january: 2026, mode: 'confirm' };
		for (const january of [2025, 2028]) {
			await expect(call('set_january_rent_year', { ...data, january })).rejects.toMatchObject({
				code: 'refused'
			});
		}
		const reply = await handleMessage(db, manager, {
			jsonrpc: '2.0',
			id: 1,
			method: 'tools/call',
			params: { name: 'set_january_rent_year', arguments: data }
		});
		expect(reply).toMatchObject({ result: { structuredContent: { ok: true, taxYear: 2026 } } });
		await expect(call('set_january_rent_year', data)).rejects.toMatchObject({ code: 'refused' });
		expect(await call('list_january_rents', { id, year: 2026 })).toMatchObject([
			{ confirmed: true }
		]);
		expect(await overview(2026)).toMatchObject({ incomeTotal: 80000 });
		expect(await db.select().from(payments)).toMatchObject([
			{ date, amount: 60000, taxRentYear: 2026 },
			{ date, amount: 20000, taxRentYear: 2026 }
		]);
		expect(await call('set_january_rent_year', { ...data, mode: 'undo' })).toEqual({
			ok: true,
			taxYear: 2025
		});
		expect(await overview()).toMatchObject({ incomeTotal: 80000 });
	});

	it('rejects foreign property, unit and tax references', async () => {
		const foreign = await seedUnit(db, 'b');
		const target = { id: foreign.propertyId };
		for (const [name, args] of Object.entries({
			list_january_rents: {},
			set_depreciation: { acquisitionCost: 10000 },
			set_loan_interest: { year, loanInterest: 500 },
			set_rental_share: { year, rentalShare: 50 },
			save_self_use: { unitId: foreign.unitId, startDate: '2025-01-01' },
			delete_self_use: { periodId: 'unknown' },
			set_tax_treatment: { kind: 'expense', year, sourceId: 'unknown', rentalShare: 50 }
		})) {
			await expect(call(name, { ...target, ...args })).rejects.toMatchObject({ status: 404 });
		}
		await expect(
			call('set_january_rent_year', {
				...target,
				paymentId: 'unknown',
				january: 2026,
				mode: 'confirm'
			})
		).rejects.toMatchObject({ status: 400 });
	});
});
