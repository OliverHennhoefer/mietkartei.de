import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Database } from './db';
import { accounts, auditLog, documents, inboundEmailInboxes } from './db/schema';
import { deleteWithDependents } from './db/dependents';
import { runBatch } from './db/batch';
import {
	createOrRotateInboundInbox,
	generateInboundToken,
	getInboundInbox,
	ingestInboundEmail,
	readBodyWithLimit,
	revokeInboundInbox,
	updateInboundInboxDefaults,
	verifyInboundSecret
} from './inbound-email';
import {
	contextA,
	contextB,
	integrityProblems,
	memoryStorage,
	seedUnit,
	testDatabase
} from './testing';
import { properties } from './db/schema';

const env = vi.hoisted(() => ({
	INBOUND_EMAIL_SECRET: 'test-inbound-secret',
	INBOUND_EMAIL_DOMAIN: 'eingang.mietkartei.de',
	STRIPE_SECRET_KEY: '',
	STRIPE_PRICE_ID: '',
	BILLING_REQUIRED: false
}));
vi.mock('$app/env/private', async (importOriginal) => {
	const actual = await importOriginal<Record<string, unknown>>();
	return new Proxy(actual, {
		get: (target, name: string) => (name in env ? env[name as keyof typeof env] : target[name])
	});
});

const PDF_BYTES = new TextEncoder().encode('%PDF-1.4\n1 0 obj\n<<>>\nendobj\n%%EOF\n');

let db: Database;

beforeEach(async () => {
	db = await testDatabase();
	env.INBOUND_EMAIL_SECRET = 'test-inbound-secret';
	env.INBOUND_EMAIL_DOMAIN = 'eingang.mietkartei.de';
	env.STRIPE_SECRET_KEY = '';
	env.STRIPE_PRICE_ID = '';
	env.BILLING_REQUIRED = false;
});

describe('inbound-email helpers', () => {
	it('generates 40-char lowercase hex tokens and verifies bearer secrets in constant time', async () => {
		const token = generateInboundToken();
		expect(token).toMatch(/^[0-9a-f]{40}$/);

		expect(
			await verifyInboundSecret(
				new Request('https://x/api/inbound-email', {
					headers: { authorization: 'Bearer test-inbound-secret' }
				})
			)
		).toBe(true);
		expect(
			await verifyInboundSecret(
				new Request('https://x/api/inbound-email', {
					headers: { authorization: 'Bearer wrong' }
				})
			)
		).toBe(false);
		expect(await verifyInboundSecret(new Request('https://x/api/inbound-email'))).toBe(false);
		expect(await verifyInboundSecret(new Request('https://x/api/inbound-email'), '')).toBe(false);
	});

	it('enforces body size limits on both declared length and streamed bytes', async () => {
		const empty = new Request('https://x', { method: 'POST' });
		expect((await readBodyWithLimit(empty, 10))!.byteLength).toBe(0);

		const badLength = new Request('https://x', {
			method: 'POST',
			headers: { 'content-length': 'invalid' },
			body: 'ok'
		});
		expect(new TextDecoder().decode((await readBodyWithLimit(badLength, 10))!)).toBe('ok');

		const small = new Request('https://x', { method: 'POST', body: 'hello' });
		expect(new TextDecoder().decode((await readBodyWithLimit(small, 10))!)).toBe('hello');

		const tooLargeDeclared = new Request('https://x', {
			method: 'POST',
			headers: { 'content-length': '100' },
			body: 'hello'
		});
		expect(await readBodyWithLimit(tooLargeDeclared, 10)).toBeNull();

		const stream = new ReadableStream<Uint8Array>({
			start(controller) {
				controller.enqueue(new Uint8Array(6));
				controller.enqueue(new Uint8Array(6));
				controller.close();
			}
		});
		const tooLargeStream = new Request('https://x', {
			method: 'POST',
			body: stream,
			// @ts-expect-error duplex required by undici for ReadableStream request body
			duplex: 'half'
		});
		expect(await readBodyWithLimit(tooLargeStream, 10)).toBeNull();
	});
});

describe('inbound email inbox lifecycle & ingestion', () => {
	it('creates, updates defaults, rotates while keeping defaults & stats, and revokes', async () => {
		const { propertyId } = await seedUnit(db, 'a');
		const { propertyId: propertyB } = await seedUnit(db, 'b');
		const storage = memoryStorage();

		expect(await getInboundInbox(db, 'a')).toBeNull();
		expect(
			await updateInboundInboxDefaults(db, contextA, {
				defaultPropertyId: null,
				defaultCategory: 'Rechnung'
			})
		).toEqual({ ok: false, reason: 'missing' });

		expect(
			await createOrRotateInboundInbox(db, contextA, { defaultPropertyId: propertyB })
		).toEqual({ ok: false, reason: 'unknown-property' });
		expect(
			await createOrRotateInboundInbox(db, contextA, { defaultCategory: 'bad\nline' })
		).toEqual({ ok: false, reason: 'invalid-category' });

		const created = await createOrRotateInboundInbox(db, contextA);
		expect(created.ok).toBe(true);
		if (!created.ok) return;
		expect(created.address).toBe(`belege+${created.token}@eingang.mietkartei.de`);

		// Plaintext token is never stored in DB.
		const [row] = await db.select().from(inboundEmailInboxes);
		expect(row.tokenHash).not.toBe(created.token);
		expect(row.tokenHash).toHaveLength(64);

		expect(
			await updateInboundInboxDefaults(db, contextA, {
				defaultPropertyId: propertyB,
				defaultCategory: null
			})
		).toEqual({ ok: false, reason: 'unknown-property' });
		expect(
			await updateInboundInboxDefaults(db, contextA, {
				defaultPropertyId: null,
				defaultCategory: 'bad\nline'
			})
		).toEqual({ ok: false, reason: 'invalid-category' });
		expect(
			await updateInboundInboxDefaults(db, contextA, {
				defaultPropertyId: propertyId,
				defaultCategory: 'Rechnung'
			})
		).toEqual({ ok: true });

		const now = new Date('2026-06-01T10:00:00Z');
		const ingested = await ingestInboundEmail(
			db,
			{
				to: [created.address!],
				attachments: [
					{ filename: 'Stromrechnung.pdf', contentType: 'application/pdf', bytes: PDF_BYTES }
				],
				skipped: 1
			},
			{ storage, now }
		);
		expect(ingested).toEqual({ ok: true, stored: 1, skipped: 1 });

		const [doc] = await db.select().from(documents);
		expect(doc).toMatchObject({
			accountId: 'a',
			name: 'Stromrechnung.pdf',
			propertyId,
			category: 'Rechnung'
		});

		const rotated = await createOrRotateInboundInbox(db, contextA);
		expect(rotated.ok).toBe(true);
		if (!rotated.ok) return;
		expect(rotated.token).not.toBe(created.token);

		// Old address is rejected immediately.
		expect(
			await ingestInboundEmail(
				db,
				{ to: [created.address!], attachments: [], skipped: 0 },
				{ storage }
			)
		).toEqual({ ok: false, status: 404, reason: 'unknown-inbox' });

		const afterRotate = await getInboundInbox(db, 'a');
		expect(afterRotate).toMatchObject({
			defaultPropertyId: propertyId,
			defaultCategory: 'Rechnung',
			receivedCount: 1,
			lastReceivedAt: now
		});

		// Deleting the default property clears defaultPropertyId instead of blocking deletion.
		await runBatch(db, deleteWithDependents(db, properties, eq(properties.id, propertyId)));
		expect((await getInboundInbox(db, 'a'))?.defaultPropertyId).toBeNull();
		expect(await integrityProblems(db)).toEqual([]);

		// Empty-default inbox puts attachments into Dokumente -> Posteingang.
		expect(
			await ingestInboundEmail(
				db,
				{
					to: [rotated.address!],
					attachments: [
						{ filename: 'Wasser.pdf', contentType: 'application/pdf', bytes: PDF_BYTES },
						{ filename: 'Gas.pdf', contentType: 'application/pdf', bytes: PDF_BYTES }
					],
					skipped: 0
				},
				{ storage }
			)
		).toEqual({ ok: true, stored: 2, skipped: 0 });
		expect((await getInboundInbox(db, 'a'))?.receivedCount).toBe(3);

		// Revoking removes the inbox immediately.
		expect(await revokeInboundInbox(db, contextB)).toBe(false);
		expect(await revokeInboundInbox(db, contextA)).toBe(true);
		expect(await revokeInboundInbox(db, contextA)).toBe(false);

		const logs = await db
			.select({ entity: auditLog.entity, summary: auditLog.summary })
			.from(auditLog)
			.where(eq(auditLog.entity, 'inbound_email_inbox'));
		expect(logs.map((l) => l.summary)).toEqual(
			expect.arrayContaining([
				'E-Mail-Eingangsadresse eingerichtet',
				'Standardwerte für den E-Mail-Eingang geändert',
				'1 Dokument per E-Mail empfangen',
				'Neue E-Mail-Eingangsadresse erzeugt',
				'2 Dokumente per E-Mail empfangen',
				'E-Mail-Eingangsadresse widerrufen'
			])
		);
	});

	it('refuses ingestion for unknown recipients and read-only expired accounts', async () => {
		const storage = memoryStorage();
		expect(
			await ingestInboundEmail(
				db,
				{ to: ['invalid@example.org'], attachments: [], skipped: 0 },
				{ storage }
			)
		).toEqual({ ok: false, status: 404, reason: 'unknown-inbox' });

		const created = await createOrRotateInboundInbox(db, contextA);
		if (!created.ok) throw new Error('expected ok');
		env.STRIPE_SECRET_KEY = 'sk_test';
		env.STRIPE_PRICE_ID = 'price_test';
		env.BILLING_REQUIRED = true;
		await db.update(accounts).set({ subscriptionStatus: 'canceled' }).where(eq(accounts.id, 'a'));

		expect(
			await ingestInboundEmail(
				db,
				{
					to: [created.address!],
					attachments: [{ filename: 'r.pdf', contentType: 'application/pdf', bytes: PDF_BYTES }],
					skipped: 0
				},
				{ storage }
			)
		).toEqual({ ok: false, status: 403, reason: 'read-only' });
		expect(await db.select().from(documents)).toHaveLength(0);
	});

	it('retries without defaultPropertyId on concurrent unknown-link, skips failed stores, and skips audit when stored is 0', async () => {
		const { propertyId } = await seedUnit(db, 'a');
		const storage = memoryStorage();
		const created = await createOrRotateInboundInbox(db, contextA, {
			defaultPropertyId: propertyId,
			defaultCategory: 'Rechnung'
		});
		if (!created.ok) throw new Error('expected ok');

		const emptyResult = await ingestInboundEmail(
			db,
			{ to: [created.address!], attachments: [], skipped: 2 },
			{ storage }
		);
		expect(emptyResult).toEqual({ ok: true, stored: 0, skipped: 2 });
		expect((await getInboundInbox(db, 'a'))?.receivedCount).toBe(0);

		const docs = await import('./documents');
		const spy = vi
			.spyOn(docs, 'storeDocument')
			.mockResolvedValueOnce({ ok: false, reason: 'unknown-link' });
		try {
			const retried = await ingestInboundEmail(
				db,
				{
					to: [created.address!],
					attachments: [
						{ filename: 'fallback.pdf', contentType: 'application/pdf', bytes: PDF_BYTES }
					],
					skipped: 0
				},
				{ storage }
			);
			expect(retried).toEqual({ ok: true, stored: 1, skipped: 0 });
			expect(spy).toHaveBeenCalledTimes(2);
		} finally {
			spy.mockRestore();
		}

		const quotaSpy = vi
			.spyOn(docs, 'storeDocument')
			.mockResolvedValueOnce({ ok: false, reason: 'quota' });
		try {
			const skippedRes = await ingestInboundEmail(
				db,
				{
					to: [created.address!],
					attachments: [{ filename: 'full.pdf', contentType: 'application/pdf', bytes: PDF_BYTES }],
					skipped: 0
				},
				{ storage }
			);
			expect(skippedRes).toEqual({ ok: true, stored: 0, skipped: 1 });
		} finally {
			quotaSpy.mockRestore();
		}
	});
});
