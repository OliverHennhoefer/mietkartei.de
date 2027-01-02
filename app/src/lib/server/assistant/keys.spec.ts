import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Database } from '../db';
import { assistantKeys, auditLog } from '../db/schema';
import { contextA, contextB, testDatabase } from '../testing';
import {
	deleteOwnKey,
	ownKey,
	ownKeysEnabled,
	ownKeyState,
	ownKeySummary,
	parseOwnKey,
	saveOwnKey
} from './keys';

const env = vi.hoisted(() => ({
	ASSISTANT_KEY_SECRET: 'ein langes geheimnis für die tests',
	DEMO: false,
	HOSTED: false
}));
vi.mock('$app/env/private', () => env);

let db: Database;
const key = 'sk-ant-api03-abcdefghijklmnopqrstuvwxyz-1234';

beforeEach(async () => {
	Object.assign(env, {
		ASSISTANT_KEY_SECRET: 'ein langes geheimnis für die tests',
		DEMO: false,
		HOSTED: false
	});
	db = await testDatabase();
});

describe('own assistant keys', () => {
	it('are offered only with a secret, and never in the demo', () => {
		expect(ownKeysEnabled()).toBe(true);
		env.DEMO = true;
		expect(ownKeysEnabled()).toBe(false);
		Object.assign(env, { DEMO: false, ASSISTANT_KEY_SECRET: '' });
		expect(ownKeysEnabled()).toBe(false);
	});

	it('checks the provider and the shape of the key', () => {
		expect(parseOwnKey({ provider: 'anthropic', apiKey: ` ${key} ` })).toEqual({
			ok: true,
			provider: 'anthropic',
			apiKey: key
		});
		expect(parseOwnKey({ provider: 'mistral', apiKey: key })).toEqual({
			ok: true,
			provider: 'mistral',
			apiKey: key
		});
		expect(
			parseOwnKey({ provider: 'mistral', apiKey: key, model: 'mistral-medium-latest' })
		).toEqual({
			ok: true,
			provider: 'mistral',
			apiKey: key,
			model: 'mistral-medium-latest'
		});
		expect(parseOwnKey({ provider: 'unknown', apiKey: key })).toMatchObject({ ok: false });
		expect(parseOwnKey({ provider: 'openai', apiKey: 'kurz' })).toMatchObject({ ok: false });
		expect(
			parseOwnKey({ provider: 'openai', apiKey: 'mit leerzeichen drin 1234567890' })
		).toMatchObject({ ok: false });
		expect(
			parseOwnKey({ provider: 'mistral', apiKey: key, model: 'bad model name' })
		).toMatchObject({ ok: false });
	});

	it('validates openai_compatible endpoints according to HOSTED mode', () => {
		expect(
			parseOwnKey({
				provider: 'openai_compatible',
				apiKey: '',
				apiBase: 'http://localhost:11434/v1',
				model: 'llama3.2'
			})
		).toEqual({
			ok: true,
			provider: 'openai_compatible',
			apiKey: '',
			apiBase: 'http://localhost:11434/v1',
			model: 'llama3.2'
		});
		expect(
			parseOwnKey({
				provider: 'openai_compatible',
				apiKey: '',
				apiBase: 'http://localhost:11434/v1',
				model: ''
			})
		).toMatchObject({ ok: false });
		expect(
			parseOwnKey({
				provider: 'openai_compatible',
				apiKey: 'has space',
				apiBase: 'http://localhost:11434/v1',
				model: 'llama3.2'
			})
		).toMatchObject({ ok: false });
		expect(
			parseOwnKey({
				provider: 'openai_compatible',
				apiKey: '',
				apiBase: 'http://169.254.169.254/latest/meta-data',
				model: 'llama3.2'
			})
		).toMatchObject({ ok: false });

		env.HOSTED = true;
		expect(
			parseOwnKey({
				provider: 'openai_compatible',
				apiKey: '',
				apiBase: 'http://localhost:11434/v1',
				model: 'llama3.2'
			})
		).toMatchObject({ ok: false, error: expect.stringContaining('HTTPS') });
		expect(
			parseOwnKey({
				provider: 'openai_compatible',
				apiKey: 'or-key-123',
				apiBase: 'https://openrouter.ai/api/v1',
				model: 'mistralai/mistral-small'
			})
		).toEqual({
			ok: true,
			provider: 'openai_compatible',
			apiKey: 'or-key-123',
			apiBase: 'https://openrouter.ai/api/v1',
			model: 'mistralai/mistral-small'
		});
	});

	it('stores the key encrypted, shows only its end and logs the provider', async () => {
		await saveOwnKey(db, contextA, 'anthropic', key);
		const [row] = await db.select().from(assistantKeys);
		expect(row.ciphertext).not.toContain(key);
		expect(row.hint).toBe('1234');
		expect(await ownKeySummary(db, 'a')).toMatchObject({ provider: 'anthropic', hint: '1234' });
		expect(await ownKey(db, 'a')).toEqual({ provider: 'anthropic', apiKey: key });
		expect(await ownKey(db, 'b')).toBeUndefined();
		const [entry] = await db.select().from(auditLog);
		expect(entry.summary).toContain('Anthropic');
		expect(entry.summary).not.toContain(key);
	});

	it('stores openai_compatible config as versioned encrypted JSON without a migration', async () => {
		await saveOwnKey(db, contextA, 'openai_compatible', '', {
			apiBase: 'http://localhost:11434/v1',
			model: 'llama3.2'
		});
		const [row] = await db.select().from(assistantKeys);
		expect(row.ciphertext).not.toContain('llama3.2');
		expect(row.ciphertext).not.toContain('localhost');
		expect(row.hint).toBe('localhost:11434 · llama3.2');
		expect(await ownKey(db, 'a')).toEqual({
			provider: 'openai_compatible',
			apiKey: '',
			apiBase: 'http://localhost:11434/v1',
			model: 'llama3.2'
		});
		const [entry] = await db.select().from(auditLog);
		expect(entry.summary).toContain('OpenAI-kompatiblen Endpunkt');

		// Switching to HOSTED rejects a previously stored local endpoint cleanly.
		env.HOSTED = true;
		expect(await ownKeyState(db, 'a')).toEqual({
			state: 'unreadable',
			provider: 'openai_compatible'
		});
	});

	it('replaces a key and cannot be read under another account or secret', async () => {
		await saveOwnKey(db, contextA, 'anthropic', key);
		await saveOwnKey(db, contextA, 'openai', `${key}-neu9`);
		expect(await ownKey(db, 'a')).toEqual({ provider: 'openai', apiKey: `${key}-neu9` });
		const [row] = await db.select().from(assistantKeys);
		await db.insert(assistantKeys).values({ ...row, accountId: 'b' });
		expect(await ownKey(db, 'b')).toBeUndefined();
		expect(await ownKeyState(db, 'b')).toEqual({ state: 'unreadable', provider: 'openai' });
		env.ASSISTANT_KEY_SECRET = 'ein ganz anderes geheimnis für die tests';
		expect(await ownKey(db, 'a')).toBeUndefined();
		expect(await ownKeyState(db, 'a')).toEqual({ state: 'unreadable', provider: 'openai' });
	});

	it('rejects malformed JSON envelopes for custom endpoints, keeps legacy {-prefixed keys, and clears consent on origin change', async () => {
		const { assistantConsents } = await import('../db/schema');
		const { secretBox } = await import('../secret-box');
		const box = secretBox('mietkartei assistant keys', () => env.ASSISTANT_KEY_SECRET);
		for (const payload of ['{"v":2,"apiKey":"x"}', '{not-json']) {
			const bad = await box.encrypt('a', payload);
			await db
				.insert(assistantKeys)
				.values({
					accountId: 'a',
					provider: 'openai_compatible',
					ciphertext: bad,
					hint: 'bad'
				})
				.onConflictDoUpdate({
					target: assistantKeys.accountId,
					set: { ciphertext: bad }
				});
			expect(await ownKeyState(db, 'a')).toEqual({
				state: 'unreadable',
				provider: 'openai_compatible'
			});
		}
		// Legacy non-custom key starting with '{' falls back cleanly as a raw key string.
		const legacyBraceKey = '{legacy-key-1234567890';
		const encLegacy = await box.encrypt('a', legacyBraceKey);
		await db
			.update(assistantKeys)
			.set({ provider: 'anthropic', ciphertext: encLegacy })
			.where((await import('drizzle-orm')).eq(assistantKeys.accountId, 'a'));
		expect(await ownKey(db, 'a')).toEqual({ provider: 'anthropic', apiKey: legacyBraceKey });

		await saveOwnKey(db, contextA, 'openai_compatible', 'token-1234', {
			apiBase: 'https://openrouter.ai/api/v1',
			model: 'mistral-small'
		});
		expect(await ownKeySummary(db, 'a')).toMatchObject({
			provider: 'openai_compatible',
			hint: 'openrouter.ai · mistral-small · …1234'
		});
		// Seed data and user consent for openai_compatible.
		await db.insert(assistantConsents).values([
			{ accountId: 'a', provider: 'openai_compatible', version: '2026-12-15', scope: 'data' },
			{
				accountId: 'a',
				userId: 'user-a',
				provider: 'openai_compatible',
				version: '2026-12-15+daten',
				scope: 'help'
			}
		]);
		// Same origin keeps existing consents.
		await saveOwnKey(db, contextA, 'openai_compatible', 'token-5678', {
			apiBase: 'https://openrouter.ai/api/v1',
			model: 'mistral-large'
		});
		expect(await db.select().from(assistantConsents)).toHaveLength(2);
		// Different origin clears existing consents in the same batch.
		await saveOwnKey(db, contextA, 'openai_compatible', 'token-9999', {
			apiBase: 'http://localhost:11434/v1',
			model: 'qwen2.5vl'
		});
		expect(await db.select().from(assistantConsents)).toHaveLength(0);

		await saveOwnKey(db, contextA, 'mistral', key, { model: 'mistral-large-latest' });
		expect(await ownKey(db, 'a')).toEqual({
			provider: 'mistral',
			apiKey: key,
			model: 'mistral-large-latest'
		});
	});

	it('deletes the key and logs it', async () => {
		expect(await deleteOwnKey(db, contextA)).toBe(false);
		await saveOwnKey(db, contextA, 'gemini', key);
		await saveOwnKey(db, contextB, 'gemini', key);
		expect(await deleteOwnKey(db, contextA)).toBe(true);
		expect(await ownKeySummary(db, 'a')).toBeUndefined();
		expect(await ownKeySummary(db, 'b')).toBeDefined();
		expect((await db.select().from(auditLog)).map((entry) => entry.action)).toContain('delete');
	});
});
