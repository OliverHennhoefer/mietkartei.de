import { beforeEach, describe, expect, it, vi } from 'vitest';
import { RELEASE_FEED_URL } from '../release-feed';
import type { Database } from './db';
import { updateChecks } from './db/schema';
import { testDatabase } from './testing';
import {
	checkForUpdates,
	fetchReleases,
	lastUpdateCheck,
	localReleases,
	pendingUpdateCount,
	REFRESH_AFTER_MS,
	RETRY_AFTER_MS,
	updateCheckEnabled,
	updateOverview
} from './updates';

const env = vi.hoisted(() => ({
	DEMO: false,
	HOSTED: false,
	UPDATE_CHECK_URL: 'https://releases.example/releases.json'
}));
vi.mock('$app/env/private', () => env);

let db: Database;

const sampleFeed = {
	releases: [
		{
			version: '0.15.0',
			date: '2026-12-28',
			url: 'https://github.com/OliverHennhoefer/mietkartei.de/releases/tag/v0.15.0',
			sections: [{ title: 'Neu', items: ['Zweites Update.'] }]
		},
		{
			version: '0.14.0',
			date: '2026-12-23',
			url: 'https://github.com/OliverHennhoefer/mietkartei.de/releases/tag/v0.14.0',
			sections: [{ title: 'Behoben', items: ['Erstes Update.'] }]
		},
		{
			version: '0.13.1',
			date: '2026-12-21',
			url: 'https://github.com/OliverHennhoefer/mietkartei.de/releases/tag/v0.13.1',
			sections: [{ title: 'Behoben', items: ['Aktuelle Version.'] }]
		}
	]
};

function jsonResponse(body: unknown, status = 200): Response {
	return new Response(JSON.stringify(body), {
		status,
		headers: { 'content-type': 'application/json' }
	});
}

beforeEach(async () => {
	Object.assign(env, {
		DEMO: false,
		HOSTED: false,
		UPDATE_CHECK_URL: 'https://releases.example/releases.json'
	});
	db = await testDatabase();
});

describe('updateCheckEnabled', () => {
	it('is enabled only on self-hosted instances when UPDATE_CHECK_URL is not off', () => {
		expect(updateCheckEnabled()).toBe(true);
		env.HOSTED = true;
		expect(updateCheckEnabled()).toBe(false);
		env.HOSTED = false;
		env.DEMO = true;
		expect(updateCheckEnabled()).toBe(false);
		env.DEMO = false;
		env.UPDATE_CHECK_URL = 'off';
		expect(updateCheckEnabled()).toBe(false);
		env.UPDATE_CHECK_URL = ' OFF ';
		expect(updateCheckEnabled()).toBe(false);
	});
});

describe('fetchReleases', () => {
	it('fetches the latest public GitHub asset without sending account data', async () => {
		const versioned =
			'https://github.com/OliverHennhoefer/mietkartei.de/releases/download/v0.15.0/releases.json';
		const asset = 'https://release-assets.githubusercontent.com/file?signature=test';
		const fetcher = vi
			.fn<typeof fetch>()
			.mockResolvedValueOnce(Response.redirect(versioned))
			.mockResolvedValueOnce(Response.redirect(asset))
			.mockResolvedValueOnce(jsonResponse(sampleFeed));
		const releases = await fetchReleases(RELEASE_FEED_URL, fetcher);
		expect(releases[0].version).toBe('0.15.0');
		expect(fetcher.mock.calls.map(([url]) => url)).toEqual([RELEASE_FEED_URL, versioned, asset]);
		expect(fetcher.mock.calls.map(([, options]) => options?.redirect)).toEqual([
			'manual',
			'manual',
			'manual'
		]);
		expect(fetcher.mock.calls[2][1]?.headers).toEqual({ accept: 'application/json' });
	});

	it('rejects redirects outside the official release and asset hosts', async () => {
		for (const url of [
			'https://github.com/another/project/releases/download/v1.0.0/releases.json',
			'https://release-assets.githubusercontent.com.example.org/file',
			'http://release-assets.githubusercontent.com/file',
			'https://user@release-assets.githubusercontent.com/file',
			'http://localhost/'
		]) {
			const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.redirect(url));
			await expect(fetchReleases(RELEASE_FEED_URL, fetcher)).rejects.toThrow('nicht geladen');
			expect(fetcher).toHaveBeenCalledTimes(1);
		}
	});

	it('never follows a redirect from a custom feed or a signed download', async () => {
		const asset = 'https://release-assets.githubusercontent.com/file?signature=test';
		for (const url of ['https://custom.example/releases.json', RELEASE_FEED_URL]) {
			const fetcher = vi.fn<typeof fetch>();
			if (url === RELEASE_FEED_URL) fetcher.mockResolvedValueOnce(Response.redirect(asset));
			fetcher.mockResolvedValueOnce(Response.redirect('https://unexpected.example'));
			await expect(fetchReleases(url, fetcher)).rejects.toThrow('Status 302');
			expect(fetcher).toHaveBeenCalledTimes(url === RELEASE_FEED_URL ? 2 : 1);
			expect(fetcher.mock.calls.every(([, options]) => options?.redirect === 'manual')).toBe(true);
		}
	});

	it('parses valid feeds and sanitizes network, stream, HTTP, JSON and size errors', async () => {
		const fetcher = vi.fn<typeof fetch>().mockResolvedValue(jsonResponse(sampleFeed));
		const releases = await fetchReleases('https://releases.example/releases.json', fetcher);
		expect(releases.map((r) => r.version)).toEqual(['0.15.0', '0.14.0', '0.13.1']);
		expect(fetcher).toHaveBeenCalledWith(
			'https://releases.example/releases.json',
			expect.objectContaining({ redirect: 'manual' })
		);

		await expect(fetchReleases('not a url', fetcher)).rejects.toThrow('ungültig');
		await expect(fetchReleases('ftp://releases.example/releases.json', fetcher)).rejects.toThrow(
			'http://'
		);

		const failing = vi.fn<typeof fetch>().mockRejectedValue(new Error('network down'));
		await expect(fetchReleases('https://releases.example/releases.json', failing)).rejects.toThrow(
			'nicht geladen'
		);

		const status503 = vi
			.fn<typeof fetch>()
			.mockResolvedValue(new Response('oops', { status: 503 }));
		await expect(
			fetchReleases('https://releases.example/releases.json', status503)
		).rejects.toThrow('503');

		const brokenStream = new ReadableStream({
			start(controller) {
				controller.error(new Error('ECONNRESET 10.0.0.1'));
			}
		});
		const midStreamFail = vi.fn<typeof fetch>().mockResolvedValue(new Response(brokenStream));
		await expect(
			fetchReleases('https://releases.example/releases.json', midStreamFail)
		).rejects.toThrow('nicht vollständig geladen');

		const badJson = vi.fn<typeof fetch>().mockResolvedValue(new Response('not json'));
		await expect(fetchReleases('https://releases.example/releases.json', badJson)).rejects.toThrow(
			'kein gültiges JSON'
		);

		const empty = vi.fn<typeof fetch>().mockResolvedValue(jsonResponse({ releases: [] }));
		await expect(fetchReleases('https://releases.example/releases.json', empty)).rejects.toThrow(
			'keine veröffentlichten Versionen'
		);

		const tooBigHeader = vi
			.fn<typeof fetch>()
			.mockResolvedValue(new Response('x', { headers: { 'content-length': '9999999' } }));
		await expect(
			fetchReleases('https://releases.example/releases.json', tooBigHeader)
		).rejects.toThrow('unerwartet groß');

		const tooBigStream = vi
			.fn<typeof fetch>()
			.mockResolvedValue(new Response('x'.repeat(600 * 1024)));
		await expect(
			fetchReleases('https://releases.example/releases.json', tooBigStream)
		).rejects.toThrow('unerwartet groß');
	});
});

describe('checkForUpdates, pendingUpdateCount and updateOverview', () => {
	it('caches releases, counts every missed release and respects the refresh interval', async () => {
		const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => jsonResponse(sampleFeed));
		const t0 = new Date('2026-12-29T08:00:00Z');

		expect(await checkForUpdates(db, { now: t0, fetcher })).toBe(1);
		expect(fetcher).toHaveBeenCalledTimes(1);
		expect(await pendingUpdateCount(db, '0.13.1')).toBe(2);
		// Second call hits the in-memory memoized count with the same result.
		expect(await pendingUpdateCount(db, '0.13.1')).toBe(2);
		expect(await pendingUpdateCount(db, '0.14.0')).toBe(1);
		expect(await pendingUpdateCount(db, '0.15.0')).toBe(0);
		expect(await pendingUpdateCount(db, '0.15.0-rc1')).toBe(0);

		// Within 24 hours, automatic checks are skipped; force bypasses the cache.
		const t1 = new Date(t0.getTime() + REFRESH_AFTER_MS - 1000);
		expect(await checkForUpdates(db, { now: t1, fetcher })).toBe(0);
		expect(fetcher).toHaveBeenCalledTimes(1);

		expect(await checkForUpdates(db, { force: true, now: t1, fetcher })).toBe(1);
		expect(fetcher).toHaveBeenCalledTimes(2);

		// After 24 hours, automatic check runs again.
		const t2 = new Date(t1.getTime() + REFRESH_AFTER_MS);
		expect(await checkForUpdates(db, { now: t2, fetcher })).toBe(1);
		expect(fetcher).toHaveBeenCalledTimes(3);
	});

	it('keeps previously cached releases on network failure and retries after an hour', async () => {
		const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
		try {
			const t0 = new Date('2026-12-29T08:00:00Z');
			const okFetch = vi
				.fn<typeof fetch>()
				.mockImplementation(async () => jsonResponse(sampleFeed));
			await checkForUpdates(db, { now: t0, fetcher: okFetch });

			const t1 = new Date(t0.getTime() + REFRESH_AFTER_MS);
			const failFetch = vi.fn<typeof fetch>().mockRejectedValue(new Error('offline'));
			expect(await checkForUpdates(db, { now: t1, fetcher: failFetch })).toBe(1);

			const stored = await lastUpdateCheck(db);
			expect(stored?.error).toContain('nicht geladen');
			expect(stored?.succeededAt).toEqual(t0);
			expect(stored?.latestVersion).toBe('0.15.0');
			expect(await pendingUpdateCount(db, '0.13.1')).toBe(2);

			// Waits RETRY_AFTER_MS before trying again.
			const t2 = new Date(t1.getTime() + RETRY_AFTER_MS - 1000);
			expect(await checkForUpdates(db, { now: t2, fetcher: failFetch })).toBe(0);

			const t3 = new Date(t1.getTime() + RETRY_AFTER_MS);
			expect(await checkForUpdates(db, { now: t3, fetcher: okFetch })).toBe(1);
			expect((await lastUpdateCheck(db))?.error).toBeNull();
		} finally {
			consoleError.mockRestore();
		}
	});

	it('skips checks and returns 0 pending updates when hosted, demo or disabled', async () => {
		const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => jsonResponse(sampleFeed));
		await checkForUpdates(db, { fetcher });
		expect(await pendingUpdateCount(db, '0.13.1')).toBe(2);
		fetcher.mockClear();

		env.HOSTED = true;
		expect(await checkForUpdates(db, { force: true, fetcher })).toBe(0);
		expect(await pendingUpdateCount(db, '0.13.1')).toBe(0);
		expect(fetcher).not.toHaveBeenCalled();

		env.HOSTED = false;
		env.DEMO = true;
		expect(await checkForUpdates(db, { force: true, fetcher })).toBe(0);
		expect(await pendingUpdateCount(db, '0.13.1')).toBe(0);
		expect((await updateOverview(db, '0.13.1')).checkEnabled).toBe(false);
		expect(fetcher).not.toHaveBeenCalled();

		env.DEMO = false;
		env.UPDATE_CHECK_URL = 'off';
		expect(await checkForUpdates(db, { force: true, fetcher })).toBe(0);
		expect(await pendingUpdateCount(db, '0.13.1')).toBe(0);
		const overview = await updateOverview(db, '0.13.1');
		expect(overview.checkEnabled).toBe(false);
		expect(overview.pendingCount).toBe(0);
		expect(overview.installedReleases.length).toBeGreaterThan(0);
	});

	it('handles corrupt cached JSON and raw latestVersion safely and guards non-semver currentVersion', async () => {
		await db.insert(updateChecks).values({
			id: 'releases',
			attemptedAt: new Date('2026-12-29T08:00:00Z'),
			succeededAt: null,
			latestVersion: 'v126',
			releasesJson: 'v127',
			error: null
		});
		const stored = await lastUpdateCheck(db);
		expect(stored?.releases).toEqual([]);
		expect(stored?.latestVersion).toBeNull();
		expect(await pendingUpdateCount(db, '0.13.1')).toBe(0);
		expect((await updateOverview(db, '0.13.1')).latestVersion).toBeNull();
		expect(localReleases().length).toBeGreaterThan(10);

		const futureFeed = {
			releases: [
				{
					version: '99.0.0',
					date: '2026-12-30',
					url: 'https://github.com/OliverHennhoefer/mietkartei.de/releases/tag/v99.0.0',
					sections: [{ title: 'Neu', items: ['Fernes Update.'] }]
				},
				...sampleFeed.releases
			]
		};
		const fetcher = vi.fn<typeof fetch>().mockResolvedValue(jsonResponse(futureFeed));
		await checkForUpdates(db, { force: true, fetcher });
		const prerelease = await updateOverview(db, '0.14.0-rc1');
		expect(prerelease.pendingCount).toBe(0);
		expect(prerelease.pendingReleases).toEqual([]);
		expect(prerelease.installedReleases.map((r) => r.version)).not.toContain('99.0.0');
	});

	it('builds the overview with pending releases separated from installed releases', async () => {
		const fetcher = vi.fn<typeof fetch>().mockResolvedValue(jsonResponse(sampleFeed));
		await checkForUpdates(db, { fetcher });
		const overview = await updateOverview(db, '0.13.1');
		expect(overview.pendingCount).toBe(2);
		expect(overview.pendingReleases.map((r) => r.version)).toEqual(['0.15.0', '0.14.0']);
		expect(overview.installedReleases[0]?.version).toBe('0.13.1');
		expect(overview.installation).toBe('docker');
	});
});
