import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import {
	activeWorker,
	apiPages,
	candidateRun,
	checkDatabase,
	draftFeed,
	filterFeed,
	homepageFeed,
	production,
	releaseNotes,
	resolveRelease,
	stageDraft,
	validateCandidate,
	validateDraft,
	validateRelease,
	validateReleaseMetadata,
	verifyAssets,
	version
} from './checks.mjs';

const sha = 'a'.repeat(40);
const tag = 'v0.26.0';
const previous = { tag_name: 'v0.9.0' };
const draft = { draft: true, name: tag, tag_name: tag, body: 'Änderungen', target_commitish: sha };

test('the release PR includes reviewed notes for the package version', () => {
	const read = (file) => readFileSync(new URL(file, import.meta.url), 'utf8');
	const current = JSON.parse(read('../../app/package.json')).version;
	releaseNotes(read('./notes.md'), `v${current}`);
	assert.equal(releaseNotes(`# ${tag}\r\n\r\nÄnderungen\r\n`, tag), draft.body);
	const reviewed = '## Update\n\n<!-- Internal note -->\n\n- Ohne Migration';
	assert.equal(releaseNotes(`# ${tag}\n\n${reviewed}`, tag), reviewed);
	assert.throws(() => releaseNotes('# v0.25.0\n\nOld notes', tag));
	assert.throws(() => releaseNotes(`# ${tag}\n\n<!-- TODO -->`, tag));
	assert.throws(() => releaseNotes(`# ${tag}\n\n## Update\n\n<!--\nTODO\n-->`, tag));
	assert.throws(() => releaseNotes(read('../RELEASE_TEMPLATE.md').replace('vX.Y.Z', tag), tag));
});

test('package lockfile and changelog stay aligned with the package version', () => {
	const read = (file) => readFileSync(new URL(file, import.meta.url), 'utf8');
	const current = JSON.parse(read('../../app/package.json')).version;
	const lock = JSON.parse(read('../../app/package-lock.json'));
	const changelog = read('../../CHANGELOG.md');
	validateReleaseMetadata(current, lock, changelog);

	const sampleLock = { version: '0.26.3', packages: { '': { version: '0.26.3' } } };
	const sampleChangelog = [
		'## [Unveröffentlicht]',
		'',
		'## [0.26.3] - 2027-01-02',
		'',
		'[Unveröffentlicht]: https://github.com/OliverHennhoefer/mietkartei.de/compare/v0.26.3...HEAD',
		'[0.26.3]: https://github.com/OliverHennhoefer/mietkartei.de/compare/v0.26.2...v0.26.3'
	].join('\n');
	validateReleaseMetadata('0.26.3', sampleLock, sampleChangelog);
	validateReleaseMetadata(
		'0.1.0',
		{ version: '0.1.0', packages: { '': { version: '0.1.0' } } },
		[
			'## [Unveröffentlicht]',
			'',
			'## [0.1.0] - 2026-11-01',
			'',
			'[Unveröffentlicht]: https://github.com/OliverHennhoefer/mietkartei.de/compare/v0.1.0...HEAD',
			'[0.1.0]: https://github.com/OliverHennhoefer/mietkartei.de/releases/tag/v0.1.0'
		].join('\r\n')
	);

	assert.throws(() => validateReleaseMetadata('v0.26.3', sampleLock, sampleChangelog), /stable tag/);
	assert.throws(
		() => validateReleaseMetadata('0.26.3', { ...sampleLock, version: '0.26.2' }, sampleChangelog),
		/package-lock\.json version/
	);
	assert.throws(
		() =>
			validateReleaseMetadata(
				'0.26.3',
				{ version: '0.26.3', packages: { '': { version: '0.26.2' } } },
				sampleChangelog
			),
		/root package version/
	);
	assert.throws(
		() => validateReleaseMetadata('0.26.3', sampleLock, sampleChangelog.replace('## [Unveröffentlicht]\n', '')),
		/Unveröffentlicht heading/
	);
	assert.throws(
		() => validateReleaseMetadata('0.26.3', sampleLock, sampleChangelog.replace('## [0.26.3] - 2027-01-02', '## [0.26.3]')),
		/dated CHANGELOG\.md heading/
	);
	assert.throws(
		() =>
			validateReleaseMetadata(
				'0.26.3',
				sampleLock,
				[
					'## [0.26.3] - 2027-01-02',
					'',
					'## [Unveröffentlicht]',
					'',
					'[Unveröffentlicht]: https://github.com/OliverHennhoefer/mietkartei.de/compare/v0.26.3...HEAD',
					'[0.26.3]: https://github.com/OliverHennhoefer/mietkartei.de/compare/v0.26.2...v0.26.3'
				].join('\n')
			),
		/above/
	);
	assert.throws(
		() => validateReleaseMetadata('0.26.3', sampleLock, sampleChangelog.replace('v0.26.3...HEAD', 'v0.26.2...HEAD')),
		/Unveröffentlicht comparison link/
	);
	assert.throws(
		() => validateReleaseMetadata('0.26.3', sampleLock, sampleChangelog.replace('[0.26.3]:', '[0.26.2]:')),
		/comparison link for 0\.26\.3/
	);
	assert.throws(
		() => validateReleaseMetadata('0.26.3', sampleLock, sampleChangelog.replace('v0.26.2...v0.26.3', 'v0.26.3...v0.26.3')),
		/newer/
	);
});

test('a publication retry checks the public release against the reviewed commit and text', () => {
	const published = { ...draft, draft: false, body: 'Erste Zeile\r\nZweite Zeile' };
	const notes = 'Erste Zeile\nZweite Zeile';
	validateRelease(published, tag, sha, notes);
	for (const change of [{ body: 'Edited' }, { name: 'Other' }, { target_commitish: 'main' }]) {
		assert.throws(() => validateRelease({ ...published, ...change }, tag, sha, notes));
	}
});

test('create a pinned draft exactly once and only reuse that reviewed draft', () => {
	const created = [];
	const stage = (matches, latest = previous) =>
		stageDraft(matches, latest, tag, sha, draft.body, (data) => {
			created.push(data);
			return { ...data, id: 123 };
		});
	const result = stage([]);
	assert.deepEqual(created, [draft]);
	assert.equal(stage([result]).id, 123);
	assert.throws(() => stage([result, result]));
	assert.throws(() => stage([{ ...result, draft: false }]));
	assert.throws(() => stage([{ ...result, body: 'Edited in the UI' }]));
	assert.throws(() => stage([{ ...result, target_commitish: 'main' }]));
	assert.throws(() => stage([], { tag_name: tag }));
	assert.equal(created.length, 1);
});

test('only a reviewed draft for a newer stable version on the selected commit is eligible', () => {
	validateDraft(draft, previous, tag, sha, draft.body);
	for (const change of [
		{ draft: false },
		{ target_commitish: 'main' },
		{ prerelease: true },
		{ body: ' ' },
		{ tag_name: 'v0.27.0' }
	])
		assert.throws(() => validateDraft({ ...draft, ...change }, previous, tag, sha, draft.body));
	for (const newer of [tag, 'v1.0.0', 'v0.26.1']) {
		assert.throws(() => validateDraft(draft, { tag_name: newer }, tag, sha, draft.body));
	}
	for (const invalid of ['0.26.0', 'v0.26.0-rc', 'v0.26.00', 'v0.26.0\nTAG=main']) {
		assert.throws(() => version(invalid));
	}
});

test('accept only the successful trusted main build for the exact commit', () => {
	const run = {
		id: 123,
		event: 'push',
		head_sha: sha,
		conclusion: 'success',
		head_branch: 'main',
		path: '.github/workflows/app.yml',
		head_repository: { full_name: 'OliverHennhoefer/mietkartei.de' }
	};
	assert.equal(candidateRun([run], sha), 123);
	assert.equal(candidateRun([{ ...run, event: 'workflow_dispatch' }], sha), 123);
	for (const change of [
		{ event: 'pull_request' },
		{ head_repository: { full_name: 'fork/repo' } },
		{ head_branch: 'other' },
		{ head_sha: 'b'.repeat(40) },
		{ path: 'other.yml' },
		{ conclusion: 'failure' },
		{ conclusion: 'cancelled' },
		{ conclusion: null }
	])
		assert.throws(() => candidateRun([{ ...run, ...change }], sha));
});

test('a mutable tag, incomplete checksum or different commit cannot identify a candidate', () => {
	const candidate = { sha, digest: 'sha256:' + 'b'.repeat(64), worker: 'c'.repeat(64) };
	validateCandidate(candidate, sha);
	for (const change of [{ digest: 'latest' }, { worker: '' }, { sha: 'another' }]) {
		assert.throws(() => validateCandidate({ ...candidate, ...change }, sha));
	}
});

test('an absent, incomplete or changed release asset blocks publication', () => {
	const sums = { 'archive.tar.gz': 'sha256:abc' };
	const asset = { name: 'archive.tar.gz', state: 'uploaded', digest: 'sha256:abc' };
	verifyAssets({ assets: [asset] }, sums);
	assert.throws(() => verifyAssets({ assets: [asset, { ...asset, name: 'other' }] }, sums));
	for (const assets of [[], [{ ...asset, state: 'new' }], [{ ...asset, digest: 'sha256:other' }]]) {
		assert.throws(() => verifyAssets({ assets }, sums));
	}
});

test('the update feed drops unreleased entries and historical releases without images', () => {
	const data = {
		releases: ['0.29.0', '0.28.0', '0.27.0', '0.26.0', '0.25.0', '0.24.0', '0.23.0'].map((version) => ({
			version
		}))
	};
	const releases = [
		{ tag_name: 'v0.28.0', prerelease: true },
		{ tag_name: 'v0.27.0', draft: true },
		...[tag, 'v0.25.0', 'v0.24.0', 'v0.23.0'].map((tag_name) => ({ tag_name }))
	];
	const tags = new Set(['0.29.0', '0.28.0', '0.27.0', '0.26.0', '0.23.0']);
	assert.deepEqual(
		filterFeed(data, releases, tags, tag).releases.map((r) => r.version),
		['0.26.0', '0.23.0']
	);
	tags.delete('0.26.0');
	assert.throws(() => filterFeed(data, releases, tags, tag));
});

test('the private feed stages only the selected version above available published releases', () => {
	const data = { releases: ['0.26.0', '0.25.0', '0.23.0'].map((version) => ({ version })) };
	const releases = [draft, { tag_name: 'v0.25.0' }, { tag_name: 'v0.23.0' }];
	const tags = new Set(['0.23.0']);
	const feed = draftFeed(data, releases, tags, 'v0.23.0', tag);
	assert.deepEqual(feed.releases, [data.releases[0], data.releases[2]]);
	assert.throws(() => draftFeed(data, releases, tags, 'v0.23.0', 'v0.27.0'));
	assert.throws(() => draftFeed(data, releases, tags, 'v0.25.0', tag));
});

test('preflight accepts the previous build, deployment requires the new commit and working sign-in', async () => {
	const health = { status: 'ok' };
	let page = '<h1>Anmelden</h1><input name="password">';
	const service = {
		async fetch(url, options) {
			assert.equal(options.redirect, 'manual');
			if (url === 'https://app.mietkartei.de/health') return Response.json(health);
			assert.equal(url, 'https://app.mietkartei.de/anmelden');
			return new Response(page);
		}
	};
	await checkDatabase(service);
	await assert.rejects(production(service, { tag, sha }), /production version/);
	Object.assign(health, { version: '0.26.0', revision: sha });
	await production(service, { tag, sha });
	await assert.rejects(production(service, { tag, sha: 'b'.repeat(40) }), /production commit/);
	await assert.rejects(production(service, { tag: 'v0.27.0', sha }), /production version/);
	page = '<h1>Anmelden</h1>';
	await checkDatabase(service);
	await assert.rejects(production(service, { tag, sha }), /Sign-in/);
	health.status = 'unhealthy';
	await assert.rejects(checkDatabase(service), /unhealthy/);
	await assert.rejects(production(service, { tag, sha }), /unhealthy/);
});

test('a broken binding or outdated compatibility feed cannot pass the release checks', async () => {
	for (const status of [302, 403, 500]) {
		const blocked = { fetch: async () => new Response(null, { status }) };
		await assert.rejects(checkDatabase(blocked), /Worker returned HTTP/);
		await assert.rejects(homepageFeed(blocked, tag), /Worker returned HTTP/);
	}
	const service = { fetch: async () => Response.json({ releases: [{ version: '0.26.0' }] }) };
	await homepageFeed(service, tag);
	await assert.rejects(homepageFeed(service, 'v0.27.0'), /Unexpected homepage/);
});

test('promotion requires the verified deployment serving the production domain at 100%', async (t) => {
	const env = { ...process.env, CLOUDFLARE_ACCOUNT_ID: 'test', CLOUDFLARE_API_TOKEN: 'test-token' };
	t.mock.property(process, 'env', env);
	const live = { version_id: 'current', percentage: 100 };
	const versions = [live];
	const domain = { hostname: 'app.mietkartei.de', enabled: true };
	t.mock.method(globalThis, 'fetch', async (url, options) => {
		const base = 'https://api.cloudflare.com/client/v4/accounts/test/workers';
		assert.equal(options.headers.authorization, 'Bearer test-token');
		assert.equal(options.redirect, 'error');
		if (url === base + '/scripts/mietkartei-app/deployments') {
			return Response.json({
				success: true,
				result: { deployments: [{ versions }, { versions: [{ version_id: 'old', percentage: 100 }] }] }
			});
		}
		assert.equal(url, base + '/domains/records?service=mietkartei-app&environment=production');
		return Response.json({ success: true, result: [domain] });
	});
	await activeWorker();
	await activeWorker('current');
	await assert.rejects(activeWorker('old'), /has changed/);
	live.percentage = 90;
	await assert.rejects(activeWorker('current'), /100%/);
	versions.push({ version_id: 'old', percentage: 10 });
	await assert.rejects(activeWorker('current'), /100%/);
	versions.pop();
	live.percentage = 100;
	domain.enabled = false;
	await assert.rejects(activeWorker('current'), /domain missing/);
	domain.enabled = true;
	domain.hostname = 'demo.mietkartei.de';
	await assert.rejects(activeWorker('current'), /domain missing/);
	delete env.CLOUDFLARE_API_TOKEN;
	await assert.rejects(activeWorker('current'), /credentials/);
});

test('paginated GitHub API lists flatten every page and reject malformed payloads', () => {
	const calls = [];
	const items = apiPages('releases?per_page=100', (...args) => {
		calls.push(args);
		return JSON.stringify([[{ tag_name: 'v0.26.1' }], [{ tag_name: 'v0.26.0' }]]);
	});
	assert.deepEqual(calls, [
		['api', '--paginate', '--slurp', 'repos/OliverHennhoefer/mietkartei.de/releases?per_page=100']
	]);
	assert.deepEqual(items, [{ tag_name: 'v0.26.1' }, { tag_name: 'v0.26.0' }]);
	assert.deepEqual(
		apiPages('releases?per_page=100', () => '[[]]'),
		[]
	);
	for (const bad of ['{}', '[{"tag_name":"v0.26.1"}]', '[null]']) {
		assert.throws(() => apiPages('releases?per_page=100', () => bad), /paginated JSON arrays/);
	}
});

test('automatic releases run only when a main commit bumps the version above latest', () => {
	const base = {
		eventName: 'workflow_run',
		inputTag: '',
		currentVersion: '0.26.3',
		parentVersion: '0.26.2',
		latestTag: 'v0.26.2',
		sha,
		runSha: sha
	};
	assert.deepEqual(resolveRelease(base), { release: true, tag: 'v0.26.3' });
	assert.equal(resolveRelease({ ...base, currentVersion: '0.26.2' }).release, false);
	assert.equal(resolveRelease({ ...base, parentVersion: '0.26.3' }).release, false);
	assert.equal(resolveRelease({ ...base, parentVersion: null }).release, false);
	assert.equal(resolveRelease({ ...base, runSha: 'b'.repeat(40) }).release, false);
	assert.equal(resolveRelease({ ...base, mainSha: 'b'.repeat(40) }).release, false);
	assert.equal(resolveRelease({ ...base, currentVersion: '0.26.2', parentVersion: '0.26.3' }).release, false);
	assert.deepEqual(resolveRelease({ ...base, currentVersion: '0.26.4', parentVersion: '0.26.3' }), {
		release: true,
		tag: 'v0.26.4'
	});
});

test('manual dispatch releases the explicit or package version even after a follow-up fix commit', () => {
	const base = {
		eventName: 'workflow_dispatch',
		inputTag: '',
		currentVersion: '0.26.3',
		parentVersion: '0.26.3',
		latestTag: 'v0.26.2',
		sha,
		runSha: ''
	};
	assert.deepEqual(resolveRelease(base), { release: true, tag: 'v0.26.3' });
	assert.deepEqual(resolveRelease({ ...base, inputTag: ' v0.26.3 ' }), { release: true, tag: 'v0.26.3' });
	assert.throws(() => resolveRelease({ ...base, inputTag: 'v0.26.4' }), /does not match/);
	assert.throws(() => resolveRelease({ ...base, inputTag: 'v0.26.2' }), /does not match/);
	assert.throws(() => resolveRelease({ ...base, currentVersion: '0.26.2' }), /newer/);
	assert.throws(() => resolveRelease({ ...base, inputTag: 'latest' }), /stable tag/);
	assert.throws(() => resolveRelease({ ...base, eventName: 'push' }), /Unexpected release event/);
});
