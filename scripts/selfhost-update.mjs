// Updates a self-hosted copy of mietkartei on Cloudflare (see docs/selbst-hosten.md) to the newest
// release of OliverHennhoefer/mietkartei.de, not to main: main is the state in development, which
// the workflow Update (.github/workflows/selfhost-update.yml) only fetches to run this file. A copy
// that already has a migration the newest release lacks (it was updated to main before updates
// followed releases) stays as it is until a newer release has all of them, since going back would
// run older code on a newer schema. The copy takes over every file of upstream except two: its workflows,
// since the token of a workflow may not push changes to them, and its wrangler.jsonc, which keeps
// the name and the ids Cloudflare gave it but takes the rest from upstream. The push then makes
// Cloudflare build and deploy the copy.
//
// The workflow runs this file as upstream has it, so changes here reach every copy. Plain
// JavaScript without dependencies, for whatever Node.js the runner has.
import { execFileSync } from 'node:child_process';
import { realpathSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/**
 * @typedef {{ binding: string, database_id?: string, database_name?: string }} D1Database
 * @typedef {{ binding: string, bucket_name?: string, jurisdiction?: string }} R2Bucket
 * @typedef {Record<string, unknown> & { d1_databases?: D1Database[], r2_buckets?: R2Bucket[] }} WranglerConfig
 */

/**
 * Parses JSON with comments and trailing commas, as wrangler.jsonc allows.
 * @param {string} text
 * @returns {WranglerConfig}
 */
export function parseJsonc(text) {
	let noComments = '';
	for (let index = 0; index < text.length; index += 1) {
		const char = text[index];
		if (char === '"') {
			const start = index;
			for (index += 1; index < text.length && text[index] !== '"'; index += 1) {
				if (text[index] === '\\') index += 1;
			}
			if (index >= text.length) throw new Error('Unterminated string');
			noComments += text.slice(start, index + 1);
		} else if (char === '/' && text[index + 1] === '/') {
			while (index < text.length && text[index] !== '\n') index += 1;
			noComments += '\n';
		} else if (char === '/' && text[index + 1] === '*') {
			const close = text.indexOf('*/', index + 2);
			if (close === -1) throw new Error('Unterminated comment');
			index = close + 1;
		} else {
			noComments += char;
		}
	}
	let json = '';
	for (let index = 0; index < noComments.length; index += 1) {
		const char = noComments[index];
		if (char === '"') {
			const start = index;
			for (index += 1; noComments[index] !== '"'; index += 1) {
				if (noComments[index] === '\\') index += 1;
			}
			json += noComments.slice(start, index + 1);
		} else if (char === ',') {
			let next = index + 1;
			while (next < noComments.length && /\s/.test(noComments[next])) next += 1;
			if (noComments[next] !== '}' && noComments[next] !== ']') json += char;
		} else {
			json += char;
		}
	}
	return JSON.parse(json);
}

/**
 * The upstream config with what belongs to the copy: the Worker's name, an account id, routes
 * of its own, and the database ids and bucket names of the bindings upstream still has.
 *
 * @param {WranglerConfig} own
 * @param {WranglerConfig} upstream
 * @returns {WranglerConfig}
 */
export function mergeWranglerConfig(own, upstream) {
	const merged = structuredClone(upstream);
	for (const key of ['name', 'account_id', 'routes', 'workers_dev']) {
		if (own[key] !== undefined) merged[key] = own[key];
	}
	for (const database of merged.d1_databases ?? []) {
		const mine = own.d1_databases?.find((entry) => entry.binding === database.binding);
		if (mine?.database_id) database.database_id = mine.database_id;
		if (mine?.database_name) database.database_name = mine.database_name;
	}
	for (const bucket of merged.r2_buckets ?? []) {
		const mine = own.r2_buckets?.find((entry) => entry.binding === bucket.binding);
		if (mine?.bucket_name) bucket.bucket_name = mine.bucket_name;
		if (mine?.jurisdiction) bucket.jurisdiction = mine.jurisdiction;
	}
	return merged;
}

const UPSTREAM = 'https://github.com/OliverHennhoefer/mietkartei.de.git';

const RELEASES = 'https://github.com/OliverHennhoefer/mietkartei.de/releases';

/**
 * The tag (v1.2.3) named by the redirect of /releases/latest, which GitHub points at the newest
 * published release that is neither a draft nor a pre-release; undefined when there is none.
 * @param {string | null} location
 * @returns {string | undefined}
 */
export function releaseFromLocation(location) {
	return /\/releases\/tag\/(v\d+\.\d+\.\d+)$/.exec(location ?? '')?.[1];
}

// A manual GitHub publication can point "latest" at a tag without a delivery.
// Check the versioned feed before fetching code or changing the self-hosted copy.
export async function latestRelease(request = fetch) {
	const response = await request(`${RELEASES}/latest`, {
		method: 'HEAD',
		redirect: 'manual',
		signal: AbortSignal.timeout(15_000)
	});
	if (response.status < 300 || response.status >= 400) {
		throw new Error(`${RELEASES}/latest answered ${response.status}.`);
	}
	const tag = releaseFromLocation(response.headers.get('location'));
	if (!tag) throw new Error('mietkartei.de has no release to update to.');
	const feed = await request(`${RELEASES}/download/${tag}/releases.json`, {
		headers: { accept: 'application/json' },
		signal: AbortSignal.timeout(15_000)
	});
	if (!feed.ok || (await feed.json()).releases?.[0]?.version !== tag.slice(1)) {
		throw new Error(
			`The update feed for ${tag} is missing or does not match. Leaving this copy unchanged.`
		);
	}
	return tag;
}

/**
 * The migrations the copy has applied (its files in app/drizzle) that the release does not have.
 * @param {string[]} own
 * @param {string[]} release
 * @returns {string[]}
 */
export function migrationsAhead(own, release) {
	const known = new Set(release);
	return own.filter((file) => file.endsWith('.sql') && !known.has(file));
}

/** @param {string} tree */
function migrationFiles(tree) {
	return git('ls-tree', '--name-only', `${tree}:app/drizzle`).split('\n').filter(Boolean);
}

/** @param {string[]} args */
function git(...args) {
	return execFileSync('git', args, {
		encoding: 'utf8',
		stdio: ['ignore', 'pipe', 'inherit']
	});
}

async function update() {
	const release = await latestRelease();
	git('fetch', '-q', '--depth', '1', UPSTREAM, `refs/tags/${release}`);
	const upstream = git('rev-parse', 'FETCH_HEAD^{commit}').trim();
	const ahead = migrationsAhead(migrationFiles('HEAD'), migrationFiles(upstream));
	if (ahead.length > 0) {
		console.log(
			`mietkartei ist schon weiter als das neueste Release ${release} ` +
				`(Migration ${ahead[0]}) und bleibt bis zum nächsten Release auf seinem Stand.`
		);
		return;
	}
	const own = parseJsonc(git('show', 'HEAD:wrangler.jsonc'));
	git('rm', '-rq', '--', '.', ':!:.github/workflows');
	git('checkout', upstream, '--', '.', ':!:.github/workflows');
	const merged = mergeWranglerConfig(own, parseJsonc(git('show', `${upstream}:wrangler.jsonc`)));
	writeFileSync(
		'wrangler.jsonc',
		'// Written by scripts/selfhost-update.mjs: the config of mietkartei.de with the name and ids\n' +
			'// of this copy.\n' +
			`${JSON.stringify(merged, null, '\t')}\n`
	);
	git('add', '-A', '--', '.', ':!:.github/workflows');
	if (git('status', '--porcelain', '--untracked-files=no').trim() === '') {
		console.log(`mietkartei ist schon auf dem Stand von ${release}.`);
		return;
	}
	git(
		'-c',
		'user.name=github-actions[bot]',
		'-c',
		'user.email=41898282+github-actions[bot]@users.noreply.github.com',
		'commit',
		'-qm',
		`Update to mietkartei.de ${release}`
	);
	git('push', '-q', 'origin', 'HEAD');
	console.log(`mietkartei ist jetzt auf dem Stand von ${release}; Cloudflare baut es neu.`);
}

if (realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) await update();
