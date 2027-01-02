import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { recordConsent, setAssistantRole } from '#lib/server/assistant/index.ts';
import type { Database } from '#lib/server/db/index.ts';
import { contextA, outcome, ownerA, testDatabase } from '#lib/server/testing.ts';
import { GET, POST } from './+server';

const env = vi.hoisted(() => ({
	DEMO: false,
	HOSTED: true,
	ASSISTANT_PROVIDER: 'mistral' as '' | 'mistral',
	ASSISTANT_API_KEY: 'key',
	ASSISTANT_MODEL: '',
	ASSISTANT_API_BASE: '',
	ASSISTANT_MONTHLY_LIMIT: undefined as number | undefined,
	ASSISTANT_DAILY_LIMIT: undefined as number | undefined,
	ASSISTANT_KEY_SECRET: ''
}));
vi.mock('$app/env/private', async (importOriginal) => {
	const actual = await importOriginal<Record<string, unknown>>();
	return new Proxy(actual, {
		get: (target, name: string) => (name in env ? env[name as keyof typeof env] : target[name])
	});
});

let db: Database;

beforeEach(async () => {
	Object.assign(env, { ASSISTANT_PROVIDER: 'mistral', ASSISTANT_API_KEY: 'key', HOSTED: true });
	db = await testDatabase();
});

afterEach(() => {
	vi.unstubAllGlobals();
});

function event(
	body: unknown,
	options: { user?: typeof ownerA | null; origin?: string; type?: string } = {}
) {
	const url = new URL('http://localhost/assistent/auslesen');
	const request = new Request(url, {
		method: 'POST',
		headers: {
			'content-type': options.type ?? 'application/json',
			origin: options.origin ?? url.origin
		},
		body: typeof body === 'string' ? body : JSON.stringify(body)
	});
	return {
		locals: { db, user: options.user === undefined ? ownerA : options.user },
		request,
		url
	} as Parameters<typeof POST>[0];
}

describe('/assistent/auslesen', () => {
	it('returns status for signed-in users and rejects unauthenticated requests', async () => {
		expect(
			await outcome(() => GET({ locals: { db, user: undefined } } as Parameters<typeof GET>[0]))
		).toMatchObject({ error: 401 });
		const res = await GET({ locals: { db, user: ownerA } } as Parameters<typeof GET>[0]);
		expect(res.status).toBe(200);
		expect(res.headers.get('cache-control')).toBe('no-store');
		expect(await res.json()).toEqual({ available: false, canManageSettings: true });
	});

	it('rejects unauthenticated, cross-origin, non-JSON and invalid payloads', async () => {
		expect(await outcome(() => POST(event({}, { user: null })))).toMatchObject({ error: 401 });
		expect(await outcome(() => POST(event({}, { origin: 'https://evil.example' })))).toMatchObject({
			error: 403
		});
		const nonJson = await POST(event('x', { type: 'text/plain' }));
		expect(nonJson.status).toBe(415);
		expect(nonJson.headers.get('cache-control')).toBe('no-store');
		const badJson = await POST(event('{kaputt'));
		expect(badJson.status).toBe(400);
		expect(badJson.headers.get('cache-control')).toBe('no-store');
		const badMode = await POST(event({ mode: 'invalid', text: 'abc' }));
		expect(badMode.status).toBe(400);
		expect(badMode.headers.get('cache-control')).toBe('no-store');
	});

	it('returns 403 with consentNeeded when missing consent and 200 with extracted draft on success', async () => {
		await setAssistantRole(db, contextA, 'read');
		const missing = await POST(event({ mode: 'receipt', text: 'Rechnung 1' }));
		expect(missing.status).toBe(403);
		expect(missing.headers.get('cache-control')).toBe('no-store');
		expect(await missing.json()).toMatchObject({ consentNeeded: true });

		await recordConsent(db, ownerA);
		vi.stubGlobal(
			'fetch',
			vi.fn(async () =>
				Response.json({
					choices: [
						{
							message: {
								role: 'assistant',
								content: JSON.stringify({
									supplier: 'Muster GmbH',
									number: 'RE-9',
									date: '2026-12-10',
									start: '',
									end: '',
									total: '42,50',
									description: 'Wartung',
									address: '',
									evidence: ['RE-9'],
									warnings: []
								})
							}
						}
					]
				})
			)
		);
		const ok = await POST(event({ mode: 'receipt', text: 'Rechnung RE-9 über 42,50 EUR' }));
		expect(ok.status).toBe(200);
		expect(await ok.json()).toMatchObject({
			ok: true,
			mode: 'receipt',
			data: { supplier: 'Muster GmbH', number: 'RE-9', total: '42,50' }
		});
	});
});
