import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Database } from '#lib/server/db/index.ts';
import { recordConsent, setAssistantRole } from '#lib/server/assistant/index.ts';
import { refusesViewer } from '#lib/server/roles.ts';
import { contextA, outcome, ownerA, routeEvent, testDatabase } from '#lib/server/testing.ts';
import { POST } from './+server';

const env = vi.hoisted(() => ({
	DEMO: false,
	HOSTED: true,
	ASSISTANT_PROVIDER: 'openai',
	ASSISTANT_API_KEY: 'key',
	ASSISTANT_MODEL: '',
	ASSISTANT_MONTHLY_LIMIT: undefined,
	ASSISTANT_DAILY_LIMIT: undefined,
	ASSISTANT_PRIVACY_URL: '',
	ASSISTANT_API_BASE: '',
	ASSISTANT_KEY_SECRET: ''
}));

vi.mock('$app/env/private', async (importOriginal) => {
	const actual = await importOriginal<Record<string, unknown>>();
	return new Proxy(actual, {
		get: (target, name: string) => (name in env ? env[name as keyof typeof env] : target[name])
	});
});

let db: Database;
const viewerA = { ...ownerA, id: 'viewer-a', role: 'viewer' as const };

beforeEach(async () => {
	Object.assign(env, { ASSISTANT_API_KEY: 'key' });
	db = await testDatabase();
	vi.unstubAllGlobals();
});

function post(
	body: unknown,
	options: { origin?: string; user?: typeof ownerA | typeof viewerA | null } = {}
) {
	const path = '/assistent/entwurf';
	const event = routeEvent(db, { url: path, user: options.user }) as { request: Request };
	event.request = new Request(`http://localhost${path}`, {
		method: 'POST',
		body: JSON.stringify(body),
		headers: { 'content-type': 'application/json', origin: options.origin ?? 'http://localhost' }
	});
	return outcome(async () => {
		const response = await POST(event as never);
		return {
			status: response.status,
			cacheControl: response.headers.get('cache-control'),
			body: await response.json()
		};
	});
}

describe('/assistent/entwurf', () => {
	it('allows viewer requests past the hook so the handler enforces per-kind permissions', () => {
		expect(refusesViewer('POST', '/assistent/entwurf')).toBe(false);
	});

	it('refuses unauthenticated, cross-origin, unconfigured, oversized, and malformed requests', async () => {
		expect(await post({ kind: 'monthly_briefing' }, { user: null })).toMatchObject({ error: 401 });
		expect(
			await post({ kind: 'monthly_briefing' }, { origin: 'https://evil.example' })
		).toMatchObject({ error: 403 });
		expect(await post({ kind: 'bad' })).toMatchObject({
			data: { status: 400, cacheControl: 'no-store' }
		});
		expect(await post({ kind: 'monthly_briefing', pad: 'x'.repeat(10_000) })).toMatchObject({
			data: { status: 413, cacheControl: 'no-store' }
		});

		env.ASSISTANT_API_KEY = '';
		expect(await post({ kind: 'monthly_briefing' })).toMatchObject({ error: 404 });
	});

	it('refuses viewers for write-drafting kinds and distinguishes account role from user consent', async () => {
		expect(
			await post({ kind: 'inquiry_reply', leaseId: 'l1', inquiryId: 'i1' }, { user: viewerA })
		).toMatchObject({ data: { status: 403, cacheControl: 'no-store' } });
		expect(
			await post({ kind: 'bank_match', transactionId: 't1' }, { user: viewerA })
		).toMatchObject({ data: { status: 403, cacheControl: 'no-store' } });
		const roleMissing = await post({ kind: 'monthly_briefing' });
		expect(roleMissing).toMatchObject({ data: { status: 403, cacheControl: 'no-store' } });
		expect(
			(roleMissing as { data: { body: Record<string, unknown> } }).data.body.consentNeeded
		).toBeUndefined();
		await setAssistantRole(db, contextA, 'read');
		expect(await post({ kind: 'monthly_briefing' })).toMatchObject({
			data: {
				status: 403,
				body: {
					consentNeeded: true,
					provider: {
						label: 'OpenAI (ChatGPT)',
						company: expect.any(String),
						country: expect.any(String)
					},
					privacyUrl: expect.stringContaining('datenschutz')
				},
				cacheControl: 'no-store'
			}
		});
	});

	it('returns a structured monthly briefing with no-store when enabled and consented', async () => {
		await setAssistantRole(db, contextA, 'read');
		await recordConsent(db, ownerA);
		vi.stubGlobal(
			'fetch',
			vi.fn(async () =>
				Response.json({
					output: [
						{
							type: 'message',
							content: [
								{
									type: 'output_text',
									text: JSON.stringify({
										headline: 'Monatsstart',
										summary: 'Alles im grünen Bereich.',
										priorities: [
											{ title: 'Aufgaben', detail: 'Keine offenen Punkte', href: '/aufgaben' }
										]
									})
								}
							]
						}
					]
				})
			)
		);
		expect(await post({ kind: 'monthly_briefing', month: '2020-01' })).toMatchObject({
			data: { status: 400, cacheControl: 'no-store' }
		});
		expect(await post({ kind: 'monthly_briefing' })).toEqual({
			data: {
				status: 200,
				cacheControl: 'no-store',
				body: {
					ok: true,
					draft: {
						kind: 'monthly_briefing',
						headline: 'Monatsstart',
						summary: 'Alles im grünen Bereich.',
						priorities: [{ title: 'Aufgaben', detail: 'Keine offenen Punkte', href: '/aufgaben' }]
					},
					used: 1,
					limit: 50
				}
			}
		});
	});
});
