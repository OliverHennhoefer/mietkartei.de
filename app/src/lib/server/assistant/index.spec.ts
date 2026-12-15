import { existsSync } from 'node:fs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Database } from '../db';
import { assistantBudget, assistantConsents, assistantUsage } from '../db/schema';
import { testDatabase } from '../testing';
import {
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
	parseConversation,
	privacyUrl,
	recordConsent,
	systemPrompt
} from './index';
import type { Completion } from './providers';

const env = vi.hoisted(() => ({
	DEMO: false,
	HOSTED: true,
	ASSISTANT_PROVIDER: 'anthropic' as '' | 'anthropic' | 'openai' | 'gemini',
	ASSISTANT_API_KEY: 'key',
	ASSISTANT_MODEL: '',
	ASSISTANT_MONTHLY_LIMIT: undefined as number | undefined,
	ASSISTANT_DAILY_LIMIT: undefined as number | undefined,
	ASSISTANT_PRIVACY_URL: '',
	ASSISTANT_API_BASE: ''
}));
vi.mock('$app/env/private', async (importOriginal) => {
	const actual = await importOriginal<Record<string, unknown>>();
	return new Proxy(actual, {
		get: (target, name: string) => (name in env ? env[name as keyof typeof env] : target[name])
	});
});

let db: Database;
const question = [{ role: 'user' as const, content: 'Welche Kosten darf ich umlegen?' }];
const ok = vi.fn(async (): Promise<Completion> => ({ ok: true, text: 'Die 17 Kostenarten.' }));

beforeEach(async () => {
	Object.assign(env, {
		DEMO: false,
		HOSTED: true,
		ASSISTANT_PROVIDER: 'anthropic',
		ASSISTANT_API_KEY: 'key',
		ASSISTANT_MONTHLY_LIMIT: undefined,
		ASSISTANT_DAILY_LIMIT: undefined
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
		expect(await answer(db, 'a', question, ok)).toMatchObject({
			ok: false,
			status: 403,
			consentNeeded: true
		});
		expect(ok).not.toHaveBeenCalled();
		expect(await assistantStatus(db, 'a')).toMatchObject({
			consentNeeded: true,
			provider: { company: 'Anthropic, PBC' },
			privacyUrl: 'https://mietkartei.de/datenschutz/#chat-assistent',
			used: 0,
			limit: 50
		});
		await recordConsent(db, 'a');
		await recordConsent(db, 'a');
		expect(await db.select().from(assistantConsents)).toMatchObject([
			{ accountId: 'a', provider: 'anthropic', version: CONSENT_VERSION }
		]);
		expect(await answer(db, 'a', question, ok)).toEqual({
			ok: true,
			answer: 'Die 17 Kostenarten.',
			used: 1,
			limit: 50
		});
		// Another provider asks again; another key does not.
		env.ASSISTANT_API_KEY = 'other';
		expect((await assistantStatus(db, 'a')).consentNeeded).toBe(false);
		env.ASSISTANT_PROVIDER = 'openai';
		expect((await assistantStatus(db, 'a')).consentNeeded).toBe(true);
		// Another account has its own consent.
		env.ASSISTANT_PROVIDER = 'anthropic';
		expect((await assistantStatus(db, 'b')).consentNeeded).toBe(true);
	});

	it('sends the question with matching documentation, never more than asked', async () => {
		await recordConsent(db, 'a');
		await answer(db, 'a', question, ok);
		const request = ok.mock.calls[0][0 as never] as unknown as {
			system: string;
			messages: unknown;
			model: string;
		};
		expect(request.model).toBe('claude-haiku-5-5');
		expect(request.messages).toEqual(question);
		expect(request.system).toContain('https://mietkartei.de/ratgeber/umlagefaehige-nebenkosten/');
		expect(request.system).toContain('/betriebskosten/belege: Betriebskosten › Belege');
	});

	it('stops at the monthly limit and gives a question back when the provider fails', async () => {
		env.ASSISTANT_MONTHLY_LIMIT = 2;
		await recordConsent(db, 'a');
		const failing = vi.fn(async (): Promise<Completion> => ({
			ok: false,
			status: 502,
			error: 'Weg.'
		}));
		expect(await answer(db, 'a', question, failing)).toEqual({
			ok: false,
			status: 502,
			error: 'Weg.'
		});
		expect(await answer(db, 'a', question, ok)).toMatchObject({ ok: true, used: 1 });
		expect(await answer(db, 'a', question, ok)).toMatchObject({ ok: true, used: 2 });
		expect(await answer(db, 'a', question, ok)).toMatchObject({ ok: false, status: 429 });
		expect(ok).toHaveBeenCalledTimes(2);
		expect(await db.select().from(assistantUsage)).toMatchObject([{ accountId: 'a', requests: 2 }]);
	});

	it('gives the demo two real answers, then the fixed text', async () => {
		env.DEMO = true;
		await recordConsent(db, 'a');
		expect(await answer(db, 'a', question, ok)).toMatchObject({ ok: true, used: 1, limit: 2 });
		expect(await answer(db, 'a', question, ok)).toMatchObject({ ok: true, used: 2 });
		expect(await answer(db, 'a', question, ok)).toEqual({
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
		for (const account of ['a', 'b']) await recordConsent(db, account);
		expect(await answer(db, 'a', question, ok)).toMatchObject({ ok: true });
		expect(await answer(db, 'b', question, ok)).toMatchObject({ ok: false, status: 429 });
		expect(ok).toHaveBeenCalledTimes(1);
		expect(await db.select().from(assistantBudget)).toEqual([{ day: currentDay(), requests: 1 }]);
		expect(await db.select().from(assistantUsage)).toMatchObject([{ accountId: 'a', requests: 1 }]);
	});

	it('gives the demo the fixed text once the day is used up, and a failed answer back', async () => {
		Object.assign(env, { DEMO: true, ASSISTANT_DAILY_LIMIT: 1 });
		await recordConsent(db, 'a');
		await recordConsent(db, 'b');
		const failing = vi.fn(async (): Promise<Completion> => ({
			ok: false,
			status: 502,
			error: 'Weg.'
		}));
		expect(await answer(db, 'a', question, failing)).toMatchObject({ ok: false });
		expect(await answer(db, 'a', question, ok)).toMatchObject({ ok: true, used: 1 });
		expect(await answer(db, 'b', question, ok)).toEqual({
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
		expect(await assistantStatus(db, 'a')).toMatchObject({
			consentNeeded: false,
			used: 0,
			limit: null
		});
		expect(await answer(db, 'a', question, ok)).toMatchObject({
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
		await recordConsent(db, 'a');
		const failing = vi.fn(async (): Promise<Completion> => ({
			ok: false,
			status: 502,
			error: 'Weg.'
		}));
		expect(await answer(db, 'a', question, failing)).toMatchObject({ ok: false });
		const long = [
			{
				role: 'user' as const,
				content: 'Wie rechne ich die Grundsteuer ab, wenn ein Haus mehrere Wohnungen hat?'
			}
		];
		expect(await answer(db, 'a', long, ok)).toMatchObject({ ok: true, used: 1, limit: null });
		expect(await db.select().from(assistantBudget)).toEqual([]);
	});

	it('is not there without a key outside the demo', async () => {
		env.ASSISTANT_API_KEY = '';
		expect(await answer(db, 'a', question, ok)).toMatchObject({ ok: false, status: 404 });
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
});
