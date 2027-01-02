import { eq, sql } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { hashToken } from './auth';
import { calendarEntries, type CalendarEntry } from './calendar';
import type { Database } from './db';
import {
	consumerPriceIndex,
	leases,
	notificationChannels,
	notificationDeliveries,
	notificationStates,
	operatingCostStatements,
	outbox,
	rentChanges,
	statementResults,
	tasks,
	users
} from './db/schema';
import {
	addChannel,
	dueNotices,
	findEntry,
	getNotificationSettings,
	MAX_CHANNELS,
	MAX_FAILURES,
	noticeMail,
	noticesDue,
	pushMessage,
	removeChannel,
	sendDueNotifications,
	snooze,
	snoozedUntil,
	stageOf,
	testChannel,
	validChannelUrl,
	webhookPayload,
	webhookSignature,
	type NotificationState
} from './notifications';
import { contextA, contextB, seedLease, seedMember, seedUnit, testDatabase } from './testing';

const env = vi.hoisted(() => ({
	VAPID_PRIVATE_KEY: '',
	MAIL_TRANSPORT: 'outbox',
	MAIL_API_KEY: '',
	DEMO: false
}));

vi.mock('$app/env/private', async (original) => ({
	...(await original<Record<string, unknown>>()),
	get DEMO() {
		return env.DEMO;
	},
	get MAIL_TRANSPORT() {
		return env.MAIL_TRANSPORT;
	},
	get MAIL_API_KEY() {
		return env.MAIL_API_KEY;
	},
	MAIL_FROM: '',
	get VAPID_PRIVATE_KEY() {
		return env.VAPID_PRIVATE_KEY;
	}
}));

let db: Database;

beforeEach(async () => {
	db = await testDatabase();
});

afterEach(() => {
	env.MAIL_TRANSPORT = 'outbox';
	env.MAIL_API_KEY = '';
	env.DEMO = false;
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});

const ORIGIN = 'https://app.example.org';

/** 8 o'clock in Germany on the day (an hour ahead of UTC in winter). */
const morning = (date: string) => new Date(`${date}T07:00:00Z`);

function entry(overrides: Partial<CalendarEntry> = {}): CalendarEntry {
	return {
		uid: 'task-1@mietkartei.de',
		key: 'task-1',
		kind: 'task',
		date: '2026-11-10',
		title: 'Rauchmelder prüfen',
		overdue: false,
		summary: 'Rauchmelder prüfen',
		url: `${ORIGIN}/aufgaben?bearbeiten=1`,
		...overrides
	};
}

async function task(accountId: string, title: string, dueDate: string) {
	const [row] = await db
		.insert(tasks)
		.values({ accountId, title, dueDate })
		.returning({ id: tasks.id });
	return row.id;
}

describe('stageOf', () => {
	it('tells a task a week ahead and once it is overdue', () => {
		expect(stageOf(entry({ date: '2026-11-10' }), '2026-11-02')).toBe(null);
		expect(stageOf(entry({ date: '2026-11-10' }), '2026-11-03')).toBe('lead');
		expect(stageOf(entry({ date: '2026-11-10' }), '2026-11-09')).toBe('lead');
		expect(stageOf(entry({ date: '2026-11-01', overdue: true }), '2026-11-02')).toBe('overdue');
	});

	it('tells a statement six weeks ahead and again three days before', () => {
		const statement = entry({ kind: 'statement', date: '2026-12-31' });
		expect(stageOf(statement, '2026-11-18')).toBe(null);
		expect(stageOf(statement, '2026-11-19')).toBe('lead');
		expect(stageOf(statement, '2026-12-27')).toBe('lead');
		expect(stageOf(statement, '2026-12-28')).toBe('soon');
	});

	it('drops an informing deadline once its date has passed', () => {
		expect(stageOf(entry({ kind: 'graduated_step', date: '2026-11-01' }), '2026-11-02')).toBe(null);
	});
});

describe('dueNotices', () => {
	const states = (rows: Record<string, NotificationState>) => new Map(Object.entries(rows));

	it('tells each stage once and starts over when the date moves', () => {
		const rows = [entry()];
		expect(dueNotices(rows, states({}), '2026-11-05')).toEqual([{ entry: rows[0], stage: 'lead' }]);
		const told = states({ 'task-1': { date: '2026-11-10', stage: 'lead', snoozedUntil: null } });
		expect(dueNotices(rows, told, '2026-11-06')).toEqual([]);
		expect(dueNotices([entry({ date: '2026-11-12' })], told, '2026-11-06')).toHaveLength(1);
		expect(
			dueNotices([entry({ date: '2026-11-04', overdue: true })], told, '2026-11-06')
		).toHaveLength(1);
	});

	it('skips a snoozed entry until the snooze ends', () => {
		const snoozed = states({
			'task-1': { date: '2026-11-10', stage: null, snoozedUntil: '2026-11-08' }
		});
		expect(dueNotices([entry()], snoozed, '2026-11-07')).toEqual([]);
		expect(dueNotices([entry()], snoozed, '2026-11-08')).toHaveLength(1);
	});

	it('puts the overdue ones first, then by date', () => {
		const notices = dueNotices(
			[
				entry({ key: 'a', date: '2026-11-09' }),
				entry({ key: 'b', date: '2026-11-01', overdue: true }),
				entry({ key: 'c', date: '2026-11-05' })
			],
			states({}),
			'2026-11-04'
		);
		expect(notices.map((notice) => notice.entry.key)).toEqual(['b', 'c', 'a']);
	});
});

describe('the messages', () => {
	const notices = [
		{
			entry: entry({ key: 'task-2', date: '2026-11-01', overdue: true, title: 'Heizung warten' }),
			stage: 'overdue' as const
		},
		{ entry: entry({ description: 'Müller · EG links' }), stage: 'lead' as const }
	];

	it('mail the stages with links to the matter and to snooze it', () => {
		const mail = noticeMail({ email: 'a@example.org', name: 'Katrin' }, notices, ORIGIN);
		expect(mail.subject).toBe('Fristen: 1 überfällig, 1 neu | mietkartei');
		expect(mail.text).toContain(
			'Überfällig\n\n- 01.11.2026: Heizung warten\n  https://app.example.org/aufgaben?bearbeiten=1\n' +
				'  Später erinnern oder erledigt: https://app.example.org/erinnerung/task-2'
		);
		expect(mail.text).toContain('Neu anstehend\n\n- 10.11.2026: Rauchmelder prüfen\n  Müller');
	});

	it('name the payments in a mail about missing rent, but no tenant in a push without details', () => {
		const arrears = {
			entry: entry({
				key: 'arrears-l1',
				kind: 'arrears',
				date: '2026-11-04',
				overdue: true,
				title: 'Miete ausgeblieben',
				description: 'Max Müller: 800,00 €, fällig am 04.11.2026, ist nicht eingegangen.'
			}),
			stage: 'overdue' as const
		};
		const mail = noticeMail({ email: 'a@example.org', name: null }, [arrears], ORIGIN);
		expect(mail.text).toContain('bei diesen Fristen, Aufgaben und Mietzahlungen etwas getan');
		expect(mail.text).toContain('Später erinnern: https://app.example.org/erinnerung/arrears-l1');
		expect(pushMessage([arrears], false, ORIGIN).body).toBe(
			'04.11.2026: Miete ausgeblieben (überfällig)'
		);
		expect(stageOf(arrears.entry, '2026-11-06')).toBe('overdue');
	});

	it('leave tenant names and task titles out of a push and a webhook unless asked for', () => {
		const push = pushMessage(notices, false, ORIGIN);
		expect(push.title).toBe('Fristen: 1 überfällig, 1 neu');
		// A task's title is free text and may name a tenant.
		expect(push.body).toBe('01.11.2026: Aufgabe (überfällig)\n10.11.2026: Aufgabe');
		expect(pushMessage(notices, true, ORIGIN).body).toBe(
			'01.11.2026: Heizung warten (überfällig)\n10.11.2026: Rauchmelder prüfen, Müller · EG links'
		);
		// The app's own deadline titles name no one and always go along.
		const statement = {
			entry: entry({ kind: 'statement', title: 'Betriebskostenabrechnung 2025' }),
			stage: 'lead' as const
		};
		expect(pushMessage([statement], false, ORIGIN).body).toBe(
			'10.11.2026: Betriebskostenabrechnung 2025'
		);

		const now = new Date('2026-11-02T07:00:00Z');
		const payload = webhookPayload(notices, false, now);
		expect(payload).toMatchObject({ version: 1, event: 'notices', summary: '1 überfällig, 1 neu' });
		expect(payload.notices[1]).toEqual({
			id: 'task-1',
			kind: 'task',
			stage: 'lead',
			urgent: false,
			date: '2026-11-10',
			title: 'Aufgabe',
			url: `${ORIGIN}/aufgaben?bearbeiten=1`
		});
		expect(webhookPayload(notices, true, now).notices[1]).toMatchObject({
			title: 'Rauchmelder prüfen',
			detail: 'Müller · EG links'
		});
	});

	it('give a Mitteilung a path of the app, without names unless asked for', () => {
		// The links of the entries already lead to the app the channel was added at.
		expect(pushMessage(notices, false, ORIGIN)).toEqual({
			title: 'Fristen: 1 überfällig, 1 neu',
			body: '01.11.2026: Aufgabe (überfällig)\n10.11.2026: Aufgabe',
			path: '/aufgaben',
			tag: 'hinweise'
		});
		expect(pushMessage([notices[1]], true, ORIGIN)).toMatchObject({
			body: '10.11.2026: Rauchmelder prüfen, Müller · EG links',
			path: '/aufgaben?bearbeiten=1'
		});
		expect(pushMessage([], false, ORIGIN, true)).toMatchObject({
			title: 'mietkartei: Test',
			path: '/einstellungen/benachrichtigungen'
		});
	});

	it('keeps a push within one encrypted record, however long the notes are', () => {
		const long = Array.from({ length: 8 }, (_, i) => ({
			entry: entry({
				key: `task-${i}`,
				title: `Aufgabe ${i}`,
				description: `„Müller“ ${'€'.repeat(500)}`
			}),
			stage: 'overdue' as const
		}));
		const push = pushMessage(long, true, ORIGIN);
		const bytes = new TextEncoder().encode(JSON.stringify(push)).length;
		// The record holds 4096 bytes: 16 for the tag and 1 for the delimiter go off.
		expect(bytes).toBeLessThan(4096 - 17);
		const lines = push.body.split('\n');
		expect(lines[0]).toHaveLength(160);
		expect(lines[0].endsWith('…')).toBe(true);
		expect(lines.at(-1)).toMatch(/^und \d+ weitere$/);
	});

	it('lists at most eight entries in a push and counts the rest', () => {
		const many = Array.from({ length: 10 }, (_, i) => ({
			entry: entry({ key: `task-${i}`, title: `Aufgabe ${i}` }),
			stage: 'lead' as const
		}));
		const push = pushMessage(many, false, ORIGIN);
		expect(push.body.split('\n')).toHaveLength(9);
		expect(push.body).toMatch(/\nund 2 weitere$/);
		expect(push.path).toBe('/aufgaben');
	});

	it('signs a webhook like the receivers expect', async () => {
		const now = new Date('2026-11-02T07:00:00Z');
		const signature = await webhookSignature('whsec_test', '{"a":1}', now);
		const key = await crypto.subtle.importKey(
			'raw',
			new TextEncoder().encode('whsec_test'),
			{ name: 'HMAC', hash: 'SHA-256' },
			false,
			['verify']
		);
		const [, t, v1] = /^t=(\d+),v1=([0-9a-f]{64})$/.exec(signature) ?? [];
		expect(t).toBe(String(now.getTime() / 1000));
		const mac = Uint8Array.from(v1.match(/../g) ?? [], (byte) => parseInt(byte, 16));
		expect(
			await crypto.subtle.verify('HMAC', key, mac, new TextEncoder().encode(`${t}.{"a":1}`))
		).toBe(true);
	});
});

describe('channel addresses', () => {
	it('takes https, and http only where allowed', () => {
		expect(validChannelUrl('https://n8n.example.de/webhook/x', false)).toBe(true);
		expect(validChannelUrl('http://homeassistant.local:8123/api/webhook/x', false)).toBe(false);
		expect(validChannelUrl('http://homeassistant.local:8123/api/webhook/x', true)).toBe(true);
		expect(validChannelUrl('https://user:pw@example.de/', false)).toBe(false);
		expect(validChannelUrl('ftp://example.de/', true)).toBe(false);
	});

	it('blocks private and internal addresses on hosted instances and link-local metadata everywhere', () => {
		for (const blocked of [
			'https://0.0.0.0/hook',
			'https://127.0.0.1/hook',
			'https://10.0.0.5/hook',
			'https://172.16.0.1/hook',
			'https://192.168.1.2/hook',
			'https://100.64.0.1/hook',
			'https://169.254.169.254/latest/meta-data/',
			'https://224.0.0.1/hook',
			'https://[::]/hook',
			'https://[::1]/hook',
			'https://[fc00::1]/hook',
			'https://[fd00::1]/hook',
			'https://[fe80::1]/hook',
			'https://[ff02::1]/hook',
			'https://[::ffff:127.0.0.1]/hook',
			'https://localhost/hook',
			'https://sub.localhost/hook',
			'https://printer.local/hook',
			'https://service.internal/hook',
			'https://intranet/hook'
		]) {
			expect(validChannelUrl(blocked, false), blocked).toBe(false);
		}
		// Public IPv4, IPv6, and 4-label domains stay allowed on hosted instances.
		expect(validChannelUrl('https://93.184.216.34/hook', false)).toBe(true);
		expect(validChannelUrl('https://[2001:db8::1]/hook', false)).toBe(true);
		expect(validChannelUrl('https://[::ffff:93.184.216.34]/hook', false)).toBe(false);
		expect(validChannelUrl('https://a.b.c.example/hook', false)).toBe(true);
		// Self-hosted instances may post into their LAN, but cloud metadata and IPv4-mapped IPv6 stay blocked.
		expect(validChannelUrl('http://192.168.1.2:8123/hook', true)).toBe(true);
		expect(validChannelUrl('http://[::1]:8123/hook', true)).toBe(true);
		expect(validChannelUrl('http://[::ffff:192.168.1.2]:8123/hook', true)).toBe(false);
		expect(validChannelUrl('http://169.254.169.254/latest/meta-data/', true)).toBe(false);
		expect(validChannelUrl('http://[fe80::1]/hook', true)).toBe(false);
		expect(validChannelUrl('http://[::ffff:169.254.169.254]/hook', true)).toBe(false);
	});
});

describe('noticesDue', () => {
	const user = { notificationHour: 7, notificationWeekends: false, checkedOn: null };

	it('waits for the hour, once a day, and for Monday without weekends', () => {
		// Monday, 2 November 2026; Germany is an hour ahead of UTC.
		expect(noticesDue(user, new Date('2026-11-02T05:59:00Z'))).toBe(false);
		expect(noticesDue(user, new Date('2026-11-02T06:00:00Z'))).toBe(true);
		expect(noticesDue({ ...user, checkedOn: '2026-11-02' }, morning('2026-11-02'))).toBe(false);
		expect(noticesDue(user, morning('2026-11-07'))).toBe(false);
		expect(noticesDue({ ...user, notificationWeekends: true }, morning('2026-11-07'))).toBe(true);
	});
});

describe('channels', () => {
	it('adds mail once, gives a webhook a secret and keeps to the limit', async () => {
		expect(
			await addChannel(
				db,
				contextA,
				{ kind: 'email', urgentOnly: false, details: false },
				ORIGIN,
				false
			)
		).toMatchObject({ ok: true });
		expect(
			await addChannel(
				db,
				contextA,
				{ kind: 'email', urgentOnly: true, details: false },
				ORIGIN,
				false
			)
		).toEqual({ ok: false, reason: 'email-exists' });
		const hook = await addChannel(
			db,
			contextA,
			{ kind: 'webhook', url: 'https://n8n.example.de/x', urgentOnly: false, details: true },
			ORIGIN,
			false
		);
		expect(hook).toMatchObject({ ok: true, secret: expect.stringMatching(/^whsec_/) });
		expect(
			await addChannel(
				db,
				contextA,
				{ kind: 'webhook', url: 'ftp://hooks.example.de/x', urgentOnly: true, details: false },
				ORIGIN,
				false
			)
		).toEqual({ ok: false, reason: 'url' });
		const settings = await getNotificationSettings(db, 'user-a');
		expect(settings.channels.map((channel) => channel.kind)).toEqual(['email', 'webhook']);
		// The secret never goes to the page.
		expect(settings.channels.every((channel) => !('secret' in channel))).toBe(true);
		expect(settings.channels.map((channel) => channel.hasSecret)).toEqual([false, true]);

		// Another user cannot remove or test it.
		const id = settings.channels[0].id;
		expect(await removeChannel(db, contextB, id)).toBe(false);
		expect(await testChannel(db, contextB, id, { email: 'b@example.org', name: null })).toBe(
			undefined
		);
		expect(await removeChannel(db, contextA, id)).toBe(true);
	});

	it('gives a browser to one person only and keeps its channel when it subscribes again', async () => {
		const pair = (await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, [
			'sign'
		])) as CryptoKeyPair;
		const der = new Uint8Array(await crypto.subtle.exportKey('pkcs8', pair.privateKey));
		env.VAPID_PRIVATE_KEY = btoa(String.fromCharCode(...der));
		const receiver = (await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, [
			'deriveBits'
		])) as CryptoKeyPair;
		const encode = (bytes: Uint8Array) =>
			btoa(String.fromCharCode(...bytes))
				.replaceAll('+', '-')
				.replaceAll('/', '_')
				.replace(/=+$/, '');
		const input = {
			kind: 'push' as const,
			subscription: {
				endpoint: 'https://web.push.apple.com/shared-mac',
				keys: {
					p256dh: encode(new Uint8Array(await crypto.subtle.exportKey('raw', receiver.publicKey))),
					auth: encode(new Uint8Array(16))
				}
			},
			label: 'Mac (Safari)',
			urgentOnly: false,
			details: false
		};
		const first = await addChannel(db, contextB, input, ORIGIN, false);
		const mine = await addChannel(db, contextA, input, ORIGIN, false);
		const again = await addChannel(db, contextA, { ...input, label: 'iPhone' }, ORIGIN, false);
		expect(first.ok && mine.ok && again.ok).toBe(true);
		expect(again).toEqual(mine);
		const channels = await db.select().from(notificationChannels);
		expect(channels).toHaveLength(1);
		expect(channels[0]).toMatchObject({ userId: 'user-a', label: 'iPhone' });

		env.VAPID_PRIVATE_KEY = '';
		expect(await addChannel(db, contextA, input, ORIGIN, false)).toEqual({
			ok: false,
			reason: 'push-off'
		});
	});

	it('resumes a paused channel when a test goes through', async () => {
		const added = await addChannel(
			db,
			contextA,
			{ kind: 'webhook', url: 'https://hooks.example.de/handy', urgentOnly: false, details: false },
			ORIGIN,
			false
		);
		if (!added.ok) throw new Error('not added');
		await db
			.update(notificationChannels)
			.set({ failures: MAX_FAILURES, lastError: 'Antwort 500' })
			.where(eq(notificationChannels.id, added.id));
		const fetch = vi.fn(async () => new Response('{}'));
		vi.stubGlobal('fetch', fetch);
		expect(
			await testChannel(db, contextA, added.id, { email: 'a@example.org', name: null })
		).toEqual({ ok: true });
		const [request] = fetch.mock.calls[0] as unknown as [string, RequestInit];
		expect(request).toBe('https://hooks.example.de/handy');
		const [channel] = await db.select().from(notificationChannels);
		expect(channel).toMatchObject({ failures: 0, lastError: null });
	});
});

describe('testChannel', () => {
	it('signs the test and reports one that did not go through', async () => {
		const added = await addChannel(
			db,
			contextA,
			{
				kind: 'webhook',
				url: 'https://hooks.example.de/handy',
				urgentOnly: false,
				details: false
			},
			ORIGIN,
			false
		);
		if (!added.ok) throw new Error('not added');
		const fetch = vi.fn(async () => new Response('nope', { status: 401 }));
		vi.stubGlobal('fetch', fetch);
		expect(
			await testChannel(db, contextA, added.id, { email: 'a@example.org', name: null })
		).toEqual({ ok: false, error: 'Antwort 401' });
		const [, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
		expect(new Headers(init.headers).get('x-mietkartei-signature')).toMatch(
			/^t=\d+,v1=[0-9a-f]{64}$/
		);
		expect(JSON.parse(String(init.body))).toMatchObject({ event: 'test', notices: [] });
		const [channel] = await db.select().from(notificationChannels);
		expect(channel).toMatchObject({ failures: 1, lastError: 'Antwort 401' });
	});

	it('fails honestly without logging when MAIL_TRANSPORT is console', async () => {
		const added = await addChannel(
			db,
			contextA,
			{ kind: 'email', urgentOnly: false, details: true },
			ORIGIN,
			false
		);
		if (!added.ok) throw new Error('not added');
		env.MAIL_TRANSPORT = 'console';
		const log = vi.spyOn(console, 'log').mockImplementation(() => {});
		expect(
			await testChannel(db, contextA, added.id, { email: 'a@example.org', name: null })
		).toEqual({
			ok: false,
			error: 'Auf diesem Server ist kein E-Mail-Versand eingerichtet.'
		});
		expect(log).not.toHaveBeenCalled();
		const [channel] = await db.select().from(notificationChannels);
		expect(channel).toMatchObject({
			failures: 1,
			lastError: 'Auf diesem Server ist kein E-Mail-Versand eingerichtet.'
		});
		const deliveries = await db.select().from(notificationDeliveries);
		expect(deliveries).toMatchObject([
			{ summary: 'Test', error: 'Auf diesem Server ist kein E-Mail-Versand eingerichtet.' }
		]);
		expect(await db.select().from(outbox)).toHaveLength(0);
	});

	it('fails honestly without calling fetch when resend has no API key', async () => {
		const added = await addChannel(
			db,
			contextA,
			{ kind: 'email', urgentOnly: false, details: true },
			ORIGIN,
			false
		);
		if (!added.ok) throw new Error('not added');
		env.MAIL_TRANSPORT = 'resend';
		env.MAIL_API_KEY = '';
		const fetch = vi.fn();
		vi.stubGlobal('fetch', fetch);
		expect(
			await testChannel(db, contextA, added.id, { email: 'a@example.org', name: null })
		).toEqual({
			ok: false,
			error: 'Auf diesem Server ist kein E-Mail-Versand eingerichtet.'
		});
		expect(fetch).not.toHaveBeenCalled();
		const [channel] = await db.select().from(notificationChannels);
		expect(channel).toMatchObject({
			failures: 1,
			lastError: 'Auf diesem Server ist kein E-Mail-Versand eingerichtet.'
		});
	});
});

describe('push channels', () => {
	const encode = (bytes: Uint8Array) =>
		btoa(String.fromCharCode(...bytes))
			.replaceAll('+', '-')
			.replaceAll('/', '_')
			.replace(/=+$/, '');

	/** Sets a server key and returns the subscription of a new browser. */
	async function setUp(endpoint = 'https://fcm.googleapis.com/fcm/send/phone') {
		const pair = (await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, [
			'sign'
		])) as CryptoKeyPair;
		const der = new Uint8Array(await crypto.subtle.exportKey('pkcs8', pair.privateKey));
		env.VAPID_PRIVATE_KEY = btoa(String.fromCharCode(...der));
		const receiver = (await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, [
			'deriveBits'
		])) as CryptoKeyPair;
		return {
			endpoint,
			keys: {
				p256dh: encode(new Uint8Array(await crypto.subtle.exportKey('raw', receiver.publicKey))),
				auth: encode(new Uint8Array(16))
			}
		};
	}

	afterEach(() => {
		env.VAPID_PRIVATE_KEY = '';
	});

	it('sends Hinweise by their urgency and signs with the address of the app', async () => {
		const subscription = await setUp();
		const added = await addChannel(
			db,
			contextA,
			{ kind: 'push', subscription, urgentOnly: false, details: false },
			ORIGIN,
			false
		);
		expect(added).toMatchObject({ ok: true });
		// Without a label the channel is the device's all the same.
		const [row] = await db.select().from(notificationChannels);
		expect(row.label).toBeNull();
		const fetch = vi.fn(async () => new Response('', { status: 201 }));
		vi.stubGlobal('fetch', fetch);
		await task('a', 'Rauchmelder prüfen', '2026-11-06');

		expect(await sendDueNotifications(db, morning('2026-11-02'))).toBe(1);
		expect(await sendDueNotifications(db, morning('2026-11-09'))).toBe(1);
		const headers = fetch.mock.calls.map(
			(call) => (call as unknown as [string, RequestInit])[1].headers as Record<string, string>
		);
		expect(headers.map((header) => header.urgency)).toEqual(['normal', 'high']);
		const token = headers[0].authorization.split(/[ ,]/)[1].slice(2);
		const claims = JSON.parse(atob(token.split('.')[1].replaceAll('-', '+').replaceAll('_', '/')));
		expect(claims.sub).toBe(ORIGIN);
	});

	it('names what is missing when the server or the channel cannot send', async () => {
		const subscription = await setUp();
		const recipient = { email: 'a@example.org', name: null };
		const added = await addChannel(
			db,
			contextA,
			{ kind: 'push', subscription, urgentOnly: false, details: false },
			'http://localhost:3000',
			false
		);
		if (!added.ok) throw new Error('not added');
		const fetch = vi.fn(async () => new Response('', { status: 201 }));
		vi.stubGlobal('fetch', fetch);

		// An app on plain http names the project as its contact.
		expect(await testChannel(db, contextA, added.id, recipient)).toEqual({ ok: true });
		const [, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
		const token = (init.headers as Record<string, string>).authorization.split(/[ ,]/)[1].slice(2);
		const claims = JSON.parse(atob(token.split('.')[1].replaceAll('-', '+').replaceAll('_', '/')));
		expect(claims.sub).toBe('https://mietkartei.de');

		await db
			.update(notificationChannels)
			.set({ secret: '{"p256dh":"broken"}' })
			.where(eq(notificationChannels.id, added.id));
		expect(await testChannel(db, contextA, added.id, recipient)).toEqual({
			ok: false,
			error: 'Die Mitteilung ist unvollständig eingerichtet.'
		});
		await db
			.update(notificationChannels)
			.set({ secret: 'not json' })
			.where(eq(notificationChannels.id, added.id));
		expect(await testChannel(db, contextA, added.id, recipient)).toMatchObject({
			error: 'Die Mitteilung ist unvollständig eingerichtet.'
		});

		env.VAPID_PRIVATE_KEY = '';
		expect(await testChannel(db, contextA, added.id, recipient)).toEqual({
			ok: false,
			error: 'Mitteilungen sind auf diesem Server nicht eingerichtet.'
		});
		expect(fetch).toHaveBeenCalledTimes(1);
	});

	it('keeps to the limit for a new device but lets a known one subscribe again', async () => {
		const subscription = await setUp();
		const input = { kind: 'push' as const, subscription, urgentOnly: false, details: false };
		expect(await addChannel(db, contextA, input, ORIGIN, false)).toMatchObject({ ok: true });
		for (let index = 1; index < MAX_CHANNELS; index += 1) {
			const hook = { kind: 'webhook' as const, url: `https://hooks.example.de/${index}` };
			await addChannel(db, contextA, { ...hook, urgentOnly: false, details: false }, ORIGIN, false);
		}
		expect(await db.select().from(notificationChannels)).toHaveLength(MAX_CHANNELS);
		expect(await addChannel(db, contextA, input, ORIGIN, false)).toMatchObject({ ok: true });
		const other = { ...subscription, endpoint: 'https://fcm.googleapis.com/fcm/send/laptop' };
		expect(
			await addChannel(db, contextA, { ...input, subscription: other }, ORIGIN, false)
		).toEqual({ ok: false, reason: 'limit' });
	});

	it('refuses a webhook without its secret', async () => {
		await db.insert(notificationChannels).values({
			id: 'hook',
			accountId: 'a',
			userId: 'user-a',
			kind: 'webhook',
			url: 'https://hooks.example.de/x',
			origin: ORIGIN
		});
		expect(await testChannel(db, contextA, 'hook', { email: 'a@example.org', name: null })).toEqual(
			{ ok: false, error: 'Der Webhook ist unvollständig.' }
		);
	});
});

describe('statement reminders across upgrades', () => {
	const today = '2026-12-29';
	const date = '2026-12-31';
	const period = { periodStart: '2025-01-01', periodEnd: '2025-12-31' };
	const statement = async () =>
		(await calendarEntries(db, 'a', ORIGIN, today)).find((row) => row.kind === 'statement')!;

	// Reproduce the exact keys already sent in email and published in calendar subscriptions.
	async function previousKey(propertyId: string, href: string, leaseId?: string) {
		const title = 'Betriebskostenabrechnung 2025' + (leaseId ? ' zustellen' : '');
		const key = ['statement', leaseId, propertyId, href, title].join('|');
		return `deadline-${(await hashToken(key)).slice(0, 24)}`;
	}

	it.each(['0.18.0', 'new statement', 'existing draft'])(
		'keeps the %s ID, snooze, notice history and email link',
		async (version) => {
			const { propertyId, unitId } = await seedUnit(db, 'a');
			await seedLease(db, 'a', unitId);
			const create = `/betriebskosten?objekt=${propertyId}&von=2025-01-01&bis=2025-12-31&neu`;
			const draft = '/betriebskosten/abrechnungen/draft';
			const href =
				version === '0.18.0' ? '/betriebskosten' : version === 'new statement' ? create : draft;
			const key = await previousKey(propertyId, href);
			const addDraft = () =>
				db
					.insert(operatingCostStatements)
					.values({ id: 'draft', accountId: 'a', propertyId, ...period });
			if (version === 'existing draft') await addDraft();
			await db.insert(notificationStates).values({
				...contextA,
				entry: key,
				date,
				snoozedUntil: date,
				updatedAt: morning(today)
			});
			const before = await statement();
			expect(before.uid).toBe(`${key}@mietkartei.de`);
			if (version !== 'existing draft') await addDraft();
			const row = await statement();
			expect(row).toMatchObject({ uid: before.uid, key, url: ORIGIN + draft });
			expect(await findEntry(db, 'a', key, ORIGIN, today)).toEqual(row);
			expect(await findEntry(db, 'b', key, ORIGIN, today)).toBeUndefined();
			expect(await snoozedUntil(db, 'user-a', row, today)).toBe(date);
			const held = new Map([[key, { date, stage: null, snoozedUntil: date }]]);
			expect(dueNotices([row], held, today)).toEqual([]);
			expect(dueNotices([row], held, date)).toHaveLength(1);
			const told = new Map([[key, { date, stage: 'soon' as const, snoozedUntil: null }]]);
			expect(dueNotices([row], told, today)).toEqual([]);
		}
	);

	it('honours the latest action per user when the same statement had two email links', async () => {
		const { propertyId, unitId } = await seedUnit(db, 'a');
		await seedLease(db, 'a', unitId);
		const manager = await seedMember(db, { accountId: 'a', email: 'manager@example.org' });
		const original = await previousKey(propertyId, '/betriebskosten');
		const draft = await previousKey(propertyId, '/betriebskosten/abrechnungen/draft');
		await db
			.insert(operatingCostStatements)
			.values({ id: 'draft', accountId: 'a', propertyId, ...period });
		const earlier = {
			date,
			stage: 'lead' as const,
			snoozedUntil: null,
			updatedAt: morning('2026-12-01')
		};
		const later = { date, stage: null, snoozedUntil: date, updatedAt: morning(today) };
		await db.insert(notificationStates).values([
			{ ...contextA, entry: original, ...earlier },
			{ ...contextA, entry: draft, ...later }
		]);
		const row = await statement();
		expect(row.key).toBe(original);
		expect(await findEntry(db, 'a', draft, ORIGIN, today)).toEqual(row);
		expect(await snoozedUntil(db, 'user-a', row, today)).toBe(date);
		expect(await snoozedUntil(db, manager, row, today)).toBeUndefined();
		const states = new Map<string, NotificationState>([
			[original, earlier],
			[draft, later]
		]);
		expect(dueNotices([row], states, today)).toEqual([]);
		expect(dueNotices([{ ...row, date: '2027-01-01' }], states, today)).toHaveLength(1);
		await snooze(db, contextA, row, '2026-12-30', new Date('2026-12-29T11:00:00Z'));
		expect(await snoozedUntil(db, 'user-a', row, today)).toBe('2026-12-30');
	});

	it('keeps the delivery reminder when an approved correction changes its link', async () => {
		const { propertyId, unitId } = await seedUnit(db, 'a');
		const leaseId = await seedLease(db, 'a', unitId);
		const addVersion = async (id: string, version: number) => {
			await db.insert(operatingCostStatements).values({
				id,
				accountId: 'a',
				propertyId,
				...period,
				version,
				status: 'approved'
			});
			await db.insert(statementResults).values({
				accountId: 'a',
				statementId: id,
				leaseId,
				balance: 0,
				result: '{}'
			});
		};
		await addVersion('first', 1);
		const key = await previousKey(propertyId, '/betriebskosten/abrechnungen/first', leaseId);
		const first = await statement();
		expect(first.key).toBe(key);
		await snooze(db, contextA, first, date);
		await addVersion('second', 2);
		const row = await statement();
		expect(row).toMatchObject({ key, url: ORIGIN + '/betriebskosten/abrechnungen/second' });
		expect(await snoozedUntil(db, 'user-a', row, today)).toBe(date);
	});
});

describe('sendDueNotifications', () => {
	async function indexedLease(indexThresholdPercent: number | null) {
		const { unitId } = await seedUnit(db, 'a');
		const id = await seedLease(db, 'a', unitId, {
			rentModel: 'indexed',
			indexBaseValue: 120,
			indexBaseMonth: '2025-01',
			indexThresholdPercent,
			baseRent: 80000,
			ledgerStart: '2026-11-02'
		});
		await addChannel(
			db,
			contextA,
			{ kind: 'email', urgentOnly: false, details: true },
			ORIGIN,
			false
		);
		return id;
	}

	it('does not escalate an annual lead when the increase becomes possible later', async () => {
		await indexedLease(null);
		await db.insert(consumerPriceIndex).values({ month: '2025-09', value: 120, baseYear: '2020' });
		expect(await sendDueNotifications(db, morning('2025-10-20'))).toBe(1);
		const [before] = await db.select().from(notificationStates);
		expect(before).toMatchObject({ date: '2025-11-01', stage: 'lead' });
		// Closed for longer than the ordinary notification state retention.
		expect(await sendDueNotifications(db, morning('2026-03-16'))).toBe(0);
		await db.insert(consumerPriceIndex).values({ month: '2026-03', value: 123, baseYear: '2020' });
		expect(await findEntry(db, 'a', before.entry, ORIGIN, '2026-04-15')).toMatchObject({
			kind: 'index_proposal',
			overdue: false,
			description: expect.stringMatching(/820,00\s€/)
		});
		expect(await sendDueNotifications(db, morning('2026-04-15'))).toBe(0);
		expect(await db.select().from(outbox)).toHaveLength(1);
	});

	it.each([true, false])(
		'notifies the first qualifying increase after an annual lead (threshold set up front: %s)',
		async (upFront) => {
			const leaseId = await indexedLease(upFront ? 2 : null);
			// Either the VPI series is still missing, or no threshold has been set yet.
			if (!upFront)
				await db
					.insert(consumerPriceIndex)
					.values({ month: '2025-09', value: 121.5, baseYear: '2020' });
			const [annual] = await calendarEntries(db, 'a', ORIGIN, '2025-10-24');
			expect(await sendDueNotifications(db, morning('2025-10-24'))).toBe(1);
			const [lead] = await db.select().from(outbox);
			expect(lead.text).toContain(`/erinnerung/${annual.key}`);
			expect(lead.text).not.toContain('neue Kaltmiete');
			expect(await db.select().from(notificationStates)).toMatchObject([
				{ entry: annual.key, date: annual.date, stage: 'lead' }
			]);
			if (!upFront)
				await db.update(leases).set({ indexThresholdPercent: 2 }).where(eq(leases.id, leaseId));
			await db
				.insert(consumerPriceIndex)
				.values({ month: '2025-10', value: 121.5, baseYear: '2020' });
			expect(await sendDueNotifications(db, morning('2025-11-05'))).toBe(0);
			await db
				.insert(consumerPriceIndex)
				.values({ month: '2026-03', value: 122.6, baseYear: '2020' });
			const current = await findEntry(db, 'a', annual.key, ORIGIN, '2026-04-15');
			expect(current).toMatchObject({ uid: annual.uid, key: annual.key, date: annual.date });
			expect(await sendDueNotifications(db, morning('2026-04-15'))).toBe(1);
			expect(await sendDueNotifications(db, morning('2026-04-16'))).toBe(0);
			const mails = await db.select().from(outbox);
			expect(mails).toHaveLength(2);
			const increase = mails.find((mail) => mail.text.includes('817,33'));
			expect(increase?.subject).toBe('Fristen: 1 neu | mietkartei');
			expect(increase?.text).toMatch(/2,17\s%.*817,33\s€/);
			expect(increase?.text).toContain(`/erinnerung/${annual.key}`);
		}
	);

	it('keeps a personal snooze from the annual reminder across a missing VPI and a later threshold', async () => {
		await indexedLease(2);
		expect(await sendDueNotifications(db, morning('2025-10-24'))).toBe(1);
		const [annual] = await calendarEntries(db, 'a', ORIGIN, '2025-10-24');
		await snooze(db, contextA, annual, '2026-04-17', morning('2025-10-24'));
		expect(await sendDueNotifications(db, morning('2026-03-16'))).toBe(0);
		await db
			.insert(consumerPriceIndex)
			.values({ month: '2026-03', value: 122.6, baseYear: '2020' });
		const current = (await findEntry(db, 'a', annual.key, ORIGIN, '2026-04-15'))!;
		expect(await snoozedUntil(db, 'user-a', current, '2026-04-15')).toBe('2026-04-17');
		expect(await sendDueNotifications(db, morning('2026-04-15'))).toBe(0);
		expect(await sendDueNotifications(db, morning('2026-04-17'))).toBe(1);
		expect(await sendDueNotifications(db, morning('2026-04-20'))).toBe(0);
	});

	it('keeps a newly met threshold off urgent-only channels', async () => {
		await indexedLease(2);
		expect(await sendDueNotifications(db, morning('2025-10-24'))).toBe(1);
		await db
			.update(notificationChannels)
			.set({ urgentOnly: true })
			.where(eq(notificationChannels.userId, 'user-a'));
		await db
			.insert(consumerPriceIndex)
			.values({ month: '2026-03', value: 122.6, baseYear: '2020' });
		expect(await sendDueNotifications(db, morning('2026-04-15'))).toBe(0);
		expect(await db.select().from(outbox)).toHaveLength(1);
	});

	it('announces an index rise once per basis, across revisions and a temporary dip, and honours snoozing', async () => {
		const leaseId = await indexedLease(2);
		const publish = (month: string, value: number) =>
			db.insert(consumerPriceIndex).values({ month, value, baseYear: '2020' });
		await publish('2025-10', 121.5);
		expect(await sendDueNotifications(db, morning('2025-11-03'))).toBe(0);
		await publish('2026-03', 122.6);
		expect(await sendDueNotifications(db, morning('2026-04-15'))).toBe(1);
		const [mail] = await db.select().from(outbox);
		expect(mail.subject).toBe('Fristen: 1 neu | mietkartei');
		expect(mail.text).toMatch(/2,17\s%.*817,33\s€/);
		await publish('2026-04', 122.8);
		expect(await sendDueNotifications(db, morning('2026-05-04'))).toBe(0);
		await publish('2026-05', 121.8);
		expect(await sendDueNotifications(db, morning('2026-06-08'))).toBe(0);
		await publish('2026-06', 123);
		expect(await sendDueNotifications(db, morning('2026-07-07'))).toBe(0);

		const [row] = await db.select().from(notificationStates);
		const entry = (await findEntry(db, 'a', row.entry, ORIGIN, '2026-07-07'))!;
		await snooze(db, contextA, entry, '2026-07-10');
		expect(await sendDueNotifications(db, morning('2026-07-09'))).toBe(0);
		expect(await sendDueNotifications(db, morning('2026-07-10'))).toBe(1);
		expect(await sendDueNotifications(db, morning('2026-07-13'))).toBe(0);
		await db.update(leases).set({ indexThresholdPercent: null }).where(eq(leases.id, leaseId));
		expect(await sendDueNotifications(db, morning('2026-07-14'))).toBe(0);
		await db.update(leases).set({ indexThresholdPercent: 2 }).where(eq(leases.id, leaseId));
		expect(await sendDueNotifications(db, morning('2026-07-15'))).toBe(0);

		// Recording a previously approved change creates a new annual date, with a new reference.
		await db.insert(rentChanges).values({
			accountId: 'a',
			leaseId,
			validFrom: '2026-01-01',
			baseRent: 81000,
			status: 'approved',
			reason: 'indexed',
			indexMonth: '2025-10',
			indexValue: 121.5
		});
		await publish('2026-10', 124);
		expect(await sendDueNotifications(db, morning('2026-11-02'))).toBe(1);
		expect(await db.select().from(notificationStates)).toMatchObject([
			{ entry: row.entry, date: '2026-11-01', stage: 'index_threshold' }
		]);
	});

	it('tells each stage once, at the user’s hour, on every channel by its urgency', async () => {
		await addChannel(
			db,
			contextA,
			{ kind: 'email', urgentOnly: false, details: false },
			ORIGIN,
			false
		);
		await addChannel(
			db,
			contextA,
			{ kind: 'webhook', url: 'https://hook.example.de/in', urgentOnly: true, details: false },
			ORIGIN,
			false
		);
		const fetch = vi.fn(async () => new Response('ok'));
		vi.stubGlobal('fetch', fetch);
		await task('a', 'Rauchmelder prüfen', '2026-11-06');
		// Account b has no channel and is never looked at.
		await task('b', 'Heizung warten', '2026-11-06');

		expect(await sendDueNotifications(db, new Date('2026-11-02T05:00:00Z'))).toBe(0);
		// The task is due within the week: told by mail, not on the urgent-only webhook.
		expect(await sendDueNotifications(db, morning('2026-11-02'))).toBe(1);
		expect(fetch).not.toHaveBeenCalled();
		const [mail] = await db.select().from(outbox);
		expect(mail).toMatchObject({ to: 'a@example.org', subject: 'Fristen: 1 neu | mietkartei' });
		// Once a day, and the stage only once.
		expect(await sendDueNotifications(db, new Date('2026-11-02T15:00:00Z'))).toBe(0);
		expect(await sendDueNotifications(db, morning('2026-11-03'))).toBe(0);

		// Overdue: urgent, so both channels hear of it.
		expect(await sendDueNotifications(db, morning('2026-11-09'))).toBe(2);
		const [, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
		const payload = JSON.parse(String(init.body));
		expect(payload).toMatchObject({ event: 'notices', summary: '1 überfällig' });
		expect(payload.notices[0]).toMatchObject({ stage: 'overdue', title: 'Aufgabe' });
		expect(new Headers(init.headers).get('x-mietkartei-signature')).toMatch(/^t=\d+,v1=/);
		expect(await db.select().from(outbox)).toHaveLength(2);
		expect(await db.select().from(notificationDeliveries)).toHaveLength(3);
		expect(await sendDueNotifications(db, morning('2026-11-10'))).toBe(0);
	});

	it('counts the failures of a channel, pauses it and tries a day again when all failed', async () => {
		vi.spyOn(console, 'error').mockImplementation(() => {});
		await addChannel(
			db,
			contextA,
			{ kind: 'webhook', url: 'https://hooks.example.de/handy', urgentOnly: false, details: false },
			ORIGIN,
			false
		);
		vi.stubGlobal(
			'fetch',
			vi.fn(async () => new Response('down', { status: 502 }))
		);
		await task('a', 'Rauchmelder prüfen', '2026-11-06');
		expect(await sendDueNotifications(db, morning('2026-11-02'))).toBe(0);
		const [user] = await db
			.select({ checkedOn: users.notificationsCheckedOn })
			.from(users)
			.where(eq(users.id, 'user-a'));
		expect(user.checkedOn).toBe(null);
		for (let hour = 8; hour < 8 + MAX_FAILURES; hour += 1) {
			await sendDueNotifications(
				db,
				new Date(`2026-11-02T${String(hour).padStart(2, '0')}:00:00Z`)
			);
		}
		const [channel] = await db.select().from(notificationChannels);
		expect(channel).toMatchObject({ failures: MAX_FAILURES, lastError: 'Antwort 502' });
		// Paused: no more tries.
		expect(await db.select().from(notificationDeliveries)).toHaveLength(MAX_FAILURES);
		await sendDueNotifications(db, new Date('2026-11-02T20:00:00Z'));
		expect(await db.select().from(notificationDeliveries)).toHaveLength(MAX_FAILURES);
	});

	it('retries when the channel that had something failed, though an urgent-only one had nothing', async () => {
		vi.spyOn(console, 'error').mockImplementation(() => {});
		await addChannel(
			db,
			contextA,
			{ kind: 'webhook', url: 'https://hook.example.de/all', urgentOnly: false, details: false },
			ORIGIN,
			false
		);
		await addChannel(
			db,
			contextA,
			{ kind: 'webhook', url: 'https://hooks.example.de/handy', urgentOnly: true, details: false },
			ORIGIN,
			false
		);
		const fetch = vi.fn(async () => new Response('down', { status: 503 }));
		vi.stubGlobal('fetch', fetch);
		await task('a', 'Rauchmelder prüfen', '2026-11-06');
		expect(await sendDueNotifications(db, morning('2026-11-02'))).toBe(0);
		expect(await db.select().from(notificationStates)).toHaveLength(0);
		fetch.mockImplementation(async () => new Response('ok'));
		expect(await sendDueNotifications(db, new Date('2026-11-02T08:00:00Z'))).toBe(1);
		expect(await db.select().from(notificationStates)).toHaveLength(1);
	});

	it('retries the Hinweise only an all-notices channel had, when it failed and an urgent-only one went through', async () => {
		vi.spyOn(console, 'error').mockImplementation(() => {});
		await addChannel(
			db,
			contextA,
			{ kind: 'webhook', url: 'https://hook.example.de/all', urgentOnly: false, details: false },
			ORIGIN,
			false
		);
		await addChannel(
			db,
			contextA,
			{ kind: 'webhook', url: 'https://hooks.example.de/handy', urgentOnly: true, details: false },
			ORIGIN,
			false
		);
		let hookUp = false;
		const fetch = vi.fn(async (url: string) =>
			url === 'https://hook.example.de/all' && !hookUp
				? new Response('down', { status: 503 })
				: new Response('ok')
		);
		vi.stubGlobal('fetch', fetch);
		await task('a', 'Dachrinne reinigen', '2026-10-20');
		await task('a', 'Rauchmelder prüfen', '2026-11-06');
		// The overdue task reaches the urgent-only webhook; the new one had only the failed one.
		expect(await sendDueNotifications(db, morning('2026-11-02'))).toBe(1);
		const told = await db.select().from(notificationStates);
		expect(told.map((state) => state.stage)).toEqual(['overdue']);
		const [user] = await db
			.select({ checkedOn: users.notificationsCheckedOn })
			.from(users)
			.where(eq(users.id, 'user-a'));
		expect(user.checkedOn).toBe(null);
		// An hour later only the new task goes out, on the webhook, and the day is done.
		hookUp = true;
		fetch.mockClear();
		expect(await sendDueNotifications(db, new Date('2026-11-02T08:00:00Z'))).toBe(1);
		expect(fetch).toHaveBeenCalledTimes(1);
		const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
		expect(url).toBe('https://hook.example.de/all');
		expect(JSON.parse(String(init.body))).toMatchObject({ summary: '1 neu' });
		const states = await db.select().from(notificationStates);
		expect(states.map((state) => state.stage).sort()).toEqual(['lead', 'overdue']);
		expect(await sendDueNotifications(db, new Date('2026-11-02T09:00:00Z'))).toBe(0);
	});

	it('keeps Hinweise for a paused channel until it works again, without holding up the day', async () => {
		const hook = await addChannel(
			db,
			contextA,
			{ kind: 'webhook', url: 'https://hook.example.de/all', urgentOnly: false, details: false },
			ORIGIN,
			false
		);
		await addChannel(
			db,
			contextA,
			{ kind: 'webhook', url: 'https://hooks.example.de/handy', urgentOnly: true, details: false },
			ORIGIN,
			false
		);
		if (!hook.ok) throw new Error('not added');
		await db
			.update(notificationChannels)
			.set({ failures: MAX_FAILURES })
			.where(eq(notificationChannels.id, hook.id));
		const fetch = vi.fn(async () => new Response('ok'));
		vi.stubGlobal('fetch', fetch);
		await task('a', 'Dachrinne reinigen', '2026-10-20');
		await task('a', 'Rauchmelder prüfen', '2026-11-06');
		// Only the overdue task goes out, on the urgent-only webhook; the new one waits for the other.
		expect(await sendDueNotifications(db, morning('2026-11-02'))).toBe(1);
		expect((fetch.mock.calls as unknown as [string][]).map(([url]) => url)).toEqual([
			'https://hooks.example.de/handy'
		]);
		const told = await db.select().from(notificationStates);
		expect(told.map((state) => state.stage)).toEqual(['overdue']);
		expect(await sendDueNotifications(db, new Date('2026-11-02T08:00:00Z'))).toBe(0);
		expect(fetch).toHaveBeenCalledTimes(1);
		// Working again (as after a test that went through), the webhook hears of it next day.
		await db
			.update(notificationChannels)
			.set({ failures: 0 })
			.where(eq(notificationChannels.id, hook.id));
		fetch.mockClear();
		expect(await sendDueNotifications(db, morning('2026-11-03'))).toBe(1);
		const [[url, init]] = fetch.mock.calls as unknown as [string, RequestInit][];
		expect(url).toBe('https://hook.example.de/all');
		expect(JSON.parse(String(init.body))).toMatchObject({ summary: '1 neu' });
	});

	it('keeps the state of an entry still open long after its date, and drops those gone', async () => {
		await addChannel(
			db,
			contextA,
			{ kind: 'email', urgentOnly: false, details: false },
			ORIGIN,
			false
		);
		await task('a', 'Dachrinne reinigen', '2025-01-10');
		await db.insert(notificationStates).values({
			accountId: 'a',
			userId: 'user-a',
			entry: 'task-gone',
			date: '2025-01-10',
			stage: 'overdue',
			updatedAt: new Date()
		});
		expect(await sendDueNotifications(db, morning('2026-11-02'))).toBe(1);
		expect(await sendDueNotifications(db, morning('2026-11-03'))).toBe(0);
		expect(await sendDueNotifications(db, morning('2026-11-04'))).toBe(0);
		const states = await db.select().from(notificationStates);
		expect(states.map((state) => state.stage)).toEqual(['overdue']);
		expect(states[0].entry).not.toBe('task-gone');
	});

	it('holds back a snoozed entry until the snooze ends', async () => {
		await addChannel(
			db,
			contextA,
			{ kind: 'email', urgentOnly: false, details: false },
			ORIGIN,
			false
		);
		const id = await task('a', 'Rauchmelder prüfen', '2026-11-06');
		const found = await findEntry(db, 'a', `task-${id}`, ORIGIN, '2026-11-02');
		if (!found) throw new Error('not found');
		expect(await findEntry(db, 'b', `task-${id}`, ORIGIN, '2026-11-02')).toBeUndefined();
		await snooze(db, { accountId: 'a', userId: 'user-a' }, found, '2026-11-05');
		expect(await sendDueNotifications(db, morning('2026-11-02'))).toBe(0);
		expect(await sendDueNotifications(db, morning('2026-11-05'))).toBe(1);
		const [state] = await db.select().from(notificationStates);
		expect(state).toMatchObject({ stage: 'lead', snoozedUntil: null });
	});

	it('still tells about deadlines and tasks when the balances cannot be read', async () => {
		const id = await task('a', 'Rauchmelder prüfen', '2026-11-06');
		const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);
		await db.run(sql`DROP TABLE payments`);
		expect(await findEntry(db, 'a', `task-${id}`, ORIGIN, '2026-11-02')).toMatchObject({
			kind: 'task'
		});
		expect(errors).toHaveBeenCalledWith(
			expect.stringContaining('The arrears of account a were not read'),
			expect.anything()
		);
		errors.mockRestore();
	});

	it('notifies only owners about expiring, expired, or failing bank connections and hides account names when details are off', async () => {
		const { bankAccounts, bankConnections } = await import('./db/schema');
		const bankSync = await import('./bank/sync');
		vi.spyOn(bankSync, 'listBankSyncAlerts').mockResolvedValue([
			{
				bankAccountId: 'b1',
				bankAccountName: 'Geheimes Mietkonto',
				aspspName: 'Testbank',
				reason: 'expiring',
				date: '2026-11-09',
				overdue: false,
				title: 'Bankabruf läuft bald ab: Geheimes Mietkonto',
				detail: 'Die Freigabe bei Testbank gilt bis zum 09.11.2026.',
				href: '/bank/konten/b1/abruf'
			},
			{
				bankAccountId: 'b2',
				bankAccountName: 'Fehlerkonto',
				aspspName: 'Testbank',
				reason: 'error',
				date: '2026-11-02',
				overdue: true,
				title: 'Bankabruf fehlgeschlagen: Fehlerkonto',
				detail: 'Testbank: Session expired',
				href: '/bank/konten'
			}
		]);
		// Keep fixtures valid even though listBankSyncAlerts is mocked here.
		await db.insert(bankAccounts).values({
			id: 'b1',
			accountId: 'a',
			name: 'Geheimes Mietkonto',
			holder: 'Owner',
			iban: 'DE02120300000000202051'
		});
		await db.insert(bankConnections).values({
			accountId: 'a',
			bankAccountId: 'b1',
			aspspName: 'Testbank',
			aspspCountry: 'DE',
			sessionId: 's1',
			accountUid: 'u1',
			validUntil: new Date('2026-11-09T12:00:00Z')
		});

		const consentEntry = entry({
			key: 'bank-sync-consent-b1',
			kind: 'bank_sync',
			date: '2026-11-09',
			overdue: false,
			title: 'Bankabruf läuft bald ab: Geheimes Mietkonto',
			url: `${ORIGIN}/bank/konten`
		});
		expect(stageOf(consentEntry, '2026-11-01')).toBeNull();
		expect(stageOf(consentEntry, '2026-11-02')).toBe('lead');
		expect(stageOf(consentEntry, '2026-11-06')).toBe('soon');
		expect(stageOf({ ...consentEntry, overdue: true }, '2026-11-10')).toBe('overdue');

		const bankNotice = { entry: consentEntry, stage: 'lead' as const };
		expect(noticeMail({ email: 'a@example.org', name: null }, [bankNotice], ORIGIN).text).toContain(
			'und dem Bankabruf etwas getan'
		);
		expect(
			noticeMail(
				{ email: 'a@example.org', name: null },
				[bankNotice, { entry: entry({ kind: 'arrears', key: 'arrears-1' }), stage: 'overdue' }],
				ORIGIN
			).text
		).toContain('Mietzahlungen und dem Bankabruf');
		expect(pushMessage([bankNotice], false, ORIGIN).body).toBe('09.11.2026: Bankabruf');
		expect(
			webhookPayload([bankNotice], false, new Date('2026-11-02T07:00:00Z')).notices[0]
		).toMatchObject({
			title: 'Bankabruf',
			url: `${ORIGIN}/bank/konten`
		});
		expect(pushMessage([bankNotice], true, ORIGIN).body).toContain('Geheimes Mietkonto');

		expect(await findEntry(db, 'a', 'bank-sync-consent-b1', ORIGIN, '2026-11-02')).toBeUndefined();
		expect(
			await findEntry(db, 'a', 'bank-sync-consent-b1', ORIGIN, '2026-11-02', {
				includeBankSync: true
			})
		).toMatchObject({ key: 'bank-sync-consent-b1', url: `${ORIGIN}/bank/konten` });

		const managerId = await seedMember(db, {
			accountId: 'a',
			role: 'manager',
			email: 'manager@example.org'
		});
		await addChannel(
			db,
			contextA,
			{ kind: 'email', urgentOnly: false, details: true },
			ORIGIN,
			false
		);
		await addChannel(
			db,
			{ accountId: 'a', userId: managerId },
			{ kind: 'email', urgentOnly: false, details: true },
			ORIGIN,
			false
		);
		const alertSpy = vi.mocked(bankSync.listBankSyncAlerts);
		const sendAt = morning('2026-11-02');
		expect(await sendDueNotifications(db, sendAt)).toBe(1);
		expect(alertSpy).toHaveBeenCalledWith(db, 'a', '2026-11-02', sendAt);
		const mails = await db.select().from(outbox);
		expect(mails).toHaveLength(1);
		expect(mails[0].to).toBe('a@example.org');
		expect(mails[0].text).toContain(`${ORIGIN}/bank/konten`);
		expect(mails[0].text).toContain('Geheimes Mietkonto');
		expect(mails[0].text).toContain('Fehlerkonto');
	});

	it('skips unconfigured email channels without pausing them and sends once mail is configured', async () => {
		await addChannel(
			db,
			contextA,
			{ kind: 'email', urgentOnly: false, details: true },
			ORIGIN,
			false
		);
		await task('a', 'Rauchmelder prüfen', '2026-11-06');
		env.MAIL_TRANSPORT = 'console';
		const log = vi.spyOn(console, 'log').mockImplementation(() => {});

		expect(await sendDueNotifications(db, morning('2026-11-02'))).toBe(0);
		expect(log).not.toHaveBeenCalled();
		expect(await db.select().from(outbox)).toHaveLength(0);
		expect(await db.select().from(notificationStates)).toHaveLength(0);
		expect(await db.select().from(notificationDeliveries)).toHaveLength(0);
		const [user] = await db
			.select({ checkedOn: users.notificationsCheckedOn })
			.from(users)
			.where(eq(users.id, 'user-a'));
		expect(user.checkedOn).toBeNull();
		const [channel] = await db.select().from(notificationChannels);
		expect(channel).toMatchObject({ failures: 0, lastError: null });

		env.MAIL_TRANSPORT = 'outbox';
		expect(await sendDueNotifications(db, morning('2026-11-02'))).toBe(1);
		expect(await db.select().from(outbox)).toHaveLength(1);
	});
});
