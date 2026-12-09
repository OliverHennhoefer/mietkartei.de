import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Database } from '#lib/server/db/index.ts';
import { outbox } from '#lib/server/db/schema.ts';
import { outcome, routeEvent, testDatabase } from '#lib/server/testing.ts';
import { POST } from './+server';

const env = vi.hoisted(() => ({
	DEMO: true,
	HOSTED: true,
	FEEDBACK_URL: 'https://app.mietkartei.de/api/feedback',
	MAIL_TRANSPORT: 'outbox',
	MAIL_API_KEY: '',
	MAIL_FROM: 'noreply@example.org'
}));
vi.mock('$app/env/private', () => env);

let db: Database;

beforeEach(async () => {
	db = await testDatabase();
	env.FEEDBACK_URL = 'https://app.mietkartei.de/api/feedback';
	env.DEMO = true;
});

function post(body: unknown, options: { user?: null; origin?: string } = {}) {
	const event = routeEvent(db, { url: '/feedback', user: options.user }) as {
		request: Request;
	};
	event.request = new Request('http://localhost/feedback', {
		method: 'POST',
		body: JSON.stringify(body),
		headers: {
			'content-type': 'application/json',
			origin: options.origin ?? 'http://localhost',
			'user-agent': 'Test/1.0'
		}
	});
	return outcome(async () => {
		const response = await POST(event as never);
		return { status: response.status, body: await response.json() };
	});
}

const feedback = {
	title: 'Export fehlt',
	description: 'Ich hätte gern einen PDF-Export.',
	context: { route: '/bank', viewport: '1440×900' }
};

describe('POST /feedback', () => {
	it('sends the feedback with the context of the instance, in the demo to the outbox', async () => {
		expect(await post(feedback)).toEqual({ data: { status: 200, body: { ok: true } } });
		const [mail] = await db.select().from(outbox);
		expect(mail.subject).toBe('Feedback: Export fehlt');
		expect(mail.text).toContain('Installation: Demo');
		expect(mail.text).toContain('Seite: /bank');
		expect(mail.text).toContain('Browser: Test/1.0');
		expect(mail.text).toContain(`Version: ${__APP_VERSION__}`);
	});

	it('limits each user', async () => {
		await post(feedback);
		expect(await post(feedback)).toMatchObject({ data: { status: 429 } });
		expect(await db.select().from(outbox)).toHaveLength(1);
	});

	it('refuses invalid feedback, other origins, visitors and instances that turned it off', async () => {
		expect(await post({ ...feedback, title: '' })).toMatchObject({ data: { status: 400 } });
		expect(await post(feedback, { origin: 'https://evil.example' })).toMatchObject({
			error: 403
		});
		expect(await post(feedback, { user: null })).toMatchObject({ error: 401 });
		env.DEMO = false;
		env.HOSTED = false;
		env.FEEDBACK_URL = 'off';
		expect(await post(feedback)).toMatchObject({ error: 404 });
	});
});
