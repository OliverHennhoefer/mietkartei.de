import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { operationByName } from '#lib/server/api/operations.ts';
import { runOperation } from '#lib/server/api/request.ts';
import { createBankAccount } from '#lib/server/bank/accounts.ts';
import type { Database } from '#lib/server/db/index.ts';
import { recordAgreement } from '#lib/server/instalments.ts';
import { leaseLedger } from '#lib/server/lease-ledger.ts';
import { loadLeaseProfitability } from '#lib/server/lease-profitability.ts';
import { getLease } from '#lib/server/leases.ts';
import { createPayment } from '#lib/server/ledger.ts';
import { propertyMapFacts } from '#lib/server/map/facts.ts';
import { listProperties } from '#lib/server/properties.ts';
import {
	contextA,
	outcome,
	ownerA,
	routeEvent,
	seedLease,
	seedTenant,
	seedUnit,
	testDatabase
} from '#lib/server/testing.ts';
import { load as tasks, type Reminder } from './aufgaben/+page.server';
import { load as analysisPage } from './auswertung/+page.server';
import { load as rentIncomePage } from './auswertung/mieteinnahmen/+page.server';
import { load as tenants } from './mieter/+page.server';
import { load as dossier } from './mieter/[id]/+page.server';
import { load as balances } from './mietkonto/+page.server';
import { load as leaseOverview } from './vertraege/[id]/+page.server';
import { load as turnover } from './vertraege/[id]/mieterwechsel/+page.server';

let db: Database;
let tenantId: string;
let unitId: string;
let propertyId: string;
let leaseId: string;
const day = '2026-03-20';
const viewer: typeof ownerA = { ...ownerA, role: 'viewer' };
const reader = { user: viewer, scope: 'read' as const, keyId: 'key-a' };
const filter = '/mietkonto?filter=rueckstaende';
const review = (id: string) => `/vertraege/${id}/mietkonto#ratenvereinbarung`;

beforeEach(async () => {
	vi.useFakeTimers({ toFake: ['Date'] });
	vi.setSystemTime(new Date(`${day}T12:00:00Z`));
	db = await testDatabase();
	tenantId = await seedTenant(db, 'a');
	({ unitId, propertyId } = await seedUnit(db, 'a'));
	leaseId = await seedLease(db, 'a', unitId, { tenantIds: [tenantId], startDate: '2026-03-01' });
});
afterEach(() => {
	vi.useRealTimers();
});

async function dispute(id: string) {
	const ledger = await leaseLedger(db, 'a', id, day);
	const { chargeId, rentMonth } = ledger.at(day).candidate!;
	expect(
		await recordAgreement(db, contextA, id, {
			revision: ledger.revision,
			confirmed: true,
			chargeId,
			terms: [
				{ dueDate: '2026-03-25', amount: 30000 },
				{ dueDate: '2026-03-31', amount: 50000 }
			]
		})
	).toBeUndefined();
	const payment = { leaseId: id, date: day, source: 'manual' as const };
	await createPayment(db, contextA, { ...payment, amount: 20000, rentPeriod: rentMonth });
	await createPayment(db, contextA, { ...payment, amount: -20000 });
}

async function summaries(overdue: number, instalmentReviewHref: string | null) {
	const expected = { overdue, instalmentReviewHref };
	expect(await outcome(() => tenants(routeEvent(db, { user: viewer })))).toMatchObject({
		data: {
			tenants: expect.arrayContaining([
				expect.objectContaining({ id: tenantId, groupId: 'attention', ...expected })
			])
		}
	});
	const detail = await outcome(() =>
		dossier(routeEvent(db, { user: viewer, params: { id: tenantId } }))
	);
	expect(detail).toMatchObject({ data: { dossier: { finances: expected } } });
	const facts = await propertyMapFacts(db, 'a', await listProperties(db, 'a'));
	expect(facts[propertyId]).toMatchObject(expected);
	const analysis = (await outcome(() => analysisPage(routeEvent(db, { user: viewer })))) as {
		data: Record<string, unknown>;
	};
	expect(analysis.data).toMatchObject({ arrears: overdue, instalmentReviewHref });
	expect(analysis.data.instalmentReview).toBe(instalmentReviewHref ? true : undefined);
	expect(await outcome(() => rentIncomePage(routeEvent(db, { user: viewer })))).toMatchObject({
		data: { arrears: overdue, instalmentReviewHref }
	});
	const apiAnalysis = (await runOperation(
		db,
		reader,
		operationByName.get('get_analysis')!,
		{}
	)) as Record<string, unknown>;
	expect(apiAnalysis.arrears).toBe(overdue);
	expect('instalmentReviewHref' in apiAnalysis).toBe(false);
	expect(apiAnalysis.instalmentReview).toBe(instalmentReviewHref ? true : undefined);
	return detail;
}

async function rentReminders(user = viewer) {
	const result = (await outcome(() => tasks(routeEvent(db, { user })))) as {
		data: { reminders: Reminder[] };
	};
	return result.data.reminders.filter((row) => row.kind === 'arrears');
}

describe('instalment reviews in rent summaries', () => {
	it('keeps a zero review visible without a bank account and clears it on resolution', async () => {
		const otherTenant = await seedTenant(db, 'a');
		const { unitId: otherUnit, propertyId: otherProperty } = await seedUnit(db, 'a');
		const settledLease = await seedLease(db, 'a', otherUnit, {
			tenantIds: [otherTenant],
			startDate: '2026-03-01'
		});
		await createPayment(db, contextA, {
			leaseId: settledLease,
			date: '2026-03-02',
			source: 'manual',
			amount: 80000
		});
		await dispute(leaseId);
		await summaries(0, review(leaseId));
		const filtered = (await outcome(() =>
			analysisPage(routeEvent(db, { user: viewer, url: `/auswertung?objekt=${otherProperty}` }))
		)) as { data: Record<string, unknown> };
		expect(filtered.data).toMatchObject({ arrears: 0, instalmentReviewHref: null });
		expect(filtered.data.instalmentReview).toBeUndefined();
		const apiFiltered = (await runOperation(db, reader, operationByName.get('get_analysis')!, {
			propertyId: otherProperty
		})) as Record<string, unknown>;
		expect(apiFiltered.arrears).toBe(0);
		expect(apiFiltered.instalmentReview).toBeUndefined();
		expect(await rentReminders()).toEqual([
			{
				id: `instalment:${leaseId}`,
				kind: 'arrears',
				title: expect.stringContaining('Ratenvereinbarung prüfen'),
				detail: expect.stringMatching(/Vorläufiger Rückstand 0,00\s€/),
				href: review(leaseId)
			}
		]);
		expect(await rentReminders({ ...ownerA, accountId: 'b', id: 'user-b' })).toEqual([]);
		const { agreements, revision } = await leaseLedger(db, 'a', leaseId, day);
		expect(
			await recordAgreement(db, contextA, leaseId, {
				confirmed: true,
				revision,
				agreementId: agreements[0].id
			})
		).toBeUndefined();
		await summaries(80000, null);
		expect((await rentReminders()).some((row) => row.id.startsWith('instalment:'))).toBe(false);
	});

	it('keeps the other debt in mixed totals and counts each lease once on Aufgaben', async () => {
		await dispute(leaseId);
		const older = await seedLease(db, 'a', unitId, {
			tenantIds: [tenantId],
			startDate: '2026-02-01',
			endDate: '2026-02-28'
		});
		await createPayment(db, contextA, {
			leaseId: older,
			date: day,
			source: 'manual',
			amount: 5000
		});
		await createBankAccount(db, contextA, {
			name: 'Miete',
			iban: 'DE02120300000000202051',
			bic: null,
			holder: 'Erika'
		});
		await summaries(75000, review(leaseId));
		vi.setSystemTime(new Date('2026-03-25T12:00:00Z'));
		expect(await summaries(105000, review(leaseId))).toMatchObject({
			data: {
				dossier: {
					leases: expect.arrayContaining([
						expect.objectContaining({ id: leaseId, overdue: 30000, instalmentReview: true }),
						expect.objectContaining({ id: older, overdue: 75000, instalmentReview: false })
					])
				}
			}
		});
		expect(await rentReminders()).toMatchObject([
			{ href: review(leaseId), detail: expect.stringMatching(/Vorläufiger Rückstand 300,00\s€/) },
			{
				id: 'arrears',
				title: expect.stringMatching(/bei 1\sMietvertrag$/),
				amount: 75000,
				href: filter
			}
		]);
	});

	it('links several reviews to the filter that also includes ended leases', async () => {
		const older = await seedLease(db, 'a', unitId, {
			tenantIds: [tenantId],
			startDate: '2026-02-01',
			endDate: '2026-02-28'
		});
		await dispute(older);
		await dispute(leaseId);
		await summaries(0, filter);
		expect((await rentReminders()).map((row) => row.href).sort()).toEqual(
			[review(older), review(leaseId)].sort()
		);
		expect(
			await outcome(() => balances(routeEvent(db, { url: filter, user: viewer })))
		).toMatchObject({
			data: {
				rows: [
					{ leaseId, instalmentReview: true },
					{ leaseId: older, instalmentReview: true }
				]
			}
		});
		const endedLease = (await getLease(db, 'a', older))!;
		expect(
			await outcome(() =>
				leaseOverview(
					routeEvent(db, {
						user: viewer,
						params: { id: older },
						url: `/vertraege/${older}`,
						parent: { lease: endedLease }
					})
				)
			)
		).toMatchObject({
			data: { instalmentActive: true, instalmentReview: true, overdue: 0 }
		});
		expect(
			await outcome(() =>
				turnover(
					routeEvent(db, {
						user: viewer,
						params: { id: older },
						url: `/vertraege/${older}/mieterwechsel`,
						parent: { lease: endedLease }
					})
				)
			)
		).toMatchObject({
			data: { instalmentReview: true }
		});
		const profitability = await loadLeaseProfitability(db, 'a', {
			window: 'last12',
			propertyId: null,
			today: day
		});
		expect(profitability.totals.instalmentReview).toBe(true);
		expect(profitability.leases).toEqual(
			expect.arrayContaining([
				expect.objectContaining({ leaseId: older, overdueToday: 0, instalmentReview: true }),
				expect.objectContaining({ leaseId, overdueToday: 0, instalmentReview: true })
			])
		);
	});
});
