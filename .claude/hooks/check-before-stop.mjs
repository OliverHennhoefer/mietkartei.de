#!/usr/bin/env node
// Stop hook: before the agent finishes, run the checks a maintainer would run on its change.
// Formatting and lint of the changed files, the type check, and the unit tests related to the
// changed files, cheapest first, stopping at the first failure.
//
// Bounded: the first failure blocks the stop once and gives the agent one repair attempt. If the
// checks still fail, the stop is blocked one last time with the instruction to report the blocker
// instead of trying again; after that the agent may stop. A passing state is remembered by a
// fingerprint of the diff, so turns that change nothing run no checks.
//
// stop_hook_active alone cannot count the attempts, because other Stop hooks (such as the
// cloud container's commit-and-push check) set it as well. The attempts are counted per session
// in a file under the temp directory.

import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const MAX_LINES = 50;

const input = JSON.parse(readFileSync(0, 'utf8') || '{}');
const root = process.env.CLAUDE_PROJECT_DIR || input.cwd || process.cwd();
const app = join(root, 'app');
const bin = (name) => join(app, 'node_modules', '.bin', name);
if (!existsSync(bin('vitest'))) process.exit(0); // npm ci has not run in this container

const git = (...args) =>
	spawnSync('git', args, {
		cwd: root,
		encoding: 'utf8',
		maxBuffer: 64 * 1024 * 1024
	}).stdout ?? '';

// Everything that differs from main: commits of the branch, staged, unstaged and new files.
// The container's origin/main can be days old, so fetch the current main first (under a second).
// Without network or enough shallow history, only the uncommitted changes are checked.
git('fetch', '--quiet', '--no-tags', 'origin', '+main:refs/remotes/origin/main');
const base = git('merge-base', 'HEAD', 'origin/main').trim() || 'HEAD';
const changed = [
	...git('diff', '--name-only', '--diff-filter=d', base).split('\n'),
	...git('ls-files', '--others', '--exclude-standard').split('\n')
]
	.filter((file) => file.startsWith('app/'))
	.map((file) => file.slice('app/'.length));
if (changed.length === 0) process.exit(0);

const state = join(tmpdir(), 'mietkartei-stop-hook');
mkdirSync(state, { recursive: true });
const session = (input.session_id || 'unknown').replace(/[^\w-]/g, '');
const passedFile = join(state, `${session}.passed`);
const attemptsFile = join(state, `${session}.attempts`);

const fingerprint = createHash('sha256')
	.update(git('diff', base, '--', 'app'))
	.update(
		changed
			.filter((file) => existsSync(join(app, file)))
			.map((file) => file + readFileSync(join(app, file)))
			.join('\0')
	)
	.digest('hex');
if (read(passedFile) === fingerprint) process.exit(0);
if (Number(read(attemptsFile)) >= 2) {
	// The agent has had its repair attempt and was told to report the blocker.
	rmSync(attemptsFile, { force: true });
	process.exit(0);
}

const prettierFiles = changed.filter((file) => /\.(ts|js|mjs|svelte|json|md|css|html)$/.test(file));
const lintFiles = changed.filter((file) => /\.(ts|js|mjs|svelte)$/.test(file));
const codeFiles = changed.filter(
	(file) => /\.(ts|js|svelte)$/.test(file) && file.startsWith('src/')
);

const checks = [
	prettierFiles.length && [
		'Formatting',
		bin('prettier'),
		['--check', '--ignore-unknown', ...prettierFiles]
	],
	lintFiles.length && ['Lint', bin('eslint'), lintFiles],
	codeFiles.length && [
		'Type check',
		'npm',
		['run', '--silent', 'check', '--', '--threshold', 'error']
	],
	codeFiles.length && [
		'Related unit tests',
		bin('vitest'),
		['related', '--run', '--passWithNoTests', ...codeFiles]
	]
].filter(Boolean);

const times = [];
for (const [name, command, args] of checks) {
	const started = Date.now();
	const run = spawnSync(command, args, {
		cwd: app,
		encoding: 'utf8',
		env: { ...process.env, FORCE_COLOR: '0', NO_COLOR: '1', CI: '1' },
		maxBuffer: 64 * 1024 * 1024
	});
	times.push(`${name} ${((Date.now() - started) / 1000).toFixed(1)}s`);
	if (run.status !== 0) fail(name, command, args, `${run.stdout}\n${run.stderr}`);
}

writeFileSync(passedFile, fingerprint);
rmSync(attemptsFile, { force: true });
process.stderr.write(`Stop checks passed: ${times.join(', ')}\n`);
process.exit(0);

function fail(name, command, args, output) {
	const attempts = Number(read(attemptsFile) || 0) + 1;
	writeFileSync(attemptsFile, String(attempts));
	const lines = output
		.split('\n')
		.filter((line) => line.trim() && !/Proxy environment variables/.test(line));
	const first = lines.findIndex((line) => /Failed Tests|FAIL |error|✖|\[warn\]/i.test(line));
	const excerpt = (first >= 0 ? lines.slice(first) : lines.slice(-MAX_LINES)).slice(0, MAX_LINES);
	const shown = [command.replace(`${app}/node_modules/.bin/`, 'npx '), ...args].join(' ');
	const ask =
		attempts === 1
			? 'Fix this, then finish as before. If the fix changes what you already told the user, say so in your reply.'
			: 'This still fails after your repair attempt. Do not try again: tell the user in your reply which check fails, the command, and the error, then stop.';
	process.stdout.write(
		JSON.stringify({
			decision: 'block',
			reason: [
				`${name} fails before stopping (checks run in app/).`,
				`Command: cd app && ${shown}`,
				'',
				...excerpt,
				'',
				ask
			].join('\n')
		})
	);
	process.exit(0);
}

function read(file) {
	try {
		return readFileSync(file, 'utf8').trim();
	} catch {
		return '';
	}
}
