import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { openD1 } from './db/d1';
import { API_LIMIT, API_PERIOD_SECONDS, AUTH_LIMIT, AUTH_PERIOD_SECONDS } from './rate-limit';
import { openCloudflareLimiter } from './rate-limit/cloudflare';
import { openR2 } from './storage/r2';

// The adapters of the cloudflare target read their bindings from `cloudflare:workers`, which
// only workerd provides; here it is a stub. The end-to-end tests on workerd run them for real,
// but neither the R2 listing in pages of 1000 nor wrangler.jsonc drifting from the code shows
// up there.

const bindings = vi.hoisted(() => ({ env: {} as Record<string, unknown> }));
vi.mock('cloudflare:workers', () => bindings);

beforeEach(() => {
	bindings.env = {};
});

/** A wrangler.jsonc without its comment lines; it has no comments after values. */
function wranglerConfig(path = 'wrangler.jsonc') {
	const text = readFileSync(path, 'utf8');
	return JSON.parse(
		text
			.split('\n')
			.filter((line) => !line.trim().startsWith('//'))
			.join('\n')
	);
}

/** An R2 bucket in memory that lists at most `limit` keys per call, like R2. */
function fakeBucket(keys: string[]) {
	const stored = new Map<string, Uint8Array>(
		keys.map((key) => [key, new TextEncoder().encode(key)])
	);
	const types = new Map<string, string>();
	/** When each object was written; `clock.now` is the time of the next write. */
	const clock = { now: new Date('2026-01-01') };
	const uploaded = new Map<string, Date>(keys.map((key) => [key, clock.now]));
	const calls = { list: 0, delete: 0, put: 0 };
	return {
		calls,
		clock,
		stored,
		uploaded,
		async put(
			key: string,
			body: Uint8Array | ReadableStream,
			options: { httpMetadata: { contentType?: string } }
		) {
			calls.put++;
			stored.set(
				key,
				body instanceof Uint8Array ? body : new Uint8Array(await new Response(body).arrayBuffer())
			);
			uploaded.set(key, clock.now);
			if (options.httpMetadata.contentType) types.set(key, options.httpMetadata.contentType);
			else types.delete(key);
		},
		async get(key: string) {
			const body = stored.get(key);
			if (!body) return null;
			const contentType = types.get(key);
			return {
				body: new Response(body as Uint8Array<ArrayBuffer>).body,
				size: body.length,
				httpMetadata: contentType ? { contentType } : {}
			};
		},
		async delete(key: string | string[]) {
			calls.delete++;
			for (const one of Array.isArray(key) ? key : [key]) {
				stored.delete(one);
				uploaded.delete(one);
			}
		},
		async list({ prefix, limit, cursor }: { prefix: string; limit: number; cursor?: string }) {
			calls.list++;
			const matching = [...stored.keys()].filter((key) => key.startsWith(prefix)).sort();
			const start = Number(cursor ?? 0);
			const end = start + limit;
			return {
				objects: matching.slice(start, end).map((key) => ({
					key,
					size: stored.get(key)!.length,
					uploaded: uploaded.get(key)!
				})),
				truncated: matching.length > end,
				cursor: String(end)
			};
		}
	};
}

const days = (from: Date, count: number) => new Date(from.getTime() + count * 86_400_000);

describe('R2 storage', () => {
	it('stores, reads and deletes a document with its type', async () => {
		const bucket = fakeBucket([]);
		bindings.env = { DOCUMENTS: bucket };
		const storage = openR2();
		await storage.put('a/1', new TextEncoder().encode('%PDF'), 'application/pdf');
		const read = await storage.get('a/1');
		expect(read).toMatchObject({ contentType: 'application/pdf', size: 4 });
		expect(await new Response(read!.body).text()).toBe('%PDF');
		await storage.delete('a/1');
		expect(await storage.get('a/1')).toBeUndefined();
	});

	it('falls back to a generic type for an object stored without one', async () => {
		bindings.env = { DOCUMENTS: fakeBucket(['a/alt']) };
		expect(await openR2().get('a/alt')).toMatchObject({ contentType: 'application/octet-stream' });
	});

	it('deletes a prefix in pages of 1000, without touching other accounts', async () => {
		const own = Array.from({ length: 2500 }, (_, index) => `a/${String(index).padStart(4, '0')}`);
		const bucket = fakeBucket([...own, 'b/1', 'ab/1']);
		bindings.env = { DOCUMENTS: bucket };
		await openR2().deletePrefix('a/');
		expect([...bucket.stored.keys()].sort()).toEqual(['ab/1', 'b/1']);
		expect(bucket.calls).toEqual({ list: 3, delete: 3, put: 0 });
	});

	it('deletes the copies of a prefix in the backup as well', async () => {
		const documents = fakeBucket(['a/1', 'b/1']);
		const backup = fakeBucket(['a/1', 'a/old', 'b/1']);
		bindings.env = { DOCUMENTS: documents, DOCUMENT_BACKUP: backup };
		await openR2().deletePrefix('a/');
		expect([...documents.stored.keys()]).toEqual(['b/1']);
		expect([...backup.stored.keys()]).toEqual(['b/1']);
	});

	it('names the missing binding', () => {
		expect(() => openR2()).toThrow('"DOCUMENTS"');
	});
	it('moves a discarded document into the trash and purges the trash by age', async () => {
		const bucket = fakeBucket([]);
		bindings.env = { DOCUMENTS: bucket };
		const storage = openR2();
		await storage.put('a/1', new TextEncoder().encode('%PDF'), 'application/pdf');
		await storage.put('a/2', new TextEncoder().encode('%PDF'), 'application/pdf');
		await storage.discard('a/1');
		await storage.discard('a/missing');
		expect(await storage.get('a/1')).toBeUndefined();
		expect(await storage.get('trash/a/1')).toMatchObject({ contentType: 'application/pdf' });

		const start = bucket.clock.now;
		bucket.clock.now = days(start, 10);
		await storage.discard('a/2');
		expect(await storage.purgeTrash(days(start, 5))).toBe(1);
		expect([...bucket.stored.keys()].sort()).toEqual(['trash/a/2']);
	});

	it('purges a trash of more than one page', async () => {
		const bucket = fakeBucket(Array.from({ length: 1500 }, (_, index) => `trash/a/${index}`));
		bindings.env = { DOCUMENTS: bucket };
		expect(await openR2().purgeTrash(days(bucket.clock.now, 1))).toBe(1500);
		expect(bucket.stored.size).toBe(0);
	});

	it('copies new, changed and aging documents into the backup, a batch at a time', async () => {
		const documents = fakeBucket(['a/1', 'a/2', 'a/3', 'trash/a/4']);
		const backup = fakeBucket([]);
		bindings.env = { DOCUMENTS: documents, DOCUMENT_BACKUP: backup };
		const storage = openR2();
		const start = documents.clock.now;

		expect(await storage.backUp(start, 2)).toBe(2);
		expect(await storage.backUp(start, 2)).toBe(1);
		expect(await storage.backUp(start, 2)).toBe(0);
		expect([...backup.stored.keys()].sort()).toEqual(['a/1', 'a/2', 'a/3']);

		// A document written again after its copy, and copies older than the refresh age.
		documents.clock.now = days(start, 1);
		backup.clock.now = days(start, 1);
		await storage.put('a/2', new TextEncoder().encode('neu'), 'text/plain');
		expect(await storage.backUp(days(start, 1), 10)).toBe(1);
		expect(await new Response((await backup.get('a/2'))!.body).text()).toBe('neu');
		expect(await storage.backUp(days(start, 69), 10)).toBe(0);
		backup.clock.now = days(start, 71);
		expect(await storage.backUp(days(start, 71), 10)).toBe(2);
	});

	it('copies a document whose size differs from its copy', async () => {
		const documents = fakeBucket(['a/1']);
		const backup = fakeBucket([]);
		backup.stored.set('a/1', new Uint8Array(1));
		backup.uploaded.set('a/1', documents.clock.now);
		bindings.env = { DOCUMENTS: documents, DOCUMENT_BACKUP: backup };
		expect(await openR2().backUp(documents.clock.now, 10)).toBe(1);
		expect(backup.stored.get('a/1')!.length).toBe(3);
	});

	it('backs up nothing without a backup bucket', async () => {
		bindings.env = { DOCUMENTS: fakeBucket(['a/1']) };
		expect(await openR2().backUp(new Date(), 10)).toBe(0);
	});
});

describe('rate limit binding', () => {
	it('passes the key to the binding and its answer back', async () => {
		const limit = vi.fn(async ({ key }: { key: string }) => ({ success: key !== 'auth:blocked' }));
		bindings.env = { AUTH_LIMITER: { limit } };
		const limiter = openCloudflareLimiter();
		expect(await limiter.limit('auth:10.0.0.1')).toBe(true);
		expect(await limiter.limit('auth:blocked')).toBe(false);
		expect(limit).toHaveBeenCalledWith({ key: 'auth:10.0.0.1' });
	});

	it('opens the binding it is asked for', async () => {
		const limit = vi.fn(async () => ({ success: false }));
		bindings.env = { AUTH_LIMITER: { limit: vi.fn() }, API_LIMITER: { limit } };
		expect(await openCloudflareLimiter('API_LIMITER').limit('key:1')).toBe(false);
		expect(limit).toHaveBeenCalledWith({ key: 'key:1' });
	});

	it('names the missing binding', () => {
		expect(() => openCloudflareLimiter()).toThrow('"AUTH_LIMITER"');
		expect(() => openCloudflareLimiter('API_LIMITER')).toThrow('"API_LIMITER"');
	});
});

describe('D1', () => {
	it('names the missing binding', () => {
		expect(() => openD1()).toThrow('"DB"');
	});
});

describe('wrangler.jsonc', () => {
	it('binds what the adapters read', () => {
		const config = wranglerConfig();
		expect(config.d1_databases.map((db: { binding: string }) => db.binding)).toContain('DB');
		expect(config.r2_buckets.map((bucket: { binding: string }) => bucket.binding)).toEqual([
			'DOCUMENTS',
			'MAP',
			'DOCUMENT_BACKUP'
		]);
		expect(config.ratelimits.map((limit: { name: string }) => limit.name)).toEqual([
			'AUTH_LIMITER',
			'API_LIMITER'
		]);
	});

	it('limits sign-in attempts as the node target does', () => {
		const limiter = wranglerConfig().ratelimits.find(
			(limit: { name: string }) => limit.name === 'AUTH_LIMITER'
		);
		expect(limiter.simple).toEqual({ limit: AUTH_LIMIT, period: AUTH_PERIOD_SECONDS });
	});

	it('limits API calls as the node target does', () => {
		const limiter = wranglerConfig().ratelimits.find(
			(limit: { name: string }) => limit.name === 'API_LIMITER'
		);
		expect(limiter.simple).toEqual({ limit: API_LIMIT, period: API_PERIOD_SECONDS });
	});

	it('runs the scheduled jobs every hour, but not in the demo', () => {
		const config = wranglerConfig();
		expect(config.triggers).toEqual({ crons: ['0 * * * *'] });
		expect(config.env.demo.triggers).toEqual({ crons: [] });
	});

	it('migrates D1 from the same folder as the SQLite database', () => {
		const [db] = wranglerConfig().d1_databases;
		expect(db.migrations_dir).toBe('drizzle');
	});

	it('gives the demo the same bindings and turns it on only there', () => {
		const config = wranglerConfig();
		const demo = config.env.demo;
		expect(config.vars.DEMO).toBeUndefined();
		expect(demo.vars.DEMO).toBe('true');
		expect(demo.vars.MAIL_TRANSPORT).toBe('outbox');
		expect(demo.d1_databases[0]).toMatchObject({ binding: 'DB', migrations_dir: 'drizzle' });
		expect(demo.d1_databases[0].database_id).not.toBe(config.d1_databases[0].database_id);
		expect(demo.r2_buckets[0].binding).toBe('DOCUMENTS');
		expect(demo.r2_buckets[0].bucket_name).not.toBe(config.r2_buckets[0].bucket_name);
		// The street map is the same for both; only the app backs its documents up.
		expect(demo.r2_buckets[1]).toEqual(config.r2_buckets[1]);
		expect(demo.r2_buckets).toHaveLength(2);
		// The API answers on the demo too, so a missing API_LIMITER would fail every call.
		expect(demo.ratelimits).toEqual([
			expect.objectContaining({
				name: 'AUTH_LIMITER',
				simple: { limit: AUTH_LIMIT, period: AUTH_PERIOD_SECONDS }
			}),
			expect.objectContaining({
				name: 'API_LIMITER',
				simple: { limit: API_LIMIT, period: API_PERIOD_SECONDS }
			})
		]);
	});

	it('gives every rate limit binding of app and demo a namespace of its own', () => {
		// Bindings with the same namespace_id share their counters across the Workers of the
		// Cloudflare account, whatever limit each of them sets.
		const config = wranglerConfig();
		const ids = [...config.ratelimits, ...config.env.demo.ratelimits].map(
			(limit: { namespace_id: string }) => limit.namespace_id
		);
		expect(new Set(ids).size).toBe(ids.length);
	});
});

describe('wrangler.jsonc of a self-hosted copy', () => {
	const hosted = wranglerConfig();
	const selfHosted = wranglerConfig('../wrangler.jsonc');

	it('deploys the same build to workers.dev, without a domain', () => {
		// adapter-cloudflare sets the Worker and the assets directory of both.
		expect(selfHosted.main).toBeUndefined();
		expect(hosted.main).toBeUndefined();
		expect(selfHosted.assets).toEqual(hosted.assets);
		expect(selfHosted.compatibility_date).toBe(hosted.compatibility_date);
		expect(selfHosted.compatibility_flags).toEqual(hosted.compatibility_flags);
		expect(selfHosted.triggers).toEqual(hosted.triggers);
		expect(selfHosted.workers_dev).toBe(true);
		expect(selfHosted.routes).toBeUndefined();
	});

	it('binds what the adapters read, with the same limits', () => {
		expect(selfHosted.d1_databases).toEqual([
			{ binding: 'DB', database_name: 'mietkartei', migrations_dir: 'app/drizzle' }
		]);
		expect(selfHosted.r2_buckets.map((bucket: { binding: string }) => bucket.binding)).toEqual([
			'DOCUMENTS'
		]);
		expect(selfHosted.ratelimits).toEqual(hosted.ratelimits);
	});

	it('is not the hosted variant and keeps mails in the outbox', () => {
		expect(hosted.vars.HOSTED).toBe('true');
		expect(hosted.env.demo.vars.HOSTED).toBe('true');
		expect(selfHosted.vars).toEqual({ MAIL_TRANSPORT: 'outbox' });
	});
});
