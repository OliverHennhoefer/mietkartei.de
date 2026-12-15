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
	DEMO: false
}));
vi.mock('$app/env/private', () => env);

let db: Database;
const key = 'sk-ant-api03-abcdefghijklmnopqrstuvwxyz-1234';

beforeEach(async () => {
	Object.assign(env, { ASSISTANT_KEY_SECRET: 'ein langes geheimnis für die tests', DEMO: false });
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
		expect(parseOwnKey({ provider: 'mistral', apiKey: key })).toMatchObject({ ok: false });
		expect(parseOwnKey({ provider: 'openai', apiKey: 'kurz' })).toMatchObject({ ok: false });
		expect(
			parseOwnKey({ provider: 'openai', apiKey: 'mit leerzeichen drin 1234567890' })
		).toMatchObject({ ok: false });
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
