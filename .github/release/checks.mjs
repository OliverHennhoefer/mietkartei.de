// Release and homepage checks. Only the live service probes need Wrangler.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';

const repository = 'OliverHennhoefer/mietkartei.de';
const packageName = 'oliverhennhoefer/mietkartei';
export const image = `ghcr.io/${packageName}`;
const app = 'https://app.mietkartei.de';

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

export function apiPages(path, run = gh) {
	const pages = JSON.parse(run('api', '--paginate', '--slurp', `repos/${repository}/${path}`));
	assert.ok(Array.isArray(pages) && pages.every(Array.isArray), 'Expected paginated JSON arrays');
	return pages.flat();
}

export function version(tag) {
	assert.match(tag, /^v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/, 'Expected a stable tag vX.Y.Z');
	return tag.slice(1);
}

function compareVersions(a, b) {
	return version(a).localeCompare(version(b), 'en', { numeric: true });
}

function checkNewer(tag, latest) {
	assert.ok(compareVersions(tag, latest.tag_name) > 0, 'A release must be newer than the latest published version');
}

export function resolveRelease({
	eventName,
	inputTag,
	currentVersion,
	parentVersion,
	latestTag,
	sha,
	runSha,
	mainSha = sha
}) {
	const currentTag = `v${currentVersion}`;
	version(currentTag);
	if (eventName === 'workflow_dispatch') {
		const tag = inputTag?.trim() || currentTag;
		version(tag);
		assert.equal(tag, currentTag, `Tag ${tag} does not match app/package.json (${currentVersion})`);
		checkNewer(tag, { tag_name: latestTag });
		return { release: true, tag };
	}
	assert.equal(eventName, 'workflow_run', `Unexpected release event: ${eventName}`);
	if (runSha !== sha || mainSha !== sha) {
		return { release: false, reason: `main moved past App run ${runSha}` };
	}
	if (compareVersions(currentTag, latestTag) <= 0) {
		return { release: false, reason: `${currentTag} is not newer than ${latestTag}` };
	}
	if (!parentVersion) {
		return { release: false, reason: 'Missing parent version for automatic release check' };
	}
	const parentTag = `v${parentVersion}`;
	if (compareVersions(currentTag, parentTag) <= 0) {
		return {
			release: false,
			reason: `${currentTag} was already set on the previous commit (${parentTag}); start Release manually if intended`
		};
	}
	return { release: true, tag: currentTag };
}

export function releaseNotes(markdown, tag) {
	const [title, ...lines] = markdown.split(/\r?\n/);
	assert.equal(title, `# ${tag}`, 'Update .github/release/notes.md for this version');
	const notes = lines.join('\n').trim();
	const sections = notes.split(/<!--[\s\S]*?-->/);
	assert.ok(sections.some((section) => /^(?!#+[ \t])\S/m.test(section)), 'Missing release notes');
	return notes;
}

export function validateRelease(release, tag, sha, notes) {
	assert.equal(release.tag_name, tag);
	assert.equal(release.name, tag, 'Unexpected release title');
	assert.ok(!release.prerelease, 'Expected a stable release');
	assert.equal(release.target_commitish, sha, 'Pin the release to the tested commit');
	assert.equal(release.body?.replaceAll('\r\n', '\n').trim(), notes, 'Release differs from reviewed notes');
}

export function validateDraft(draft, latest, tag, sha, notes) {
	assert.ok(draft.draft, 'Expected an unpublished draft');
	validateRelease(draft, tag, sha, notes);
	checkNewer(tag, latest);
}

// A retry may find the draft created by an earlier attempt. Never edit a different draft.
export function stageDraft(releases, latest, tag, sha, notes, create) {
	const matches = releases.filter((r) => r.tag_name === tag);
	assert.ok(matches.length <= 1, 'Multiple releases for this tag');
	checkNewer(tag, latest);
	const draft =
		matches[0] ?? create({ tag_name: tag, name: tag, target_commitish: sha, draft: true, body: notes });
	validateDraft(draft, latest, tag, sha, notes);
	return draft;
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

// Deployments are newest first, as in wrangler deployments status. Check the version
// returned by this deployment, including when promotion or publication is retried.
export async function activeWorker(expected) {
	const { CLOUDFLARE_ACCOUNT_ID: account, CLOUDFLARE_API_TOKEN: token } = process.env;
	assert.ok(account && token, 'Missing Cloudflare credentials');
	const base = `https://api.cloudflare.com/client/v4/accounts/${account}/workers`;
	const headers = { authorization: `Bearer ${token}` };
	const deployments = await (await get(`${base}/scripts/mietkartei-app/deployments`, headers)).json();
	const versions = deployments.result?.deployments?.[0]?.versions;
	assert.ok(
		deployments.success && versions?.length === 1 && versions[0].percentage === 100,
		'Expected one live production Worker version with 100% of traffic'
	);
	const id = versions[0].version_id;
	assert.ok(id, 'Missing Worker version ID');
	if (expected !== undefined) assert.equal(id, expected, 'The active Worker version has changed');
	const url = `${base}/domains/records?service=mietkartei-app&environment=production`;
	const domains = await (await get(url, headers)).json();
	assert.ok(
		domains.success && domains.result.some((d) => d.hostname === 'app.mietkartei.de' && d.enabled !== false),
		'Production domain missing from mietkartei-app'
	);
	console.log(`mietkartei-app serves app.mietkartei.de at version ${id}`);
}

async function fromWorker(service, url) {
	const res = await service.fetch(url, { redirect: 'manual' });
	assert.equal(res.status, 200, `${url}: Worker returned HTTP ${res.status}`);
	return res;
}

// Before migration, confirm that the binding reaches the live database. The old
// sign-in page and feed may be the very things this release is meant to fix.
export async function checkDatabase(service) {
	const health = await (await fromWorker(service, `${app}/health`)).json();
	assert.equal(health.status, 'ok');
	return health;
}

export async function production(service, { tag, sha }) {
	const health = await checkDatabase(service);
	assert.match(sha, /^[a-f0-9]{40}$/);
	assert.equal(health.version, version(tag), 'Unexpected production version');
	assert.equal(health.revision, sha, 'Unexpected production commit');
	const page = await (await fromWorker(service, `${app}/anmelden`)).text();
	assert.ok(page.includes('name="password"') && page.includes('Anmelden'), 'Sign-in form missing');
}

export async function homepageFeed(service, tag) {
	const response = await fromWorker(service, 'https://mietkartei.de/releases.json');
	const data = await response.json();
	assert.ok(data.releases?.[0]?.version, 'Empty update feed');
	assert.equal(data.releases[0].version, version(tag), 'Unexpected homepage update');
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

// Stage the next version privately. Its feed is only published after its own image is stable.
export function draftFeed(data, releases, tags, latest, tag) {
	const [candidate, ...history] = data.releases;
	assert.equal(candidate?.version, version(tag), 'The draft must be first in the changelog');
	const previous = filterFeed({ releases: history }, releases, tags, latest);
	return { releases: [candidate, ...previous.releases] };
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
	assert.equal(release.assets.length, Object.keys(files).length, 'Unexpected set of release assets');
	for (const [name, digest] of Object.entries(files)) {
		const asset = release.assets.find((a) => a.name === name && a.state === 'uploaded');
		assert.equal(asset?.digest, digest, `Missing or corrupt release asset: ${name}`);
	}
}

export function validateReleaseMetadata(currentVersion, lock, changelog) {
	const number = version(`v${currentVersion}`);
	assert.equal(lock.version, number, 'Update app/package-lock.json version to match app/package.json');
	assert.equal(
		lock.packages?.['']?.version,
		number,
		'Update app/package-lock.json root package version to match app/package.json'
	);
	const text = changelog.replaceAll('\r\n', '\n');
	const unreleasedHeading = /^## \[Unveröffentlicht\]$/m;
	assert.match(text, unreleasedHeading, 'Keep an Unveröffentlicht heading in CHANGELOG.md');
	const escaped = number.replaceAll('.', '\\.');
	const releaseHeading = new RegExp(`^## \\[${escaped}\\] - \\d{4}-\\d{2}-\\d{2}$`, 'm');
	assert.match(text, releaseHeading, `Missing dated CHANGELOG.md heading for ${number}`);
	assert.ok(
		text.search(unreleasedHeading) < text.search(releaseHeading),
		`Place ## [Unveröffentlicht] above ## [${number}] in CHANGELOG.md`
	);
	const escapedBase = `https://github.com/${repository}`.replaceAll('.', '\\.');
	assert.match(
		text,
		new RegExp(`^\\[Unveröffentlicht\\]: ${escapedBase}/compare/v${escaped}\\.\\.\\.HEAD$`, 'm'),
		`Update the Unveröffentlicht comparison link in CHANGELOG.md to v${number}`
	);
	const linkMatch = text.match(
		new RegExp(
			`^\\[${escaped}\\]: ${escapedBase}/(?:compare/(v[^\\s]+)\\.\\.\\.v${escaped}|releases/tag/v${escaped})$`,
			'm'
		)
	);
	assert.ok(linkMatch, `Missing CHANGELOG.md comparison link for ${number}`);
	if (linkMatch[1]) checkNewer(`v${number}`, { tag_name: linkMatch[1] });
}
