import { eq, like, sql } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { weekday } from '../dates';
import { validateSession } from './auth';
import type { Database } from './db';
import {
	accounts,
	memberships,
	notificationChannels,
	notificationDeliveries,
	outbox,
	properties,
	users
} from './db/schema';
import {
	DEMO_LIFETIME,
	DEMO_STARTS_PER_HOUR,
	deleteExpiredDemoAccounts,
	startDemo
} from './demo-accounts';
import { memoryStorage, testDatabase, seedMember } from './testing';

let db: Database;
const storage = memoryStorage();

beforeEach(async () => {
	db = await testDatabase();
});

async function ageAccount(accountId: string, age: number) {
	await db
		.update(accounts)
		.set({ createdAt: new Date(Date.now() - age) })
		.where(eq(accounts.id, accountId));
}

describe('startDemo', () => {
	it('signs a new owner into an account of their own with the demo data', async () => {
		const { token } = (await startDemo(db, { storage }))!;
		const session = await validateSession(db, token);
		expect(session?.user).toMatchObject({ role: 'owner', name: 'Demo' });
		const accountId = session!.user.accountId;
		expect(['a', 'b']).not.toContain(accountId);
		expect(session!.user.email).toMatch(/^demo-[0-9a-f-]+@demo\.invalid$/);
		const rows = await db.select().from(properties).where(eq(properties.accountId, accountId));
		expect(rows).toHaveLength(3);
		// The letters of the demo have a sender.
		const [account] = await db.select().from(accounts).where(eq(accounts.id, accountId));
		expect(account).toMatchObject({ landlordName: 'Katrin Hoffmann', city: 'Berlin' });
		// The weekly Fristenübersicht is on and went out this Monday.
		const [user] = await db.select().from(users).where(eq(users.id, session!.user.id));
		expect(user.deadlineMailOrigin).toBe('https://demo.mietkartei.de');
		expect(weekday(user.deadlineMailSentOn!)).toBe(1);
		// Hinweise by mail, the urgent ones as Mitteilungen on the iPhone, and a history of sends
		// over several years.
		const channels = await db
			.select()
			.from(notificationChannels)
			.where(eq(notificationChannels.userId, session!.user.id))
			.orderBy(notificationChannels.kind, notificationChannels.label);
		expect(channels.map((channel) => [channel.kind, channel.urgentOnly])).toEqual([
			['email', false],
			['push', false],
			['push', true],
			['webhook', false]
		]);
		expect(channels.filter((channel) => channel.kind === 'push').map((c) => c.label)).toEqual([
			'Windows (Edge)',
			'iPhone'
		]);
		const sends = await db
			.select()
			.from(notificationDeliveries)
			.where(eq(notificationDeliveries.userId, session!.user.id))
			.orderBy(notificationDeliveries.createdAt);
		expect(Date.now() - sends[0].createdAt.getTime()).toBeGreaterThan(3 * 365 * 86_400_000);
		expect(sends.some((send) => send.error !== null)).toBe(true);
		expect(sends.at(-1)!.createdAt.getTime()).toBeLessThan(Date.now());
	});

	it('deletes expired demo accounts first', async () => {
		const first = await validateSession(db, (await startDemo(db, { storage }))!.token);
		await ageAccount(first!.user.accountId, DEMO_LIFETIME + 1000);
		await startDemo(db, { storage });
		const ids = (await db.select({ id: accounts.id }).from(accounts)).map((row) => row.id);
		expect(ids).not.toContain(first!.user.accountId);
		expect(ids).toHaveLength(3);
	});

	it('starts no more demos once the last hour reached its limit', async () => {
		// Empty demo accounts of the last hour stand in for the demos, which take long to seed.
		const demoAccounts = (age: number) =>
			Array.from({ length: DEMO_STARTS_PER_HOUR }, () => ({
				id: crypto.randomUUID(),
				createdAt: new Date(Date.now() - age)
			}));
		const addDemoAccounts = async (rows: { id: string; createdAt: Date }[]) => {
			await db
				.insert(accounts)
				.values(rows.map(({ id, createdAt }) => ({ id, name: 'Demo', createdAt })));
			await db.insert(users).values(
				rows.map(({ id }) => ({
					id,
					email: `demo-${id}@demo.invalid`,
					passwordHash: '!',
					name: 'Demo'
				}))
			);
			await db
				.insert(memberships)
				.values(rows.map(({ id }) => ({ userId: id, accountId: id, role: 'owner' as const })));
		};
		await addDemoAccounts(demoAccounts(2 * 60 * 60 * 1000));
		expect(await startDemo(db, { storage })).not.toBeNull();
		await addDemoAccounts(demoAccounts(60_000).slice(1));
		expect(await startDemo(db, { storage })).toBeNull();
	});

	it('lets no more than the limit through when demos start at the same time', async () => {
		const recent = Array.from({ length: DEMO_STARTS_PER_HOUR - 2 }, () => crypto.randomUUID());
		await db.insert(accounts).values(recent.map((id) => ({ id, name: 'Demo' })));
		await db.insert(users).values(
			recent.map((id) => ({
				id,
				email: `demo-${id}@demo.invalid`,
				passwordHash: '!',
				name: 'Demo'
			}))
		);
		await db
			.insert(memberships)
			.values(recent.map((id) => ({ userId: id, accountId: id, role: 'owner' as const })));
		const started = await Promise.all(Array.from({ length: 5 }, () => startDemo(db, { storage })));
		expect(started.filter(Boolean).length).toBeLessThanOrEqual(2);
		const demos = await db.select({ id: users.id }).from(users).where(like(users.email, 'demo-%'));
		expect(demos.length).toBeLessThanOrEqual(DEMO_STARTS_PER_HOUR);
	});
});

describe('deleteExpiredDemoAccounts', () => {
	it('keeps fresh demo accounts and every account that is not a demo', async () => {
		const fresh = await validateSession(db, (await startDemo(db, { storage }))!.token);
		await ageAccount(fresh!.user.accountId, DEMO_LIFETIME - 60_000);
		await ageAccount('a', DEMO_LIFETIME * 10);
		expect(await deleteExpiredDemoAccounts(db, Date.now(), { storage })).toBe(0);
		expect(await db.select({ id: accounts.id }).from(accounts)).toHaveLength(3);
	});

	it('deletes at most five accounts at a time', async () => {
		// Empty demo accounts: the limit does not depend on the demo data, which takes long to seed.
		for (let index = 0; index < 7; index++) {
			const [account] = await db
				.insert(accounts)
				.values({ name: 'Demo' })
				.returning({ id: accounts.id });
			await seedMember(db, {
				accountId: account.id,
				email: `demo-${crypto.randomUUID()}@demo.invalid`,
				passwordHash: 'x',
				name: 'Demo',
				role: 'owner'
			});
			await ageAccount(account.id, DEMO_LIFETIME * 2 + index * 1000);
		}
		expect(await deleteExpiredDemoAccounts(db, Date.now(), { storage })).toBe(5);
		expect(await deleteExpiredDemoAccounts(db, Date.now(), { storage })).toBe(2);
		const left = await db
			.select({ count: sql<number>`count(*)` })
			.from(users)
			.where(sql`${users.email} like 'demo-%'`);
		expect(left[0].count).toBe(0);
	});

	it('deletes the stored mails after the same lifetime', async () => {
		const mail = { to: 'x@example.org', subject: 'Einladung', text: '…' };
		await db.insert(outbox).values([
			{ ...mail, createdAt: new Date(Date.now() - DEMO_LIFETIME - 1000) },
			{ ...mail, subject: 'Neu' }
		]);
		await deleteExpiredDemoAccounts(db, Date.now(), { storage });
		const left = await db.select({ subject: outbox.subject }).from(outbox);
		expect(left).toEqual([{ subject: 'Neu' }]);
	});
});
