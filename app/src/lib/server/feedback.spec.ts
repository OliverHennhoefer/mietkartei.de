import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Database } from './db/index.ts';
import { feedbackSends, outbox } from './db/schema.ts';
import {
	BODY_MAX_BYTES,
	DESCRIPTION_MAX,
	MIN_INTERVAL_MS,
	USER_DAILY_LIMIT,
	addressSender,
	browserContext,
	deliverFeedback,
	feedbackMail,
	feedbackMode,
	parseFeedback,
	parseRelayed,
	readJson,
	takeFeedbackSlot
} from './feedback.ts';
import { testDatabase } from './testing.ts';

const env = vi.hoisted(() => ({
	DEMO: false,
	HOSTED: false,
	FEEDBACK_URL: 'https://central.example/api/feedback',
	MAIL_TRANSPORT: 'outbox',
	MAIL_API_KEY: 'secret',
	MAIL_FROM: 'noreply@example.org'
}));
vi.mock('$app/env/private', () => env);

let db: Database;

beforeEach(async () => {
	db = await testDatabase();
	Object.assign(env, {
		DEMO: false,
		HOSTED: false,
		FEEDBACK_URL: 'https://central.example/api/feedback'
	});
});

afterEach(() => {
	vi.unstubAllGlobals();
});

const sender = { accountId: 'a', email: 'a@example.org' };

describe('feedbackMode', () => {
	it('mails on the hosted variant, keeps it in the demo, relays or is off elsewhere', () => {
		expect(feedbackMode()).toBe('relay');
		env.FEEDBACK_URL = 'off';
		expect(feedbackMode()).toBe('off');
		env.HOSTED = true;
		expect(feedbackMode()).toBe('hosted');
		env.DEMO = true;
		expect(feedbackMode()).toBe('demo');
	});
});

describe('parseFeedback', () => {
	it('keeps the title on one line and the description in paragraphs', () => {
		const parsed = parseFeedback(
			'  Export\r\nBcc: x@example.org  ',
			'Zeile eins\r\n\r\n\r\n\r\nZeile zwei\u0007',
			{}
		);
		expect(parsed).toEqual({
			ok: true,
			feedback: {
				title: 'Export Bcc: x@example.org',
				description: 'Zeile eins\n\nZeile zwei',
				context: {}
			}
		});
	});

	it('refuses an empty title, a short description and one that is too long', () => {
		expect(parseFeedback(' ', 'lang genug hier', {}).ok).toBe(false);
		expect(parseFeedback('Titel', 'kurz', {}).ok).toBe(false);
		expect(parseFeedback('Titel', 'x'.repeat(DESCRIPTION_MAX + 1), {}).ok).toBe(false);
		expect(parseFeedback(42, 'lang genug hier', {}).ok).toBe(false);
	});
});

describe('browserContext', () => {
	it('keeps the known fields, clipped, and only a route without query', () => {
		expect(
			browserContext({
				route: '/mieter/[id]',
				viewport: '1440×900',
				language: 'de-DE\n',
				timeZone: 'x'.repeat(100),
				name: 'Max Muster'
			})
		).toEqual({
			route: '/mieter/[id]',
			viewport: '1440×900',
			language: 'de-DE',
			timeZone: 'x'.repeat(60)
		});
		expect(browserContext({ route: '/mieter?name=Max' })).toEqual({});
		expect(browserContext('nonsense')).toEqual({});
	});
});

describe('parseRelayed', () => {
	it('lets a relay name only a self-hosted installation', () => {
		const relayed = (installation: string) =>
			parseRelayed({
				title: 'Titel',
				description: 'Eine Beschreibung',
				context: { installation, version: '1.0.0', accountId: 'x' }
			});
		expect(relayed('docker')).toMatchObject({
			ok: true,
			feedback: { context: { installation: 'docker', version: '1.0.0' } }
		});
		const hosted = relayed('hosted');
		expect(hosted.ok && hosted.feedback.context).toEqual({ version: '1.0.0' });
		expect(parseRelayed(null).ok).toBe(false);
	});
});

describe('feedbackMail', () => {
	it('is plain text with the context under the description', () => {
		const mail = feedbackMail(
			{
				title: 'Export fehlt',
				description: '<b>Bitte</b> als PDF',
				context: { version: '0.7.0', installation: 'docker', route: '/bank', viewport: '390×844' }
			},
			{ relayed: true }
		);
		expect(mail.subject).toBe('Feedback: Export fehlt');
		expect(mail.text).toContain('<b>Bitte</b> als PDF');
		expect(mail.text).toContain(
			'Installation: selbst gehostet (Docker), über den zentralen Endpunkt'
		);
		expect(mail.text).toContain('Seite: /bank');
		expect(mail.text).not.toContain('Konto:');
	});
});

describe('takeFeedbackSlot', () => {
	it('allows one a minute and a few a day per sender', async () => {
		let now = Date.UTC(2026, 11, 9, 12);
		const take = (key = 'user:a') => takeFeedbackSlot(db, key, USER_DAILY_LIMIT, undefined, now);
		expect(await take()).toMatchObject({ ok: true });
		expect(await take()).toEqual({ ok: false, reason: 'too-soon' });
		expect(await take('user:b')).toMatchObject({ ok: true });
		for (let i = 1; i < USER_DAILY_LIMIT; i++) {
			now += MIN_INTERVAL_MS;
			expect(await take()).toMatchObject({ ok: true });
		}
		now += MIN_INTERVAL_MS;
		expect(await take()).toEqual({ ok: false, reason: 'daily' });
		now += 24 * 60 * 60 * 1000;
		expect(await take()).toMatchObject({ ok: true });
		// The rows of the day before are gone.
		expect(await db.select().from(feedbackSends)).toHaveLength(1);
	});

	it('caps all senders of a prefix together', async () => {
		const now = Date.UTC(2026, 11, 9, 12);
		const global = { prefix: 'ip:', limit: 2 };
		expect(await takeFeedbackSlot(db, 'ip:1', 5, global, now)).toMatchObject({ ok: true });
		expect(await takeFeedbackSlot(db, 'ip:2', 5, global, now)).toMatchObject({ ok: true });
		expect(await takeFeedbackSlot(db, 'ip:3', 5, global, now)).toEqual({
			ok: false,
			reason: 'daily'
		});
		expect(await takeFeedbackSlot(db, 'user:a', 5, undefined, now)).toMatchObject({ ok: true });
	});
});

describe('addressSender', () => {
	it('keeps no address in the clear', async () => {
		const key = await addressSender('203.0.113.7');
		expect(key).toMatch(/^ip:[0-9a-f]{32}$/);
		expect(key).not.toContain('203');
		expect(await addressSender('203.0.113.7')).toBe(key);
		expect(await addressSender('203.0.113.8')).not.toBe(key);
	});
});

describe('deliverFeedback', () => {
	const feedback = { title: 'Titel', description: 'Eine Beschreibung', context: {} };

	it('mails it on the hosted variant with the account and a reply address', async () => {
		env.HOSTED = true;
		expect(await deliverFeedback(db, feedback, sender)).toEqual({ ok: true });
		const [mail] = await db.select().from(outbox);
		expect(mail.to).toBe('feedback@mietkartei.de');
		expect(mail.text).toContain('Konto: a');
	});

	it('relays it from a self-hosted instance without account or address', async () => {
		const fetch = vi.fn<typeof globalThis.fetch>(async () => new Response(null, { status: 202 }));
		vi.stubGlobal('fetch', fetch);
		expect(await deliverFeedback(db, feedback, sender)).toEqual({ ok: true });
		const [url, init] = fetch.mock.calls[0];
		expect(url).toBe('https://central.example/api/feedback');
		expect(String(init?.body)).not.toContain('a@example.org');
		expect(JSON.parse(String(init?.body))).toEqual(feedback);
		expect(await db.select().from(outbox)).toHaveLength(0);
	});

	it('passes on the limit of the central endpoint and hides other failures', async () => {
		vi.spyOn(console, 'error').mockImplementation(() => {});
		vi.stubGlobal(
			'fetch',
			async () =>
				new Response(JSON.stringify({ limit: 'too-soon' }), {
					status: 429,
					headers: { 'content-type': 'application/json' }
				})
		);
		expect(await deliverFeedback(db, feedback, sender)).toEqual({
			ok: false,
			status: 429,
			error: 'Du hast gerade schon Feedback geschickt. Bitte warte eine Minute.'
		});
		vi.stubGlobal('fetch', async () => new Response(null, { status: 429 }));
		expect(await deliverFeedback(db, feedback, sender)).toEqual({
			ok: false,
			status: 429,
			error: 'Für heute ist genug Feedback angekommen, danke! Bitte versuch es morgen wieder.'
		});
		vi.stubGlobal('fetch', async () => {
			throw new Error('offline');
		});
		expect(await deliverFeedback(db, feedback, sender)).toMatchObject({ ok: false, status: 502 });
	});
});

describe('readJson', () => {
	const post = (body: string, type = 'application/json') =>
		new Request('http://localhost/feedback', {
			method: 'POST',
			body,
			headers: { 'content-type': type }
		});

	it('reads JSON up to the size limit', async () => {
		expect(await readJson(post('{"a":1}'))).toEqual({ ok: true, body: { a: 1 } });
		expect(await readJson(post('{'))).toEqual({ ok: false, status: 400 });
		expect(await readJson(post('{}', 'text/plain'))).toEqual({ ok: false, status: 415 });
		expect(await readJson(post(`"${'x'.repeat(BODY_MAX_BYTES)}"`))).toEqual({
			ok: false,
			status: 413
		});
	});
});

describe('takeFeedbackSlot in parallel', () => {
	it('lets only one of several simultaneous posts of a sender through', async () => {
		const now = Date.UTC(2026, 11, 9, 12);
		const results = await Promise.all(
			Array.from({ length: 5 }, () =>
				takeFeedbackSlot(db, 'ip:x', 5, { prefix: 'ip:', limit: 200 }, now)
			)
		);
		expect(results.filter((result) => result.ok)).toHaveLength(1);
		expect(await db.select().from(feedbackSends)).toHaveLength(1);
	});
});

describe('edge cases', () => {
	it('names the installation of the instance', async () => {
		const { currentInstallation } = await import('./feedback.ts');
		expect(currentInstallation()).toBe('docker');
		env.HOSTED = true;
		expect(currentInstallation()).toBe('hosted');
		env.DEMO = true;
		expect(currentInstallation()).toBe('demo');
	});

	it('refuses a title that is too long and a description that is no text', () => {
		expect(parseFeedback('x'.repeat(200), 'lang genug hier', {}).ok).toBe(false);
		expect(parseFeedback('Titel', null, {}).ok).toBe(false);
	});

	it('drops empty fields and a relay without context or installation', () => {
		expect(browserContext({ viewport: '\n', language: 3 })).toEqual({});
		const parsed = parseRelayed({ title: 'Titel', description: 'Eine Beschreibung', context: 'x' });
		expect(parsed.ok && parsed.feedback.context).toEqual({});
	});

	it('names a relay of unknown kind and the screen with its pixel ratio', () => {
		const relayed = feedbackMail(
			{ title: 'T', description: 'D', context: { screen: '1920×1080' } },
			{ relayed: true }
		);
		expect(relayed.text).toContain('Installation: unbekannt, über den zentralen Endpunkt');
		expect(relayed.text).toContain('Bildschirm: 1920×1080 @1x');
		const local = feedbackMail({
			title: 'T',
			description: 'D',
			context: { installation: 'hosted', screen: '390×844', pixelRatio: '3' }
		});
		expect(local.text).toContain('Installation: app.mietkartei.de\n');
		expect(local.text).toContain('Bildschirm: 390×844 @3x');
		expect(feedbackMail({ title: 'T', description: 'D', context: {} }).text).not.toContain(
			'Installation'
		);
	});

	it('sends nothing when turned off and reports a mail that failed', async () => {
		const feedback = { title: 'Titel', description: 'Eine Beschreibung', context: {} };
		env.FEEDBACK_URL = 'off';
		expect(await deliverFeedback(db, feedback, sender)).toMatchObject({ ok: false, status: 404 });
		env.HOSTED = true;
		vi.spyOn(console, 'error').mockImplementation(() => {});
		vi.spyOn(db, 'insert').mockImplementationOnce(() => {
			throw new Error('outbox broken');
		});
		expect(await deliverFeedback(db, feedback, sender)).toMatchObject({ ok: false, status: 502 });
	});

	it('hides any other answer of the central endpoint', async () => {
		vi.spyOn(console, 'error').mockImplementation(() => {});
		vi.stubGlobal('fetch', async () => new Response(null, { status: 500 }));
		const feedback = { title: 'Titel', description: 'Eine Beschreibung', context: {} };
		expect(await deliverFeedback(db, feedback, sender)).toMatchObject({ ok: false, status: 502 });
	});

	it('refuses a declared size above the limit unread and reads an empty post', async () => {
		const { readLimited } = await import('./feedback.ts');
		const large = new Request('http://localhost/feedback', {
			method: 'POST',
			body: '{}',
			headers: { 'content-length': String(BODY_MAX_BYTES + 1) }
		});
		expect(await readLimited(large)).toBeNull();
		expect(await readLimited(new Request('http://localhost/feedback', { method: 'POST' }))).toEqual(
			{
				text: '',
				bytes: 0
			}
		);
	});
});
