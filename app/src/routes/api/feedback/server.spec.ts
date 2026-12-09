import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Database } from '#lib/server/db/index.ts';
import { feedbackSends, outbox } from '#lib/server/db/schema.ts';
import { RELAY_DAILY_LIMIT, MIN_INTERVAL_MS } from '#lib/server/feedback.ts';
import { outcome, routeEvent, testDatabase } from '#lib/server/testing.ts';
import { POST } from './+server';

const env = vi.hoisted(() => ({
	DEMO: false,
	HOSTED: true,
	FEEDBACK_URL: '',
	MAIL_TRANSPORT: 'outbox',
	MAIL_API_KEY: 'secret',
	MAIL_FROM: 'noreply@example.org'
}));
vi.mock('$app/env/private', () => env);

let db: Database;

beforeEach(async () => {
	db = await testDatabase();
	env.HOSTED = true;
	env.DEMO = false;
	vi.useRealTimers();
});

let address = 0;

function post(body: unknown, clientAddress = `198.51.100.${++address}`) {
	const event = routeEvent(db, { url: '/api/feedback', user: null, clientAddress }) as {
		request: Request;
	};
	event.request = new Request('http://localhost/api/feedback', {
		method: 'POST',
		body: typeof body === 'string' ? body : JSON.stringify(body),
		headers: { 'content-type': 'application/json' }
	});
	return outcome(async () => {
		const response = await POST(event as never);
		return { status: response.status, body: await response.json() };
	});
}

const relayed = {
	title: 'Export fehlt',
	description: 'Ich hätte gern einen PDF-Export.',
	context: { version: '0.6.0', installation: 'docker', route: '/bank', userAgent: 'Test/1.0' }
};

describe('POST /api/feedback', () => {
	it('mails relayed feedback to the developers', async () => {
		expect(await post(relayed)).toEqual({ data: { status: 202, body: { ok: true } } });
		const [mail] = await db.select().from(outbox);
		expect(mail.to).toBe('feedback@mietkartei.de');
		expect(mail.text).toContain(
			'Installation: selbst gehostet (Docker), über den zentralen Endpunkt'
		);
	});

	it('limits each address per day', async () => {
		vi.useFakeTimers({ toFake: ['Date'] });
		vi.setSystemTime(Date.UTC(2026, 11, 9, 12));
		for (let i = 0; i < RELAY_DAILY_LIMIT; i++) {
			expect(await post(relayed, '198.51.100.250')).toMatchObject({ data: { status: 202 } });
			vi.setSystemTime(Date.now() + MIN_INTERVAL_MS);
		}
		expect(await post(relayed, '198.51.100.250')).toMatchObject({
			data: { status: 429, body: { limit: 'daily' } }
		});
		expect(await post(relayed)).toMatchObject({ data: { status: 202 } });
	});

	it('takes one post a minute per address, valid or not', async () => {
		expect(await post('{', '198.51.100.200')).toMatchObject({ data: { status: 400 } });
		expect(await post(relayed, '198.51.100.200')).toMatchObject({
			data: { status: 429, body: { limit: 'too-soon' } }
		});
		expect(await db.select().from(outbox)).toHaveLength(0);
	});

	it('refuses broken posts', async () => {
		expect(await post('{')).toMatchObject({ data: { status: 400 } });
		expect(await post({ ...relayed, description: '' })).toMatchObject({ data: { status: 400 } });
		expect(await db.select().from(outbox)).toHaveLength(0);
	});

	it('answers 502 when the mail cannot be sent and releases the slot', async () => {
		vi.spyOn(console, 'error').mockImplementation(() => {});
		vi.spyOn(db, 'insert').mockImplementationOnce(() => {
			throw new Error('outbox broken');
		});
		expect(await post(relayed)).toMatchObject({ data: { status: 502 } });
		expect(await db.select().from(feedbackSends)).toHaveLength(0);
	});

	it('does not exist outside the hosted variant', async () => {
		env.DEMO = true;
		expect(await post(relayed)).toMatchObject({ error: 404 });
		env.DEMO = false;
		env.HOSTED = false;
		expect(await post(relayed)).toMatchObject({ error: 404 });
	});
});
