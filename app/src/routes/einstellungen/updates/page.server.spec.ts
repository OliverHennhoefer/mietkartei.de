import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Database } from '#lib/server/db/index.ts';
import { managerA, outcome, routeEvent, testDatabase } from '#lib/server/testing.ts';
import { actions, load } from './+page.server';

const viewerA = { ...managerA, id: 'viewer-a', role: 'viewer' as const };

const env = vi.hoisted(() => ({
	DEMO: false,
	HOSTED: false,
	UPDATE_CHECK_URL: 'https://releases.example/releases.json'
}));
vi.mock('$app/env/private', () => env);

let db: Database;

beforeEach(async () => {
	Object.assign(env, {
		DEMO: false,
		HOSTED: false,
		UPDATE_CHECK_URL: 'https://releases.example/releases.json'
	});
	db = await testDatabase();
});

function run(handler: (event: never) => unknown, options: Parameters<typeof routeEvent>[1] = {}) {
	return outcome(() => handler(routeEvent(db, options)));
}

describe('einstellungen/updates', () => {
	it('is hidden with 404 on hosted and demo instances', async () => {
		env.HOSTED = true;
		expect(await run(load)).toMatchObject({ error: 404 });
		expect(await run(actions.default)).toMatchObject({ error: 404 });

		env.HOSTED = false;
		env.DEMO = true;
		expect(await run(load)).toMatchObject({ error: 404 });
		expect(await run(actions.default)).toMatchObject({ error: 404 });
	});

	it('is restricted to owners on self-hosted instances', async () => {
		expect(await run(load, { user: managerA })).toMatchObject({ error: 403 });
		expect(await run(load, { user: viewerA })).toMatchObject({ error: 403 });
		expect(await run(actions.default, { user: managerA })).toMatchObject({ error: 403 });
	});

	it('loads the bundled changelog and runs a manual check when enabled', async () => {
		const initial = (await run(load)) as {
			data: {
				checkEnabled: boolean;
				pendingCount: number;
				installedReleases: { version: string }[];
			};
		};
		expect(initial.data.checkEnabled).toBe(true);
		expect(initial.data.pendingCount).toBe(0);
		expect(initial.data.installedReleases.length).toBeGreaterThan(0);

		const originalFetch = globalThis.fetch;
		globalThis.fetch = vi.fn<typeof fetch>().mockResolvedValue(
			new Response(
				JSON.stringify({
					releases: [
						{
							version: '99.0.0',
							date: '2027-01-01',
							url: 'https://github.com/OliverHennhoefer/mietkartei.de/releases/tag/v99.0.0',
							sections: [{ title: 'Neu', items: ['Großes Update.'] }]
						}
					]
				}),
				{ status: 200, headers: { 'content-type': 'application/json' } }
			)
		);
		try {
			expect(await run(actions.default)).toEqual({ data: { checked: true } });
			const updated = (await run(load)) as {
				data: {
					pendingCount: number;
					latestVersion: string | null;
					pendingReleases: { version: string }[];
				};
			};
			expect(updated.data.pendingCount).toBe(1);
			expect(updated.data.latestVersion).toBe('99.0.0');
			expect(updated.data.pendingReleases.map((r) => r.version)).toEqual(['99.0.0']);
		} finally {
			globalThis.fetch = originalFetch;
		}
	});

	it('refuses manual checks when UPDATE_CHECK_URL is off', async () => {
		env.UPDATE_CHECK_URL = 'off';
		expect(await run(actions.default)).toMatchObject({ fail: 400 });
	});
});
