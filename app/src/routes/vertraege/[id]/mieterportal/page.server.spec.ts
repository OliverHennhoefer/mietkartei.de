import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Database } from '#lib/server/db/index.ts';
import {
	auditLog,
	documents,
	leases,
	meterReadings,
	tenantPortals
} from '#lib/server/db/schema.ts';
import { storeDocument } from '#lib/server/documents.ts';
import { getLease } from '#lib/server/leases.ts';
import { createMeter } from '#lib/server/operating-costs.ts';
import { enforceRole } from '#lib/server/roles.ts';
import { openPortal, reportDamage, reportMeterReading } from '#lib/server/tenant-portal.ts';
import {
	contextA,
	memoryStorage,
	outcome,
	ownerA,
	routeEvent,
	seedLease,
	seedUnit,
	testDatabase
} from '#lib/server/testing.ts';
import { load as guestPortal } from '../../../mieterportal/[token]/+page.server';
import { actions, load } from './+page.server';

const storage = { current: memoryStorage() };
vi.mock('#lib/server/storage/index.ts', async (original) => ({
	...(await original<typeof import('#lib/server/storage/index.ts')>()),
	getStorage: async () => storage.current
}));

let db: Database;
let leaseId: string;
let meterId: string;

beforeEach(async () => {
	vi.useFakeTimers({ toFake: ['Date'] });
	vi.setSystemTime(new Date('2026-11-27T10:00:00Z'));
	storage.current = memoryStorage();
	db = await testDatabase();
	const { propertyId, unitId } = await seedUnit(db, 'a');
	leaseId = await seedLease(db, 'a', unitId, { startDate: '2024-03-01', endDate: '2027-02-28' });
	const meter = await createMeter(db, contextA, propertyId, {
		unitId,
		kind: 'electricity',
		serialNumber: 'S-9',
		unit: 'kWh',
		location: null,
		installedAt: null
	});
	if (!meter.ok) throw new Error(meter.reason);
	meterId = meter.id;
});

afterEach(() => {
	vi.useRealTimers();
});

async function run(
	handler: (event: never) => unknown,
	options: Parameters<typeof routeEvent>[1] = {}
) {
	const lease = await getLease(db, 'a', leaseId);
	return outcome(() =>
		handler(
			routeEvent(db, {
				params: { id: leaseId },
				url: `/vertraege/${leaseId}/mieterportal`,
				parent: { lease },
				...options
			})
		)
	);
}

describe('/vertraege/[id]/mieterportal', () => {
	it('allows a link through the last Berlin day and refuses a stale replacement without losing the old link', async () => {
		vi.setSystemTime(new Date('2028-02-27T12:00:00Z'));
		expect(await run(load)).toMatchObject({
			data: { link: null, openUntil: '2028-02-28', expiryNotice: null }
		});
		expect(await run(actions.link)).toMatchObject({ data: { linkUrl: expect.any(String) } });

		vi.setSystemTime(new Date('2028-02-28T22:59:59Z'));
		const created = (await run(actions.link)) as { data: { linkUrl: string } };
		const token = created.data.linkUrl.split('/').pop()!;
		expect(await openPortal(db, token)).toBeDefined();
		expect(await run(load)).toMatchObject({ data: { expiryNotice: null } });
		const stored = await db.select().from(tenantPortals);
		const audit = () => db.select().from(auditLog).where(eq(auditLog.entity, 'tenant_portal'));
		const before = await audit();

		vi.setSystemTime(new Date('2028-02-28T23:00:00Z'));
		const expiryNotice = expect.stringContaining('28.02.2028');
		expect(await run(actions.link)).toEqual({ fail: 409, data: { expiryNotice } });
		expect(await db.select().from(tenantPortals)).toEqual(stored);
		expect(await audit()).toEqual(before);
		expect(await run(load)).toMatchObject({
			data: { link: { createdAt: expect.any(Date) }, expiryNotice }
		});
		expect(
			await outcome(() => guestPortal(routeEvent(db, { user: null, params: { token } })))
		).toEqual({ data: { state: 'invalid' } });

		expect(await run(actions.revoke)).toEqual({ data: { revoked: true } });
		expect(await run(load)).toMatchObject({ data: { link: null, expiryNotice } });
		expect(await db.select().from(tenantPortals)).toHaveLength(0);
		expect(await audit()).toContainEqual(
			expect.objectContaining({ action: 'delete', entityId: stored[0].id })
		);
	});

	it('checks the current lease before issuing a first link, even when the form had no end date', async () => {
		await db.update(leases).set({ endDate: null }).where(eq(leases.id, leaseId));
		const lease = await getLease(db, 'a', leaseId);
		expect(await run(load)).toMatchObject({
			data: { openUntil: null, expiryNotice: null, link: null }
		});
		await db.update(leases).set({ endDate: '2025-07-15' }).where(eq(leases.id, leaseId));
		const expiryNotice = expect.stringContaining('15.07.2026');
		expect(await run(actions.link, { parent: { lease } })).toEqual({
			fail: 409,
			data: { expiryNotice }
		});
		expect(await run(load)).toMatchObject({ data: { link: null, expiryNotice } });
		expect(await db.select().from(tenantPortals)).toHaveLength(0);
		expect(await db.select().from(auditLog).where(eq(auditLog.entity, 'tenant_portal'))).toEqual(
			[]
		);
	});

	it('keeps the expiry private to the account and denies viewer writes', async () => {
		vi.setSystemTime(new Date('2028-02-29T10:00:00Z'));
		const foreign = { ...ownerA, id: 'user-b', accountId: 'b' };
		for (const action of ['link', 'revoke']) {
			expect(await run(actions[action], { user: null })).toEqual({ redirect: '/anmelden' });
			expect(await run(actions[action], { user: foreign })).toMatchObject({ error: 404 });
			const event = routeEvent(db, {
				user: { ...ownerA, role: 'viewer' },
				url: `/vertraege/${leaseId}/mieterportal?/${action}`,
				form: {}
			});
			expect(await outcome(() => enforceRole(event))).toMatchObject({ error: 403 });
		}
	});

	it('creates a link shown once, which opens the portal, and revokes it', async () => {
		const created = (await run(actions.link)) as { data: { linkUrl: string } };
		expect(created.data.linkUrl).toMatch(/^http:\/\/localhost\/mieterportal\/[\w-]{43}$/);
		const token = created.data.linkUrl.split('/').pop()!;
		expect(await openPortal(db, token)).toBeDefined();
		expect(await run(load)).toMatchObject({
			data: { link: { createdAt: expect.any(Date) }, openUntil: '2028-02-28' }
		});
		expect(await run(actions.revoke)).toEqual({ data: { revoked: true } });
		expect(await openPortal(db, token)).toBeUndefined();
		expect(await run(actions.link, { params: { id: 'other' } })).toEqual({
			error: 404,
			message: 'Diesen Mietvertrag gibt es nicht.'
		});
		expect(await run(actions.revoke, { params: { id: 'other' } })).toMatchObject({ error: 404 });
	});

	it('keeps shared documents, damage reports and reported readings available to the landlord after expiry', async () => {
		const stored = await storeDocument(db, contextA, {
			name: 'Hausordnung.pdf',
			mimeType: 'application/pdf',
			bytes: new TextEncoder().encode('%PDF-1.7'),
			links: { leaseId }
		});
		if (!stored.ok) throw new Error(stored.reason);
		expect(await run(actions.share, { form: { documentId: stored.id, shared: '1' } })).toEqual({
			data: { shared: true }
		});
		expect((await db.select({ shared: documents.sharedWithTenant }).from(documents))[0]).toEqual({
			shared: true
		});
		expect(await run(actions.share, { form: { documentId: 'x', shared: '1' } })).toMatchObject({
			error: 404
		});
		expect(await run(actions.share, { form: {} })).toMatchObject({ error: 400 });

		const access = (await openPortal(
			db,
			((await run(actions.link)) as { data: { linkUrl: string } }).data.linkUrl.split('/').pop()!
		))!;
		const reading = { meterId, readAt: '2026-11-26', value: 4711, note: null, photo: null };
		await reportMeterReading(db, access, reading);
		await reportMeterReading(db, access, { ...reading, value: 4712 });
		await reportDamage(db, access, {
			title: 'Tür',
			description: 'klemmt',
			reporter: 'Lena',
			phone: null,
			photos: []
		});
		vi.setSystemTime(new Date('2028-02-29T10:00:00Z'));
		expect(await run(actions.link)).toMatchObject({ fail: 409 });
		const page = (await run(load)) as {
			data: { meterReports: { id: string }[]; damages: unknown[]; documents: unknown[] };
		};
		expect(page.data.damages).toHaveLength(1);
		expect(page.data.documents).toMatchObject([{ shared: true, fromTenant: false }]);
		const [first, second] = page.data.meterReports;
		expect(await run(actions.accept, { form: { reportId: first.id } })).toEqual({
			data: { accepted: true }
		});
		expect(await db.select({ value: meterReadings.value }).from(meterReadings)).toEqual([
			{ value: 4711 }
		]);
		expect(await run(actions.accept, { form: { reportId: second.id } })).toMatchObject({
			fail: 400,
			data: { reportId: second.id, message: expect.stringContaining('schon einen Zählerstand') }
		});
		expect(await run(actions.accept, { form: { reportId: 'gone' } })).toMatchObject({ error: 404 });
		expect(await run(actions.accept, { form: {} })).toMatchObject({ error: 400 });
		expect(await run(actions.discard, { form: { reportId: second.id } })).toEqual({
			data: { discarded: true }
		});
		expect(await run(actions.discard, { form: { reportId: second.id } })).toMatchObject({
			error: 404
		});
		expect(await run(actions.discard, { form: {} })).toMatchObject({ error: 400 });
	});
});
