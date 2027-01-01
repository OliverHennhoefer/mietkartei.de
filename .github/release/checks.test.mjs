import assert from 'node:assert/strict';
import test from 'node:test';
import {
	candidateRun,
	checkFeed,
	filterFeed,
	matchesPublication,
	oldestActive,
	production,
	runState,
	validateCandidate,
	validateDraft,
	verifyAssets,
	version
} from './checks.mjs';

const sha = 'a'.repeat(40);
const tag = 'v0.26.0';
const previous = { tag_name: 'v0.9.0' };
const draft = { draft: true, tag_name: tag, body: 'Änderungen', target_commitish: sha };

test('only a reviewed draft for a newer stable version on the selected commit is eligible', () => {
	validateDraft(draft, previous, tag, sha);
	for (const change of [
		{ draft: false },
		{ target_commitish: 'main' },
		{ prerelease: true },
		{ body: ' ' },
		{ tag_name: 'v0.27.0' }
	])
		assert.throws(() => validateDraft({ ...draft, ...change }, previous, tag, sha));
	for (const newer of [tag, 'v1.0.0', 'v0.26.1']) {
		assert.throws(() => validateDraft(draft, { tag_name: newer }, tag, sha));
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

test('an older live commit, broken login or stale update feed blocks success', async (t) => {
	const health = { status: 'ok', version: '0.26.0', revision: sha };
	let page = '<h1>Anmelden</h1><input name="password">';
	t.mock.method(globalThis, 'fetch', async (url) => {
		if (url.includes('/health')) return Response.json(health);
		if (url.includes('/anmelden')) return new Response(page);
		return Response.json({ releases: [{ version: '0.25.0' }] });
	});
	await production(tag, sha);
	await assert.rejects(production(tag, 'other'));
	await assert.rejects(production('v0.27.0', sha));
	await assert.rejects(checkFeed(tag));
	page = '<h1>Anmelden</h1>';
	await assert.rejects(production(tag, sha));
});

test('a slow run has a grace period, failures and cancellations surface immediately', () => {
	const now = Date.now();
	const running = { status: 'in_progress', run_started_at: new Date(now).toISOString() };
	assert.equal(runState(running, now), 'pending');
	assert.notEqual(runState(running, now + 46 * 60_000), 'pending');
	for (const conclusion of ['failure', 'cancelled', 'timed_out', 'success']) {
		assert.equal(runState({ status: 'completed', conclusion }), conclusion);
	}
});

test('another queued build cannot hide the oldest stalled run', () => {
	const old = { status: 'in_progress', run_started_at: new Date(0).toISOString() };
	const next = { status: 'queued', created_at: new Date().toISOString() };
	const active = oldestActive([next, old, { status: 'completed' }]);
	assert.equal(active, old);
	assert.notEqual(runState(active), 'pending');
});

test('manual feed recovery requires the failed run’s tag, commit and complete published assets', () => {
	const run = { head_sha: sha, display_title: `Release ${tag}`, conclusion: 'failure' };
	const assets = ['mietkartei-0.26.0.tar.gz', 'mietkartei-0.26.0.intoto.jsonl', 'SHA256SUMS'].map((name) => ({
		name,
		state: 'uploaded',
		digest: 'sha256:' + 'b'.repeat(64)
	}));
	const latest = { tag_name: tag, assets };
	assert.ok(matchesPublication(run, latest, sha));
	assert.ok(!matchesPublication(run, latest, 'other'));
	assert.ok(!matchesPublication({ ...run, display_title: 'Release v0.27.0' }, latest, sha));
	assert.ok(!matchesPublication(run, { ...latest, assets: assets.slice(1) }, sha));
});
