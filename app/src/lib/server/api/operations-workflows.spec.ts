import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { addDays, today } from '../../dates';
import type { ApiCaller } from '../api-keys';
import type { Database } from '../db';
import {
	bankAccounts,
	bankTransactions,
	leases,
	loans,
	rentChanges,
	tenants,
	units
} from '../db/schema';
import { listAuditLog } from '../audit';
import { storeDocument } from '../documents';
import { listExpenses } from '../expenses';
import { getLease } from '../leases';
import { listRentChanges } from '../rents';
import { getApplicant } from '../lettings';
import { listServiceProviders } from '../service-providers';
import { getProperty } from '../properties';
import { getTask } from '../tasks';
import { getCategory, getCostItem, getKey, listKeys } from '../operating-costs';
import { listKeyShares } from '../operating-costs/keys';
import { listContraAccounts } from '../bank/contra-accounts';
import { listRules } from '../bank/rules';
import {
	contextA,
	memoryStorage,
	ownerA,
	seedCostItem,
	seedLease,
	seedTenant,
	seedUnit,
	testDatabase
} from '../testing';
import { bookViewing, createBookingLink, listViewingSlots } from '../viewings';
import { handleMessage, listTools } from './mcp';
import { operationByName, operations } from './operations';
import { hasPageAction } from './page-actions';
import { readMultipartBody, runOperation } from './request';

vi.mock(import('$app/env/private'), async (importOriginal) => ({
	...(await importOriginal()),
	GEOCODER_URL: 'off'
}));

let db: Database;
const writer: ApiCaller = { user: ownerA, scope: 'write', keyId: 'key-a' };
let ids: { propertyId: string; unitId: string; tenantId: string; leaseId: string };

const call = (name: string, input: Record<string, unknown> = {}) =>
	runOperation(db, writer, operationByName.get(name)!, input) as Promise<Record<string, unknown>>;

beforeEach(async () => {
	db = await testDatabase();
	const { propertyId, unitId } = await seedUnit(db, 'a');
	const tenantId = await seedTenant(db, 'a');
	const leaseId = await seedLease(db, 'a', unitId, { tenantIds: [tenantId] });
	ids = { propertyId, unitId, tenantId, leaseId };
});

describe('page operations', () => {
	it('name an action every page offers', async () => {
		const missing = [];
		for (const operation of operations) {
			if (!operation.pageAction) continue;
			const { route, action } = operation.pageAction;
			if (!(await hasPageAction(route, action)))
				missing.push(`${operation.name}: ${route} ${action}`);
		}
		expect(missing).toEqual([]);
	});
});

describe('workflow tools', () => {
	it('creates links for open-ended leases and refuses expired portals through REST and MCP', async () => {
		const name = 'create_tenant_portal_link';
		expect(await call(name, { id: ids.leaseId })).toEqual({
			ok: true,
			linkUrl: expect.any(String)
		});
		const { unitId } = await seedUnit(db, 'a');
		const id = await seedLease(db, 'a', unitId, { startDate: '2020-01-01', endDate: '2021-07-15' });
		await expect(
			runOperation(db, { ...writer, scope: 'read' }, operationByName.get(name)!, { id })
		).rejects.toMatchObject({ status: 403, code: 'forbidden' });
		const message = expect.stringContaining('15.07.2022');
		await expect(call(name, { id })).rejects.toMatchObject({
			status: 400,
			code: 'refused',
			message
		});
		expect(
			await handleMessage(db, writer, {
				jsonrpc: '2.0',
				id: 1,
				method: 'tools/call',
				params: { name, arguments: { id } }
			})
		).toMatchObject({ result: { isError: true, content: [{ type: 'text', text: message }] } });
	});

	it('refuses a reminder without including the bank details in the API error', async () => {
		await db.insert(bankAccounts).values({
			id: 'rent',
			accountId: 'a',
			name: 'Rent account',
			iban: 'DE001',
			holder: 'Erika'
		});
		await db.insert(bankTransactions).values({
			accountId: 'a',
			bankAccountId: 'rent',
			bookingDate: today(),
			amount: 80000,
			purpose: 'Private bank details',
			fingerprint: 'incoming'
		});
		const state = (await call('get_reminder_state', { id: ids.leaseId })) as {
			pendingPayments: {
				transactionId: string;
				bookingDate: string;
				amount: number;
				source: string;
			}[];
		};
		expect(state.pendingPayments).toMatchObject([
			{ bookingDate: today(), amount: 80000, source: 'amount' }
		]);
		expect(JSON.stringify(state.pendingPayments)).not.toContain('Private bank details');
		expect(JSON.stringify(state.pendingPayments)).not.toContain('DE001');
		await expect(
			call('create_reminder', {
				id: ids.leaseId,
				level: '2',
				date: today(),
				paymentDeadline: addDays(today(), 14)
			})
		).rejects.toMatchObject({
			status: 400,
			message:
				'Bitte prüfe die offenen Posten und die möglichen Zahlungseingänge im Mietkonto erneut.'
		});
	});

	it('change the rent and book a correction on the Mietkonto', async () => {
		const from = '2026-01-01';
		await call('record_rent_change', {
			id: ids.leaseId,
			validFrom: from,
			baseRent: 70000,
			operatingCostPrepayment: 16000,
			reason: 'manual'
		});
		expect((await call('get_lease', { id: ids.leaseId })).rentChanges).toEqual(
			expect.arrayContaining([expect.objectContaining({ validFrom: from, baseRent: 70000 })])
		);
		await call('record_ledger_adjustment', {
			id: ids.leaseId,
			date: '2026-01-15',
			side: 'claim',
			amount: 12000,
			note: 'Schlüssel nachgemacht'
		});
		const ledger = (await call('get_rent_ledger', { id: ids.leaseId })) as unknown as {
			lines?: { note?: string }[];
		};
		expect(JSON.stringify(ledger)).toContain('Schlüssel nachgemacht');
	});

	it('keeps the approved rent components at the change date, including an explicit zero', async () => {
		const id = ids.leaseId;
		const change = (validFrom: string, amounts: Record<string, unknown>) =>
			call('record_rent_change', { id, validFrom, reason: 'manual', ...amounts });
		const first = {
			baseRent: 65000,
			parkingRent: 4000,
			operatingCostPrepayment: 17000,
			heatingCostPrepayment: 6000
		};
		await change('2025-03-01', { ...first, note: 'Einmalige Begründung' });
		await change('2025-07-01', {
			baseRent: 68000,
			parkingRent: 5500,
			operatingCostPrepayment: 18000,
			heatingCostPrepayment: 8000
		});
		await db.insert(rentChanges).values({
			accountId: 'a',
			leaseId: id,
			validFrom: '2025-04-01',
			status: 'proposed',
			reason: 'comparative',
			baseRent: 90000,
			parkingRent: 7000
		});
		await change('2025-05-01', {
			baseRent: first.baseRent,
			reason: 'statement',
			heatingCostPrepayment: 6500
		});
		await change('2025-06-01', { baseRent: 66000 });
		const cleared = { parkingRent: 0, operatingCostPrepayment: 0, heatingCostPrepayment: 0 };
		await change('2025-09-01', { baseRent: 68000, ...cleared });
		expect(await listRentChanges(db, 'a', id)).toMatchObject([
			{ reason: 'initial' },
			{ baseRent: 69000 },
			{ status: 'proposed', baseRent: 90000 },
			{ ...first, baseRent: 69000, heatingCostPrepayment: 6500, note: null },
			{ ...first, baseRent: 70000, heatingCostPrepayment: 6500, note: null },
			{
				baseRent: 73500,
				parkingRent: 5500,
				operatingCostPrepayment: 18000,
				heatingCostPrepayment: 8000
			},
			{ baseRent: 68000, ...cleared }
		]);
		expect(await call('get_rent_increase_options', { id })).toMatchObject({
			comparative: {
				pending: {
					baseRent: 90000,
					parkingRent: 7000,
					baseRentIncludingParking: 90000,
					baseRentExcludingParking: 83000
				}
			}
		});
		await expect(change('2024-12-01', { baseRent: 50000 })).rejects.toMatchObject({ status: 400 });
		await expect(change('2025-06-01', { baseRent: 50000 })).rejects.toMatchObject({ status: 400 });
	});

	it('protects the exact cost item and its receipts once included in an approved statement', async () => {
		const { propertyId } = ids;
		const otherProperty = await seedUnit(db, 'a', { propertyName: 'Zweites Haus' });
		const id = await seedCostItem(db, 'a', propertyId);
		const sibling = await seedCostItem(db, 'a', propertyId);
		const storage = memoryStorage();
		const receipt = await storeDocument(
			db,
			contextA,
			{
				name: 'Bescheid.pdf',
				mimeType: 'application/pdf',
				bytes: new TextEncoder().encode('%PDF-1.4'),
				links: { costItemIds: [id, sibling], propertyId }
			},
			{ storage }
		);
		if (!receipt.ok) throw new Error(receipt.reason);
		const draftOnly = await seedCostItem(db, 'a', propertyId);
		const statement = await call('create_statement', {
			propertyId,
			periodStart: '2025-01-01',
			periodEnd: '2025-12-31'
		});
		expect(await call('delete_cost_item', { id: draftOnly })).toEqual({ ok: true });
		expect(await getCostItem(db, 'a', draftOnly)).toBeUndefined();
		await call('approve_statement', { id: statement.id });
		const before = await listAuditLog(db, 'a');
		await expect(call('delete_cost_item', { id })).rejects.toMatchObject({
			status: 400,
			code: 'refused',
			message: expect.stringContaining('freigegeben')
		});
		await expect(
			call('update_cost_item', { id, propertyId: otherProperty.propertyId, amount: 99999 })
		).rejects.toMatchObject({
			status: 409,
			code: 'refused',
			message: expect.stringContaining('freigegeben')
		});
		expect(await getCostItem(db, 'a', id)).toMatchObject({
			propertyId,
			receipts: [{ id: receipt.id, multipleItems: true }]
		});
		expect(await getCostItem(db, 'a', sibling)).toMatchObject({
			receipts: [{ id: receipt.id, multipleItems: true }]
		});
		expect(await listAuditLog(db, 'a')).toEqual(before);
		// The same period and property are not evidence of inclusion.
		const later = await seedCostItem(db, 'a', propertyId);
		expect(await call('delete_cost_item', { id: later })).toEqual({ ok: true });
		const foreign = await seedCostItem(db, 'b', (await seedUnit(db, 'b')).propertyId);
		await expect(call('delete_cost_item', { id: foreign })).rejects.toMatchObject({ status: 404 });
		expect(await getCostItem(db, 'b', foreign)).toBeDefined();
	});

	it('create a statement draft and delete it again', async () => {
		await seedCostItem(db, 'a', ids.propertyId);
		const { id } = await call('create_statement', {
			propertyId: ids.propertyId,
			periodStart: '2025-01-01',
			periodEnd: '2025-12-31'
		});
		expect(await call('get_statement', { id })).toMatchObject({ statement: { id } });
		await call('delete_statement', { id });
		await expect(call('get_statement', { id })).rejects.toMatchObject({ status: 404 });
	});

	it('binds payment instructions to a supplied recipient version without requiring one for manual settlement', async () => {
		await seedCostItem(db, 'a', ids.propertyId, { amount: 300000 });
		const { id } = await call('create_statement', {
			propertyId: ids.propertyId,
			periodStart: '2025-01-01',
			periodEnd: '2025-12-31'
		});
		const bank = {
			id: 'own-private-bank',
			accountId: 'a',
			name: 'Mieten',
			holder: 'Erika Muster',
			iban: 'DE02120300000000202051'
		};
		await db.insert(bankAccounts).values(bank);
		const preview = await call('get_statement', { id });
		expect(preview.paymentPreviews).toMatchObject({
			[ids.leaseId]: { destination: { kind: 'transfer', holder: bank.holder, iban: bank.iban } }
		});
		expect(JSON.stringify(preview)).not.toContain(bank.id);
		await db.update(bankAccounts).set({ holder: '' });
		await expect(
			call('approve_statement', { id, recipientVersion: preview.recipientVersion })
		).rejects.toMatchObject({ status: 400, message: expect.stringContaining('Zahlungsangaben') });
		expect(await call('approve_statement', { id })).toMatchObject({ approved: true });
	});

	it('accepts only a current review of all affected letters through the statement API', async () => {
		await db.update(leases).set({ endDate: '2025-06-30' }).where(eq(leases.id, ids.leaseId));
		const nextId = await seedLease(db, 'a', ids.unitId, {
			tenantIds: [await seedTenant(db, 'a', { lastName: 'Zweite' })],
			startDate: '2025-07-01',
			endDate: '2025-12-31'
		});
		await seedCostItem(db, 'a', ids.propertyId);
		const { id } = await call('create_statement', {
			propertyId: ids.propertyId,
			periodStart: '2025-01-01',
			periodEnd: '2025-12-31'
		});
		const { recipientVersion, recipients } = await call('get_statement', { id });
		expect(recipients).toMatchObject({
			[ids.leaseId]: { tenantId: ids.tenantId, reviewReason: 'property' },
			[nextId]: { reviewReason: 'property' }
		});
		const approve = (review: Record<string, unknown> = {}) =>
			call('approve_statement', { id, ...review });
		await expect(approve()).rejects.toMatchObject({ status: 400 });
		await expect(
			approve({ recipientVersion, confirmedRecipientIds: ids.leaseId })
		).rejects.toMatchObject({ status: 400 });
		const confirmedRecipientIds = `${nextId}, ${ids.leaseId}`;
		await db
			.update(tenants)
			.set({ firstName: 'Doğa', lastName: 'Yılmaz 王', street: 'Anderer Weg 3' })
			.where(eq(tenants.id, ids.tenantId));
		await expect(approve({ recipientVersion, confirmedRecipientIds })).rejects.toMatchObject({
			status: 400,
			message: expect.stringContaining('geändert')
		});
		const revised = await call('get_statement', { id });
		expect(revised.recipients).toMatchObject({
			[ids.leaseId]: {
				reviewReason: 'incomplete',
				printed: {
					lines: ['Doga Yilmaz ?', 'Anderer Weg 3'],
					originals: ['Doğa Yılmaz 王'],
					missing: ['王']
				}
			}
		});
		expect(
			await approve({ recipientVersion: revised.recipientVersion, confirmedRecipientIds })
		).toMatchObject({ approved: true });
	});

	it('keep the fields left out of a change', async () => {
		await call('create_service_provider', { name: 'Klempner Kurz', phone: '030 1' });
		const [provider] = await listServiceProviders(db, 'a');
		await call('update_service_provider', { id: provider.id, service: 'Sanitär' });
		expect((await listServiceProviders(db, 'a'))[0]).toMatchObject({
			name: 'Klempner Kurz',
			phone: '030 1',
			service: 'Sanitär'
		});

		const task = await call('create_task', { title: 'Dach prüfen', leaseId: ids.leaseId });
		await call('update_task', { id: task.id, dueDate: '2027-03-01' });
		expect(await getTask(db, 'a', String(task.id))).toMatchObject({
			title: 'Dach prüfen',
			leaseId: ids.leaseId,
			dueDate: '2027-03-01'
		});
		await call('update_task', { id: task.id, propertyId: ids.propertyId });
		expect(await getTask(db, 'a', String(task.id))).toMatchObject({
			propertyId: ids.propertyId,
			leaseId: null
		});
		await call('delete_task', { id: task.id });
		expect(await getTask(db, 'a', String(task.id))).toBeUndefined();

		const expense = await call('create_expense', {
			date: '2026-02-01',
			amount: 30000,
			category: 'maintenance',
			description: 'Rohrbruch',
			unitId: ids.unitId
		});
		await call('update_expense', { id: expense.id, amount: 35000 });
		expect((await listExpenses(db, 'a', { id: String(expense.id) }))[0]).toMatchObject({
			amount: 35000,
			unitId: ids.unitId,
			description: 'Rohrbruch'
		});
		await call('update_expense', { id: expense.id, propertyId: ids.propertyId });
		expect((await listExpenses(db, 'a', { id: String(expense.id) }))[0]).toMatchObject({
			propertyId: ids.propertyId,
			unitId: null
		});

		const costItemId = await seedCostItem(db, 'a', ids.propertyId, { amount: 50000 });
		expect(
			await call('link_expenses_to_cost_item', { id: costItemId, expenseIds: `${expense.id}` })
		).toMatchObject({ paid: 35000, open: 15000, payments: [{ id: expense.id }] });
		await expect(
			call('link_expenses_to_cost_item', { id: costItemId, expenseIds: `${expense.id}` })
		).rejects.toMatchObject({ status: 400 });
		expect((await listExpenses(db, 'a', { id: String(expense.id) }))[0]).toMatchObject({
			costItemId
		});

		const refund = await call('create_expense', {
			date: '2026-04-23',
			amount: 12000,
			category: 'operating_costs',
			description: 'Abschlag',
			propertyId: ids.propertyId
		});
		await call('update_expense', { id: refund.id, amount: -10000 });
		expect((await listExpenses(db, 'a', { id: String(refund.id) }))[0]).toMatchObject({
			amount: -10000,
			description: 'Abschlag'
		});
		// Omitting amount keeps the negative sign of a refund.
		await call('update_expense', { id: refund.id, description: 'Guthaben 2025' });
		expect((await listExpenses(db, 'a', { id: String(refund.id) }))[0]).toMatchObject({
			amount: -10000,
			description: 'Guthaben 2025'
		});
		await expect(call('update_expense', { id: refund.id, amount: 0 })).rejects.toMatchObject({
			status: 400
		});
		// Passing a positive amount flips a refund back to a regular expense.
		await call('update_expense', { id: refund.id, amount: 15000 });
		expect((await listExpenses(db, 'a', { id: String(refund.id) }))[0]).toMatchObject({
			amount: 15000,
			description: 'Guthaben 2025'
		});
	});

	it('refuses to delete a booked viewing and only deletes free slots', async () => {
		const date = addDays(today(), 7);
		const { id } = await call('create_letting', {
			unitId: ids.unitId,
			availableFrom: date,
			baseRent: 72000
		});
		await call('add_viewing_slots', {
			id,
			date,
			from: '17:00',
			to: '18:00',
			minutes: 30,
			capacity: 2
		});
		const [booked, free] = await listViewingSlots(db, 'a', String(id));
		const token = await createBookingLink(db, contextA, String(id));
		await bookViewing(db, token!, {
			slotId: booked.id,
			firstName: 'Ada',
			lastName: 'Muster',
			email: 'ada@example.org',
			phone: null
		});
		await expect(call('delete_viewing_slot', { id, slotId: booked.id })).rejects.toMatchObject({
			code: 'refused',
			message: expect.stringContaining('gebucht')
		});
		await call('delete_viewing_slot', { id, slotId: free.id });
		expect(await listViewingSlots(db, 'a', String(id))).toMatchObject([{ id: booked.id }]);
	});

	it('run a Neuvermietung up to the Zusage', async () => {
		const day = addDays(today(), 7);
		const { id: lettingId } = await call('create_letting', {
			unitId: ids.unitId,
			availableFrom: day,
			baseRent: 72000
		});
		await call('add_viewing_slots', {
			id: lettingId,
			date: day,
			from: '17:00',
			to: '18:00',
			minutes: 20,
			capacity: 2
		});
		await call('add_applicant', {
			id: lettingId,
			firstName: 'Max',
			lastName: 'Neu',
			birthDate: '1990-04-01',
			insolvency: false,
			hasWbs: true,
			notes: 'Ruft zurück'
		});
		const letting = (await call('get_letting', { id: lettingId })) as {
			applicants: { id: string }[];
			slots: unknown[];
		};
		expect(letting.slots).toHaveLength(3);
		expect(JSON.stringify(letting)).not.toContain('TokenHash');
		const applicantId = letting.applicants[0].id;
		await call('update_applicant', { id: applicantId, lettingId, rating: 4 });
		expect(await getApplicant(db, 'a', String(lettingId), applicantId)).toMatchObject({
			firstName: 'Max',
			birthDate: '1990-04-01',
			insolvency: false,
			hasWbs: true,
			rating: 4,
			notes: 'Ruft zurück'
		});
		const accepted = await call('accept_applicant', {
			id: letting.applicants[0].id,
			lettingId
		});
		expect(accepted).toMatchObject({ unitId: ids.unitId, tenantIds: [expect.any(String)] });
	});

	it('keeps meter dates on partial updates and allows an explicit reset', async () => {
		const { id } = await call('create_meter', {
			id: ids.propertyId,
			kind: 'heat',
			unit: 'kWh',
			calibrationYear: 2022
		});
		const deadlines = () => call('list_deadlines');
		expect(await deadlines()).toContainEqual(
			expect.objectContaining({
				kind: 'meter_calibration',
				meterId: id,
				date: '2028-12-31',
				calibrationSource: 'suggestion'
			})
		);
		const calibrationDueDate = '2030-11-30';
		await call('update_meter', { id, calibrationDueDate });
		await call('update_meter', { id, location: 'Keller' });
		expect(await call('list_meters', { id: ids.propertyId })).toMatchObject([
			{ id, calibrationYear: 2022, calibrationDueDate }
		]);
		expect(await deadlines()).toContainEqual(
			expect.objectContaining({
				meterId: id,
				date: calibrationDueDate,
				calibrationSource: 'record'
			})
		);
		await expect(call('update_meter', { id, unit: 'Einheiten' })).rejects.toMatchObject({
			status: 400
		});
		await expect(
			call('update_meter', { id, resetCalibration: true, calibrationDueDate })
		).rejects.toMatchObject({ status: 400 });
		await expect(
			runOperation(db, { ...writer, scope: 'read' }, operationByName.get('update_meter')!, {
				id,
				resetCalibration: true
			})
		).rejects.toMatchObject({ status: 403 });
		await call('update_meter', { id, unit: 'Einheiten', resetCalibration: true });
		expect(await call('list_meters', { id: ids.propertyId })).toMatchObject([
			{ id, unit: 'Einheiten', calibrationYear: null, calibrationDueDate: null }
		]);
		expect(await deadlines()).not.toContainEqual(expect.objectContaining({ meterId: id }));
	});

	it('answer the id of a new meter, so its readings can follow', async () => {
		const meter = await call('create_meter', {
			id: ids.propertyId,
			unitId: ids.unitId,
			kind: 'cold_water',
			unit: 'm³'
		});
		expect(meter.id).not.toBe(ids.propertyId);
		await call('record_meter_reading', { id: meter.id, date: '2026-01-01', value: 12.5 });
	});

	it('name a meter by its own id when changing it, and answer no id of its property', async () => {
		const meter = await call('create_meter', {
			id: ids.propertyId,
			unitId: ids.unitId,
			kind: 'cold_water',
			unit: 'm³'
		});
		const reading = await call('record_meter_reading', {
			id: meter.id,
			date: '2026-01-01',
			value: 12.5
		});
		const updated = await call('update_meter_reading', {
			id: meter.id,
			readingId: reading.id,
			readAt: '2026-01-02',
			value: 13
		});
		expect(updated).toEqual({ ok: true });
		const updatedMeter = await call('update_meter', {
			id: meter.id,
			serialNumber: 'KW-42',
			location: 'Keller'
		});
		expect(updatedMeter).toEqual({ ok: true });
		expect(await call('list_meters', { id: ids.propertyId })).toMatchObject([
			{
				id: meter.id,
				kind: 'cold_water',
				unit: 'm³',
				serialNumber: 'KW-42',
				location: 'Keller',
				lastReading: { readAt: '2026-01-02', value: 13 }
			}
		]);
		const waterKey = await call('create_allocation_key', {
			name: 'Wasser gesamt',
			kind: 'consumption',
			meterKind: 'water'
		});
		expect(waterKey.id).toBeDefined();
		await expect(call('delete_meter', { id: ids.propertyId })).rejects.toMatchObject({
			status: 404
		});
		await call('delete_meter', { id: meter.id });
		expect(await call('list_meters', { id: ids.propertyId })).toEqual([]);
	});

	it('keep the AfA and the purchase price when only some figures are sent', async () => {
		await call('set_financing', { propertyId: ids.propertyId, acquisitionCost: 300_000_00 });
		await call('set_financing', { propertyId: ids.propertyId, loanAmount: 200_000_00 });
		await call('set_depreciation', { id: ids.propertyId, acquisitionDate: '2020-04-01' });
		expect(await getProperty(db, 'a', ids.propertyId)).toMatchObject({
			acquisitionDate: '2020-04-01',
			acquisitionCost: 300_000_00,
			loanAmount: 200_000_00,
			buildingShare: null
		});
		await call('set_depreciation', { id: ids.propertyId, buildingShare: 80, depreciationRate: 2 });
		await call('set_depreciation', { id: ids.propertyId, depreciationRate: 3 });
		expect(await getProperty(db, 'a', ids.propertyId)).toMatchObject({
			acquisitionDate: '2020-04-01',
			acquisitionCost: 300_000_00,
			buildingShare: 80,
			depreciationRate: 3
		});
	});

	it('filters plans by property and refuses a loan write that would be ignored', async () => {
		const { propertyId } = ids;
		await call('set_financing', { propertyId, loanAmount: 5000000 });
		const other = await seedUnit(db, 'a');
		await db.insert(loans).values(
			[propertyId, other.propertyId].map((id) => ({
				accountId: 'a',
				propertyId: id,
				bank: 'Hausbank',
				principal: 10000000,
				disbursementDate: '2024-01-01',
				fixedUntilDate: '2034-01-01',
				annualRate: 3,
				payment: 60000,
				leadMonths: 6
			}))
		);
		const result = await call('get_returns', { propertyId });
		expect(Object.keys(result.loanPlans as object)).toEqual([propertyId]);
		await expect(call('set_financing', { propertyId, loanAmount: 8000000 })).rejects.toMatchObject({
			status: 400,
			code: 'invalid_input',
			message: expect.stringContaining('loanAmount')
		});
		await call('set_financing', { propertyId, acquisitionCost: 30000000 });
		expect(await getProperty(db, 'a', propertyId)).toMatchObject({
			acquisitionCost: 30000000,
			loanAmount: 5000000
		});
	});

	it('answer a refusal of the page with its message', async () => {
		await expect(call('delete_tenant', { id: ids.tenantId })).rejects.toMatchObject({
			status: 400,
			message: expect.stringMatching(/\w+ \w+/)
		});
		expect(await getLease(db, 'a', ids.leaseId)).toBeDefined();
	});
});

describe('document tools over MCP', () => {
	it('uploads once, finds the second item and replaces all links without changing the category', async () => {
		const { propertyId } = ids;
		const a = await seedCostItem(db, 'a', propertyId);
		const b = await seedCostItem(db, 'a', propertyId);
		const c = await seedCostItem(db, 'a', propertyId);
		for (const name of ['assign_document', 'upload_document_content']) {
			expect(
				listTools(writer).find((tool) => tool.name === name)!.inputSchema.properties.costItemIds
			).toMatchObject({ type: 'array', items: { type: 'string' } });
		}
		const id = crypto.randomUUID();
		const upload = {
			requestId: id,
			fileName: 'Gas.pdf',
			mimeType: 'application/pdf',
			contentBase64: btoa('%PDF-1.7'),
			category: 'Rechnung',
			costItemIds: [a, b]
		};
		const tool = (name: string, args: Record<string, unknown>) =>
			handleMessage(db, writer, {
				jsonrpc: '2.0',
				id: 1,
				method: 'tools/call',
				params: { name, arguments: args }
			});
		const file = { id, category: 'Rechnung', costItemId: a, costItemIds: [a, b] };
		expect(await tool('upload_document_content', upload)).toMatchObject({
			result: { structuredContent: file }
		});
		expect(await call('upload_document_content', upload)).toMatchObject(file);
		expect(await tool('list_documents', { costItemId: b })).toMatchObject({
			result: { structuredContent: { items: [file] } }
		});
		expect(await tool('assign_document', { id, costItemIds: [b, c] })).toMatchObject({
			result: {
				structuredContent: { id, category: 'Rechnung', costItemId: b, costItemIds: [b, c] }
			}
		});
		expect(await call('list_documents', { costItemId: a })).toEqual([]);
		for (const bad of [
			{ costItemIds: [a, a] },
			{ costItemIds: [a, 1] },
			{ costItemIds: [' '] },
			{ costItemId: a, costItemIds: [b] },
			{ costItemIds: Array(101).fill(a) }
		]) {
			await expect(call('assign_document', { id, ...bad })).rejects.toMatchObject({ status: 400 });
		}
		expect(await call('assign_document', { id, costItemId: c })).toMatchObject({
			costItemId: c,
			costItemIds: [c]
		});
		expect(await call('assign_document', { id, costItemIds: [] })).toMatchObject({
			costItemId: null,
			costItemIds: []
		});
		expect(await call('list_documents', { unassigned: true })).toMatchObject([{ id }]);
	});

	it('accepts repeated costItemIds in a REST multipart upload', async () => {
		const a = await seedCostItem(db, 'a', ids.propertyId);
		const b = await seedCostItem(db, 'a', ids.propertyId);
		const form = new FormData();
		form.set('file', new File(['%PDF-1.7'], 'Bescheid.pdf', { type: 'application/pdf' }));
		form.append('costItemIds', a);
		form.append('costItemIds', b);
		const { fields, file } = await readMultipartBody(
			new Request('http://localhost/api/v1/documents', { method: 'POST', body: form })
		);
		expect(
			await runOperation(db, writer, operationByName.get('upload_document')!, fields, true, file)
		).toMatchObject({ costItemIds: [a, b] });
	});

	it('upload a file as base64 and hand it back as an image', async () => {
		const png =
			'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
		const upload = await handleMessage(db, writer, {
			jsonrpc: '2.0',
			id: 1,
			method: 'tools/call',
			params: {
				name: 'upload_document_content',
				arguments: {
					fileName: 'zaehler.png',
					mimeType: 'image/png',
					contentBase64: png,
					leaseId: ids.leaseId
				}
			}
		});
		const document = (upload as { result: { structuredContent: { id: string } } }).result
			.structuredContent;
		expect(document).toMatchObject({ leaseId: ids.leaseId, mimeType: 'image/png' });
		const read = await handleMessage(db, writer, {
			jsonrpc: '2.0',
			id: 2,
			method: 'tools/call',
			params: { name: 'read_document', arguments: { id: document.id } }
		});
		expect(read).toMatchObject({
			result: { content: [{ type: 'text' }, { type: 'image', mimeType: 'image/png', data: png }] }
		});
	});

	it('rejects invalid category changes before replacing document links', async () => {
		const { id } = await call('upload_document_content', {
			fileName: 'vertrag.pdf',
			mimeType: 'application/pdf',
			contentBase64: btoa('%PDF-1.4 test'),
			category: 'Vertrag',
			leaseId: ids.leaseId
		});
		for (const change of [
			{ category: 'Mietvertrag', clearCategory: true },
			{ category: 'Miet\nvertrag' },
			{ category: 'A'.repeat(61) }
		]) {
			await expect(call('assign_document', { id, ...change })).rejects.toMatchObject({
				status: 400,
				code: 'invalid_input'
			});
		}
		expect(await call('list_documents', { leaseId: ids.leaseId })).toMatchObject([
			{ id, category: 'Vertrag', leaseId: ids.leaseId }
		]);
	});

	it('reports a conflict when two requests change the same document category', async () => {
		const { id } = await call('upload_document_content', {
			fileName: 'scan.pdf',
			mimeType: 'application/pdf',
			contentBase64: btoa('%PDF-1.4 test')
		});
		const results = await Promise.allSettled(
			['Rechnung', 'Bescheid'].map((category) => call('assign_document', { id, category }))
		);
		expect(results).toContainEqual(expect.objectContaining({ status: 'fulfilled' }));
		expect(results).toContainEqual({
			status: 'rejected',
			reason: expect.objectContaining({ status: 409, code: 'conflict' })
		});
	});

	it('stores, returns, updates and clears document categories through the API', async () => {
		const png =
			'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
		const uploaded = await call('upload_document_content', {
			fileName: 'rechnung.png',
			mimeType: 'image/png',
			contentBase64: png,
			category: '  Rechnung  '
		});
		expect(uploaded).toMatchObject({ category: 'Rechnung', propertyId: null });

		const listed = (await call('list_documents', { unassigned: true })) as unknown as {
			id: string;
			category: string | null;
		}[];
		expect(listed).toContainEqual(
			expect.objectContaining({ id: uploaded.id, category: 'Rechnung' })
		);

		const linked = await call('assign_document', {
			id: uploaded.id,
			propertyId: ids.propertyId
		});
		expect(linked).toMatchObject({ propertyId: ids.propertyId, category: 'Rechnung' });

		const relabeled = await call('assign_document', {
			id: uploaded.id,
			propertyId: ids.propertyId,
			leaseId: ids.leaseId,
			category: 'Mietvertrag'
		});
		expect(relabeled).toMatchObject({
			propertyId: ids.propertyId,
			leaseId: ids.leaseId,
			category: 'Mietvertrag'
		});

		const cleared = await call('assign_document', {
			id: uploaded.id,
			propertyId: ids.propertyId,
			leaseId: ids.leaseId,
			clearCategory: true
		});
		expect(cleared).toMatchObject({ category: null });
	});
});

describe('more tools', () => {
	const agreedCost = {
		amount: 35700,
		associationTotal: 420000,
		associationKey: 'MEA',
		associationKeyTotal: 1000,
		associationKeyShare: 85,
		agreedKey: 'Wohnfläche',
		agreedKeyTotal: 900,
		agreedKeyShare: 72.3
	};

	it('keeps the agreed WEG key on an unrelated edit and supports partial key updates', async () => {
		const id = await seedCostItem(db, 'a', ids.propertyId, agreedCost);
		await call('update_cost_item', { id, supplier: 'Versicherung' });
		expect(await getCostItem(db, 'a', id)).toMatchObject({
			...agreedCost,
			supplier: 'Versicherung'
		});
		await call('update_cost_item', { id, agreedKeyShare: 75 });
		expect(await getCostItem(db, 'a', id)).toMatchObject({ ...agreedCost, agreedKeyShare: 75 });
	});

	it('refuses combining fixed amounts per unit with a lease-agreed WEG key', async () => {
		const id = await seedCostItem(db, 'a', ids.propertyId);
		const item = (await getCostItem(db, 'a', id))!;
		const keys = await listKeys(db, 'a');
		const allocationKeyId = keys.find((key) => key.kind === 'direct')!.id;
		const fields = { ...agreedCost, allocationKeyId };
		await expect(call('update_cost_item', { id, ...fields })).rejects.toMatchObject({
			status: 400
		});
		expect(await getCostItem(db, 'a', id)).toMatchObject({
			allocationKeyId: item.allocationKeyId,
			agreedKey: null
		});
		await expect(
			call('create_cost_item', {
				propertyId: item.propertyId,
				categoryId: item.categoryId,
				description: item.description,
				periodStart: item.periodStart,
				periodEnd: item.periodEnd,
				...fields
			})
		).rejects.toMatchObject({ status: 400 });
	});

	it('change cost items, categories and keys, keeping what is left out', async () => {
		const itemId = await seedCostItem(db, 'a', ids.propertyId);
		await call('update_cost_item', { id: itemId, supplier: 'Stadtkasse' });
		expect(await getCostItem(db, 'a', itemId)).toMatchObject({
			description: 'Grundsteuer',
			supplier: 'Stadtkasse'
		});
		// § 35a EStG: one half without the other is refused rather than silently dropped.
		await expect(call('update_cost_item', { id: itemId, laborCost: 5000 })).rejects.toMatchObject({
			status: 400
		});
		await expect(
			call('update_cost_item', { id: itemId, taxRelief: 'craftsman' })
		).rejects.toMatchObject({ status: 400 });
		await expect(
			call('update_cost_item', { id: itemId, taxRelief: 'craftsman', laborCost: 0 })
		).rejects.toMatchObject({ status: 400 });
		await call('update_cost_item', {
			id: itemId,
			taxRelief: 'household_service',
			laborCost: 10000
		});
		expect(await getCostItem(db, 'a', itemId)).toMatchObject({
			taxRelief: 'household_service',
			laborCost: 10000
		});
		// Once both are set, changing one keeps the other.
		await call('update_cost_item', { id: itemId, laborCost: 15000 });
		expect(await getCostItem(db, 'a', itemId)).toMatchObject({
			taxRelief: 'household_service',
			laborCost: 15000
		});
		const item = await getCostItem(db, 'a', itemId);
		await call('update_cost_category', { id: item!.categoryId, sortOrder: 7 });
		expect(await getCategory(db, 'a', item!.categoryId)).toMatchObject({ sortOrder: 7 });
		await call('create_allocation_key', {
			name: 'MEA',
			kind: 'custom',
			propertyId: ids.propertyId
		});
		const keys = (await call('list_allocation_keys')) as unknown as { id: string; name: string }[];
		const key = keys.find((row) => row.name === 'MEA')!;
		await call('set_allocation_key_shares', { id: key.id, shares: `${ids.unitId}:85,5` });
		expect(await listKeyShares(db, 'a', key.id)).toEqual([
			expect.objectContaining({ unitId: ids.unitId, share: 85.5 })
		]);
		// A broken list is refused instead of removing the shares it could not read.
		await expect(
			call('set_allocation_key_shares', { id: key.id, shares: `${ids.unitId}=90` })
		).rejects.toMatchObject({ status: 400 });
		expect(await listKeyShares(db, 'a', key.id)).toEqual([
			expect.objectContaining({ share: 85.5 })
		]);
		await call('update_allocation_key', { id: key.id, name: 'Miteigentumsanteile' });
		expect(await getKey(db, 'a', key.id)).toMatchObject({ name: 'Miteigentumsanteile' });
	});

	it('rejects a whole share replacement if any unit is unknown, foreign or duplicated', async () => {
		const { propertyId, unitId } = ids;
		const [other] = await db
			.insert(units)
			.values({
				accountId: 'a',
				propertyId,
				name: 'OG',
				kind: 'apartment'
			})
			.returning();
		await call('create_allocation_key', { name: 'MEA', kind: 'custom', propertyId });
		const { id } = (await listKeys(db, 'a')).find((key) => key.name === 'MEA')!;
		const set = (shares: string) => call('set_allocation_key_shares', { id, shares });
		await set(`${unitId}:85,5; ${other.id}:120.5`);
		const original = [
			{ unitId, share: 85.5 },
			{ unitId: other.id, share: 120.5 }
		];
		expect(await listKeyShares(db, 'a', id)).toEqual(original);
		const wrongProperty = await seedUnit(db, 'a');
		const foreign = await seedUnit(db, 'b');
		const before = await listAuditLog(db, 'a');
		for (const shares of [
			`${crypto.randomUUID()}:10`,
			`${unitId}:200,${wrongProperty.unitId}:20`,
			`${unitId}:200,${foreign.unitId}:0`,
			`${unitId}:1,${unitId}:2`,
			`${unitId}:1,${other.id}:bad`
		]) {
			await expect(set(shares)).rejects.toMatchObject({ status: 400 });
			expect(await listKeyShares(db, 'a', id)).toEqual(original);
		}
		expect(await listAuditLog(db, 'a')).toEqual(before);
		await set(`${unitId}:90`);
		expect(await listKeyShares(db, 'a', id)).toEqual([{ unitId, share: 90 }]);
		await set(`${unitId}:0`);
		expect(await listKeyShares(db, 'a', id)).toEqual([]);
	});

	it('flags replacement and deletion tools as destructive', () => {
		const tools = listTools(writer);
		for (const name of [
			'set_allocation_key_shares',
			'update_allocation_key',
			'update_cost_item',
			'delete_cost_item',
			'delete_viewing_slot'
		]) {
			expect(
				tools.find((tool) => tool.name === name),
				name
			).toMatchObject({
				annotations: { destructiveHint: true, readOnlyHint: false }
			});
		}
	});

	it('keeps bank rule direction, target and confirmation on a rename and accepts explicit changes', async () => {
		await call('create_contra_account', { name: 'Privat', kind: 'private' });
		const [account] = await listContraAccounts(db, 'a');
		const fields = {
			name: 'Privat',
			field: 'purpose',
			pattern: 'Entnahme',
			contraAccountId: account.id
		};
		await call('create_bank_rule', { ...fields, direction: 'outgoing', confirmed: true });
		const [{ id }] = await listRules(db, 'a');
		await call('update_bank_rule', { id, name: 'Ausgang' });
		expect(await call('list_bank_rules')).toMatchObject([
			{ ...fields, id, name: 'Ausgang', leaseId: null, direction: 'outgoing', confirmed: true }
		]);
		await call('update_bank_rule', { id, direction: 'both', confirmed: false });
		expect(await listRules(db, 'a')).toMatchObject([{ direction: 'both', confirmed: false }]);
		await call('update_bank_rule', { id, leaseId: ids.leaseId });
		expect(await listRules(db, 'a')).toMatchObject([
			{ leaseId: ids.leaseId, contraAccountId: null, direction: 'incoming' }
		]);
		await call('update_bank_rule', { id, contraAccountId: account.id });
		expect(await listRules(db, 'a')).toMatchObject([
			{ leaseId: null, contraAccountId: account.id, direction: 'both' }
		]);
		await call('update_bank_rule', { id, leaseId: ids.leaseId });
		await call('update_bank_rule', { id, contraAccountId: account.id, direction: 'incoming' });
		await expect(call('update_bank_rule', { id, direction: 'invalid' })).rejects.toMatchObject({
			status: 400
		});
		await expect(
			call('update_bank_rule', { id, leaseId: ids.leaseId, contraAccountId: account.id })
		).rejects.toMatchObject({ status: 400 });
		await expect(
			call('update_bank_rule', { id: crypto.randomUUID(), name: 'Unbekannt' })
		).rejects.toMatchObject({ status: 404 });
		await call('create_bank_rule', { ...fields, name: 'Ohne Richtung' });
		expect(await listRules(db, 'a')).toMatchObject([
			{ leaseId: null, contraAccountId: account.id, direction: 'incoming' },
			{ direction: 'both' }
		]);
	});

	it('keep bank rules, contra accounts, insurance and circles', async () => {
		await call('create_bank_rule', {
			name: 'Miete Muster',
			leaseId: ids.leaseId,
			field: 'counterpartName',
			pattern: 'Muster'
		});
		const [rule] = (await call('list_bank_rules')) as unknown as { id: string }[];
		await call('update_bank_rule', {
			id: rule.id,
			name: 'Miete Muster',
			leaseId: ids.leaseId,
			field: 'counterpartName',
			pattern: 'Mustermann'
		});
		expect(await call('list_bank_rules')).toEqual([
			expect.objectContaining({ pattern: 'Mustermann' })
		]);
		await call('create_contra_account', { name: 'Privat', kind: 'private' });
		const [account] = await listContraAccounts(db, 'a');
		await call('update_contra_account', { id: account.id, number: '1800' });
		expect((await listContraAccounts(db, 'a'))[0]).toMatchObject({
			name: 'Privat',
			number: '1800'
		});

		const created = await call('create_insurance_policy', {
			id: ids.propertyId,
			kind: 'building',
			insurer: 'Allianz',
			annualPremium: 45000,
			renewalDate: '2027-01-01',
			noticeMonths: 3
		});
		const [policy] = (await call('list_insurance_policies', { id: ids.propertyId })) as unknown as {
			id: string;
		}[];
		expect(created.id).toBe(policy.id);
		const updated = await call('update_insurance_policy', {
			id: created.id,
			propertyId: ids.propertyId,
			kind: 'building',
			insurer: 'HUK',
			annualPremium: 45000,
			renewalDate: '2027-01-01',
			noticeMonths: 3
		});
		// Back on the list of the property, the answer names no id but the policy's.
		expect(updated.id ?? created.id).toBe(created.id);
		expect(await call('list_insurance_policies', { id: ids.propertyId })).toEqual([
			expect.objectContaining({ insurer: 'HUK' })
		]);
		await expect(call('list_insurance_policies', { id: 'fremd' })).rejects.toMatchObject({
			status: 404
		});
		const circle = await call('create_billing_circle', {
			id: ids.propertyId,
			name: 'Aufzug',
			unitIds: ids.unitId
		});
		expect(await call('list_billing_circles', { propertyId: ids.propertyId })).toEqual([
			expect.objectContaining({ id: circle.id, name: 'Aufzug' })
		]);
	});

	it('change a Neuvermietung and reopen a task', async () => {
		const { id } = await call('create_letting', {
			unitId: ids.unitId,
			availableFrom: addDays(today(), 30),
			baseRent: 72000
		});
		await call('update_letting', { id, baseRent: 75000 });
		const [listed] = (await call('list_lettings')) as unknown as Record<string, unknown>[];
		expect(listed).toMatchObject({ baseRent: 75000 });
		expect(listed).not.toHaveProperty('bookingTokenHash');
		// The unit of a Neuvermietung stays; the tool does not pretend to move it.
		await expect(call('update_letting', { id, unitId: ids.unitId })).rejects.toMatchObject({
			status: 400
		});
		// Leaving out shown would take a proof back.
		await expect(
			call('set_applicant_proof', { id, lettingId: id, key: 'idCheckedOn' })
		).rejects.toMatchObject({ status: 400, message: 'Missing parameter "shown".' });
		await expect(call('get_letting', { id: 'fremd' })).rejects.toMatchObject({ status: 404 });
		await expect(call('update_letting', { id: 'fremd', baseRent: 1 })).rejects.toMatchObject({
			status: 404
		});

		const task = await call('create_task', { title: 'Zähler ablesen' });
		await call('complete_task', { id: task.id });
		await call('reopen_task', { id: task.id });
		expect(await getTask(db, 'a', String(task.id))).toMatchObject({ done: false });
	});

	it('refuse a broken upload and an unknown document', async () => {
		const tool = (name: string, args: Record<string, unknown>) =>
			handleMessage(db, writer, {
				jsonrpc: '2.0',
				id: 1,
				method: 'tools/call',
				params: { name, arguments: args }
			});
		expect(
			await tool('upload_document_content', {
				fileName: 'x.pdf',
				mimeType: 'application/pdf',
				contentBase64: '%%%'
			})
		).toMatchObject({ result: { isError: true } });
		expect(await tool('read_document', { id: 'fremd' })).toMatchObject({
			result: { isError: true }
		});
	});
});
