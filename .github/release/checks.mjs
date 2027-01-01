// Shared by the release, homepage and independent scheduled checks. No application dependencies.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';

const repository = 'OliverHennhoefer/mietkartei.de';
const packageName = 'oliverhennhoefer/mietkartei';
export const image = `ghcr.io/${packageName}`;
const app = 'https://app.mietkartei.de';
const feed = 'https://mietkartei.de/releases.json';

export function gh(...args) {
	return execFileSync('gh', args, { encoding: 'utf8', timeout: 60_000, maxBuffer: 8 * 1024 * 1024 });
}

export function api(path, method = 'GET', body) {
	const args = ['api', `repos/${repository}/${path}`];
	if (!body) return JSON.parse(gh(...args));
	return JSON.parse(
		execFileSync('gh', [...args, '--method', method, '--input', '-'], {
			input: JSON.stringify(body),
			encoding: 'utf8',
			timeout: 30_000
		})
	);
}

export function version(tag) {
	assert.match(tag, /^v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/, 'Expected a stable tag vX.Y.Z');
	return tag.slice(1);
}

function checkNewer(tag, latest) {
	assert.ok(
		version(tag).localeCompare(version(latest.tag_name), 'en', { numeric: true }) > 0,
		'A release must be newer than the latest published version'
	);
}

export function validateDraft(draft, latest, tag, sha) {
	assert.equal(draft.tag_name, tag);
	assert.ok(draft.draft && !draft.prerelease && draft.body?.trim(), 'Expected a draft with release notes');
	assert.equal(draft.target_commitish, sha, 'Pin the draft to the tested commit');
	checkNewer(tag, latest);
}

export function candidateRun(runs, sha) {
	const run = runs.find(
		(r) =>
			r.head_sha === sha &&
			r.head_branch === 'main' &&
			r.path === '.github/workflows/app.yml' &&
			r.head_repository?.full_name === repository &&
			['push', 'workflow_dispatch'].includes(r.event) &&
			r.conclusion === 'success'
	);
	assert.ok(run, `No successful App run on main for ${sha}`);
	return run.id;
}

export function validateCandidate(candidate, sha) {
	assert.equal(candidate.sha, sha);
	assert.match(candidate.worker, /^[a-f0-9]{64}$/);
	assert.match(candidate.digest, /^sha256:[a-f0-9]{64}$/);
}

export async function retry(check, attempts = 3) {
	for (let n = 1; ; n++) {
		try {
			return await check();
		} catch (error) {
			if (n >= attempts) throw error;
			console.warn(`${error.message} — retrying in ${n * 5}s`);
			await sleep(n * 5000);
		}
	}
}

async function get(url, headers) {
	const res = await fetch(url, { headers, signal: AbortSignal.timeout(10_000), redirect: 'error' });
	assert.ok(res.ok, `${url}: HTTP ${res.status}`);
	return res;
}

export function oldestActive(runs) {
	// GitHub lists runs newest first. A newly queued run must not reset the deadline.
	return runs.findLast((run) => run.status !== 'completed');
}

export function matchesPublication(run, latest, sha) {
	const number = version(latest.tag_name);
	const files = [`mietkartei-${number}.tar.gz`, `mietkartei-${number}.intoto.jsonl`, 'SHA256SUMS'];
	return (
		run.head_sha === sha &&
		run.display_title === `Release ${latest.tag_name}` &&
		files.every((name) =>
			latest.assets.some(
				(a) => a.name === name && a.state === 'uploaded' && /^sha256:[a-f0-9]{64}$/.test(a.digest)
			)
		)
	);
}

export function runState(run, now = Date.now()) {
	if (run.status === 'completed') return run.conclusion;
	const started = Date.parse(run.run_started_at ?? run.created_at);
	return now - started > 45 * 60_000 ? 'seit über 45 Minuten ohne Abschluss' : 'pending';
}

export async function production(tag, sha, beforeFirstRelease = false) {
	const health = await (await get(`${app}/health?check=${Date.now()}`)).json();
	assert.equal(health.status, 'ok');
	// The production build predating this workflow only reports database health.
	if (!beforeFirstRelease || 'revision' in health) {
		assert.equal(health.version, version(tag), 'Unexpected production version');
		assert.equal(health.revision, sha, 'Unexpected production commit');
	}
	const page = await (await get(`${app}/anmelden`)).text();
	assert.ok(page.includes('name="password"') && page.includes('Anmelden'), 'Sign-in form missing');
}

export async function checkFeed(tag) {
	const data = await (await get(`${feed}?check=${Date.now()}`)).json();
	assert.equal(data.releases[0]?.version, version(tag), 'Unexpected self-hosted update');
}

export async function imageTags() {
	const auth = await get(`https://ghcr.io/token?scope=repository:${packageName}:pull&service=ghcr.io`);
	const { token } = await auth.json();
	const list = await get(`https://ghcr.io/v2/${packageName}/tags/list?n=10000`, {
		Authorization: `Bearer ${token}`
	});
	assert.ok(!list.headers.has('link'), 'Incomplete GHCR tag list');
	return new Set((await list.json()).tags);
}

export function filterFeed(data, releases, tags, latest) {
	const published = new Set(releases.filter((r) => !r.draft && !r.prerelease).map((r) => r.tag_name));
	const entries = data.releases.filter((r) => published.has(`v${r.version}`) && tags.has(r.version));
	assert.equal(entries[0]?.version, version(latest), 'Latest release missing from CHANGELOG.md or GHCR');
	return { releases: entries };
}

export function docker(...args) {
	return execFileSync('docker', ['buildx', 'imagetools', ...args], { timeout: 60_000 });
}

export function digest(tag) {
	const manifest = docker('inspect', `${image}:${tag}`, '--raw');
	return 'sha256:' + createHash('sha256').update(manifest).digest('hex');
}

export function verifyImage(expected, sha) {
	const config = JSON.parse(docker('inspect', `${image}@${expected}`, '--format', '{{json .Image}}'));
	// BuildKit can wrap the image and its provenance in an OCI index.
	const platform = config['linux/amd64'] ?? config;
	assert.equal(
		platform.config?.Labels?.['org.opencontainers.image.revision'],
		sha,
		'The image does not contain the tested commit'
	);
}

export function verifyStable(tag, sha, expected) {
	const pinned = digest(version(tag));
	if (expected) assert.equal(pinned, expected, 'Version digest mismatch');
	assert.equal(digest('stable'), pinned, 'stable digest mismatch');
	verifyImage(pinned, sha);
	console.log(`${tag} and stable: ${pinned} (${sha})`);
}

export function verifyAssets(release, files) {
	for (const [name, digest] of Object.entries(files)) {
		const asset = release.assets.find((a) => a.name === name && a.state === 'uploaded');
		assert.equal(asset?.digest, digest, `Missing or corrupt release asset: ${name}`);
	}
}
