import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { operationByName } from '#lib/server/api/operations.ts';
import { runOperation } from '#lib/server/api/request.ts';
import type { Database } from '#lib/server/db/index.ts';
import { leases } from '#lib/server/db/schema.ts';
import { getLease } from '#lib/server/leases.ts';
import { leaseLedger } from '#lib/server/lease-ledger.ts';
import { createPayment } from '#lib/server/ledger.ts';
import {
	contextA,
	managerA,
	outcome,
	ownerA,
	routeEvent,
	seedLease,
	seedUnit,
	testDatabase
} from '#lib/server/testing.ts';
import { actions as overviewActions, load as overview } from '../../../mietkonto/+page.server';
import { load as kautionLoad } from '../kaution/+page.server';
import { actions, load } from './+page.server';

let db: Database;
let id: string;
const day = '2026-03-20';
const read = () => leaseLedger(db, 'a', id, day);
const api = (name: string, input: Record<string, string>) =>
	runOperation(
		db,
		{ user: ownerA, scope: 'read', keyId: 'reader' },
		operationByName.get(name)!,
		input
	);

beforeEach(async () => {
	vi.useFakeTimers({ toFake: ['Date'] });
	vi.setSystemTime(new Date(`${day}T12:00:00Z`));
	db = await testDatabase();
	const { unitId } = await seedUnit(db, 'a');
	id = await seedLease(db, 'a', unitId, { startDate: '2026-03-01' });
});
afterEach(() => {
	vi.useRealTimers();
});

describe('lease ledger instalment actions', () => {
	it('requires an owner, the original ledger revision, agreement and complete valid terms', async () => {
		const ledger = await read();
		const chargeId = ledger.at(day).candidate!.chargeId;
		const form = {
			revision: ledger.revision,
			chargeId,
			date0: day,
			amount0: '310,05',
			date1: '2026-04-04',
			amount1: '489,95',
			confirmed: 'on'
		};
		const save = (patch: Record<string, string> = {}, user = ownerA) =>
			outcome(() =>
				actions.agreement(routeEvent(db, { params: { id }, user, form: { ...form, ...patch } }))
			);
		const parent = { lease: await getLease(db, 'a', id) };
		expect(await outcome(() => load(routeEvent(db, { params: { id }, parent })))).toMatchObject({
			data: {
				instalments: { candidate: { chargeId, amount: 80000 } },
				reminders: { overdue: 80000 }
			}
		});
		for (const user of [managerA, { ...ownerA, role: 'viewer' as const }]) {
			expect(await save({}, user)).toMatchObject({ error: 403 });
			expect(
				await outcome(() => actions.endAgreement(routeEvent(db, { params: { id }, user, form })))
			).toMatchObject({ error: 403 });
		}
		expect(await save({}, { ...ownerA, accountId: 'b', id: 'user-b' })).toMatchObject({
			fail: 400
		});
		const invalid: Record<string, string>[] = [
			{ date1: '' },
			{ amount0: '310,04' },
			{ amount1: 'x' },
			{ confirmed: '' },
			{ revision: 'old' }
		];
		for (const patch of invalid)
			expect(await save(patch)).toMatchObject({
				fail: 400,
				data: { agreementError: expect.any(String), agreementValues: { ...form, ...patch } }
			});
		expect(await save({ amount6: '1' })).toMatchObject({ fail: 400 });
		expect(await save()).toMatchObject({ data: { agreementSaved: expect.any(String) } });
		expect(await save()).toMatchObject({ fail: 400 });
		const current = await read();
		const [row] = current.agreements;
		expect(row.terms).toMatchObject([{ amount: 31005 }, { amount: 48995 }]);
		expect(await api('list_balances', {})).toMatchObject([
			{ balance: 80000, overdue: 31005, instalmentActive: true }
		]);
		const state = await api('get_reminder_state', { id });
		expect(state).toMatchObject({ overdue: 31005, items: [{ instalment: true, open: 31005 }] });
		expect(state).not.toHaveProperty('revision');
		expect(
			await outcome(() => overviewActions.received(routeEvent(db, { form: { leaseId: id } })))
		).toMatchObject({ fail: 400 });
		const send = () =>
			outcome(() =>
				actions.reminder(
					routeEvent(db, {
						params: { id },
						form: {
							revision: current.revision,
							level: '1',
							date: day,
							paymentDeadline: '2026-03-31'
						}
					})
				)
			);
		expect(await send()).toMatchObject({ data: { reminderId: expect.any(String) } });
		await createPayment(db, contextA, { leaseId: id, source: 'manual', date: day, amount: -10000 });
		expect(await send()).toMatchObject({ fail: 400 });
		expect(await api('get_reminder_state', { id })).toMatchObject({ instalmentReview: true });
		expect(
			await outcome(() => overview(routeEvent(db, { url: '/mietkonto?filter=rueckstaende' })))
		).toMatchObject({
			data: { hasReview: true, rows: [{ instalmentReview: true, rentReceived: null }] }
		});
		const close = (revision: string) =>
			outcome(() =>
				actions.endAgreement(
					routeEvent(db, {
						params: { id },
						form: {
							revision,
							agreementId: row.id,
							confirmed: 'on'
						}
					})
				)
			);
		expect(await close(current.revision)).toMatchObject({ fail: 400 });
		expect(await close((await read()).revision)).toMatchObject({
			data: { agreementSaved: expect.any(String) }
		});
		expect((await read()).agreements[0].endDate).toBe(day);
	});
	it('parses the owner’s DATEV setting and keeps a disputed amount visible in the arrears filter even at zero', async () => {
		const ledger = await read();
		const form = {
			revision: ledger.revision,
			chargeId: ledger.at(day).candidate!.chargeId,
			date0: '2026-03-25',
			amount0: '1',
			date1: '2026-03-31',
			amount1: '79999',
			confirmed: 'on'
		};
		expect(
			await outcome(() =>
				actions.agreement(
					routeEvent(db, { params: { id }, form, user: { ...ownerA, amountInput: 'datev' } })
				)
			)
		).toMatchObject({ data: { agreementSaved: expect.any(String) } });
		await createPayment(db, contextA, {
			leaseId: id,
			source: 'manual',
			date: day,
			amount: 20000,
			rentPeriod: '2026-03'
		});
		await createPayment(db, contextA, { leaseId: id, source: 'manual', date: day, amount: -20000 });
		expect(
			await outcome(() => overview(routeEvent(db, { url: '/mietkonto?filter=rueckstaende' })))
		).toMatchObject({
			data: { hasReview: true, rows: [{ instalmentReview: true, overdue: 0, balance: 80000 }] }
		});
		// Ending the lease keeps a zero-overdue review pinned above settled active leases and flags Kaution.
		await db.update(leases).set({ endDate: '2026-03-15' }).where(eq(leases.id, id));
		const { unitId: otherUnit } = await seedUnit(db, 'a');
		const activeId = await seedLease(db, 'a', otherUnit, { startDate: '2026-04-01' });
		const all = await outcome(() => overview(routeEvent(db, { url: '/mietkonto?filter=alle' })));
		expect(all).toMatchObject({
			data: {
				otherArrearsCount: 1,
				otherHasReview: true,
				rows: [
					{ leaseId: id, status: 'ended', instalmentReview: true, overdue: 0 },
					{ leaseId: activeId }
				]
			}
		});
		const lease = (await getLease(db, 'a', id))!;
		expect(
			await outcome(() =>
				kautionLoad(
					routeEvent(db, {
						params: { id },
						url: `/vertraege/${id}/kaution`,
						parent: { lease }
					})
				)
			)
		).toMatchObject({
			data: {
				settleable: true,
				arrears: 0,
				instalmentReview: true,
				dateReview: false,
				backdatedAgreement: false
			}
		});
	});
});
