import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Database } from '#lib/server/db/index.ts';
import {
	auditLog,
	documents,
	leases,
	meterReadings,
	outbox,
	statementInquiries,
	statementResults,
	tenantPortals
} from '#lib/server/db/schema.ts';
import { storeDocument } from '#lib/server/documents.ts';
import { getLease } from '#lib/server/leases.ts';
import { createMeter } from '#lib/server/operating-costs.ts';
import { enforceRole } from '#lib/server/roles.ts';
import { approveStatement, createStatement, setDelivered } from '#lib/server/statements.ts';
import { openPortal, reportDamage, reportMeterReading } from '#lib/server/tenant-portal.ts';
import {
	contextA,
	memoryStorage,
	outcome,
	ownerA,
	routeEvent,
	seedCostItem,
	seedLease,
	seedTenant,
	seedUnit,
	testDatabase
} from '#lib/server/testing.ts';
import { load as guestPortal } from '../../../mieterportal/[token]/+page.server';
import { actions, load } from './+page.server';

const mailEnv = vi.hoisted(() => ({
	DEMO: false,
	MAIL_TRANSPORT: 'outbox' as 'outbox' | 'resend' | 'console',
	MAIL_API_KEY: 're_unit',
	MAIL_FROM: 'mietkartei <noreply@mietkartei.de>'
}));
vi.mock('$app/env/private', async (importOriginal) => ({
	...(await importOriginal<Record<string, unknown>>()),
	get DEMO() {
		return mailEnv.DEMO;
	},
	get MAIL_TRANSPORT() {
		return mailEnv.MAIL_TRANSPORT;
	},
	get MAIL_API_KEY() {
		return mailEnv.MAIL_API_KEY;
	},
	get MAIL_FROM() {
		return mailEnv.MAIL_FROM;
	}
}));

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
	mailEnv.DEMO = false;
	mailEnv.MAIL_TRANSPORT = 'outbox';
	mailEnv.MAIL_API_KEY = 're_unit';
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

	it('sends opt-in privacy-preserving email alerts only when checked and configured', async () => {
		const { propertyId, unitId } = await seedUnit(db, 'a', { name: 'Wohnung Mail' });
		const tenantId = await seedTenant(db, 'a', {
			firstName: 'Max',
			lastName: 'Muster',
			email: 'max@example.org'
		});
		const mailLeaseId = await seedLease(db, 'a', unitId, {
			tenantIds: [tenantId],
			startDate: '2024-03-01',
			endDate: '2027-02-28'
		});
		const runMail = (
			handler: (event: never) => unknown,
			options: Parameters<typeof routeEvent>[1] = {}
		) =>
			getLease(db, 'a', mailLeaseId).then((lease) =>
				outcome(() =>
					handler(
						routeEvent(db, {
							params: { id: mailLeaseId },
							url: `/vertraege/${mailLeaseId}/mieterportal`,
							parent: { lease },
							...options
						})
					)
				)
			);

		// No active portal link yet -> canNotifyTenant is false.
		expect(await runMail(load)).toMatchObject({
			data: { canNotifyTenant: false, notifyEmail: null }
		});
		const linkRes = (await runMail(actions.link)) as { data: { linkUrl: string } };
		const token = linkRes.data.linkUrl.split('/').pop()!;
		expect(await runMail(load)).toMatchObject({
			data: { canNotifyTenant: true, notifyEmail: 'max@example.org' }
		});

		// Demo mode disables notification toggles even with outbox transport.
		mailEnv.DEMO = true;
		expect(await runMail(load)).toMatchObject({
			data: { canNotifyTenant: false, notifyEmail: null }
		});
		mailEnv.DEMO = false;

		// Console transport -> canNotifyTenant is false.
		mailEnv.MAIL_TRANSPORT = 'console';
		expect(await runMail(load)).toMatchObject({
			data: { canNotifyTenant: false, notifyEmail: null }
		});
		mailEnv.MAIL_TRANSPORT = 'outbox';

		// Sharing a document with notifyTenant unchecked sends nothing.
		const doc = await storeDocument(db, contextA, {
			name: 'Mietvertrag.pdf',
			mimeType: 'application/pdf',
			bytes: new TextEncoder().encode('%PDF-1.7'),
			links: { leaseId: mailLeaseId }
		});
		if (!doc.ok) throw new Error(doc.reason);
		expect(await runMail(actions.share, { form: { documentId: doc.id, shared: '1' } })).toEqual({
			data: { shared: true }
		});
		expect(await db.select().from(outbox)).toEqual([]);

		// Sharing with notifyTenant=1 sends a privacy-preserving alert, and repeating does not resend.
		await runMail(actions.share, { form: { documentId: doc.id, shared: '0' } });
		expect(
			await runMail(actions.share, { form: { documentId: doc.id, shared: '1', notifyTenant: '1' } })
		).toEqual({ data: { shared: true, documentId: doc.id, notified: true } });
		expect(
			await runMail(actions.share, { form: { documentId: doc.id, shared: '1', notifyTenant: '1' } })
		).toEqual({ data: { shared: true } });

		// Statement receipt and reply opt-in alerts.
		const itemId = await seedCostItem(db, 'a', propertyId);
		const receiptDoc = await storeDocument(db, contextA, {
			name: 'Rechnung.pdf',
			mimeType: 'application/pdf',
			bytes: new TextEncoder().encode('%PDF-1.7'),
			links: { propertyId, costItemId: itemId }
		});
		if (!receiptDoc.ok) throw new Error(receiptDoc.reason);
		const draft = await createStatement(db, contextA, {
			propertyId,
			periodStart: '2025-01-01',
			periodEnd: '2025-12-31'
		});
		if (!draft.ok) throw new Error(draft.message);
		await approveStatement(db, contextA, draft.id, { lateApprovalJustified: false, note: null });
		await setDelivered(db, contextA, draft.id, mailLeaseId, '2026-11-27');
		const [result] = await db.select().from(statementResults);
		expect(
			await runMail(actions.receipt, {
				form: { resultId: result.id, documentId: receiptDoc.id, shared: '1', notifyTenant: '1' }
			})
		).toEqual({ data: { receipt: receiptDoc.id, resultId: result.id, notified: true } });
		// Repeating the receipt share must not send a duplicate email.
		expect(
			await runMail(actions.receipt, {
				form: { resultId: result.id, documentId: receiptDoc.id, shared: '1', notifyTenant: '1' }
			})
		).toEqual({ data: { receipt: receiptDoc.id, resultId: result.id } });

		const inquiryId = crypto.randomUUID();
		await db.insert(statementInquiries).values({
			id: inquiryId,
			accountId: 'a',
			resultId: result.id,
			itemId,
			kind: 'question',
			reporter: 'Max',
			message: 'Geheime Rückfrage 999 €'
		});
		expect(
			await runMail(actions.reply, {
				form: { inquiryId, reply: 'Vertrauliche Antwort 123,45 €', notifyTenant: '1' }
			})
		).toEqual({ data: { replied: inquiryId, notified: true } });

		const mails = await db.select().from(outbox);
		expect(mails).toHaveLength(3);
		for (const sent of mails) {
			expect(sent.to).toBe('max@example.org');
			expect(sent.text).not.toContain(token);
			expect(sent.text).not.toContain('999 €');
			expect(sent.text).not.toContain('123,45 €');
		}

		// notifySkipped when mail transport is disabled on POST.
		mailEnv.MAIL_TRANSPORT = 'console';
		const doc2 = await storeDocument(db, contextA, {
			name: 'Zusatz.pdf',
			mimeType: 'application/pdf',
			bytes: new TextEncoder().encode('%PDF-1.7'),
			links: { leaseId: mailLeaseId }
		});
		if (!doc2.ok) throw new Error(doc2.reason);
		expect(
			await runMail(actions.share, {
				form: { documentId: doc2.id, shared: '1', notifyTenant: '1' }
			})
		).toEqual({ data: { shared: true, documentId: doc2.id, notifySkipped: true } });

		// notifyFailed when Resend rejects the request.
		mailEnv.MAIL_TRANSPORT = 'resend';
		mailEnv.MAIL_API_KEY = 're_test';
		vi.spyOn(console, 'error').mockImplementation(() => {});
		vi.stubGlobal('fetch', async () => new Response('down', { status: 500 }));
		const doc3 = await storeDocument(db, contextA, {
			name: 'Zusatz2.pdf',
			mimeType: 'application/pdf',
			bytes: new TextEncoder().encode('%PDF-1.7'),
			links: { leaseId: mailLeaseId }
		});
		if (!doc3.ok) throw new Error(doc3.reason);
		expect(
			await runMail(actions.share, {
				form: { documentId: doc3.id, shared: '1', notifyTenant: '1' }
			})
		).toEqual({ data: { shared: true, documentId: doc3.id, notifyFailed: true } });
		vi.unstubAllGlobals();
	});
});
