import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Database } from '#lib/server/db/index.ts';
import { setAssistantRole } from '#lib/server/assistant/index.ts';
import { chatCaller, runChatTool } from '#lib/server/assistant/tools.ts';
import { tasks } from '#lib/server/db/schema.ts';
import { contextA, outcome, ownerA, routeEvent, testDatabase } from '#lib/server/testing.ts';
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
});
