import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Database } from './db';
import { auditLog, leases, outbox } from './db/schema';
import { and, eq } from 'drizzle-orm';
import { getLease } from './leases';
import { notifyTenantOfPortalUpdate, portalTenantEmail, portalUpdateMail } from './portal-mail';
import { createPortalLink } from './tenant-portal';
import { contextA, seedLease, seedTenant, seedUnit, testDatabase } from './testing';

const env = vi.hoisted(() => ({
	MAIL_TRANSPORT: 'outbox' as 'outbox' | 'resend' | 'console',
	MAIL_API_KEY: 're_test',
	MAIL_FROM: 'mietkartei <noreply@mietkartei.de>'
}));
vi.mock('$app/env/private', async (importOriginal) => ({
	...(await importOriginal<Record<string, unknown>>()),
	get MAIL_TRANSPORT() {
		return env.MAIL_TRANSPORT;
	},
	get MAIL_API_KEY() {
		return env.MAIL_API_KEY;
	},
	get MAIL_FROM() {
		return env.MAIL_FROM;
	}
}));

let db: Database;
let leaseId: string;
let token: string;

beforeEach(async () => {
	vi.useFakeTimers({ toFake: ['Date'] });
	vi.setSystemTime(new Date('2026-11-27T10:00:00Z'));
	env.MAIL_TRANSPORT = 'outbox';
	env.MAIL_API_KEY = 're_test';
	db = await testDatabase();
	const { unitId } = await seedUnit(db, 'a');
	const contactId = await seedTenant(db, 'a', {
		firstName: 'Lena',
		lastName: 'Vogt',
		email: 'lena@example.org'
	});
	leaseId = await seedLease(db, 'a', unitId, {
		tenantIds: [contactId],
		startDate: '2024-03-01',
		endDate: '2027-02-28'
	});
	({ token } = await createPortalLink(db, contextA, (await getLease(db, 'a', leaseId))!));
});

afterEach(() => {
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
	vi.useRealTimers();
});

describe('portal mail helpers', () => {
	it('builds minimal privacy-preserving mails without secrets or amounts', () => {
		for (const kind of ['reply', 'document', 'receipt'] as const) {
			const mail = portalUpdateMail('tenant@example.org', kind);
			expect(mail.to).toBe('tenant@example.org');
			expect(mail.subject).toContain('Mieterportal');
			expect(mail.text).toContain('bestehenden Mieterportal-Link');
			expect(mail.text).not.toContain('http://');
			expect(mail.text).not.toContain('https://');
			expect(mail.text).not.toContain('€');
			expect(mail.html).toContain('weder Ihren persönlichen Portal-Link');
		}
	});

	it('prefers contact tenant emails and skips blanks', () => {
		expect(
			portalTenantEmail([
				{
					salutation: null,
					firstName: 'A',
					lastName: 'One',
					email: 'other@example.org',
					isContact: false,
					isMainTenant: true
				},
				{
					salutation: null,
					firstName: 'B',
					lastName: 'Two',
					email: ' contact@example.org ',
					isContact: true,
					isMainTenant: true
				}
			])
		).toBe('contact@example.org');
		expect(
			portalTenantEmail([
				{
					salutation: null,
					firstName: 'C',
					lastName: 'Three',
					email: 'not-an-email',
					isContact: true,
					isMainTenant: true
				},
				{
					salutation: null,
					firstName: 'D',
					lastName: 'Four',
					email: '   ',
					isContact: false,
					isMainTenant: true
				},
				{
					salutation: null,
					firstName: 'E',
					lastName: 'Five',
					email: 'valid@example.org',
					isContact: false,
					isMainTenant: true
				}
			])
		).toBe('valid@example.org');
		expect(
			portalTenantEmail([
				{
					salutation: null,
					firstName: 'F',
					lastName: 'Six',
					email: 'bad@localhost',
					isContact: true,
					isMainTenant: true
				}
			])
		).toBeNull();
	});

	it('sends an alert and records an audit entry without leaking the token or address', async () => {
		expect(await notifyTenantOfPortalUpdate(db, contextA, leaseId, 'reply')).toBe('sent');
		const sent = await db.select().from(outbox);
		expect(sent).toHaveLength(1);
		expect(sent[0].to).toBe('lena@example.org');
		expect(sent[0].text).not.toContain(token);
		const log = await db
			.select()
			.from(auditLog)
			.where(and(eq(auditLog.entity, 'tenant_portal'), eq(auditLog.entityId, leaseId)));
		expect(log).toHaveLength(1);
		expect(log[0].summary).toContain('per E-Mail gesendet');
		expect(log[0].summary).not.toContain('lena@example.org');
		expect(log[0].summary).not.toContain(token);
	});

	it('skips when transport is unconfigured, portal is expired, or tenant has no email', async () => {
		env.MAIL_TRANSPORT = 'console';
		expect(await notifyTenantOfPortalUpdate(db, contextA, leaseId, 'document')).toBe('skipped');
		env.MAIL_TRANSPORT = 'resend';
		env.MAIL_API_KEY = '';
		expect(await notifyTenantOfPortalUpdate(db, contextA, leaseId, 'document')).toBe('skipped');
		env.MAIL_TRANSPORT = 'outbox';
		await db.update(leases).set({ endDate: '2025-01-01' }).where(eq(leases.id, leaseId));
		expect(await notifyTenantOfPortalUpdate(db, contextA, leaseId, 'receipt')).toBe('skipped');
		expect(await db.select().from(outbox)).toEqual([]);

		const { unitId } = await seedUnit(db, 'a');
		const noEmailLease = await seedLease(db, 'a', unitId, { startDate: '2024-03-01' });
		await createPortalLink(db, contextA, (await getLease(db, 'a', noEmailLease))!);
		expect(await notifyTenantOfPortalUpdate(db, contextA, noEmailLease, 'reply')).toBe('skipped');
	});

	it('returns failed without logging a send when the mail provider errors', async () => {
		env.MAIL_TRANSPORT = 'resend';
		env.MAIL_API_KEY = 're_test';
		vi.spyOn(console, 'error').mockImplementation(() => {});
		vi.stubGlobal('fetch', async () => new Response('down', { status: 503 }));
		expect(await notifyTenantOfPortalUpdate(db, contextA, leaseId, 'receipt')).toBe('failed');
		expect(
			await db
				.select()
				.from(auditLog)
				.where(and(eq(auditLog.entity, 'tenant_portal'), eq(auditLog.entityId, leaseId)))
		).toEqual([]);
	});
});
