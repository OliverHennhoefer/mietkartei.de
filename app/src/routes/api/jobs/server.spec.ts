import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Database } from '#lib/server/db/index.ts';
import { lastIndexFetch } from '#lib/server/consumer-price-index.ts';
import { setDeadlineMail } from '#lib/server/deadline-mails.ts';
import { consumerPriceIndex, feedbackSends, outbox, tasks } from '#lib/server/db/schema.ts';
import { isJobRequest } from '#lib/server/jobs.ts';
import { addChannel } from '#lib/server/notifications.ts';
import {
	contextA,
	outcome,
	routeEvent,
	seedLease,
	seedUnit,
	testDatabase
} from '#lib/server/testing.ts';
import * as lettings from '#lib/server/lettings.ts';
import { POST } from './+server';

const env = vi.hoisted(() => ({
	DEMO: false,
	GENESIS_API_TOKEN: '',
	MAIL_TRANSPORT: 'outbox',
	MAIL_API_KEY: '',
	MAIL_FROM: ''
}));
vi.mock('$app/env/private', async (original) => ({
	...(await original<Record<string, unknown>>()),
	get DEMO() {
		return env.DEMO;
	},
	get GENESIS_API_TOKEN() {
		return env.GENESIS_API_TOKEN;
	},
	MAIL_TRANSPORT: env.MAIL_TRANSPORT,
	MAIL_API_KEY: env.MAIL_API_KEY,
	MAIL_FROM: env.MAIL_FROM
}));

const globals = globalThis as Record<string, unknown>;
const token = 'f'.repeat(64);
let db: Database;

beforeEach(async () => {
	db = await testDatabase();
});

afterEach(() => {
	delete globals.__mietkartei_job_token;
	env.DEMO = false;
	env.GENESIS_API_TOKEN = '';
	vi.restoreAllMocks();
	vi.useRealTimers();
});

function post(authorization?: string) {
	const event = routeEvent(db, { user: null, url: '/api/jobs' }) as { request: Request };
	event.request = new Request('http://localhost/api/jobs', {
		method: 'POST',
		headers: authorization ? { authorization } : {}
	});
	return outcome(() => POST(event as never));
}

describe('isJobRequest', () => {
	it('takes only the token the process put into globalThis', () => {
		const request = (authorization: string) =>
			new Request('http://localhost/api/jobs', { headers: { authorization } });
		expect(isJobRequest(request(`Bearer ${token}`))).toBe(false);
		globals.__mietkartei_job_token = 'short';
		expect(isJobRequest(request('Bearer short'))).toBe(false);
		globals.__mietkartei_job_token = token;
		expect(isJobRequest(request(`Bearer ${token}`))).toBe(true);
		expect(isJobRequest(request(`Bearer ${'e'.repeat(64)}`))).toBe(false);
		expect(isJobRequest(new Request('http://localhost/api/jobs'))).toBe(false);
	});
});

describe('POST /api/jobs', () => {
	it.each([200, 503])(
		'uses the refreshed or last good VPI before both mail jobs (Destatis %i)',
		async (status) => {
			globals.__mietkartei_job_token = token;
			env.GENESIS_API_TOKEN = 'test';
			vi.useFakeTimers({ toFake: ['Date'] });
			vi.setSystemTime(new Date('2026-04-13T07:00:00Z'));
			const table =
				'time;1_variable_code;1_variable_attribute_code;value;value_unit;value_variable_code\n' +
				'2026;MONAT;MONAT03;122,6;2020=100;PREIS1\n';
			const fetcher = vi
				.spyOn(globalThis, 'fetch')
				.mockResolvedValue(new Response(table, { status }));
			vi.spyOn(console, 'error').mockImplementation(() => {});
			const { unitId } = await seedUnit(db, 'a');
			await seedLease(db, 'a', unitId, {
				rentModel: 'indexed',
				indexBaseValue: 120,
				indexBaseMonth: '2025-01',
				indexThresholdPercent: 2,
				baseRent: 80000,
				ledgerStart: '2026-04-13'
			});
			if (status === 503) {
				await db
					.insert(consumerPriceIndex)
					.values({ month: '2026-02', value: 123, baseYear: '2020' });
			}
			await setDeadlineMail(db, 'user-a', 'https://app.example.org');
			await addChannel(
				db,
				contextA,
				{ kind: 'email', urgentOnly: false, details: true },
				'https://app.example.org',
				false
			);
			const jobs = async () => ((await post(`Bearer ${token}`)) as { data: Response }).data.json();
			env.DEMO = true;
			expect(await jobs()).toMatchObject({ indexFetches: 0 });
			expect(fetcher).not.toHaveBeenCalled();
			env.DEMO = false;
			expect(await jobs()).toMatchObject({ indexFetches: 1, deadlineMails: 1, notifications: 1 });
			expect(await jobs()).toMatchObject({ indexFetches: 0, deadlineMails: 0, notifications: 0 });
			expect(fetcher).toHaveBeenCalledTimes(1);
			expect((await lastIndexFetch(db))?.error).toBe(
				status === 200 ? null : 'Destatis antwortete mit Status 503.'
			);
			const sent = await db.select().from(outbox);
			expect(sent).toHaveLength(2);
			for (const mail of sent) {
				expect(mail.text).toMatch(status === 200 ? /2,17\s%.*817,33\s€/ : /2,50\s%.*820,00\s€/);
				expect(mail.subject).not.toContain('überfällig');
			}
		}
	);

	it('answers 404 without the token and runs the jobs with it', async () => {
		expect(await post()).toMatchObject({ error: 404 });
		globals.__mietkartei_job_token = token;
		expect(await post('Bearer wrong')).toMatchObject({ error: 404 });
		await setDeadlineMail(db, 'user-a', 'https://app.example.org');
		await db
			.insert(tasks)
			.values({ accountId: 'a', title: 'Heizung warten', dueDate: '2026-10-20' });
		vi.useFakeTimers({ toFake: ['Date'] });
		vi.setSystemTime(new Date('2026-11-02T07:00:00Z'));
		const deadlineMails = async () =>
			((await post(`Bearer ${token}`)) as { data: Response }).data.json();
		await addChannel(
			db,
			{ accountId: 'a', userId: 'user-a' },
			{ kind: 'email', urgentOnly: false, details: false },
			'https://app.example.org',
			false
		);
		await db.insert(feedbackSends).values({
			sender: 'user:a',
			createdAt: new Date('2026-11-01T06:00:00Z')
		});
		env.DEMO = true;
		expect(await deadlineMails()).toEqual({
			indexFetches: 0,
			deadlineMails: 0,
			notifications: 0,
			deletedApplicants: 0,
			redeletedAccounts: 0,
			purgedDocuments: 0,
			purgedFeedbackSends: 0,
			indexedDocuments: 0,
			backedUpDocuments: 0,
			backedUpDatabase: 0,
			checkedUpdates: 0
		});
		env.DEMO = false;
		expect(await deadlineMails()).toEqual({
			indexFetches: 0,
			deadlineMails: 1,
			notifications: 1,
			deletedApplicants: 0,
			redeletedAccounts: 0,
			purgedDocuments: 0,
			purgedFeedbackSends: 1,
			indexedDocuments: 0,
			backedUpDocuments: 0,
			backedUpDatabase: 0,
			checkedUpdates: 0
		});
		expect(await deadlineMails()).toEqual({
			indexFetches: 0,
			deadlineMails: 0,
			notifications: 0,
			deletedApplicants: 0,
			redeletedAccounts: 0,
			purgedDocuments: 0,
			purgedFeedbackSends: 0,
			indexedDocuments: 0,
			backedUpDocuments: 0,
			backedUpDatabase: 0,
			checkedUpdates: 0
		});
	});

	it('runs the other jobs when one fails, and answers 500 naming it', async () => {
		globals.__mietkartei_job_token = token;
		await setDeadlineMail(db, 'user-a', 'https://app.example.org');
		await db
			.insert(tasks)
			.values({ accountId: 'a', title: 'Heizung warten', dueDate: '2026-10-20' });
		vi.useFakeTimers({ toFake: ['Date'] });
		vi.setSystemTime(new Date('2026-11-02T07:00:00Z'));
		const failing = vi.spyOn(lettings, 'deleteExpired').mockRejectedValue(new Error('disk full'));
		const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
		const { data } = (await post(`Bearer ${token}`)) as { data: Response };
		expect(data.status).toBe(500);
		expect(await data.json()).toEqual({
			indexFetches: 0,
			deadlineMails: 1,
			notifications: 0,
			deletedApplicants: 0,
			redeletedAccounts: 0,
			purgedDocuments: 0,
			purgedFeedbackSends: 0,
			indexedDocuments: 0,
			backedUpDocuments: 0,
			backedUpDatabase: 0,
			checkedUpdates: 0,
			failed: ['deletedApplicants']
		});
		expect(logged).toHaveBeenCalledWith('[jobs] deletedApplicants failed:', expect.any(Error));
		failing.mockRestore();
		logged.mockRestore();
	});
});
