import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { toBase64 } from '#lib/encoding.ts';
import type { Database } from '#lib/server/db/index.ts';
import { accounts, documents } from '#lib/server/db/schema.ts';
import { createOrRotateInboundInbox } from '#lib/server/inbound-email.ts';
import { contextA, memoryStorage, testDatabase } from '#lib/server/testing.ts';
import { POST } from './+server';

const SECRET = 'webhook-test-secret-0123456789abcdef';

const env = vi.hoisted(() => ({
	DEMO: false,
	INBOUND_EMAIL_SECRET: 'webhook-test-secret-0123456789abcdef',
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

const storage = vi.hoisted(() => ({ current: undefined as unknown }));
vi.mock('#lib/server/storage/index.ts', async (original) => ({
	...(await original<typeof import('#lib/server/storage/index.ts')>()),
	getStorage: async () => storage.current
}));

const PDF_BYTES = new TextEncoder().encode('%PDF-1.4\n1 0 obj\n<<>>\nendobj\n%%EOF\n');
const PDF_BYTES_2 = new TextEncoder().encode('%PDF-1.4\n2 0 obj\n<<>>\nendobj\n%%EOF\n');
const PDF_BYTES_3 = new TextEncoder().encode('%PDF-1.4\n3 0 obj\n<<>>\nendobj\n%%EOF\n');

let db: Database;

beforeEach(async () => {
	db = await testDatabase();
	storage.current = memoryStorage();
	env.DEMO = false;
	env.INBOUND_EMAIL_SECRET = SECRET;
	env.INBOUND_EMAIL_DOMAIN = 'eingang.mietkartei.de';
	env.STRIPE_SECRET_KEY = '';
	env.STRIPE_PRICE_ID = '';
	env.BILLING_REQUIRED = false;
});

function call(request: Request) {
	return POST({ locals: { db, user: undefined }, request } as never) as Promise<Response>;
}

describe('POST /api/inbound-email', () => {
	it('returns 404 when unconfigured or DEMO, and 401 when bearer secret is missing or invalid', async () => {
		env.INBOUND_EMAIL_SECRET = '';
		expect(
			(await call(new Request('https://x/api/inbound-email', { method: 'POST' }))).status
		).toBe(404);

		env.INBOUND_EMAIL_SECRET = SECRET;
		env.DEMO = true;
		expect(
			(await call(new Request('https://x/api/inbound-email', { method: 'POST' }))).status
		).toBe(404);

		env.DEMO = false;
		expect(
			(await call(new Request('https://x/api/inbound-email', { method: 'POST' }))).status
		).toBe(401);
		expect(
			(
				await call(
					new Request('https://x/api/inbound-email', {
						method: 'POST',
						headers: { authorization: 'Bearer wrong' }
					})
				)
			).status
		).toBe(401);
	});

	it('rejects unsupported content types, oversized payloads, and malformed JSON', async () => {
		const auth = { authorization: `Bearer ${SECRET}` };
		expect(
			(
				await call(
					new Request('https://x/api/inbound-email', {
						method: 'POST',
						headers: { ...auth, 'content-type': 'text/plain' },
						body: 'hi'
					})
				)
			).status
		).toBe(415);

		expect(
			(
				await call(
					new Request('https://x/api/inbound-email', {
						method: 'POST',
						headers: {
							...auth,
							'content-type': 'application/json',
							'content-length': String(25 * 1024 * 1024)
						},
						body: '{}'
					})
				)
			).status
		).toBe(413);

		expect(
			(
				await call(
					new Request('https://x/api/inbound-email', {
						method: 'POST',
						headers: { ...auth, 'content-type': 'application/json' },
						body: '{invalid'
					})
				)
			).status
		).toBe(400);

		expect(
			(
				await call(
					new Request('https://x/api/inbound-email', {
						method: 'POST',
						headers: { ...auth, 'content-type': 'application/json' },
						body: JSON.stringify({ to: [] })
					})
				)
			).status
		).toBe(400);
	});

	it('ingests JSON and raw MIME deliveries and treats x-inbound-email-to as authoritative', async () => {
		const created = await createOrRotateInboundInbox(db, contextA);
		if (!created.ok) throw new Error('expected ok');
		const auth = { authorization: `Bearer ${SECRET}` };

		const jsonResponse = await call(
			new Request('https://x/api/inbound-email', {
				method: 'POST',
				headers: { ...auth, 'content-type': 'application/json' },
				body: JSON.stringify({
					to: created.address,
					subject: 'Abrechnung',
					attachments: [
						{
							filename: 'abrechnung.pdf',
							contentType: 'application/pdf',
							contentBase64: toBase64(PDF_BYTES)
						}
					]
				})
			})
		);
		expect(jsonResponse.status).toBe(200);
		expect(await jsonResponse.json()).toEqual({ ok: true, stored: 1, skipped: 0 });

		const rawMime = [
			'To: bcc-hidden@example.org',
			'Content-Type: multipart/mixed; boundary="m"',
			'',
			'--m',
			'Content-Type: application/pdf; name="weg.pdf"',
			'Content-Disposition: attachment; filename="weg.pdf"',
			'Content-Transfer-Encoding: base64',
			'',
			toBase64(PDF_BYTES_2),
			'--m--'
		].join('\r\n');
		const mimeResponse = await call(
			new Request('https://x/api/inbound-email', {
				method: 'POST',
				headers: {
					...auth,
					'content-type': 'message/rfc822',
					'x-inbound-email-to': created.address!
				},
				body: rawMime
			})
		);
		expect(mimeResponse.status).toBe(200);
		expect(await mimeResponse.json()).toEqual({ ok: true, stored: 1, skipped: 0 });

		const directMime = [
			`To: ${created.address}`,
			'Content-Type: multipart/mixed; boundary="m"',
			'',
			'--m',
			'Content-Type: application/pdf; name="direct.pdf"',
			'Content-Disposition: attachment; filename="direct.pdf"',
			'Content-Transfer-Encoding: base64',
			'',
			toBase64(PDF_BYTES_3),
			'--m--'
		].join('\r\n');
		const directMimeResponse = await call(
			new Request('https://x/api/inbound-email', {
				method: 'POST',
				headers: { ...auth, 'content-type': 'message/rfc822' },
				body: directMime
			})
		);
		expect(directMimeResponse.status).toBe(200);
		expect(await directMimeResponse.json()).toEqual({ ok: true, stored: 1, skipped: 0 });

		// Authoritative x-inbound-email-to must NOT fall back to forgeable MIME To headers.
		const forged = await call(
			new Request('https://x/api/inbound-email', {
				method: 'POST',
				headers: {
					...auth,
					'content-type': 'message/rfc822',
					'x-inbound-email-to': 'unknown@example.org'
				},
				body: directMime
			})
		);
		expect(forged.status).toBe(404);

		const stored = await db.select({ name: documents.name }).from(documents);
		expect(stored.map((d) => d.name).sort()).toEqual(['abrechnung.pdf', 'direct.pdf', 'weg.pdf']);

		env.STRIPE_SECRET_KEY = 'sk_test';
		env.STRIPE_PRICE_ID = 'price_test';
		env.BILLING_REQUIRED = true;
		await db.update(accounts).set({ subscriptionStatus: 'canceled' }).where(eq(accounts.id, 'a'));
		const readOnly = await call(
			new Request('https://x/api/inbound-email', {
				method: 'POST',
				headers: { ...auth, 'content-type': 'application/json' },
				body: JSON.stringify({ to: created.address, attachments: [] })
			})
		);
		expect(readOnly.status).toBe(403);
		expect(await readOnly.json()).toEqual({ error: 'Das Konto ist derzeit schreibgeschützt.' });

		env.BILLING_REQUIRED = false;
		const docs = await import('#lib/server/documents.ts');
		const quotaSpy = vi
			.spyOn(docs, 'storeDocument')
			.mockResolvedValueOnce({ ok: false, reason: 'quota' });
		try {
			const quotaResp = await call(
				new Request('https://x/api/inbound-email', {
					method: 'POST',
					headers: { ...auth, 'content-type': 'application/json' },
					body: JSON.stringify({
						to: created.address,
						attachments: [
							{
								filename: 'quota.pdf',
								contentType: 'application/pdf',
								contentBase64: toBase64(
									new TextEncoder().encode('%PDF-1.4\n4 0 obj\n<<>>\nendobj\n%%EOF\n')
								)
							}
						]
					})
				})
			);
			expect(quotaResp.status).toBe(507);
			expect(await quotaResp.json()).toEqual({
				error: 'Speicherlimit oder Dokumentenkontingent des Kontos erreicht.'
			});
		} finally {
			quotaSpy.mockRestore();
		}
	});
});
