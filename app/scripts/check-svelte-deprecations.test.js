import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

const script = join(import.meta.dirname, 'check-svelte-deprecations.js');

function fixture(t) {
	const root = mkdtempSync(join(tmpdir(), 'svelte-check-'));
	t.after(() => rmSync(root, { recursive: true, force: true }));
	const cwd = join(root, 'app');
	mkdirSync(join(cwd, 'src'), { recursive: true });
	const git = (...args) => execFileSync('git', args, { cwd });
	git('init', '-q', root);
	return {
		write: (name, source) => writeFileSync(join(cwd, 'src', name), source),
		rename: (from, to) => renameSync(join(cwd, 'src', from), join(cwd, 'src', to)),
		commit() {
			git('add', '-A');
			git('-c', 'user.name=Test', '-c', 'user.email=test@example.org', 'commit', '-qm', 'Fixture');
		},
		check: (base) => spawnSync(process.execPath, [script, base], { cwd, encoding: 'utf8' })
	};
}

test('compares with the requested parent across renames, formatting and callback edits', (t) => {
	const { write, rename, commit, check } = fixture(t);
	const form = '<form action="?/save" use:enhance={save}></form>';
	const block = '{#if ready}\n{@const label = name}\n<p>{label}</p>\n{/if}';
	write('Old.svelte', form);
	write('Display.svelte', block);
	write('Submit.svelte', form);
	commit();
	rename('Old.svelte', 'Pläne [id].svelte');
	write('Display.svelte', '\n' + block.replace(' = ', '=') + '\n<img src="x" />');
	write('Submit.svelte', '<p>OK</p>');
	commit();
	write('Submit.svelte', form.replace('{save}', '{submit}').replace('?/save', '?/save#status'));
	const result = check('HEAD^1');
	assert.equal(result.status, 0, result.stderr);
});

test('removals cannot pay for new syntax, even within a file or one class warning', (t) => {
	const { write, commit, check } = fixture(t);
	const form = '<form action="?/save" use:enhance></form>';
	write('Old.svelte', form);
	write('Page.svelte', '<div class:active class:old></div>' + form);
	commit();
	write('Old.svelte', '<p>OK</p>');
	write('New.svelte', form);
	write('Page.svelte', '<div class:active class:fresh></div>' + form + form);
	commit();
	const result = check('HEAD^1');
	assert.equal(result.status, 1);
	assert.match(result.stderr, /New\.svelte:1:.*action_deprecated/);
	assert.match(result.stderr, /Page\.svelte:1:.*class:fresh/);
	assert.match(result.stderr, /Page\.svelte:1:.*action_deprecated/);
});

test('fails on invalid Svelte instead of treating it as a clean component', (t) => {
	const { write, commit, check } = fixture(t);
	write('Page.svelte', '<p>OK</p>');
	commit();
	write('Page.svelte', '{#if ready}');
	const result = check('HEAD');
	assert.equal(result.status, 1);
	assert.match(result.stderr, /block_unclosed/);
});
