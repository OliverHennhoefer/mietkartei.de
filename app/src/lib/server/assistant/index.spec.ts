import { existsSync } from 'node:fs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import type { Database } from '../db';
import {
	accounts,
	assistantBudget,
	assistantConsents,
	assistantUsage,
	auditLog,
	tasks
} from '../db/schema';
import { contextA, managerA, ownerA, testDatabase } from '../testing';
import { saveOwnKey } from './keys';

const userA = ownerA;
const userB = { ...ownerA, id: 'user-b', email: 'b@example.org', accountId: 'b' };
import {
	accountRole,
	answer,
	appPages,
	assistantDailyLimit,
	assistantEnabled,
	assistantLimit,
	assistantStatus,
	CONSENT_VERSION,
	currentDay,
	currentPeriod,
	DEMO_TEXT,
	effectiveRole,
	parseConversation,
	privacyUrl,
	recordConsent,
	roleSettings,
	setAssistantRole,
	systemPrompt
} from './index';
import type { Completion, CompletionRequest } from './providers';

const env = vi.hoisted(() => ({
	DEMO: false,
	HOSTED: true,
	ASSISTANT_PROVIDER: 'anthropic' as
		'' | 'anthropic' | 'openai' | 'gemini' | 'mistral' | 'openai_compatible',
	ASSISTANT_API_KEY: 'key',
	ASSISTANT_MODEL: '',
	ASSISTANT_MONTHLY_LIMIT: undefined as number | undefined,
	ASSISTANT_DAILY_LIMIT: undefined as number | undefined,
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
const question = [{ role: 'user' as const, content: 'Welche Kosten darf ich umlegen?' }];
const ok = vi.fn(async (): Promise<Completion> => ({
	ok: true,
	text: 'Die 17 Kostenarten.',
	calls: [],
	raw: null
}));

beforeEach(async () => {
	Object.assign(env, {
		DEMO: false,
		HOSTED: true,
		ASSISTANT_PROVIDER: 'anthropic',
		ASSISTANT_API_KEY: 'key',
		ASSISTANT_MONTHLY_LIMIT: undefined,
		ASSISTANT_DAILY_LIMIT: undefined,
		ASSISTANT_KEY_SECRET: ''
	});
	ok.mockClear();
	db = await testDatabase();
});

describe('assistant', () => {
	it('is off without provider or key, except in the demo', () => {
		expect(assistantEnabled()).toBe(true);
		env.ASSISTANT_API_KEY = '';
		expect(assistantEnabled()).toBe(false);
		env.DEMO = true;
		expect(assistantEnabled()).toBe(true);
	});

	it('limits the hosted variant per month, a self-hosted one only when asked', () => {
		expect(assistantLimit()).toBe(50);
		env.ASSISTANT_MONTHLY_LIMIT = 10;
		expect(assistantLimit()).toBe(10);
		Object.assign(env, { HOSTED: false, ASSISTANT_MONTHLY_LIMIT: undefined });
		expect(assistantLimit()).toBeNull();
		env.DEMO = true;
		expect(assistantLimit()).toBe(2);
	});

	it('counts by the month in Berlin', () => {
		expect(currentPeriod(new Date('2026-12-31T23:30:00Z'))).toBe('2027-01');
		expect(currentPeriod(new Date('2026-12-31T22:30:00Z'))).toBe('2026-12');
	});

	it('answers only after consent, per provider and notice version', async () => {
		expect(await answer(db, userA, question, { send: ok })).toMatchObject({
			ok: false,
			status: 403,
			consentNeeded: true
		});
		expect(ok).not.toHaveBeenCalled();
		expect(await assistantStatus(db, userA)).toMatchObject({
			consentNeeded: true,
			provider: { company: 'Anthropic, PBC' },
			privacyUrl: 'https://mietkartei.de/datenschutz/#chat-assistent',
			used: 0,
			limit: 50
		});
		await recordConsent(db, userA);
		await recordConsent(db, userA);
		expect(await db.select().from(assistantConsents)).toMatchObject([
			{ accountId: 'a', provider: 'anthropic', version: CONSENT_VERSION }
		]);
		expect(await answer(db, userA, question, { send: ok })).toEqual({
			ok: true,
			answer: 'Die 17 Kostenarten.',
			used: 1,
			limit: 50
		});
		// Another provider asks again; another key does not.
		env.ASSISTANT_API_KEY = 'other';
		expect((await assistantStatus(db, userA)).consentNeeded).toBe(false);
		env.ASSISTANT_PROVIDER = 'openai';
		expect((await assistantStatus(db, userA)).consentNeeded).toBe(true);
		// Another account has its own consent.
		env.ASSISTANT_PROVIDER = 'anthropic';
		expect((await assistantStatus(db, userB)).consentNeeded).toBe(true);
	});

	it('sends the question with matching documentation, never more than asked', async () => {
		await recordConsent(db, userA);
		await answer(db, userA, question, { send: ok });
		const request = ok.mock.calls[0][0 as never] as unknown as {
			system: string;
			systemDynamic?: string;
			messages: unknown;
			model: string;
		};
		expect(request.model).toBe('claude-haiku-5-5');
		expect(request.messages).toEqual(question);
		expect(request.systemDynamic).toContain(
			'https://mietkartei.de/ratgeber/umlagefaehige-nebenkosten/'
		);
		expect(request.system).toContain('/betriebskosten/belege: Betriebskosten › Belege');
	});

	it('stops at the monthly limit and gives a question back when the provider fails', async () => {
		env.ASSISTANT_MONTHLY_LIMIT = 2;
		await recordConsent(db, userA);
		const failing = vi.fn(async (): Promise<Completion> => ({
			ok: false,
			status: 502,
			error: 'Weg.'
		}));
		expect(await answer(db, userA, question, { send: failing })).toEqual({
			ok: false,
			status: 502,
			error: 'Weg.'
		});
		expect(await answer(db, userA, question, { send: ok })).toMatchObject({ ok: true, used: 1 });
		expect(await answer(db, userA, question, { send: ok })).toMatchObject({ ok: true, used: 2 });
		expect(await answer(db, userA, question, { send: ok })).toMatchObject({
			ok: false,
			status: 429
		});
		expect(ok).toHaveBeenCalledTimes(2);
		expect(await db.select().from(assistantUsage)).toMatchObject([{ accountId: 'a', requests: 2 }]);
	});

	it('gives the demo two real answers, then the fixed text', async () => {
		env.DEMO = true;
		await recordConsent(db, userA);
		expect(await answer(db, userA, question, { send: ok })).toMatchObject({
			ok: true,
			used: 1,
			limit: 2
		});
		expect(await answer(db, userA, question, { send: ok })).toMatchObject({ ok: true, used: 2 });
		expect(await answer(db, userA, question, { send: ok })).toEqual({
			ok: true,
			answer: DEMO_TEXT,
			used: 2,
			limit: 2,
			fixed: true
		});
		expect(ok).toHaveBeenCalledTimes(2);
	});

	it('limits the whole instance per day: the demo and hosted by default, self-hosted when asked', () => {
		expect(assistantDailyLimit()).toBe(1000);
		env.DEMO = true;
		expect(assistantDailyLimit()).toBe(200);
		Object.assign(env, { DEMO: false, HOSTED: false });
		expect(assistantDailyLimit()).toBeNull();
		env.ASSISTANT_DAILY_LIMIT = 30;
		expect(assistantDailyLimit()).toBe(30);
		expect(currentDay(new Date('2026-12-31T23:30:00Z'))).toBe('2027-01-01');
	});

	it('stops all accounts at the daily limit and leaves their own quota untouched', async () => {
		env.ASSISTANT_DAILY_LIMIT = 1;
		for (const account of ['a', 'b']) await recordConsent(db, account === 'a' ? userA : userB);
		expect(await answer(db, userA, question, { send: ok })).toMatchObject({ ok: true });
		expect(await answer(db, userB, question, { send: ok })).toMatchObject({
			ok: false,
			status: 429
		});
		expect(ok).toHaveBeenCalledTimes(1);
		expect(await db.select().from(assistantBudget)).toEqual([{ day: currentDay(), requests: 1 }]);
		expect(await db.select().from(assistantUsage)).toMatchObject([{ accountId: 'a', requests: 1 }]);
	});

	it('gives the demo the fixed text once the day is used up, and a failed answer back', async () => {
		Object.assign(env, { DEMO: true, ASSISTANT_DAILY_LIMIT: 1 });
		await recordConsent(db, userA);
		await recordConsent(db, userB);
		const failing = vi.fn(async (): Promise<Completion> => ({
			ok: false,
			status: 502,
			error: 'Weg.'
		}));
		expect(await answer(db, userA, question, { send: failing })).toMatchObject({ ok: false });
		expect(await answer(db, userA, question, { send: ok })).toMatchObject({ ok: true, used: 1 });
		expect(await answer(db, userB, question, { send: ok })).toEqual({
			ok: true,
			answer: DEMO_TEXT,
			used: 0,
			limit: 2,
			fixed: true
		});
		expect(ok).toHaveBeenCalledTimes(1);
	});

	it('gives the demo without a key the fixed text at once, with no consent or counter', async () => {
		Object.assign(env, { DEMO: true, ASSISTANT_API_KEY: '' });
		expect(await assistantStatus(db, userA)).toMatchObject({
			consentNeeded: false,
			used: 0,
			limit: null
		});
		expect(await answer(db, userA, question, { send: ok })).toMatchObject({
			answer: DEMO_TEXT,
			used: 0,
			limit: null,
			fixed: true
		});
		expect(ok).not.toHaveBeenCalled();
	});

	it('takes alternating turns that end with a question', () => {
		expect(
			parseConversation([
				{ role: 'assistant', content: 'Hallo!' },
				{ role: 'user', content: ' Frage ' },
				{ role: 'user', content: 'Nachtrag' }
			])
		).toEqual({ ok: true, messages: [{ role: 'user', content: 'Frage\n\nNachtrag' }] });
		expect(parseConversation([{ role: 'assistant', content: 'x' }])).toMatchObject({ ok: false });
		expect(parseConversation([{ role: 'system', content: 'x' }])).toMatchObject({ ok: false });
		expect(parseConversation([{ role: 'user', content: 'x'.repeat(1001) }])).toMatchObject({
			ok: false,
			error: expect.stringContaining('1000')
		});
		expect(
			parseConversation([
				{ role: 'user', content: 'x'.repeat(1001) },
				{ role: 'assistant', content: '   ' }
			])
		).toMatchObject({
			ok: false,
			error: expect.stringContaining('1000')
		});
		expect(parseConversation('nope')).toMatchObject({ ok: false });
	});

	it('lists only app pages that actually exist as routes', () => {
		const paths = appPages()
			.split('\n')
			.map((line) => line.split(':', 1)[0]);
		expect(paths.length).toBeGreaterThan(0);
		for (const path of paths) {
			const page = new URL(`../../../routes${path}/+page.svelte`, import.meta.url);
			expect(existsSync(page), `${path} should have a +page.svelte`).toBe(true);
		}
	});

	it('tells the model when it runs on a self-hosted instance', () => {
		expect(systemPrompt([], true)).toContain('selbst betriebenen Installation');
		expect(systemPrompt([], false)).not.toContain('selbst betriebenen Installation');
	});

	it('never sends the user to outside AI assistants for account data', () => {
		for (const role of ['help', 'read', 'write'] as const) {
			expect(systemPrompt([], false, role)).toContain('Verweise nie auf andere KI-Assistenten');
		}
		// Without access it points to the setting that grants it, in the chat itself.
		expect(systemPrompt([], false, 'help')).toContain('[Zugänge](/einstellungen/zugaenge)');
		expect(systemPrompt([], false, 'read')).not.toContain('[Zugänge](/einstellungen/zugaenge)');
	});

	it("links the hosted notice, an operator's own, or none", () => {
		expect(privacyUrl()).toBe('https://mietkartei.de/datenschutz/#chat-assistent');
		env.HOSTED = false;
		expect(privacyUrl()).toBe('');
		env.ASSISTANT_PRIVACY_URL = 'https://example.org/datenschutz';
		expect(privacyUrl()).toBe('https://example.org/datenschutz');
		env.ASSISTANT_PRIVACY_URL = '';
	});

	it('answers without any limit on a self-hosted instance and gives nothing back to count', async () => {
		env.HOSTED = false;
		await recordConsent(db, userA);
		const failing = vi.fn(async (): Promise<Completion> => ({
			ok: false,
			status: 502,
			error: 'Weg.'
		}));
		expect(await answer(db, userA, question, { send: failing })).toMatchObject({ ok: false });
		const long = [
			{
				role: 'user' as const,
				content: 'Wie rechne ich die Grundsteuer ab, wenn ein Haus mehrere Wohnungen hat?'
			}
		];
		expect(await answer(db, userA, long, { send: ok })).toMatchObject({
			ok: true,
			used: 1,
			limit: null
		});
		expect(await db.select().from(assistantBudget)).toEqual([]);
	});

	it('is not there without a key outside the demo', async () => {
		env.ASSISTANT_API_KEY = '';
		expect(await answer(db, userA, question, { send: ok })).toMatchObject({
			ok: false,
			status: 404
		});
	});

	it('refuses turns that are not objects and skips empty ones', () => {
		expect(parseConversation([null])).toEqual({ ok: false, error: 'Ungültige Anfrage.' });
		expect(
			parseConversation([
				{ role: 'user', content: '  ' },
				{ role: 'user', content: 'Frage?' }
			])
		).toEqual({
			ok: true,
			messages: [{ role: 'user', content: 'Frage?' }]
		});
	});

	it("sets the role only with a provider, records the owner's consent once and logs it", async () => {
		env.ASSISTANT_API_KEY = '';
		expect(await setAssistantRole(db, contextA, 'read')).toBe('no-provider');
		env.ASSISTANT_API_KEY = 'key';
		expect(await setAssistantRole(db, contextA, 'help')).toBe('unchanged');
		expect(await setAssistantRole(db, contextA, 'read')).toBe('changed');
		expect(await setAssistantRole(db, contextA, 'write')).toBe('changed');
		expect(await setAssistantRole(db, contextA, 'write')).toBe('unchanged');
		expect(await accountRole(db, 'a')).toBe('write');
		expect(
			(await db.select().from(assistantConsents)).map((row) => [row.scope, row.provider])
		).toEqual([['data', 'anthropic']]);
		expect((await db.select().from(auditLog)).map((entry) => entry.summary)).toEqual([
			'Hilfe-Assistent darf Daten lesen; Zustimmung zur Weitergabe der Kontodaten an Anthropic, PBC',
			'Hilfe-Assistent darf Daten lesen und nach Bestätigung ändern'
		]);
		expect(await setAssistantRole(db, contextA, 'help')).toBe('changed');
		expect(await accountRole(db, 'a')).toBe('help');
	});

	it('works with what the owner agreed to: a new provider and viewers get less', async () => {
		await setAssistantRole(db, contextA, 'write');
		expect(await effectiveRole(db, userA, 'anthropic')).toBe('write');
		expect(await effectiveRole(db, { ...userA, role: 'viewer' }, 'anthropic')).toBe('read');
		expect(await effectiveRole(db, userA, undefined)).toBe('help');
		env.ASSISTANT_PROVIDER = 'openai';
		expect(await effectiveRole(db, userA, 'openai')).toBe('help');
		expect(await roleSettings(db, 'a')).toMatchObject({
			role: 'write',
			company: 'OpenAI, L.L.C.',
			consentMissing: true
		});
		expect(await setAssistantRole(db, contextA, 'write')).toBe('changed');
		expect(await effectiveRole(db, userA, 'openai')).toBe('write');
		// The demo's data is made up: no consent needed.
		await db.update(accounts).set({ assistantRole: 'read' }).where(eq(accounts.id, 'b'));
		env.DEMO = true;
		expect(await effectiveRole(db, userB, 'openai')).toBe('read');
	});

	it('asks users again in the chat once the assistant may read', async () => {
		await recordConsent(db, userA);
		expect((await assistantStatus(db, userA)).consentNeeded).toBe(false);
		await setAssistantRole(db, contextA, 'read');
		expect(await assistantStatus(db, userA)).toMatchObject({ consentNeeded: true, role: 'read' });
		expect(await answer(db, userA, question, { send: ok })).toMatchObject({ status: 403 });
		await recordConsent(db, userA);
		expect((await assistantStatus(db, userA)).consentNeeded).toBe(false);
	});

	it('reads through the tools and hands a proposed change to the user', async () => {
		await setAssistantRole(db, contextA, 'write');
		await recordConsent(db, userA);
		await db.insert(tasks).values({ accountId: 'a', title: 'Heizung warten' });
		const requests: CompletionRequest[] = [];
		const replies: Completion[] = [
			{
				ok: true,
				text: '',
				calls: [{ id: '1', name: 'call_tool', input: { name: 'list_tasks', arguments: '{}' } }],
				raw: ['erste Runde']
			},
			{
				ok: true,
				text: '',
				calls: [
					{
						id: '2',
						name: 'call_tool',
						input: { name: 'create_task', arguments: '{"title":"Rauchmelder prüfen"}' }
					}
				],
				raw: ['zweite Runde']
			},
			{ ok: true, text: 'Bestätige unten, dann lege ich sie an.', calls: [], raw: null }
		];
		const send = vi.fn(async (request: CompletionRequest) => {
			requests.push(structuredClone(request));
			return replies.shift()!;
		});
		const result = await answer(db, userA, question, { send });
		expect(result).toMatchObject({
			ok: true,
			answer: 'Bestätige unten, dann lege ich sie an.',
			used: 1,
			pending: { tool: 'create_task', input: { title: 'Rauchmelder prüfen' } }
		});
		expect(requests[0].tools?.map((tool) => tool.name)).toEqual(
			expect.arrayContaining([
				'get_lease_profitability',
				'list_balances',
				'search_tools',
				'call_tool'
			])
		);
		expect(requests[0].system).toContain('schlage die Änderung dann mit call_tool vor');
		expect(requests[1].steps?.[0]).toMatchObject({
			raw: ['erste Runde'],
			results: [{ id: '1', name: 'call_tool', output: expect.stringContaining('Heizung warten') }]
		});
		expect(requests[2].steps).toHaveLength(2);
		expect(await db.select().from(tasks)).toHaveLength(1);
	});

	it('stops after a few rounds of tools, forbids tool calls on the final round, and counts the question once', async () => {
		await setAssistantRole(db, contextA, 'read');
		await recordConsent(db, userA);
		const seen: CompletionRequest[] = [];
		const looping = vi.fn(async (request: CompletionRequest): Promise<Completion> => {
			seen.push(structuredClone(request));
			return {
				ok: true,
				text: '',
				calls: [{ id: 'x', name: 'list_tasks', input: {} }],
				raw: null
			};
		});
		expect(await answer(db, userA, question, { send: looping })).toMatchObject({
			ok: true,
			answer: expect.stringContaining('zu viele Schritte'),
			used: 1
		});
		expect(looping).toHaveBeenCalledTimes(8);
		expect(seen[0].forbidToolCalls).toBeUndefined();
		expect(seen[7].forbidToolCalls).toBe(true);
		const silent = vi.fn(async (): Promise<Completion> => ({
			ok: true,
			text: '',
			calls: [],
			raw: null
		}));
		expect(await answer(db, userA, question, { send: silent })).toMatchObject({
			answer: 'Dazu habe ich nichts gefunden.'
		});
	});

	it('runs independent read calls in parallel, marks errors, and notes truncated answers', async () => {
		await setAssistantRole(db, contextA, 'read');
		await recordConsent(db, userA);
		const seen: CompletionRequest[] = [];
		const replies: Completion[] = [
			{
				ok: true,
				text: '',
				calls: [
					{ id: 'c1', name: 'list_properties', input: {} },
					{ id: 'c2', name: 'get_lease', input: {} }
				],
				raw: ['parallel']
			},
			{
				ok: true,
				text: 'Teilantwort',
				calls: [],
				raw: null,
				truncated: true
			}
		];
		const send = vi.fn(async (request: CompletionRequest) => {
			seen.push(structuredClone(request));
			return replies.shift()!;
		});
		const result = await answer(db, userA, question, { send });
		expect(result).toMatchObject({
			ok: true,
			answer: expect.stringContaining('Teilantwort')
		});
		expect(result.ok && result.answer).toContain('wegen der Länge gekürzt');
		expect(seen[1].steps?.[0].results).toEqual([
			expect.objectContaining({ id: 'c1', name: 'list_properties', output: '[]' }),
			expect.objectContaining({ id: 'c2', name: 'get_lease', isError: true })
		]);
	});

	it("asks with the account's own key, without the instance's limits or apiBase, and fails closed if unreadable", async () => {
		Object.assign(env, {
			ASSISTANT_KEY_SECRET: 'geheim-genug-fuer-tests',
			ASSISTANT_DAILY_LIMIT: 1,
			ASSISTANT_API_BASE: 'http://localhost:4300'
		});
		try {
			await saveOwnKey(db, contextA, 'gemini', 'AIzaSy-eigener-schluessel-1234');
			expect(await assistantStatus(db, userA)).toMatchObject({
				consentNeeded: true,
				ownKey: true,
				used: 0,
				limit: null,
				provider: { company: 'Google LLC' }
			});
			await recordConsent(db, userA);
			const send = vi.fn(async (request: CompletionRequest): Promise<Completion> => {
				expect(request).toMatchObject({
					provider: 'gemini',
					apiKey: 'AIzaSy-eigener-schluessel-1234',
					apiBase: undefined
				});
				return { ok: true, text: 'Ja.', calls: [], raw: null };
			});
			for (let index = 0; index < 3; index++)
				expect(await answer(db, userA, question, { send })).toMatchObject({
					ok: true,
					used: 0,
					limit: null
				});
			expect(await db.select().from(assistantBudget)).toEqual([]);
			expect(await db.select().from(assistantUsage)).toEqual([]);

			// Rotating the secret must not silently fall back to the instance's Anthropic provider.
			env.ASSISTANT_KEY_SECRET = 'anderes-geheimnis-fuer-tests';
			const fallbackSend = vi.fn(ok);
			expect(await answer(db, userA, question, { send: fallbackSend })).toMatchObject({
				ok: false,
				status: 502,
				error: expect.stringContaining('eigene API-Schlüssel')
			});
			expect(fallbackSend).not.toHaveBeenCalled();
		} finally {
			env.ASSISTANT_API_BASE = '';
		}
	});

	it('requires chat consent per person in the account and keeps consent when downgraded to help', async () => {
		await setAssistantRole(db, contextA, 'read');
		await recordConsent(db, userA);
		expect((await assistantStatus(db, userA)).consentNeeded).toBe(false);
		expect((await assistantStatus(db, managerA)).consentNeeded).toBe(true);
		expect(await answer(db, managerA, question, { send: ok })).toMatchObject({
			ok: false,
			status: 403,
			consentNeeded: true
		});
		await recordConsent(db, managerA);
		expect((await assistantStatus(db, managerA)).consentNeeded).toBe(false);
		// Downgrading the account back to 'help' does not ask users who already consented to '+daten' again.
		await setAssistantRole(db, contextA, 'help');
		expect((await assistantStatus(db, userA)).consentNeeded).toBe(false);
		expect((await assistantStatus(db, managerA)).consentNeeded).toBe(false);
	});

	it('enables openai_compatible from env without ASSISTANT_API_KEY and passes apiBase/model', async () => {
		Object.assign(env, {
			HOSTED: false,
			ASSISTANT_PROVIDER: 'openai_compatible',
			ASSISTANT_API_KEY: '',
			ASSISTANT_API_BASE: '',
			ASSISTANT_MODEL: ''
		});
		try {
			expect(assistantEnabled()).toBe(false);
			env.ASSISTANT_API_BASE = 'http://localhost:11434/v1';
			env.ASSISTANT_MODEL = 'llama3.2';
			expect(assistantEnabled()).toBe(true);
			await recordConsent(db, userA);
			const capture = vi.fn(async (req: CompletionRequest): Promise<Completion> => {
				expect(req.provider).toBe('openai_compatible');
				expect(req.apiBase).toBe('http://localhost:11434/v1');
				expect(req.model).toBe('llama3.2');
				expect(req.apiKey).toBe('');
				return { ok: true, text: 'Antwort', calls: [], raw: null };
			});
			expect(await answer(db, userA, question, { send: capture })).toMatchObject({
				ok: true,
				answer: 'Antwort'
			});
			expect(capture).toHaveBeenCalledOnce();
		} finally {
			Object.assign(env, { ASSISTANT_API_BASE: '', ASSISTANT_MODEL: '' });
		}
	});
});
