import { beforeEach, afterEach, expect, it, vi } from 'vitest';
import { authenticatorCode } from '../../../../e2e/authenticator';
import {
	createSession,
	changePassword,
	LOCKOUT_WINDOW,
	validateSession
} from '#lib/server/auth.ts';
import { deleteAccount } from '#lib/server/accounts.ts';
import type { Database } from '#lib/server/db/index.ts';
import { userFactors, sessions } from '#lib/server/db/schema.ts';
import { exportJson } from '#lib/server/export.ts';
import { requestPasswordReset } from '#lib/server/password-resets.ts';
import { finishChallenge, factorEnabled, startChallenge } from '#lib/server/second-factor.ts';
import {
	ownerA,
	outcome,
	PASSWORD,
	routeEvent,
	setPassword,
	testDatabase,
	memoryStorage,
	contextA
} from '#lib/server/testing.ts';
import { actions as login, load as loginLoad } from '../../anmelden/+page.server';
import { actions as reset } from '../../passwort-zuruecksetzen/[token]/+page.server';
import { actions, load } from './+page.server';

const env = vi.hoisted(() => ({
	DEMO: false,
	TOTP_KEY_SECRET: 'a long test secret just for this instance',
	HOSTED: false,
	REGISTRATION_EMAILS: '',
	FREE_ACCOUNT_EMAILS: '',
	SETUP_CODE: ''
}));
vi.mock('$app/env/private', () => env);

let db: Database;
let cookies: Map<string, string>;
const email = ownerA.email;
const password = PASSWORD;
const now = Date.UTC(2026, 1, 1, 12, 30, 1);
const home = '/objekte';
const event = (form: Record<string, string>) => routeEvent(db, { form, cookies });
const submit = (form: Record<string, string>, jar = new Map<string, string>()) =>
	outcome(() =>
		login.default(
			routeEvent(db, { user: null, form, cookies: jar, url: '/anmelden?weiter=%2Fobjekte' })
		)
	);
const setup = async () => {
	const { data } = (await outcome(() => actions.setup(event({ password })))) as {
		data: { setup: { secret: string; proof: string } };
	};
	return data.setup;
};
async function enable() {
	const { secret, proof } = await setup();
	const code = authenticatorCode(secret, now);
	const { data } = (await outcome(() => actions.enable(event({ proof, code })))) as {
		data: { codes: string[] };
	};
	return { secret, proof, code, codes: data.codes };
}

beforeEach(async () => {
	vi.useFakeTimers({ toFake: ['Date'] });
	vi.setSystemTime(now);
	db = await testDatabase();
	await setPassword(db, ownerA.id);
	cookies = new Map([['session', (await createSession(db, ownerA.id)).token]]);
});
afterEach(() => {
	vi.useRealTimers();
	env.TOTP_KEY_SECRET = 'a long test secret just for this instance';
	env.DEMO = false;
});

it('confirms the password and authenticator before activation, binding setup to the session and time', async () => {
	expect(await load(event({}))).toMatchObject({ available: true, enabled: false });
	expect(await outcome(() => actions.setup(event({ password: 'wrong' })))).toMatchObject({
		fail: 400
	});
	const { secret, proof } = await setup();
	const code = authenticatorCode(secret, now);
	expect(await outcome(() => actions.enable(event({ proof, code: 'bad' })))).toMatchObject({
		fail: 400,
		data: { setup: { secret } }
	});
	const another = new Map([['session', 'different']]);
	expect(
		await outcome(() => actions.enable(routeEvent(db, { form: { proof, code }, cookies: another })))
	).toMatchObject({ fail: 400 });
	vi.setSystemTime(now + 600000);
	expect(await outcome(() => actions.enable(event({ proof, code })))).toMatchObject({ fail: 400 });
	expect(await factorEnabled(db, ownerA.id)).toBe(false);
	env.DEMO = true;
	expect(await load(event({}))).toMatchObject({ available: false });
	expect(await outcome(() => actions.setup(event({ password })))).toMatchObject({ error: 400 });
	expect(await outcome(() => actions.enable(event({ proof, code })))).toMatchObject({ error: 400 });
});

it('protects the secret, revokes old sessions, rejects replays and honors the return path', async () => {
	const old = await createSession(db, ownerA.id);
	const { secret, codes, code, proof } = await enable();
	expect(new Set(codes).size).toBe(10);
	expect(await validateSession(db, old.token)).toBeUndefined();
	expect(await validateSession(db, cookies.get('session')!)).toBeDefined();
	expect(await outcome(() => actions.enable(event({ proof, code })))).toMatchObject({ fail: 400 });
	expect(await factorEnabled(db, 'user-b')).toBe(false);
	const [factor] = await db.select().from(userFactors);
	expect(JSON.stringify(factor)).not.toContain(secret);
	expect(JSON.stringify(factor)).not.toContain(codes[0].replaceAll('-', ''));
	let data = '';
	for await (const part of exportJson(db, 'a')) data += part;
	expect(data).not.toContain(factor.ciphertext);
	expect(data).not.toContain(factor.recoveryHashes[0]);
	expect(JSON.parse(data) as unknown).not.toHaveProperty('tables.user_factors');
	expect(await load(event({}))).toEqual({
		email,
		available: true,
		enabled: true,
		readable: true,
		recoveryCount: 10
	});
	const jar = new Map<string, string>();
	expect(await submit({ email, password }, jar)).toEqual({ data: { factor: true } });
	expect(jar.has('session')).toBe(false);
	expect(await db.select().from(sessions)).toHaveLength(1);
	expect(await submit({ code }, jar)).toMatchObject({ fail: 400, data: { wrongCode: true } });
	vi.setSystemTime(now + 30000);
	const next = authenticatorCode(secret);
	const replay = new Map(jar);
	expect(await submit({ code: next }, jar)).toEqual({ redirect: home });
	expect(jar.get('session')).toBeTruthy();
	expect(jar.has('session-factor')).toBe(false);
	expect(await submit({ code: codes[0] }, replay)).toMatchObject({
		fail: 400,
		data: { expired: true }
	});
	await submit({ email, password }, replay);
	expect(await submit({ code: next }, replay)).toMatchObject({
		fail: 400,
		data: { wrongCode: true }
	});
	vi.setSystemTime(now + 340000);
	expect(await submit({ code: codes[0] }, replay)).toMatchObject({
		fail: 400,
		data: { expired: true }
	});
});

it('allows exactly one use of a recovery code, even when two requests arrive together or the key was lost', async () => {
	const { codes } = await enable();
	const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
	try {
		env.TOTP_KEY_SECRET = '';
		expect(await load(event({}))).toMatchObject({
			enabled: true,
			available: false,
			readable: false,
			recoveryCount: 10
		});
		const challenge = (await startChallenge(db, ownerA.id))!;
		expect(await finishChallenge(db, challenge, '123456')).toMatchObject({ status: 'invalid' });
		expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining('[second-factor]'));
		const use = () => finishChallenge(db, challenge, codes[0].toLowerCase());
		const results = await Promise.all([use(), use()]);
		expect(results.filter((row) => row.status === 'ok')).toHaveLength(1);
		expect(await load(event({}))).toMatchObject({ recoveryCount: 9 });
		const second = (await startChallenge(db, ownerA.id))!;
		expect(await finishChallenge(db, second, codes[0])).toMatchObject({ status: 'invalid' });
		expect(
			await outcome(() => actions.disable(event({ password: 'no', code: codes[1] })))
		).toMatchObject({ fail: 400 });
		expect(await outcome(() => actions.disable(event({ password, code: codes[0] })))).toMatchObject(
			{
				fail: 400
			}
		);
		expect(await factorEnabled(db, ownerA.id)).toBe(true);
		expect(await outcome(() => actions.disable(event({ password, code: codes[1] })))).toEqual({
			data: { disabled: true }
		});
		expect(await factorEnabled(db, ownerA.id)).toBe(false);
		expect(await submit({ email, password })).toEqual({ redirect: home });
	} finally {
		errorSpy.mockRestore();
	}
});

it('accepts spaces in TOTP and recovery codes, detects a rotated secret, and regenerates recovery codes', async () => {
	const { secret, proof } = await setup();
	const code = authenticatorCode(secret, now);
	const spaced = `${code.slice(0, 3)} ${code.slice(3)}`;
	const enabled = (await outcome(() => actions.enable(event({ proof, code: spaced })))) as {
		data: { codes: string[] };
	};
	expect(enabled.data.codes).toHaveLength(10);

	// Rotated secret of valid length still marks the stored factor unreadable.
	const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
	try {
		env.TOTP_KEY_SECRET = 'a completely different secret of at least thirty-two characters';
		expect(await load(event({}))).toMatchObject({
			enabled: true,
			available: true,
			readable: false,
			recoveryCount: 10
		});
		vi.setSystemTime(now + 30_000);
		const rotatedChallenge = (await startChallenge(db, ownerA.id))!;
		expect(await finishChallenge(db, rotatedChallenge, authenticatorCode(secret))).toMatchObject({
			status: 'invalid'
		});
		expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining('[second-factor]'));
	} finally {
		errorSpy.mockRestore();
		env.TOTP_KEY_SECRET = 'a long test secret just for this instance';
	}

	// Sign in with spaced TOTP code and spaced recovery code.
	const jar = new Map<string, string>();
	await submit({ email, password }, jar);
	const next = authenticatorCode(secret);
	expect(await submit({ code: `${next.slice(0, 3)} ${next.slice(3)}` }, jar)).toEqual({
		redirect: home
	});
	const jar2 = new Map<string, string>();
	await submit({ email, password }, jar2);
	expect(await submit({ code: enabled.data.codes[0].replaceAll('-', ' ') }, jar2)).toEqual({
		redirect: home
	});
	expect(await load(event({}))).toMatchObject({ recoveryCount: 9 });

	// Regenerating recovery codes replaces all old codes and resets the count to 10.
	vi.setSystemTime(now + 60_000);
	expect(
		await outcome(() =>
			actions.regenerate(event({ password: 'wrong', code: authenticatorCode(secret) }))
		)
	).toMatchObject({ fail: 400 });
	const regenerated = (await outcome(() =>
		actions.regenerate(event({ password, code: authenticatorCode(secret) }))
	)) as { data: { codes: string[]; regenerated: boolean } };
	expect(regenerated.data.regenerated).toBe(true);
	expect(new Set(regenerated.data.codes).size).toBe(10);
	expect(await load(event({}))).toMatchObject({ recoveryCount: 10 });
	const jar3 = new Map<string, string>();
	await submit({ email, password }, jar3);
	expect(await submit({ code: enabled.data.codes[1] }, jar3)).toMatchObject({
		fail: 400,
		data: { wrongCode: true }
	});
	expect(await submit({ code: regenerated.data.codes[0] }, jar3)).toEqual({ redirect: home });
	expect(await load(event({}))).toMatchObject({ recoveryCount: 9 });
});

it('resumes an active challenge across sign-in reloads and clears it on restart', async () => {
	await enable();
	const jar = new Map<string, string>();
	expect(await submit({ email, password }, jar)).toEqual({ data: { factor: true } });
	expect(
		await outcome(() =>
			loginLoad(routeEvent(db, { user: null, cookies: jar, url: '/anmelden?weiter=%2Fobjekte' }))
		)
	).toEqual({ data: { registration: false, factor: true } });
	expect(
		await outcome(() =>
			loginLoad(
				routeEvent(db, { user: null, cookies: jar, url: '/anmelden?weiter=%2Fobjekte&neu=1' })
			)
		)
	).toEqual({ redirect: '/anmelden?weiter=%2Fobjekte' });
	expect(jar.has('session-factor')).toBe(false);
	expect(
		await outcome(() =>
			loginLoad(routeEvent(db, { user: null, cookies: jar, url: '/anmelden?weiter=%2Fobjekte' }))
		)
	).toEqual({ data: { registration: false, factor: false } });
	// An expired challenge cookie is cleaned up on load.
	await submit({ email, password }, jar);
	vi.setSystemTime(now + 301_000);
	expect(
		await outcome(() => loginLoad(routeEvent(db, { user: null, cookies: jar, url: '/anmelden' })))
	).toEqual({ data: { registration: false, factor: false } });
	expect(jar.has('session-factor')).toBe(false);
});

it('clears a different login in the browser before a protected password reset returns to sign in', async () => {
	await enable();
	const token = (await requestPasswordReset(db, email))!.token;
	const other = await createSession(db, 'user-b');
	const jar = new Map([['session', other.token]]);
	expect(
		await outcome(() =>
			reset.default(
				routeEvent(db, {
					user: { ...ownerA, id: 'user-b', accountId: 'b', email: 'b@example.org' },
					params: { token },
					form: { password: 'neues-passwort-123', passwordConfirm: 'neues-passwort-123' },
					cookies: jar
				})
			)
		)
	).toEqual({ redirect: '/anmelden?passwort=neu' });
	expect(jar.has('session')).toBe(false);
	expect((await validateSession(db, other.token))?.user.id).toBe('user-b');
});

it('limits attempts across new challenges and keeps a protected account locked after a reset', async () => {
	const { codes } = await enable();
	const jar = new Map<string, string>();
	await submit({ email, password }, jar);
	for (let i = 1; i <= 5; i++)
		expect(await submit({ code: 'bad' }, jar)).toMatchObject({ fail: i === 5 ? 429 : 400 });
	await submit({ email, password }, jar);
	expect(await submit({ code: codes[0] }, jar)).toMatchObject({ fail: 429 });
	const token = (await requestPasswordReset(db, email))!.token;
	await submit({ email, password }, jar);
	const newPassword = 'noch-sicherer-123';
	expect(
		await outcome(() =>
			reset.default(
				routeEvent(db, {
					user: null,
					params: { token },
					form: { password: newPassword, passwordConfirm: newPassword },
					cookies: jar
				})
			)
		)
	).toEqual({ redirect: '/anmelden?passwort=neu' });
	expect(await db.select().from(sessions)).toEqual([]);
	expect(await submit({ code: codes[0] }, jar)).toMatchObject({
		fail: 400,
		data: { expired: true }
	});
	expect(await submit({ email, password: newPassword }, jar)).toMatchObject({
		data: { factor: true }
	});
	expect(await submit({ code: codes[0] }, jar)).toMatchObject({ fail: 429 });
	vi.setSystemTime(now + LOCKOUT_WINDOW + 1);
	await submit({ email, password: newPassword }, jar);
	expect(await submit({ code: codes[0] }, jar)).toEqual({ redirect: home });
});

it('invalidates pending challenges on a password change and removes secrets with the user', async () => {
	const { codes } = await enable();
	const token = (await startChallenge(db, ownerA.id))!;
	expect(
		await changePassword(db, contextA, {
			currentPassword: password,
			password: 'andere-anmeldung',
			keepToken: cookies.get('session')
		})
	).toMatchObject({ ok: true });
	expect(await finishChallenge(db, token, codes[0])).toMatchObject({ status: 'expired' });
	expect(await factorEnabled(db, ownerA.id)).toBe(true);
	await deleteAccount(db, 'a', { storage: memoryStorage() });
	expect(await db.select().from(userFactors)).toEqual([]);
});
