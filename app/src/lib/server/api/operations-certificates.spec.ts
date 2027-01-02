import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { accounts, instalmentAgreements, payments } from '../db/schema';
import type { ApiCaller } from '../api-keys';
import type { Database } from '../db';
import { GET as certificateRoute } from '../../../routes/vertraege/[id]/bescheinigungen/[art]/+server';
import {
	outcome,
	ownerA,
	routeEvent,
	seedLease,
	seedTenant,
	seedUnit,
	testDatabase
} from '../testing';
import { listTools } from './mcp';
import { operationByName } from './operations';
import { runOperation } from './request';

let db: Database;
let leaseId: string;
let endedLeaseId: string;
let foreignLeaseId: string;
const reader: ApiCaller = { user: ownerA, scope: 'read', keyId: 'key-a' };
const call = (name: string, input: Record<string, unknown>, caller = reader) =>
	runOperation(db, caller, operationByName.get(name)!, input);

beforeEach(async () => {
	vi.useFakeTimers({ toFake: ['Date'] });
	vi.setSystemTime(new Date('2026-10-01T10:00:00Z'));
	db = await testDatabase();
	await db
		.update(accounts)
		.set({
			landlordName: 'Erika Vermieter',
			street: 'Musterstraße 1',
			postalCode: '10115',
			city: 'Berlin'
		})
		.where(eq(accounts.id, 'a'));

	const { unitId } = await seedUnit(db, 'a');
	const tenantId = await seedTenant(db, 'a', { firstName: 'Max', lastName: 'Müller' });
	leaseId = await seedLease(db, 'a', unitId, {
		startDate: '2026-08-01',
		tenantIds: [tenantId]
	});

	const second = await seedUnit(db, 'a');
	endedLeaseId = await seedLease(db, 'a', second.unitId, {
		startDate: '2025-01-01',
		endDate: '2026-09-30',
		terminatedAt: '2026-06-25',
		terminatedBy: 'tenant',
		tenantIds: [tenantId]
	});

	const foreign = await seedUnit(db, 'b');
	foreignLeaseId = await seedLease(db, 'b', foreign.unitId);
});

afterEach(() => {
	vi.useRealTimers();
});

describe('landlord certificates API and route', () => {
	it('exposes get_lease_certificate via MCP and keeps download_lease_certificate_pdf REST-only', () => {
		const tools = listTools(reader).map((tool) => tool.name);
		expect(tools).toContain('get_lease_certificate');
		expect(tools).not.toContain('download_lease_certificate_pdf');
	});

	it('returns Wohnungsgeberbestätigung / Auszugsbestätigung preview and DIN 5008 PDF for residential leases only', async () => {
		const parking = await seedUnit(db, 'a');
		const parkingLeaseId = await seedLease(db, 'a', parking.unitId, {
			kind: 'parking',
			startDate: '2026-01-01'
		});
		await expect(
			call('get_lease_certificate', { id: parkingLeaseId, kind: 'wohnungsgeber' })
		).rejects.toMatchObject({ status: 404 });
		expect(
			await outcome(() =>
				certificateRoute(
					routeEvent(db, {
						params: { id: parkingLeaseId, art: 'wohnungsgeber' },
						url: `/vertraege/${parkingLeaseId}/bescheinigungen/wohnungsgeber`
					})
				)
			)
		).toMatchObject({ error: 404 });

		const preview = (await call('get_lease_certificate', {
			id: endedLeaseId,
			kind: 'wohnungsgeber',
			mode: 'auszug',
			moveDate: '2026-09-29',
			owner: false,
			ownerInfo: 'Eigentümer GmbH, Parkweg 1, 10115 Berlin',
			occupants: 'Lisa Müller'
		})) as { mode: string; pdfPath: string; text: string; subject: string };
		expect(preview).toMatchObject({
			mode: 'auszug',
			subject: 'Auszugsbestätigung'
		});
		expect(preview.pdfPath).toContain('mode=auszug');
		expect(preview.pdfPath).toContain('owner=false');
		expect(preview.pdfPath).toContain('moveDate=2026-09-29');
		expect(preview.pdfPath).toContain('ownerInfo=');
		expect(preview.pdfPath).toContain('occupants=Lisa');
		expect(preview.text).toContain('29.09.2026');
		expect(preview.text).toContain('Max Müller\nLisa Müller');
		expect(preview.text).toContain('Eigentümer GmbH, Parkweg 1, 10115 Berlin');
		expect(preview.text).not.toContain('§ 19 Abs. 3 BMG');

		const pdf = (await call('download_lease_certificate_pdf', {
			id: endedLeaseId,
			kind: 'wohnungsgeber',
			mode: 'auszug'
		})) as Response;
		expect(pdf.headers.get('Content-Type')).toBe('application/pdf');
		expect(new TextDecoder().decode((await pdf.arrayBuffer()).slice(0, 5))).toBe('%PDF-');

		const viaWeb = (await outcome(() =>
			certificateRoute(
				routeEvent(db, {
					params: { id: endedLeaseId, art: 'wohnungsgeber' },
					url: `/vertraege/${endedLeaseId}/bescheinigungen/wohnungsgeber?art=auszug&datum=2026-09-29&eigentuemer=0&eigentuemerName=Eigent%C3%BCmer&personen=Lisa`
				})
			)
		)) as { data: Response };
		expect(viaWeb.data.headers.get('Content-Type')).toBe('application/pdf');
	});

	it('computes Mietschuldenfreiheitsbescheinigung strictly up to asOf and rejects future dates', async () => {
		await expect(
			call('get_lease_certificate', {
				id: leaseId,
				kind: 'mietschuldenfreiheit',
				asOf: '2026-10-02'
			})
		).rejects.toMatchObject({ status: 400 });
		expect(
			await outcome(() =>
				certificateRoute(
					routeEvent(db, {
						params: { id: leaseId, art: 'mietschuldenfreiheit' },
						url: `/vertraege/${leaseId}/bescheinigungen/mietschuldenfreiheit?stichtag=2026-10-02`
					})
				)
			)
		).toMatchObject({ error: 400 });

		// Unpaid August/September/October rents exist => overdue > 0!
		const unpaid = (await call('get_lease_certificate', {
			id: leaseId,
			kind: 'mietschuldenfreiheit',
			asOf: '2026-10-01'
		})) as {
			debtFree: boolean;
			blocked: boolean;
			warnings: string[];
			ledger: { overdue: number };
			filename: string;
			pdfPath: string;
		};
		expect(unpaid.debtFree).toBe(false);
		expect(unpaid.blocked).toBe(true);
		expect(unpaid.ledger.overdue).toBeGreaterThan(0);
		expect(unpaid.warnings.length).toBeGreaterThan(0);
		expect(unpaid.filename).toContain('Zahlungsstand');
		expect(unpaid.pdfPath).toContain('asOf=2026-10-01');

		// Pay all charges on 2026-10-01 (3 * 800 EUR = 240000 cents).
		await db.insert(payments).values({
			accountId: 'a',
			leaseId,
			date: '2026-10-01',
			amount: 240000
		});
		// Strict asOf before the payment still sees August arrears!
		const earlier = (await call('get_lease_certificate', {
			id: leaseId,
			kind: 'mietschuldenfreiheit',
			asOf: '2026-09-15'
		})) as { debtFree: boolean; blocked: boolean; ledger: { overdue: number } };
		expect(earlier.debtFree).toBe(false);
		expect(earlier.blocked).toBe(true);
		expect(earlier.ledger.overdue).toBe(160000);

		const clean = (await call('get_lease_certificate', {
			id: leaseId,
			kind: 'mietschuldenfreiheit'
		})) as { debtFree: boolean; blocked: boolean; warnings: string[]; text: string };
		expect(clean.debtFree).toBe(true);
		expect(clean.blocked).toBe(false);
		expect(clean.warnings).toEqual([]);
		expect(clean.text).toContain('§ 397 BGB');
		expect(clean.text).not.toContain('pünktlich');

		// An unresolved instalment agreement blocks certifying debt-freedom even with 0 overdue.
		await db.insert(instalmentAgreements).values({
			accountId: 'a',
			leaseId,
			chargeId: 'synthetic-charge-id',
			rentMonth: '2026-09',
			chargeDueDate: '2026-09-03',
			startDate: '2026-09-05',
			chargeAmount: 99999,
			designatedAtStart: 0,
			amount: 99999,
			terms: [
				{ dueDate: '2026-10-15', amount: 50000 },
				{ dueDate: '2026-11-15', amount: 49999 }
			]
		});
		const review = (await call('get_lease_certificate', {
			id: leaseId,
			kind: 'mietschuldenfreiheit'
		})) as { debtFree: boolean; blocked: boolean; ledger: { instalmentReview: boolean } };
		expect(review.debtFree).toBe(false);
		expect(review.blocked).toBe(true);
		expect(review.ledger.instalmentReview).toBe(true);
	});

	it('returns Kündigungsbestätigung only for ended leases and isolates accounts', async () => {
		await expect(
			call('get_lease_certificate', { id: leaseId, kind: 'kuendigung' })
		).rejects.toMatchObject({ status: 404 });
		await expect(
			call('download_lease_certificate_pdf', { id: leaseId, kind: 'kuendigung' })
		).rejects.toMatchObject({ status: 404 });
		await expect(
			call('get_lease_certificate', { id: foreignLeaseId, kind: 'wohnungsgeber' })
		).rejects.toMatchObject({ status: 404 });

		const notice = (await call('get_lease_certificate', {
			id: endedLeaseId,
			kind: 'kuendigung'
		})) as { subject: string; text: string };
		expect(notice.subject).toBe('Kündigungsbestätigung zum 30.09.2026');
		expect(notice.text).toContain('Guten Tag');
		expect(notice.text).toContain('§ 545 BGB');
		expect(notice.text).toContain('Schlüsselrückgabe');

		expect(
			await outcome(() =>
				certificateRoute(
					routeEvent(db, {
						params: { id: endedLeaseId, art: 'unbekannt' },
						url: `/vertraege/${endedLeaseId}/bescheinigungen/unbekannt`
					})
				)
			)
		).toMatchObject({ error: 404 });
		expect(
			await outcome(() =>
				certificateRoute(
					routeEvent(db, {
						params: { id: leaseId, art: 'kuendigung' },
						url: `/vertraege/${leaseId}/bescheinigungen/kuendigung`
					})
				)
			)
		).toMatchObject({ error: 404 });
		expect(
			await outcome(() =>
				certificateRoute(
					routeEvent(db, {
						params: { id: leaseId, art: 'mietschuldenfreiheit' },
						url: `/vertraege/${leaseId}/bescheinigungen/mietschuldenfreiheit?stichtag=2026-10-01`
					})
				)
			)
		).toMatchObject({ data: expect.any(Response) });
	});
});
