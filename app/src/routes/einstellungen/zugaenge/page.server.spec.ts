import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Database } from '#lib/server/db/index.ts';
import {
	accounts,
	assistantKeys,
	auditLog,
	invitations,
	memberships,
	outbox,
	users
} from '#lib/server/db/schema.ts';
import {
	changeRole,
	createInvitation,
	leaveAccount,
	transferOwnership
} from '#lib/server/invitations.ts';
import {
	contextA,
	managerA,
	outcome,
	PASSWORD,
	routeEvent,
	setPassword,
	testDatabase,
	seedMember
} from '#lib/server/testing.ts';
import { actions, load } from './+page.server';

const env = vi.hoisted(() => ({
	ACCOUNT_LIMITS: true,
	HOSTED: false,
	ORIGIN: '',
	MAIL_TRANSPORT: 'outbox',
	ASSISTANT_PROVIDER: '' as '' | 'anthropic' | 'mistral' | 'openai_compatible',
	ASSISTANT_API_KEY: '',
	ASSISTANT_KEY_SECRET: '',
	STRIPE_SECRET_KEY: '',
	STRIPE_PRICE_ID: '',
	BILLING_REQUIRED: false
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
	db = await testDatabase();
	Object.assign(env, { ORIGIN: '', MAIL_TRANSPORT: 'outbox' });
	await seedMember(db, {
		id: 'manager-a',
		accountId: 'a',
		email: 'm@example.org',
		passwordHash: 'x',
		role: 'manager'
	});
});

afterEach(() => {
	vi.restoreAllMocks();
});

function invite(email: string, url?: string) {
	return outcome(() => actions.invite(routeEvent(db, { form: { email }, url })));
}

describe('mitverwalter', () => {
	it('is for owners only', async () => {
		const manager = { user: managerA, form: { email: 'x@example.org' } };
		expect(await outcome(() => load(routeEvent(db, { user: managerA })))).toMatchObject({
			error: 403
		});
		for (const action of [
			actions.invite,
			actions.resend,
			actions.revoke,
			actions.role,
			actions.remove,
			actions.transfer,
			actions.assistantRole,
			actions.assistantKey,
			actions.deleteAssistantKey
		]) {
			expect(await outcome(() => action(routeEvent(db, manager)))).toMatchObject({ error: 403 });
		}
	});

	it('lists the users and open invitations of the account', async () => {
		await createInvitation(db, contextA, { email: 'neu@example.org' });
		const result = await outcome(() => load(routeEvent(db)));
		expect(result).toMatchObject({
			data: {
				userId: 'user-a',
				users: [expect.anything(), expect.anything()],
				invitations: [{ email: 'neu@example.org', expired: false }],
				freeSeats: 2,
				maxMembers: 5
			}
		});
	});

	it('mails an invitation link', async () => {
		expect(await invite('neu@example.org')).toEqual({ data: { invited: 'neu@example.org' } });
		const [mail] = await db.select().from(outbox);
		expect(mail.to).toBe('neu@example.org');
		expect(mail.text).toMatch(/http:\/\/localhost\/einladung\/[\w-]{43}/);
	});

	it('refuses members, repeated and unsendable invitations', async () => {
		expect(await invite('m@example.org')).toMatchObject({
			fail: 400,
			data: { errors: { email: expect.stringContaining('schon einen Zugang') } }
		});
		await invite('neu@example.org');
		expect(await invite('neu@example.org')).toMatchObject({
			fail: 400,
			data: { errors: { email: expect.stringContaining('schon eingeladen') } }
		});
		expect(await invite('kaputt')).toMatchObject({ fail: 400 });

		vi.spyOn(console, 'warn').mockImplementation(() => {});
		expect(await invite('dritte@example.org', 'http://evil.example/')).toMatchObject({ fail: 503 });
	});

	it('withdraws an invitation whose mail could not be sent', async () => {
		env.MAIL_TRANSPORT = 'resend';
		vi.spyOn(console, 'error').mockImplementation(() => {});
		vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('down', { status: 500 }));
		expect(await invite('neu@example.org')).toMatchObject({ fail: 502 });
		expect(await outcome(() => load(routeEvent(db)))).toMatchObject({ data: { invitations: [] } });
	});

	it('sends an invitation again with a new link', async () => {
		const created = await createInvitation(db, contextA, { email: 'neu@example.org' });
		if (!created.ok) throw new Error(created.reason);
		const resend = (invitationId: string) =>
			outcome(() => actions.resend(routeEvent(db, { form: { invitationId } })));
		expect(await resend(created.id)).toEqual({ data: { invited: 'neu@example.org' } });
		const [mail] = await db.select().from(outbox);
		expect(mail.to).toBe('neu@example.org');
		expect(mail.text).toMatch(/http:\/\/localhost\/einladung\/[\w-]{43}/);
		expect(await resend(created.id)).toMatchObject({ fail: 404 });
		expect(await resend('')).toMatchObject({ fail: 400 });
	});

	it('resends only with a trusted origin and withdraws an invitation that cannot be sent', async () => {
		const created = await createInvitation(db, contextA, { email: 'neu@example.org' });
		if (!created.ok) throw new Error(created.reason);
		const resend = (url?: string) =>
			outcome(() => actions.resend(routeEvent(db, { form: { invitationId: created.id }, url })));
		vi.spyOn(console, 'warn').mockImplementation(() => {});
		expect(await resend('http://evil.example/')).toMatchObject({ fail: 503 });

		env.MAIL_TRANSPORT = 'resend';
		vi.spyOn(console, 'error').mockImplementation(() => {});
		vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('down', { status: 500 }));
		expect(await resend()).toMatchObject({
			fail: 502,
			data: { refused: expect.stringContaining('zurückgezogen') }
		});
		expect(await outcome(() => load(routeEvent(db)))).toMatchObject({ data: { invitations: [] } });
	});

	it('refuses to invite beyond the seats of the account', async () => {
		await invite('eins@example.org');
		await invite('zwei@example.org');
		await invite('drei@example.org');
		expect(await invite('vier@example.org')).toMatchObject({
			fail: 400,
			data: { errors: { email: expect.stringContaining('höchstens 5 Zugänge') } }
		});
	});

	it('revokes an invitation once', async () => {
		const created = await createInvitation(db, contextA, { email: 'neu@example.org' });
		if (!created.ok) throw new Error(created.reason);
		const revoke = (invitationId: string) =>
			outcome(() => actions.revoke(routeEvent(db, { form: { invitationId } })));
		expect(await revoke(created.id)).toEqual({ data: { revoked: true } });
		expect(await revoke(created.id)).toMatchObject({ fail: 404 });
		expect(await revoke('')).toMatchObject({ fail: 400 });
		expect(await db.select().from(invitations)).toHaveLength(1);
	});

	it('invites a viewer and changes the role of a member', async () => {
		expect(
			await outcome(() =>
				actions.invite(routeEvent(db, { form: { email: 'leser@example.org', role: 'viewer' } }))
			)
		).toEqual({ data: { invited: 'leser@example.org' } });
		const [mail] = await db.select().from(outbox);
		expect(mail.text).toContain('mit Lesezugriff');
		const role = (userId: string, role: string) =>
			outcome(() => actions.role(routeEvent(db, { form: { userId, role } })));
		expect(await role('manager-a', 'viewer')).toEqual({ data: { roleChanged: true } });
		const [manager] = await db
			.select()
			.from(memberships)
			.where(eq(memberships.userId, 'manager-a'));
		expect(manager.role).toBe('viewer');
		expect(await role('manager-a', 'owner')).toMatchObject({ fail: 400 });
		expect(await role('user-a', 'viewer')).toMatchObject({ fail: 400 });
		expect(await role('user-b', 'viewer')).toMatchObject({ fail: 404 });
	});

	it('removes managers, but neither oneself nor another account’s user', async () => {
		const remove = (userId: string) =>
			outcome(() => actions.remove(routeEvent(db, { form: { userId } })));
		expect(await remove('user-a')).toMatchObject({ fail: 400 });
		expect(await remove('user-b')).toMatchObject({ fail: 404 });
		expect(await remove('')).toMatchObject({ fail: 400 });
		expect(await remove('manager-a')).toEqual({ data: { removed: true } });
		const [mail] = await db.select().from(outbox);
		expect(mail).toMatchObject({
			to: 'm@example.org',
			subject: 'Dein Zugang zu mietkartei wurde beendet'
		});
		expect((await db.select().from(users)).map((user) => user.id).sort()).toEqual([
			'user-a',
			'user-b'
		]);
	});
});

describe('transfer', () => {
	function transfer(userId: string, password: string) {
		return outcome(() => actions.transfer(routeEvent(db, { form: { userId, password } })));
	}

	it('hands the account over after the password and mails the new owner', async () => {
		await setPassword(db, 'user-a');
		expect(await transfer('', PASSWORD)).toEqual({
			fail: 400,
			data: { refused: 'Bitte wähle aus, wem du das Konto übergibst.' }
		});
		expect(await transfer('manager-a', '')).toEqual({
			fail: 400,
			data: { refused: 'Bitte gib dein Passwort ein.' }
		});
		expect(await transfer('manager-a', 'falsch')).toMatchObject({ fail: 400 });
		expect(await transfer('user-b', PASSWORD)).toMatchObject({ fail: 404 });
		expect(await transfer('manager-a', PASSWORD)).toEqual({ redirect: '/' });
		const roles = await db
			.select({ id: memberships.userId, role: memberships.role })
			.from(memberships);
		expect(
			roles.filter((user) => user.id !== 'user-b').sort((a, b) => a.id.localeCompare(b.id))
		).toEqual([
			{ id: 'manager-a', role: 'owner' },
			{ id: 'user-a', role: 'manager' }
		]);
		const [mail] = await db.select().from(outbox);
		expect(mail).toMatchObject({
			to: 'm@example.org',
			subject: 'Du bist jetzt Vermieter in mietkartei'
		});
	});

	it('refuses to change or remove the new owner from a page opened before the handover', async () => {
		await setPassword(db, 'user-a');
		expect(await transfer('manager-a', PASSWORD)).toEqual({ redirect: '/' });
		const stale = (action: 'role' | 'remove') =>
			outcome(() =>
				actions[action](routeEvent(db, { form: { userId: 'manager-a', role: 'viewer' } }))
			);
		expect(await stale('role')).toEqual({
			fail: 400,
			data: { refused: 'Die Rolle des Vermieters kann niemand ändern.' }
		});
		expect(await stale('remove')).toEqual({
			fail: 400,
			data: { refused: 'Den Zugang des Vermieters kann niemand entfernen.' }
		});
		const [owner] = await db
			.select({ role: memberships.role })
			.from(memberships)
			.where(eq(memberships.userId, 'manager-a'));
		expect(owner.role).toBe('owner');
	});

	// The batch runs after the members were read; `before` changes the database in between.
	function racing(before: () => void): Database {
		return new Proxy(db, {
			get(target, property) {
				const value = Reflect.get(target, property);
				if (property !== 'transaction') return value;
				return (fn: () => void) => {
					before();
					return target.transaction(fn);
				};
			}
		});
	}

	it('keeps the owner when the member leaves during the handover', async () => {
		const gone = racing(() =>
			db.delete(memberships).where(eq(memberships.userId, 'manager-a')).run()
		);
		expect(await transferOwnership(gone, contextA, 'manager-a')).toEqual({
			ok: false,
			reason: 'missing'
		});
		const [owner] = await db
			.select({ role: memberships.role })
			.from(memberships)
			.where(eq(memberships.userId, 'user-a'));
		expect(owner.role).toBe('owner');
		expect(await db.select().from(auditLog)).toEqual([]);
	});

	it('does not change the role of a member who became the owner in the meantime', async () => {
		const promoted = racing(() => {
			db.update(memberships).set({ role: 'manager' }).where(eq(memberships.userId, 'user-a')).run();
			db.update(memberships)
				.set({ role: 'owner' })
				.where(eq(memberships.userId, 'manager-a'))
				.run();
		});
		await changeRole(promoted, contextA, 'manager-a', 'viewer');
		const [owner] = await db
			.select({ role: memberships.role })
			.from(memberships)
			.where(eq(memberships.userId, 'manager-a'));
		expect(owner.role).toBe('owner');
	});

	it('does not delete a member who became the owner in the meantime', async () => {
		const promoted = racing(() => {
			db.update(memberships).set({ role: 'manager' }).where(eq(memberships.userId, 'user-a')).run();
			db.update(memberships)
				.set({ role: 'owner' })
				.where(eq(memberships.userId, 'manager-a'))
				.run();
		});
		await leaveAccount(promoted, { accountId: 'a', userId: 'manager-a' });
		const [owner] = await db
			.select({ role: memberships.role })
			.from(memberships)
			.where(eq(memberships.userId, 'manager-a'));
		expect(owner.role).toBe('owner');
	});

	describe('help assistant', () => {
		afterEach(() => {
			Object.assign(env, {
				ASSISTANT_PROVIDER: '',
				ASSISTANT_API_KEY: '',
				ASSISTANT_KEY_SECRET: '',
				STRIPE_SECRET_KEY: '',
				STRIPE_PRICE_ID: '',
				BILLING_REQUIRED: false
			});
		});

		const role = (form: Record<string, string>) =>
			outcome(() => actions.assistantRole(routeEvent(db, { form })));

		it('is not shown without a provider or own keys', async () => {
			expect(await outcome(() => load(routeEvent(db)))).toMatchObject({
				data: { assistant: undefined }
			});
		});

		it("sets its role only with the owner's consent to send the data", async () => {
			Object.assign(env, { ASSISTANT_PROVIDER: 'anthropic', ASSISTANT_API_KEY: 'key' });
			expect(await outcome(() => load(routeEvent(db)))).toMatchObject({
				data: {
					assistant: {
						role: 'help',
						available: true,
						company: 'Anthropic, PBC',
						ownKeys: false,
						consentMissing: false
					}
				}
			});
			expect(await role({ role: 'admin' })).toMatchObject({ fail: 400 });
			expect(await role({ role: 'read' })).toMatchObject({
				fail: 400,
				data: { refused: expect.stringContaining('bestätige') }
			});
			expect(await role({ role: 'read', consent: 'on' })).toEqual({
				data: { assistantRoleChanged: true }
			});
			// Every step up is confirmed again, so the owner sees what the new role sends.
			expect(await role({ role: 'write' })).toMatchObject({ fail: 400 });
			expect(await role({ role: 'write', consent: 'on' })).toEqual({
				data: { assistantRoleChanged: true }
			});
			const [account] = await db
				.select({ role: accounts.assistantRole })
				.from(accounts)
				.where(eq(accounts.id, 'a'));
			expect(account.role).toBe('write');
			expect(await role({ role: 'help' })).toEqual({ data: { assistantRoleChanged: true } });
		});

		it('may only lose access while the account is read-only', async () => {
			Object.assign(env, { ASSISTANT_PROVIDER: 'anthropic', ASSISTANT_API_KEY: 'key' });
			expect(await role({ role: 'read', consent: 'on' })).toEqual({
				data: { assistantRoleChanged: true }
			});
			Object.assign(env, {
				STRIPE_SECRET_KEY: 'sk_test',
				STRIPE_PRICE_ID: 'price',
				BILLING_REQUIRED: true
			});
			await db.update(accounts).set({ subscriptionStatus: 'canceled' }).where(eq(accounts.id, 'a'));
			expect(await role({ role: 'write', consent: 'on' })).toMatchObject({
				fail: 403,
				data: { refused: expect.stringContaining('nur noch lesbar') }
			});
			expect(await role({ role: 'help' })).toEqual({ data: { assistantRoleChanged: true } });
		});

		it('says when no provider is set up', async () => {
			Object.assign(env, { ASSISTANT_KEY_SECRET: 'geheim-genug-fuer-tests' });
			expect(await role({ role: 'read', consent: 'on' })).toMatchObject({
				fail: 400,
				data: { refused: expect.stringContaining('kein Anbieter') }
			});
		});

		it("stores and deletes the account's own key", async () => {
			const save = (form: Record<string, string>) =>
				outcome(() => actions.assistantKey(routeEvent(db, { form })));
			expect(
				await save({ provider: 'openai', apiKey: 'sk-proj-0123456789abcdefghij' })
			).toMatchObject({ fail: 404 });
			Object.assign(env, { ASSISTANT_KEY_SECRET: 'geheim-genug-fuer-tests' });
			expect(await save({ provider: 'openai', apiKey: 'kurz' })).toMatchObject({ fail: 400 });
			expect(await save({ provider: 'openai', apiKey: 'sk-proj-0123456789abcdefghij' })).toEqual({
				data: { assistantKeySaved: true }
			});
			expect(await outcome(() => load(routeEvent(db)))).toMatchObject({
				data: {
					assistant: {
						available: true,
						ownKeys: true,
						ownKey: { provider: 'openai', hint: 'ghij' },
						company: 'OpenAI, L.L.C.'
					}
				}
			});
			expect(await outcome(() => actions.deleteAssistantKey(routeEvent(db, { form: {} })))).toEqual(
				{
					data: { assistantKeyDeleted: true }
				}
			);
			expect(await db.select().from(assistantKeys)).toEqual([]);
		});

		it('stores and shows an own openai_compatible endpoint without an API key', async () => {
			Object.assign(env, { ASSISTANT_KEY_SECRET: 'geheim-genug-fuer-tests', HOSTED: false });
			expect(
				await outcome(() =>
					actions.assistantKey(
						routeEvent(db, {
							form: {
								provider: 'openai_compatible',
								apiBase: 'http://localhost:11434/v1',
								model: 'llama3.2',
								apiKey: ''
							}
						})
					)
				)
			).toEqual({ data: { assistantKeySaved: true } });
			expect(await outcome(() => load(routeEvent(db)))).toMatchObject({
				data: {
					assistant: {
						available: true,
						ownKeys: true,
						ownKey: { provider: 'openai_compatible', hint: 'localhost:11434 · llama3.2' },
						company: 'Eigener Anbieter (localhost:11434)'
					}
				}
			});
		});
	});
});
