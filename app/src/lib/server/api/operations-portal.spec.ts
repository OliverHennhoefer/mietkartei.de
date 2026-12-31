import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ApiCaller } from '../api-keys';
import * as rates from '../base-rate';
import type { Database } from '../db';
import { bankAccounts, bankTransactions, payments } from '../db/schema';
import { managerA, ownerA, seedLease, seedUnit, testDatabase } from '../testing';
import { handleMessage, listTools } from './mcp';
import { operationByName } from './operations';
import { runOperation } from './request';

let db: Database;
let id: string;
const owner: ApiCaller = { scope: 'write', user: ownerA, keyId: 'owner' };
const manager: ApiCaller = { ...owner, user: managerA };
const reader: ApiCaller = { ...owner, scope: 'read' };
const call = (name: string, input: Record<string, unknown>, caller = owner) =>
	runOperation(db, caller, operationByName.get(name)!, input);
const terms = [
	{ dueDate: '2026-01-20', amount: 30000 },
	{ dueDate: '2026-02-20', amount: 50000 }
];
const read = () =>
	call('get_instalment_agreements', { id }, reader) as Promise<{
		revision: string;
		candidate: { chargeId: string };
		agreements: { id: string }[];
	}>;

beforeEach(async () => {
	vi.useFakeTimers({ toFake: ['Date'] });
	vi.setSystemTime(new Date('2026-01-10T12:00:00Z'));
	db = await testDatabase();
	id = await seedLease(db, 'a', (await seedUnit(db, 'a')).unitId, {
		startDate: '2026-01-01',
		endDate: '2026-02-28'
	});
});
afterEach(() => {
	vi.restoreAllMocks();
	vi.useRealTimers();
});

describe('instalments and tenant portal', () => {
	it('checks agreed terms, confirmation and revision and makes the remainder due when ended', async () => {
		const refresh = vi.spyOn(rates, 'currentBaseRates');
		const before = await read();
		expect(refresh).not.toHaveBeenCalled();
		expect(before).toMatchObject({
			candidate: { rentMonth: '2026-01', amount: 80000 },
			agreements: [],
			overdue: 80000
		});
		const offer = {
			id,
			terms,
			chargeId: before.candidate.chargeId,
			revision: before.revision,
			confirmed: true
		};
		for (const patch of [
			{ confirmed: false },
			{ terms: [terms[0]] },
			{ terms: [...terms].reverse() },
			{ terms: [terms[0], { ...terms[1], amount: 100 }] }
		]) {
			await expect(
				call('record_instalment_agreement', { ...offer, ...patch })
			).rejects.toMatchObject({ status: 400 });
		}
		const result = await handleMessage(db, owner, {
			jsonrpc: '2.0',
			id: 1,
			method: 'tools/call',
			params: { name: 'record_instalment_agreement', arguments: offer }
		});
		expect(result).toMatchObject({ result: { structuredContent: { ok: true } } });
		await expect(call('record_instalment_agreement', offer)).rejects.toMatchObject({ status: 409 });
		const active = await read();
		expect(active).toMatchObject({
			instalmentActive: true,
			overdue: 0,
			agreements: [{ terms, endDate: null }]
		});
		const end = {
			id,
			agreementId: active.agreements[0].id,
			revision: active.revision,
			confirmed: true
		};
		await expect(
			call('end_instalment_agreement', { ...end, revision: before.revision })
		).rejects.toMatchObject({ status: 409 });
		await expect(
			call('end_instalment_agreement', { ...end, confirmed: false })
		).rejects.toMatchObject({ status: 400 });
		await call('end_instalment_agreement', end);
		expect(await read()).toMatchObject({ overdue: 80000, agreements: [{ endDate: '2026-01-10' }] });
		expect(await db.select().from(payments)).toEqual([]);
	});

	it('includes only the safe payment hints from the reminder review', async () => {
		await db
			.insert(bankAccounts)
			.values({ id: 'rent', accountId: 'a', name: 'Mieten', iban: 'DE001', holder: 'Erika' });
		await db.insert(bankTransactions).values({
			accountId: 'a',
			bankAccountId: 'rent',
			bookingDate: '2026-01-10',
			amount: 80000,
			purpose: 'privat',
			counterpartName: 'Erika',
			counterpartIban: 'DE002',
			fingerprint: 'rent'
		});
		const detail = await read();
		expect(detail).toMatchObject({
			pendingPayments: [{ bookingDate: '2026-01-10', amount: 80000, source: 'amount' }]
		});
		expect(JSON.stringify(detail)).not.toMatch(/DE001|DE002|Erika|privat|accountId/);
	});

	it('hides agreement writes from managers and read keys, keeps portal writes available to managers and checks foreign leases', async () => {
		const managers = listTools(manager).map((tool) => tool.name);
		for (const name of ['record_instalment_agreement', 'end_instalment_agreement']) {
			expect(managers).not.toContain(name);
			await expect(call(name, { id }, manager)).rejects.toMatchObject({ status: 403 });
		}
		for (const name of ['reply_to_tenant_inquiry', 'share_statement_receipt']) {
			expect(managers).toContain(name);
		}
		for (const name of [
			'record_instalment_agreement',
			'end_instalment_agreement',
			'reply_to_tenant_inquiry',
			'share_statement_receipt'
		]) {
			expect(listTools(owner).find((tool) => tool.name === name)).toMatchObject({
				annotations: { destructiveHint: true }
			});
			await expect(call(name, { id }, reader)).rejects.toMatchObject({ status: 403 });
		}
		const foreign = await seedLease(db, 'b', (await seedUnit(db, 'b')).unitId);
		for (const name of ['get_instalment_agreements', 'get_tenant_portal']) {
			await expect(call(name, { id: foreign })).rejects.toMatchObject({ status: 404 });
		}
		await expect(
			call('record_instalment_agreement', {
				id: foreign,
				chargeId: 'x',
				confirmed: true,
				revision: 'old',
				terms
			})
		).rejects.toMatchObject({ status: 404 });
	});

	it('keeps link status separate from the secret, including revocation and expiry', async () => {
		const read = () => call('get_tenant_portal', { id }, reader);
		expect(await read()).toMatchObject({
			linkStatus: 'missing',
			openUntil: '2027-02-28',
			linkCreatedAt: null,
			statements: [],
			documents: [],
			damages: [],
			meterReports: []
		});
		const { linkUrl } = (await call('create_tenant_portal_link', { id })) as { linkUrl: string };
		const active = await read();
		expect(active).toMatchObject({ linkStatus: 'created', linkCreatedAt: expect.any(String) });
		expect(JSON.stringify(active)).not.toMatch(/token|hash|linkUrl/i);
		expect(JSON.stringify(active)).not.toContain(linkUrl.split('/').at(-1)!);
		await call('revoke_tenant_portal_link', { id });
		expect(await read()).toMatchObject({ linkStatus: 'missing' });
		vi.setSystemTime(new Date('2027-03-01T12:00:00Z'));
		expect(await read()).toMatchObject({ linkStatus: 'expired' });
	});
});
