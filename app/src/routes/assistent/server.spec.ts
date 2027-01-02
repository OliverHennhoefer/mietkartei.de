import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Database } from '#lib/server/db/index.ts';
import { setAssistantRole } from '#lib/server/assistant/index.ts';
import { chatCaller, runChatTool } from '#lib/server/assistant/tools.ts';
import { actionResult, conversation } from '#lib/chat-actions.ts';
import { openPortal } from '#lib/server/tenant-portal.ts';
import { assistantActions, auditLog, tasks } from '#lib/server/db/schema.ts';
import {
	contextA,
	outcome,
	ownerA,
	routeEvent,
	seedLease,
	seedUnit,
	testDatabase
} from '#lib/server/testing.ts';
import { refusesViewer } from '#lib/server/roles.ts';
import { GET, POST } from './+server';
import { POST as CONSENT } from './zustimmung/+server';
import { POST as DECIDE } from './aktion/+server';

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
// The other variables keep their defaults; these follow what a test sets.
vi.mock('$app/env/private', async (importOriginal) => {
	const actual = await importOriginal<Record<string, unknown>>();
	return new Proxy(actual, {
		get: (target, name: string) => (name in env ? env[name as keyof typeof env] : target[name])
	});
});

let db: Database;

beforeEach(async () => {
	Object.assign(env, { ASSISTANT_API_KEY: 'key' });
	db = await testDatabase();
	vi.unstubAllGlobals();
});

function request(
	handler: (event: never) => Response | Promise<Response>,
	path: string,
	body?: unknown,
	options: { origin?: string; user?: null } = {}
) {
	const event = routeEvent(db, { url: path, user: options.user }) as { request: Request };
	event.request = new Request(`http://localhost${path}`, {
		method: body === undefined ? 'GET' : 'POST',
		body: body === undefined ? undefined : JSON.stringify(body),
		headers: { 'content-type': 'application/json', origin: options.origin ?? 'http://localhost' }
	});
	return outcome(async () => {
		const response = await handler(event as never);
		return { status: response.status, body: await response.json() };
	});
}

const ask = { messages: [{ role: 'user', content: 'Wie importiere ich Kontoauszüge?' }] };

describe('/assistent', () => {
	it('asks for consent, then answers from the provider', async () => {
		const fetch = vi.fn(async () =>
			Response.json({
				output: [{ type: 'message', content: [{ type: 'output_text', text: 'Unter **Bank**.' }] }]
			})
		);
		vi.stubGlobal('fetch', fetch);
		expect(await request(GET, '/assistent')).toMatchObject({
			data: { status: 200, body: { consentNeeded: true, provider: { label: 'OpenAI (ChatGPT)' } } }
		});
		expect(await request(POST, '/assistent', ask)).toMatchObject({
			data: { status: 403, body: { consentNeeded: true } }
		});
		expect(await request(CONSENT, '/assistent/zustimmung', {})).toMatchObject({
			data: { status: 200, body: { consentNeeded: false } }
		});
		expect(await request(POST, '/assistent', ask)).toEqual({
			data: { status: 200, body: { ok: true, answer: 'Unter **Bank**.', used: 1, limit: 50 } }
		});
		expect(fetch).toHaveBeenCalledOnce();
	});

	it('refuses posts of other sites, visitors and instances without a key', async () => {
		expect(
			await request(POST, '/assistent', ask, { origin: 'https://evil.example' })
		).toMatchObject({ error: 403 });
		expect(await request(POST, '/assistent', ask, { user: null })).toMatchObject({
			error: 401
		});
		env.ASSISTANT_API_KEY = '';
		expect(await request(GET, '/assistent')).toMatchObject({ error: 404 });
		expect(await request(POST, '/assistent', ask)).toMatchObject({ error: 404 });
		expect(await request(CONSENT, '/assistent/zustimmung', {})).toMatchObject({
			error: 404
		});
	});

	it('refuses broken posts and gives the provider failure back', async () => {
		vi.spyOn(console, 'error').mockImplementation(() => {});
		vi.stubGlobal(
			'fetch',
			vi.fn(async () => new Response('down', { status: 503 }))
		);
		expect(await request(CONSENT, '/assistent/zustimmung', {})).toMatchObject({
			data: { status: 200 }
		});
		expect(
			await request(POST, '/assistent', {
				messages: [{ role: 'user', content: 'x'.repeat(70_000) }]
			})
		).toMatchObject({ data: { status: 413 } });
		expect(await request(POST, '/assistent', { messages: [] })).toEqual({
			data: { status: 400, body: { error: 'Keine Frage.' } }
		});
		expect(await request(POST, '/assistent', ask)).toMatchObject({
			data: { status: 502, body: { error: expect.stringContaining('ausgelastet') } }
		});
		expect(await request(GET, '/assistent')).toMatchObject({ data: { body: { used: 0 } } });
		expect(await request(GET, '/assistent', undefined, { user: null })).toMatchObject({
			error: 401
		});
		expect(
			await request(CONSENT, '/assistent/zustimmung', {}, { origin: 'https://evil.example' })
		).toMatchObject({ error: 403 });
		expect(await request(CONSENT, '/assistent/zustimmung', {}, { user: null })).toMatchObject({
			error: 401
		});
	});

	it('lets viewers ask, as it changes nothing of the account', () => {
		expect(refusesViewer('POST', '/assistent')).toBe(false);
		expect(refusesViewer('POST', '/assistent/zustimmung')).toBe(false);
	});

	it('returns the active portal link once, privately, and keeps it out of provider requests and logs', async () => {
		await setAssistantRole(db, contextA, 'write');
		await request(CONSENT, '/assistent/zustimmung', {});
		const { unitId } = await seedUnit(db, 'a');
		const leaseId = await seedLease(db, 'a', unitId);
		const origin = 'http://localhost';
		const create = async () => {
			const { pending } = await runChatTool(
				db,
				chatCaller(ownerA, 'write'),
				{
					name: 'call_tool',
					input: {
						name: 'create_tenant_portal_link',
						arguments: JSON.stringify({ id: leaseId }),
						summary: 'Link nachsehen'
					}
				},
				{ origin, mayPropose: true }
			);
			expect(pending).toMatchObject({
				actionLabel: 'Neuen Link zum Mieterportal erstellen',
				destructive: true,
				warning: expect.stringContaining('sofort ungültig')
			});
			const path = '/assistent/aktion';
			const body = { id: pending!.id, confirm: true };
			const event = routeEvent(db, { url: path }) as { request: Request };
			event.request = new Request(origin + path, {
				method: 'POST',
				headers: { origin, 'content-type': 'application/json' },
				body: JSON.stringify(body)
			});
			const response = await DECIDE(event as never);
			expect(response.headers.get('cache-control')).toContain('no-store');
			const { result } = await response.json();
			const card = actionResult(pending!.tool, result, origin)!;
			expect(card).toMatchObject({
				kind: 'link',
				text: expect.stringMatching(/^http:\/\/localhost\/mieterportal\/[\w-]{43}$/)
			});
			expect(await request(DECIDE, path, body)).toMatchObject({ data: { status: 404 } });
			return {
				token: card.text.split('/').at(-1)!,
				pending: { ...pending!, result: card, state: 'done' as const }
			};
		};
		const old = await create();
		expect(await openPortal(db, old.token)).toMatchObject({ lease: { id: leaseId } });
		const current = await create();
		expect(await openPortal(db, old.token)).toBeUndefined();
		expect(await openPortal(db, current.token)).toMatchObject({ lease: { id: leaseId } });
		expect(await db.select().from(assistantActions)).toEqual([]);
		const log = JSON.stringify(await db.select().from(auditLog));
		const fetch = vi.fn(async () =>
			Response.json({
				output: [{ type: 'message', content: [{ type: 'output_text', text: 'Erledigt.' }] }]
			})
		);
		vi.stubGlobal('fetch', fetch);
		const messages = conversation([
			{ role: 'user', content: 'Portal' },
			{ role: 'assistant', content: 'Bitte bestätigen.', pending: current.pending },
			{ role: 'user', content: 'Wo steht der Vertrag?' }
		]);
		expect(await request(POST, '/assistent', { messages })).toMatchObject({
			data: { status: 200 }
		});
		expect(fetch).toHaveBeenCalledOnce();
		for (const { token } of [old, current]) {
			expect(log).not.toContain(token);
			expect(JSON.stringify(fetch.mock.calls)).not.toContain(token);
		}
	});

	it('runs or discards a proposed change for the user who confirms it', async () => {
		await setAssistantRole(db, contextA, 'write');
		const { pending } = await runChatTool(
			db,
			chatCaller(ownerA, 'write'),
			{ name: 'call_tool', input: { name: 'create_task', arguments: '{"title":"Dach prüfen"}' } },
			{ origin: 'http://localhost', mayPropose: true }
		);
		expect(await request(DECIDE, '/assistent/aktion', { id: pending!.id })).toMatchObject({
			data: { status: 400 }
		});
		expect(
			await request(
				DECIDE,
				'/assistent/aktion',
				{ id: pending!.id, confirm: true },
				{ origin: 'https://evil.example' }
			)
		).toMatchObject({ error: 403 });
		expect(
			await request(DECIDE, '/assistent/aktion', { id: pending!.id, confirm: true })
		).toMatchObject({ data: { status: 200, body: { ok: true } } });
		expect(await db.select().from(tasks)).toMatchObject([{ title: 'Dach prüfen' }]);
		expect(
			await request(DECIDE, '/assistent/aktion', { id: pending!.id, confirm: false })
		).toMatchObject({ data: { status: 404 } });
		expect(await request(DECIDE, '/assistent/aktion', {}, { user: null })).toMatchObject({
			error: 401
		});
		env.ASSISTANT_API_KEY = '';
		expect(await request(DECIDE, '/assistent/aktion', {})).toMatchObject({ error: 404 });
	});

	it('streams SSE status, delta, done, and error events when Accept includes text/event-stream', async () => {
		const fetch = vi.fn(async () =>
			Response.json({
				output: [
					{
						type: 'message',
						content: [
							{
								type: 'output_text',
								text: 'Unter **Bank** findest du alle Kontoauszüge und Zuordnungsregeln.'
							}
						]
					}
				]
			})
		);
		vi.stubGlobal('fetch', fetch);

		const streamPost = async (body: unknown, extraHeaders: Record<string, string> = {}) => {
			const event = routeEvent(db, { url: '/assistent' }) as { request: Request };
			event.request = new Request('http://localhost/assistent', {
				method: 'POST',
				body: JSON.stringify(body),
				headers: {
					'content-type': 'application/json',
					accept: 'text/event-stream',
					origin: 'http://localhost',
					...extraHeaders
				}
			});
			const response = await POST(event as never);
			return {
				status: response.status,
				contentType: response.headers.get('content-type'),
				cacheControl: response.headers.get('cache-control'),
				text: await response.text()
			};
		};

		// Before consent: streams an error event.
		const unconsented = await streamPost(ask);
		expect(unconsented.status).toBe(200);
		expect(unconsented.contentType).toContain('text/event-stream');
		expect(unconsented.cacheControl).toBe('private, no-store, no-transform');
		expect(unconsented.text).toContain('event: error');
		expect(unconsented.text).toContain('"consentNeeded":true');

		await request(CONSENT, '/assistent/zustimmung', {});
		const okStream = await streamPost({
			...ask,
			context: { path: '/bank/import', title: 'Bankimport – mietkartei' }
		});
		expect(okStream.status).toBe(200);
		expect(okStream.cacheControl).toBe('private, no-store, no-transform');
		expect(okStream.text).toContain('event: status');
		expect(okStream.text).not.toContain('event: delta');
		expect(okStream.text).toContain('event: done');
		expect(okStream.text).toContain('Unter **Bank**');

		// Non-JSON / malformed JSON rejected cleanly before streaming.
		const badType = routeEvent(db, { url: '/assistent' }) as { request: Request };
		badType.request = new Request('http://localhost/assistent', {
			method: 'POST',
			body: 'plain',
			headers: { 'content-type': 'text/plain', origin: 'http://localhost' }
		});
		expect((await POST(badType as never)).status).toBe(415);

		const badJson = routeEvent(db, { url: '/assistent' }) as { request: Request };
		badJson.request = new Request('http://localhost/assistent', {
			method: 'POST',
			body: '{broken',
			headers: { 'content-type': 'application/json', origin: 'http://localhost' }
		});
		expect((await POST(badJson as never)).status).toBe(400);

		// Attachment header permits larger body only when valid attachments are present.
		const bigTextOnly = routeEvent(db, { url: '/assistent' }) as { request: Request };
		bigTextOnly.request = new Request('http://localhost/assistent', {
			method: 'POST',
			body: JSON.stringify({
				messages: [{ role: 'user', content: 'x', padding: 'p'.repeat(70_000) }]
			}),
			headers: {
				'content-type': 'application/json',
				'x-assistant-attachments': '1',
				origin: 'http://localhost'
			}
		});
		expect((await POST(bigTextOnly as never)).status).toBe(413);

		const jpegBytes = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, ...new Uint8Array(60_000)]);
		let bin = '';
		for (let i = 0; i < jpegBytes.length; i += 0x8000) {
			bin += String.fromCharCode(...jpegBytes.subarray(i, i + 0x8000));
		}
		const withImage = routeEvent(db, { url: '/assistent' }) as { request: Request };
		withImage.request = new Request('http://localhost/assistent', {
			method: 'POST',
			body: JSON.stringify({
				messages: [
					{
						role: 'user',
						content: 'Was zeigt das Bild?',
						attachments: [
							{ kind: 'image', name: 'foto.jpg', mimeType: 'image/jpeg', data: btoa(bin) }
						]
					}
				]
			}),
			headers: {
				'content-type': 'application/json',
				'x-assistant-attachments': '1',
				origin: 'http://localhost'
			}
		});
		expect((await POST(withImage as never)).status).toBe(200);

		// Null JSON body and non-consent SSE error event.
		const nullBody = routeEvent(db, { url: '/assistent' }) as { request: Request };
		nullBody.request = new Request('http://localhost/assistent', {
			method: 'POST',
			body: 'null',
			headers: { 'content-type': 'application/json', origin: 'http://localhost' }
		});
		expect((await POST(nullBody as never)).status).toBe(400);

		vi.spyOn(console, 'error').mockImplementation(() => {});
		vi.stubGlobal(
			'fetch',
			vi.fn(async () => new Response('down', { status: 503 }))
		);
		const providerErr = await streamPost(ask);
		expect(providerErr.text).toContain('event: error');
		expect(providerErr.text).not.toContain('consentNeeded');

		// Cancelling the stream closes cleanly without enqueue errors.
		vi.stubGlobal(
			'fetch',
			vi.fn(
				() =>
					new Promise<Response>((resolve) =>
						setTimeout(
							() =>
								resolve(
									Response.json({
										output: [{ type: 'message', content: [{ type: 'output_text', text: 'Spät.' }] }]
									})
								),
							50
						)
					)
			)
		);
		const cancelEvent = routeEvent(db, { url: '/assistent' }) as { request: Request };
		cancelEvent.request = new Request('http://localhost/assistent', {
			method: 'POST',
			body: JSON.stringify(ask),
			headers: {
				'content-type': 'application/json',
				accept: 'text/event-stream',
				origin: 'http://localhost'
			}
		});
		const cancelResp = await POST(cancelEvent as never);
		await cancelResp.body!.getReader().cancel();

		// Unexpected exception inside answer() during streaming emits a 500 error event.
		const brokenDb = new Proxy(db, {
			get(target, prop) {
				if (prop === 'all') {
					return async () => {
						throw new Error('boom');
					};
				}
				const value = Reflect.get(target, prop, target);
				return typeof value === 'function' ? value.bind(target) : value;
			}
		});
		const crashEvent = routeEvent(brokenDb, { url: '/assistent' }) as { request: Request };
		crashEvent.request = new Request('http://localhost/assistent', {
			method: 'POST',
			body: JSON.stringify(ask),
			headers: {
				'content-type': 'application/json',
				accept: 'text/event-stream',
				origin: 'http://localhost'
			}
		});
		const crashResp = await POST(crashEvent as never);
		expect(await crashResp.text()).toContain('"status":500');
	});

	it('executes or discards multi-step action plan batches sequentially', async () => {
		await setAssistantRole(db, contextA, 'write');
		const caller = chatCaller(ownerA, 'write');
		const a1 = (
			await runChatTool(
				db,
				caller,
				{ name: 'call_tool', input: { name: 'create_task', arguments: '{"title":"Schritt 1"}' } },
				{ origin: 'http://localhost', mayPropose: true }
			)
		).pending!;
		const a2 = (
			await runChatTool(
				db,
				caller,
				{ name: 'call_tool', input: { name: 'create_task', arguments: '{"title":"Schritt 2"}' } },
				{ origin: 'http://localhost', mayPropose: true }
			)
		).pending!;

		// Invalid batch payloads are rejected with 400.
		for (const bad of [
			null,
			{ actions: [] },
			{ actions: [null] },
			{ actions: [{ id: a1.id, confirm: 'yes' }] },
			{
				actions: [
					{ id: a1.id, confirm: true },
					{ id: a1.id, confirm: false }
				]
			},
			{
				actions: Array.from({ length: 9 }, (_, i) => ({ id: `id-${i}`, confirm: true }))
			}
		]) {
			expect(await request(DECIDE, '/assistent/aktion', bad)).toMatchObject({
				data: { status: 400 }
			});
		}

		const batch = await request(DECIDE, '/assistent/aktion', {
			actions: [
				{ id: a1.id, confirm: true },
				{ id: a2.id, confirm: false }
			]
		});
		expect(batch).toMatchObject({
			data: {
				status: 200,
				body: {
					ok: true,
					results: [
						{ id: a1.id, ok: true },
						{ id: a2.id, ok: true }
					]
				}
			}
		});
		expect(await db.select().from(tasks)).toMatchObject([{ title: 'Schritt 1' }]);
	});
});
