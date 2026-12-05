import { execFileSync } from 'node:child_process';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

// scripts/baseline-release.sh picks the release the Docker update test starts from and the image
// stable points at. Here curl, git and docker are stand-ins that answer like GitHub and the registry.

let bin: string;

beforeEach(() => {
	bin = mkdtempSync(join(tmpdir(), 'baseline-'));
});

afterEach(() => {
	rmSync(bin, { recursive: true, force: true });
});

function stub(name: string, script: string) {
	writeFileSync(join(bin, name), `#!/usr/bin/env bash\n${script}\n`);
	chmodSync(join(bin, name), 0o755);
}

function baseline(
	latest: string | undefined,
	tags: string[],
	images: string[],
	args: string[] = []
): string {
	stub(
		'curl',
		latest
			? `printf 'HTTP/2 302\\r\\nlocation: https://github.com/OliverHennhoefer/mietkartei.de/releases/tag/v${latest}\\r\\n\\r\\n'`
			: // GitHub's answer for a repository without releases.
				`printf 'HTTP/2 302\\r\\nlocation: https://github.com/OliverHennhoefer/mietkartei.de/releases\\r\\n\\r\\n'`
	);
	stub('git', `printf '${tags.map((tag) => `abc\\trefs/tags/${tag}\\n`).join('')}'`);
	stub(
		'docker',
		`case "$4" in ${images.map((version) => `*:${version}`).join('|') || 'none'}) exit 0;; *) exit 1;; esac`
	);
	return execFileSync('bash', ['scripts/baseline-release.sh', ...args], {
		encoding: 'utf8',
		env: { ...process.env, PATH: `${bin}:${process.env.PATH}` },
		stdio: ['ignore', 'pipe', 'ignore']
	}).trim();
}

describe('baseline-release.sh', () => {
	const tags = ['v0.4.0', 'v0.5.0', 'v0.6.0', 'v0.6.1-rc1', 'v0.7.0'];

	it('is the newest published release with an image', () => {
		expect(baseline('0.6.0', tags, ['0.4.0', '0.5.0', '0.6.0', '0.7.0'])).toBe('0.6.0');
	});

	it('is the release before while the newest one is being published', () => {
		expect(baseline('0.6.0', tags, ['0.4.0', '0.5.0'])).toBe('0.5.0');
	});

	it('fails when a release is published but no image can be read', () => {
		expect(() => baseline('0.6.0', tags, [])).toThrow();
	});

	it('never is a tag above the newest published release', () => {
		expect(baseline('0.5.0', tags, ['0.5.0', '0.6.0', '0.7.0'])).toBe('0.5.0');
	});

	it('with --newest is the newest release only, never one before it', () => {
		expect(baseline('0.6.0', tags, ['0.5.0', '0.6.0', '0.7.0'], ['--newest'])).toBe('0.6.0');
		// The image is being published, or the registry did not answer: stable must not move back.
		expect(baseline('0.6.0', tags, ['0.4.0', '0.5.0'], ['--newest'])).toBe('');
	});

	it('is nothing without a published release', () => {
		expect(baseline(undefined, tags, ['0.5.0'])).toBe('');
	});

	it('fails when GitHub cannot be reached, rather than pick nothing', () => {
		stub('curl', 'exit 6');
		expect(() =>
			execFileSync('bash', ['scripts/baseline-release.sh'], {
				env: { ...process.env, PATH: `${bin}:${process.env.PATH}` },
				stdio: 'ignore'
			})
		).toThrow();
	});
});
