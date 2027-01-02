import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createSession } from '#lib/server/auth.ts';
import type { Database } from '#lib/server/db/index.ts';
import { accounts, users } from '#lib/server/db/schema.ts';
import { outcome, routeEvent, testDatabase } from '#lib/server/testing.ts';
import { handle, handleError } from './hooks.server';

const env = vi.hoisted(() => ({
	DEMO: false,
	E2E: false,
	BILLING_REQUIRED: false,
	STRIPE_SECRET_KEY: '',
	STRIPE_PRICE_ID: '',
	STRIPE_YEARLY_PRICE_ID: '',
	FREE_ACCOUNT_EMAILS: ''
}));
vi.mock('$app/env/private', () => env);

let db: Database;
vi.mock('#lib/server/db/index.ts', () => ({ getDatabase: async () => db }));

beforeEach(async () => {
	db = await testDatabase();
	Object.assign(env, { DEMO: false, E2E: false, BILLING_REQUIRED: false, STRIPE_SECRET_KEY: '' });
});

type Request = {
	method?: 'GET' | 'POST';
	cookies?: Map<string, string>;
	clientAddress?: string;
	routeId?: string;
};

/** Sends one request through the hook; the page behind it answers 200. */
async function send(
	path: string,
	{ method = 'GET', cookies, clientAddress, routeId }: Request = {}
) {
	const event = routeEvent(db, {
		url: path,
		form: method === 'POST' ? {} : undefined,
		cookies,
		clientAddress,
		user: null
	}) as { locals: App.Locals; route: { id: string | null } };
	if (routeId) event.route.id = routeId;
	const resolve = vi.fn(async () => new Response('ok'));
	const result = await outcome(() => handle({ event, resolve } as never));
	return { result, resolved: resolve.mock.calls.length > 0, locals: event.locals };
}

describe('handle', () => {
	it('sends visitors without a session to the sign-in page', async () => {
		expect((await send('/objekte')).result).toEqual({ redirect: '/anmelden' });
		expect((await send('/')).result).toEqual({ redirect: '/anmelden' });
	});

	it('lets visitors reach the public pages and adds the security headers', async () => {
		for (const path of [
			'/anmelden',
			'/registrieren',
			'/registrieren/token',
			'/passwort-zuruecksetzen/token',
			'/einladung/token',
			'/t/abcd-efgh-ijkm',
			'/t/abcdef-ghijkm-npqrst',
			'/e-mail-bestaetigen/token',
			'/health',
			'/robots.txt',
			'/oauth/authorize'
		]) {
			const { result, resolved } = await send(path);
			expect(resolved, path).toBe(true);
			const response = (result as { data: Response }).data;
			expect(response.headers.get('X-Content-Type-Options')).toBe('nosniff');
		}
	});

	it('leaves the API and the MCP server to their own authentication, ignoring the cookie', async () => {
		const { token } = await createSession(db, 'user-a');
		for (const path of [
			'/api/v1',
			'/api/v1/leases',
			'/mcp',
			'/oauth/token',
			'/oauth/register',
			'/.well-known/oauth-authorization-server'
		]) {
			const { result, resolved, locals } = await send(path, {
				method: 'POST',
				cookies: new Map([['session', token]])
			});
			expect(resolved, path).toBe(true);
			expect(locals.user, path).toBeUndefined();
			const response = (result as { data: Response }).data;
			expect(response.headers.get('Cache-Control')).toBe('private, no-store');
		}
		expect((await send('/api/v1x')).result).toEqual({ redirect: '/anmelden' });
		expect((await send('/mcp/x')).result).toEqual({ redirect: '/anmelden' });
	});

	it('opens the test routes only on the end-to-end server', async () => {
		expect((await send('/api/e2e/seed')).result).toEqual({ redirect: '/anmelden' });
		env.E2E = true;
		expect((await send('/api/e2e/seed')).resolved).toBe(true);
	});

	it('sends visitors of the demo to its start page instead of any sign-in', async () => {
		env.DEMO = true;
		for (const path of ['/', '/objekte', '/anmelden', '/registrieren']) {
			expect((await send(path)).result, path).toEqual({ redirect: '/demo' });
		}
		expect((await send('/demo')).resolved).toBe(true);
		expect((await send('/health')).resolved).toBe(true);
		expect((await send('/robots.txt')).resolved).toBe(true);
	});

	it('keeps every page out of search engines except the start page of the demo', async () => {
		const robots = async (path: string) =>
			((await send(path)).result as { data: Response }).data.headers.get('X-Robots-Tag');
		expect(await robots('/anmelden')).toBe('noindex, nofollow');
		expect(await robots('/health')).toBe('noindex, nofollow');
		env.DEMO = true;
		expect(await robots('/demo')).toBeNull();
		expect(await robots('/health')).toBe('noindex, nofollow');
	});

	it('refuses form posts from other sites before anything else', async () => {
		const event = {
			url: new URL('http://localhost/objekte/neu'),
			request: new Request('http://localhost/objekte/neu', {
				method: 'POST',
				headers: {
					origin: 'https://evil.example',
					'content-type': 'application/x-www-form-urlencoded'
				},
				body: 'a=1'
			}),
			locals: {}
		};
		const resolve = vi.fn();
		const response = (await handle({ event, resolve } as never)) as Response;
		expect(response.status).toBe(403);
		expect(resolve).not.toHaveBeenCalled();
	});

	it('lets an upload script post multipart to the API with its key and without an Origin', async () => {
		const upload = (headers: Record<string, string>) => {
			const form = new FormData();
			form.set('file', new File(['%PDF-1.4 x'], 'beleg.pdf', { type: 'application/pdf' }));
			const request = new Request('http://localhost/api/v1/documents', {
				method: 'POST',
				headers,
				body: form
			});
			return { url: new URL(request.url), request, locals: {}, cookies: new Map() };
		};
		const resolve = vi.fn(async () => new Response('ok'));
		const keyed = (await handle({
			event: upload({ authorization: 'Bearer mk_test' }),
			resolve
		} as never)) as Response;
		expect(keyed.status).toBe(200);
		expect(resolve).toHaveBeenCalledTimes(1);
		const keyless = (await handle({ event: upload({}), resolve } as never)) as Response;
		expect(keyless.status).toBe(403);
		expect(resolve).toHaveBeenCalledTimes(1);
	});

	it('lets a page widen form-action for the redirect its form answers with', async () => {
		const { token } = await createSession(db, 'user-a');
		const event = routeEvent(db, {
			url: '/oauth/authorize',
			cookies: new Map([['session', token]]),
			user: null
		}) as { locals: App.Locals };
		const resolve = vi.fn(async () => {
			event.locals.formRedirectOrigin = 'https://claude.ai';
			return new Response('ok', { headers: { 'content-security-policy': "form-action 'self'" } });
		});
		const result = await outcome(() => handle({ event, resolve } as never));
		const response = (result as { data: Response }).data;
		expect(response.headers.get('content-security-policy')).toBe(
			"form-action 'self' https://claude.ai"
		);
	});

	it('signs the request in with a valid session cookie', async () => {
		const { token } = await createSession(db, 'user-a');
		const { resolved, locals } = await send('/objekte', { cookies: new Map([['session', token]]) });
		expect(resolved).toBe(true);
		expect(locals.user).toMatchObject({ id: 'user-a', accountId: 'a', role: 'owner' });
	});

	it("reads amounts the way the user's setting says, whatever the form sent", async () => {
		const { token } = await createSession(db, 'user-a');
		const post = async (form: Record<string, string>) => {
			const event = routeEvent(db, {
				url: '/vertraege/neu',
				form,
				cookies: new Map([['session', token]]),
				user: null
			}) as { request: globalThis.Request };
			let style: FormDataEntryValue | null = null;
			const resolve = async () => {
				style = (await event.request.formData()).get('amountInput');
				return new Response('ok');
			};
			await handle({ event, resolve } as never);
			return style;
		};
		// A comma user cannot switch the reading per form.
		expect(await post({ baseRent: '60000', amountInput: 'datev' })).toBeNull();
		await db.update(users).set({ amountInput: 'datev' }).where(eq(users.id, 'user-a'));
		// Without JavaScript the form carries no marker; the setting still decides.
		expect(await post({ baseRent: '60000' })).toBe('datev');
	});

	it("renders the user's colour scheme into the page", async () => {
		await db.update(users).set({ theme: 'dark' }).where(eq(users.id, 'user-a'));
		const { token } = await createSession(db, 'user-a');
		const event = routeEvent(db, {
			url: '/objekte',
			cookies: new Map([['session', token]]),
			user: null
		}) as { locals: App.Locals };
		type Transform = (input: { html: string }) => string;
		const resolve = vi.fn(
			async (_event: unknown, options: { transformPageChunk: Transform }) =>
				new Response(options.transformPageChunk({ html: '<html data-theme="%theme%">' }))
		);
		const response = (await handle({ event, resolve } as never)) as Response;
		expect(await response.text()).toBe('<html data-theme="dark">');
		expect(event.locals.theme).toBe('dark');
	});

	it('deletes an unknown session cookie and treats the request as a visitor', async () => {
		const cookies = new Map([['session', 'unknown']]);
		expect((await send('/objekte', { cookies })).result).toEqual({ redirect: '/anmelden' });
		expect(cookies.has('session')).toBe(false);
	});

	it('limits posts to the sign-in forms per client address', async () => {
		for (let attempt = 0; attempt < 10; attempt++) {
			const { resolved } = await send('/anmelden', { method: 'POST', clientAddress: '10.0.0.1' });
			expect(resolved).toBe(true);
		}
		expect((await send('/anmelden', { method: 'POST', clientAddress: '10.0.0.1' })).result).toEqual(
			{ error: 429, message: expect.stringContaining('Zu viele Versuche') }
		);
		// The same path from another address, and pages that read, are not affected.
		expect((await send('/anmelden', { method: 'POST', clientAddress: '10.0.0.2' })).resolved).toBe(
			true
		);
		expect((await send('/anmelden', { clientAddress: '10.0.0.1' })).resolved).toBe(true);
		// Reset and invitation links count toward the same limit.
		const result = await send('/einladung/token', { method: 'POST', clientAddress: '10.0.0.1' });
		expect(result.result).toMatchObject({ error: 429 });
	});

	it('counts Mieterportal posts apart from the sign-in forms', async () => {
		for (let attempt = 0; attempt < 10; attempt++) {
			const { resolved } = await send('/mieterportal/token', {
				method: 'POST',
				clientAddress: '10.0.0.3'
			});
			expect(resolved).toBe(true);
		}
		const portal = await send('/mieterportal/token', { method: 'POST', clientAddress: '10.0.0.3' });
		expect(portal.result).toMatchObject({ error: 429 });
		// The landlord on the same connection can still sign in, and a sign-in does not use up the
		// tenant's posts.
		expect((await send('/anmelden', { method: 'POST', clientAddress: '10.0.0.3' })).resolved).toBe(
			true
		);
	});

	it('allows public /termin/ routes and counts their posts apart from sign-in', async () => {
		expect((await send('/termin/code', { clientAddress: '10.0.0.4' })).resolved).toBe(true);
		for (let attempt = 0; attempt < 10; attempt++) {
			const { resolved } = await send('/termin/code', {
				method: 'POST',
				clientAddress: '10.0.0.4'
			});
			expect(resolved).toBe(true);
		}
		const log = vi.spyOn(console, 'info').mockImplementation(() => {});
		const limited = await send('/termin/code', {
			method: 'POST',
			clientAddress: '10.0.0.4',
			routeId: '/termin/[code]'
		});
		expect(limited.result).toMatchObject({ error: 429 });
		expect(log.mock.calls).toEqual([['[appointment_booking] rejected', 'rate_limit']]);
		log.mockRestore();
		expect((await send('/anmelden', { method: 'POST', clientAddress: '10.0.0.4' })).resolved).toBe(
			true
		);
	});

	it('limits assistant posts per account and user with JSON 429 and no-store apart from sign-in forms', async () => {
		const { token } = await createSession(db, 'user-a');
		const cookies = new Map([['session', token]]);
		for (let attempt = 0; attempt < 10; attempt++) {
			const path = attempt % 2 === 0 ? '/assistent' : '/assistent/aktion';
			const { resolved } = await send(path, { method: 'POST', cookies, clientAddress: '10.0.0.5' });
			expect(resolved).toBe(true);
		}
		for (const path of ['/assistent', '/assistent/aktion']) {
			const limited = (await send(path, { method: 'POST', cookies, clientAddress: '10.0.0.5' }))
				.result as { data: Response };
			expect(limited.data.status).toBe(429);
			expect(limited.data.headers.get('cache-control')).toBe('no-store');
			expect(await limited.data.json()).toMatchObject({
				ok: false,
				error: expect.stringContaining('KI-Anfragen')
			});
		}
		expect((await send('/anmelden', { method: 'POST', clientAddress: '10.0.0.5' })).resolved).toBe(
			true
		);
		expect(
			(await send('/assistent/auslesen', { method: 'POST', cookies, clientAddress: '10.0.0.5' }))
				.resolved
		).toBe(true);
	});

	it('refuses writes of an account whose trial ended without a subscription', async () => {
		Object.assign(env, { BILLING_REQUIRED: true, STRIPE_SECRET_KEY: 'sk', STRIPE_PRICE_ID: 'p' });
		await db
			.update(accounts)
			.set({ trialEndsAt: new Date('2020-01-01') })
			.where(eq(accounts.id, 'a'));
		const { token } = await createSession(db, 'user-a');
		const cookies = new Map([['session', token]]);
		expect((await send('/objekte', { cookies })).resolved).toBe(true);
		expect((await send('/objekte/neu', { method: 'POST', cookies })).result).toMatchObject({
			error: 403
		});
	});

	it('keeps /api/jobs reachable in DEMO mode instead of redirecting to /demo', async () => {
		env.DEMO = true;
		expect((await send('/api/jobs', { method: 'POST' })).resolved).toBe(true);
	});

	it('rate-limits POST /assistent/entwurf per account and user with JSON 429 and no-store', async () => {
		const { token: tokenA } = await createSession(db, 'user-a');
		const { token: tokenB } = await createSession(db, 'user-b');
		const cookiesA = new Map([['session', tokenA]]);
		const cookiesB = new Map([['session', tokenB]]);
		for (let attempt = 0; attempt < 10; attempt++) {
			const { resolved } = await send('/assistent/entwurf', {
				method: 'POST',
				cookies: cookiesA
			});
			expect(resolved).toBe(true);
		}
		const limited = (
			await send('/assistent/entwurf', {
				method: 'POST',
				cookies: cookiesA
			})
		).result as { data: Response };
		expect(limited.data.status).toBe(429);
		expect(limited.data.headers.get('cache-control')).toBe('no-store');
		expect(await limited.data.json()).toMatchObject({
			ok: false,
			error: expect.stringContaining('KI-Anfragen')
		});
		expect((await send('/assistent/entwurf', { method: 'POST', cookies: cookiesB })).resolved).toBe(
			true
		);
	});

	it('rate limits POST /assistent/auslesen per account and user with JSON 429 and no-store', async () => {
		const { token } = await createSession(db, 'user-b');
		const cookies = new Map([['session', token]]);
		for (let i = 0; i < 10; i++) {
			expect(
				(await send('/assistent/auslesen', { method: 'POST', cookies, clientAddress: '10.0.0.9' }))
					.resolved
			).toBe(true);
		}
		const limited = (
			await send('/assistent/auslesen', { method: 'POST', cookies, clientAddress: '10.0.0.9' })
		).result as { data: Response };
		expect(limited.data.status).toBe(429);
		expect(limited.data.headers.get('cache-control')).toBe('no-store');
		expect(await limited.data.json()).toMatchObject({
			error: expect.stringContaining('KI-Anfragen')
		});
		expect(
			(await send('/assistent', { method: 'POST', cookies, clientAddress: '10.0.0.9' })).resolved
		).toBe(true);
	});

	it('rate-limits 401 auth failures on POST /api/inbound-email without throttling valid deliveries', async () => {
		const callInbound = async (status: number, clientAddress: string) => {
			const event = routeEvent(db, {
				url: '/api/inbound-email',
				form: {},
				clientAddress,
				user: null
			}) as { locals: App.Locals };
			const resolve = vi.fn(async () => new Response('resp', { status }));
			const result = await outcome(() => handle({ event, resolve } as never));
			return (result as { data: Response }).data;
		};
		for (let attempt = 0; attempt < 10; attempt++) {
			expect((await callInbound(401, '10.0.0.9')).status).toBe(401);
		}
		const blocked = await callInbound(401, '10.0.0.9');
		expect(blocked.status).toBe(429);
		expect(blocked.headers.get('X-Content-Type-Options')).toBe('nosniff');
		expect(blocked.headers.get('X-Robots-Tag')).toBe('noindex, nofollow');
		// Valid deliveries (200) are not counted against or blocked by the failure bucket.
		for (let ok = 0; ok < 12; ok++) {
			expect((await callInbound(200, '10.0.0.9')).status).toBe(200);
		}
	});
});

describe('handleError', () => {
	it('answers a foreign key violation as a conflict and keeps other errors generic', async () => {
		const event = routeEvent(await testDatabase());
		const conflict = await handleError({
			kind: 'unknown',
			error: new Error('Failed query', { cause: new Error('FOREIGN KEY constraint failed') }),
			event
		});
		expect(conflict).toMatchObject({
			status: 409,
			message: expect.stringContaining('Lade die Seite neu')
		});
		const log = vi.spyOn(console, 'error').mockImplementation(() => {});
		expect(await handleError({ kind: 'unknown', error: new Error('boom'), event })).toBeUndefined();
		expect(log).toHaveBeenCalled();
		log.mockRestore();
	});
});
