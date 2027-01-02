import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { SessionUser } from '#lib/server/auth.ts';
import type { Database } from '#lib/server/db/index.ts';
import { inboundEmailInboxes } from '#lib/server/db/schema.ts';
import {
	integrityProblems,
	managerA,
	outcome,
	ownerA,
	routeEvent,
	seedUnit,
	testDatabase
} from '#lib/server/testing.ts';
import { actions, load } from './+page.server';

const viewerA: SessionUser = { ...ownerA, id: 'viewer-a', role: 'viewer' };

const env = vi.hoisted(() => ({
	INBOUND_EMAIL_SECRET: 'settings-test-secret',
	INBOUND_EMAIL_DOMAIN: 'eingang.mietkartei.de',
	STRIPE_SECRET_KEY: '',
	STRIPE_PRICE_ID: '',
	BILLING_REQUIRED: false
}));
vi.mock('$app/env/private', async (importOriginal) => {
	const actual = await importOriginal<Record<string, unknown>>();
	return new Proxy(actual, {
		get: (target, name: string) => (name in env ? env[name as keyof typeof env] : target[name])
	});
});

let db: Database;

beforeEach(async () => {
	db = await testDatabase();
	env.INBOUND_EMAIL_SECRET = 'settings-test-secret';
	env.INBOUND_EMAIL_DOMAIN = 'eingang.mietkartei.de';
});

function run(handler: (event: never) => unknown, options: Parameters<typeof routeEvent>[1] = {}) {
	return outcome(() => handler(routeEvent(db, options)));
}

describe('einstellungen/e-mail-eingang', () => {
	it('returns 404 when unconfigured and 403 for managers and viewers', async () => {
		env.INBOUND_EMAIL_SECRET = '';
		expect(await run(load)).toMatchObject({ error: 404 });

		env.INBOUND_EMAIL_SECRET = 'settings-test-secret';
		expect(await run(load, { user: managerA })).toMatchObject({ error: 403 });
		expect(await run(load, { user: viewerA })).toMatchObject({ error: 403 });
		expect(await run(actions.create, { user: managerA })).toMatchObject({ error: 403 });
	});

	it('creates, updates defaults, rejects invalid defaults, rotates, and revokes', async () => {
		const { propertyId } = await seedUnit(db, 'a');
		const { propertyId: propertyB } = await seedUnit(db, 'b');

		expect(await run(load)).toMatchObject({
			data: {
				inbox: null,
				domain: 'eingang.mietkartei.de',
				properties: [{ id: propertyId }]
			}
		});

		expect(
			await run(actions.defaults, {
				form: { defaultPropertyId: propertyId, category: 'Rechnung' }
			})
		).toMatchObject({ fail: 404 });

		const created = (await run(actions.create)) as { data: { token: string; address: string } };
		expect(created.data.address).toBe(`belege+${created.data.token}@eingang.mietkartei.de`);

		expect(
			await run(actions.defaults, { form: { defaultPropertyId: propertyB, category: '' } })
		).toMatchObject({ fail: 400 });
		expect(
			await run(actions.defaults, { form: { defaultPropertyId: '', category: 'bad\nline' } })
		).toMatchObject({ fail: 400 });

		expect(
			await run(actions.defaults, {
				form: { defaultPropertyId: propertyId, category: 'Rechnung' }
			})
		).toEqual({ data: { saved: true } });

		const loaded = (await run(load)) as {
			data: {
				inbox: { defaultPropertyId: string; defaultCategory: string; receivedCount: number };
			};
		};
		expect(loaded.data.inbox).toMatchObject({
			defaultPropertyId: propertyId,
			defaultCategory: 'Rechnung',
			receivedCount: 0
		});

		const rotated = (await run(actions.create)) as { data: { token: string } };
		expect(rotated.data.token).not.toBe(created.data.token);

		await db
			.update(inboundEmailInboxes)
			.set({ defaultCategory: 'invalid\nline' })
			.where(eq(inboundEmailInboxes.accountId, 'a'));
		expect(await run(actions.create)).toMatchObject({ fail: 400 });

		expect(await run(actions.revoke)).toEqual({ data: { revoked: true } });
		expect(await run(actions.revoke)).toMatchObject({ fail: 404 });
		expect(await integrityProblems(db)).toEqual([]);
	});
});
