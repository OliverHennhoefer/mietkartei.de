import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
	latestRelease,
	mergeWranglerConfig,
	migrationsAhead,
	releaseFromLocation,
	parseJsonc
} from '../../../../scripts/selfhost-update.mjs';

// The update of a self-hosted copy on Cloudflare keeps what Cloudflare gave the copy.

describe('wrangler.jsonc of a self-hosted copy after an update', () => {
	const upstream = parseJsonc(readFileSync('../wrangler.jsonc', 'utf8'));
	const [database] = upstream.d1_databases ?? [];
	const buckets = upstream.r2_buckets ?? [];

	it('reads the comments and trailing commas of wrangler.jsonc', () => {
		expect(parseJsonc('{\n// a\n"a": "x//y, } \\" ,]", /* b */ "b": [1, 2 /* c */ ,],\n}')).toEqual(
			{
				a: 'x//y, } " ,]',
				b: [1, 2]
			}
		);
		expect(() => parseJsonc('{"a": "unterminated')).toThrow('Unterminated string');
		expect(() => parseJsonc('{/* unterminated')).toThrow('Unterminated comment');
		expect(database.binding).toBe('DB');
	});

	it('keeps the name and the ids of the copy and takes the rest from upstream', () => {
		const own = {
			...upstream,
			name: 'meine-mietkartei',
			vars: { MAIL_TRANSPORT: 'alt' },
			d1_databases: [{ ...database, database_id: 'd1-id', database_name: 'mk' }],
			r2_buckets: [{ binding: 'DOCUMENTS', bucket_name: 'meine-dokumente' }],
			ratelimits: []
		};
		const merged = mergeWranglerConfig(own, upstream);
		expect(merged.name).toBe('meine-mietkartei');
		expect(merged.vars).toEqual(upstream.vars);
		expect(merged.ratelimits).toEqual(upstream.ratelimits);
		expect(merged.d1_databases).toEqual([
			{ ...database, database_id: 'd1-id', database_name: 'mk' }
		]);
		expect(merged.r2_buckets).toEqual([{ binding: 'DOCUMENTS', bucket_name: 'meine-dokumente' }]);
		expect(upstream.name).toBe('mietkartei');
	});

	it('adds a binding new upstream as it is there', () => {
		const withMap = {
			...upstream,
			r2_buckets: [...buckets, { binding: 'MAP', bucket_name: 'mietkartei-map' }]
		};
		expect(mergeWranglerConfig(upstream, withMap).r2_buckets).toEqual(withMap.r2_buckets);
	});
});

describe('release a self-hosted copy updates to', () => {
	it('requires the versioned feed before taking over a published tag', async () => {
		const releases = 'https://github.com/OliverHennhoefer/mietkartei.de/releases';
		const check = (feed: Response) =>
			latestRelease(async (url, options) => {
				if (url === `${releases}/latest`) {
					expect(options?.redirect).toBe('manual');
					return Response.redirect(`${releases}/tag/v0.26.1`);
				}
				expect(url).toBe(`${releases}/download/v0.26.1/releases.json`);
				return feed;
			});
		await expect(check(new Response(null, { status: 404 }))).rejects.toThrow('unchanged');
		await expect(check(Response.json({ releases: [{ version: '0.26.0' }] }))).rejects.toThrow(
			'unchanged'
		);
		await expect(check(Response.json({ releases: [{ version: '0.26.1' }] }))).resolves.toBe(
			'v0.26.1'
		);
	});

	it('is the published release GitHub names as the latest', () => {
		const releases = 'https://github.com/OliverHennhoefer/mietkartei.de/releases';
		expect(releaseFromLocation(`${releases}/tag/v0.10.0`)).toBe('v0.10.0');
		// Without a release GitHub sends the list; a pre-release is never latest, nor a bare tag.
		expect(releaseFromLocation(releases)).toBeUndefined();
		expect(releaseFromLocation(`${releases}/tag/v0.10.1-rc1`)).toBeUndefined();
		expect(releaseFromLocation(null)).toBeUndefined();
	});

	it('is skipped while the copy has a migration the release lacks', () => {
		const release = ['0074_document_expense.sql', 'meta'];
		expect(migrationsAhead(['0074_document_expense.sql', 'meta'], release)).toEqual([]);
		expect(
			migrationsAhead(['0074_document_expense.sql', '0075_nav_sections.sql'], release)
		).toEqual(['0075_nav_sections.sql']);
		expect(migrationsAhead(['0073_x.sql'], [...release, '0073_x.sql', '0075_y.sql'])).toEqual([]);
	});
});
