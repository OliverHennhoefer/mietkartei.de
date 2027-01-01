import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import {
	api,
	apiPages,
	candidateRun,
	digest,
	docker,
	draftFeed,
	filterFeed,
	gh,
	image,
	imageTags,
	releaseNotes,
	resolveRelease,
	retry,
	stageDraft,
	validateCandidate,
	validateDraft,
	validateRelease,
	verifyAssets,
	verifyImage,
	verifyStable,
	version
} from './checks.mjs';

const { TAG: tag, GITHUB_SHA: sha, DIGEST: expected, DRAFT_ID: id } = process.env;
const json = (path) => JSON.parse(readFileSync(path, 'utf8'));
const output = (name, value) => appendFileSync(process.env.GITHUB_OUTPUT, `${name}=${value}\n`);
const summary = (line) => {
	if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${line}\n`);
};
const latest = () => api('releases/latest');
const releases = () => apiPages('releases?per_page=100');
const notes = () => releaseNotes(readFileSync(new URL('./notes.md', import.meta.url), 'utf8'), tag);
const checksum = (file) => 'sha256:' + createHash('sha256').update(readFileSync(file)).digest('hex');

function parentPackageVersion() {
	try {
		const content = execFileSync('git', ['show', 'HEAD^1:app/package.json'], {
			encoding: 'utf8',
			stdio: ['ignore', 'pipe', 'ignore']
		});
		return JSON.parse(content).version ?? null;
	} catch {
		return null;
	}
}

async function detect() {
	const decision = resolveRelease({
		eventName: process.env.EVENT_NAME,
		inputTag: process.env.INPUT_TAG,
		currentVersion: json('app/package.json').version,
		parentVersion: parentPackageVersion(),
		latestTag: latest().tag_name,
		sha,
		runSha: process.env.WORKFLOW_RUN_SHA,
		mainSha: api('git/ref/heads/main').object.sha
	});
	output('release', String(decision.release));
	if (decision.release) {
		output('tag', decision.tag);
		const line = `Release ${decision.tag} selected on ${sha}.`;
		console.log(line);
		summary(line);
		return;
	}
	const line = `Skipping release: ${decision.reason}.`;
	console.log(line);
	summary(line);
}

function checkMain() {
	assert.equal(api('git/ref/heads/main').object.sha, sha, 'main has moved since dispatch');
}

function checkTag() {
	const ref = api(`git/matching-refs/tags/${tag}`).find((r) => r.ref === `refs/tags/${tag}`);
	if (ref) assert.equal(ref.object.sha, sha, 'Conflicting Git tag');
}

function draft() {
	const release = api(`releases/${id}`);
	validateDraft(release, latest(), tag, sha, notes());
	checkTag();
	return release;
}

async function prepare() {
	const number = version(tag);
	assert.equal(json('app/package.json').version, number);
	const lock = json('app/package-lock.json');
	assert.equal(lock.version, number);
	assert.equal(lock.packages[''].version, number);
	assert.ok(readFileSync('CHANGELOG.md', 'utf8').includes(`\n## [${number}] - `), 'Missing changelog entry');
	checkMain();
	checkTag();
	const body = notes();
	const runs = api(`actions/workflows/app.yml/runs?branch=main&head_sha=${sha}&per_page=50`);
	const run = candidateRun(runs.workflow_runs, sha);
	const directory = `${process.env.RUNNER_TEMP}/release-candidate`;
	gh(
		'run',
		'download',
		String(run),
		'--repo',
		process.env.GITHUB_REPOSITORY,
		'--name',
		'candidate',
		'--dir',
		directory
	);
	const candidate = json(`${directory}/candidate.json`);
	validateCandidate(candidate, sha);
	await retry(() => verifyImage(candidate.digest, sha));
	await checkVersionTag(number, candidate.digest);
	checkMain();
	checkTag();
	const release = stageDraft(releases(), latest(), tag, sha, body, (data) => api('releases', 'POST', data));
	output('run', run);
	output('draft', release.id);
	output('worker', candidate.worker);
	output('digest', candidate.digest);
	console.log(`Verified ${tag} (${sha}) from App run ${run}, ${candidate.digest}`);
}

async function checkVersionTag(number, expected) {
	const tags = await retry(imageTags);
	if (tags.has(number)) assert.equal(digest(number), expected, 'Refusing to overwrite an existing version');
}

async function attach() {
	const name = `mietkartei-${version(tag)}`;
	const feed = draftFeed(
		json('dist/homepage/releases.json'),
		releases(),
		await retry(imageTags),
		latest().tag_name,
		tag
	);
	writeFileSync('releases.json', JSON.stringify(feed));
	const files = [`${name}.tar.gz`, `${name}.intoto.jsonl`, 'SHA256SUMS'];
	const sums = Object.fromEntries(files.map((file) => [file, checksum(file)]));
	draft();
	gh('release', 'upload', tag, ...files, '--clobber', '--repo', process.env.GITHUB_REPOSITORY);
	await retry(() => verifyAssets(draft(), sums));
	output('assets', JSON.stringify(sums));
	output('feed', checksum('releases.json'));
}

async function promote() {
	const number = version(tag);
	await checkVersionTag(number, expected);
	const source = `${image}@${expected}`;
	const minor = number.slice(0, number.lastIndexOf('.'));
	// Move stable last. A retry of the same version can only ever select the same digest.
	await retry(() => {
		docker('create', '--prefer-index=false', '-t', `${image}:${number}`, '-t', `${image}:${minor}`, source);
		assert.equal(digest(number), expected);
		assert.equal(digest(minor), expected);
	});
	await retry(() => docker('create', '--prefer-index=false', '-t', `${image}:stable`, source));
	await retry(() => verifyStable(tag, sha, expected));
}

async function publish() {
	const { RELEASE_FEED_URL, requestReleaseFeed } = await import('../../app/src/lib/release-feed.ts');
	const archive = JSON.parse(process.env.ASSETS);
	const sums = { ...archive, 'releases.json': process.env.FEED_DIGEST };
	await retry(() => verifyStable(tag, sha, expected));
	// A lost response to PATCH must not cause a second publication on retry.
	if (api(`releases/${id}`).draft) {
		const release = draft();
		if (!release.assets.some((asset) => asset.name === 'releases.json')) {
			verifyAssets(release, archive);
			const path = `${process.env.RUNNER_TEMP}/release-feed/releases.json`;
			assert.equal(checksum(path), sums['releases.json'], 'Unexpected prepared feed');
			gh('release', 'upload', tag, path, '--repo', process.env.GITHUB_REPOSITORY);
		}
		await retry(() => verifyAssets(draft(), sums));
		api(`releases/${id}`, 'PATCH', { draft: false, make_latest: 'true', target_commitish: sha });
	}
	await retry(() => {
		const release = latest();
		assert.equal(String(release.id), id);
		validateRelease(release, tag, sha, notes());
		assert.equal(api(`git/ref/tags/${tag}`).object.sha, sha);
		verifyAssets(release, sums);
	});

	// Fetch exactly as a self-hosted instance does, with no GitHub credentials.
	await retry(async () => {
		const response = await requestReleaseFeed(RELEASE_FEED_URL, fetch, AbortSignal.timeout(10_000));
		assert.ok(response.ok, `Release feed returned HTTP ${response.status}`);
		const bytes = await response.arrayBuffer();
		const hash = createHash('sha256').update(new Uint8Array(bytes)).digest('hex');
		assert.equal(`sha256:${hash}`, sums['releases.json'], 'Unexpected public release feed');
	}, 6);
}

async function buildFeed() {
	const path = 'dist/homepage/releases.json';
	const current = latest().tag_name;
	if (tag) assert.equal(current, tag);
	const revision = api(`git/ref/tags/${current}`).object.sha;
	const data = filterFeed(json(path), releases(), await imageTags(), current);
	verifyStable(current, revision);
	writeFileSync(path, JSON.stringify(data));
	console.log(`Verified updates through ${current}`);
}

switch (process.argv[2]) {
	case 'detect':
		await detect();
		break;
	case 'prepare':
		await prepare();
		break;
	case 'attach':
		await attach();
		break;
	case 'before-deploy':
		checkMain();
		verifyAssets(draft(), JSON.parse(process.env.ASSETS));
		break;
	case 'promote':
		verifyAssets(draft(), JSON.parse(process.env.ASSETS));
		await promote();
		break;
	case 'publish':
		await publish();
		break;
	case 'feed':
		await retry(buildFeed);
		break;
	default:
		throw new Error('Unknown release command');
}
