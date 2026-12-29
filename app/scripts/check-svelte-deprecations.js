// Compare both revisions with the installed compiler in the app's runes mode. The full
// svelte-check still runs separately, including TypeScript and non-deprecation diagnostics.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { compile } from 'svelte/compiler';

function deprecations(filename, source) {
	const { warnings, ast } = compile(source, {
		filename,
		runes: true,
		generate: false,
		modernAst: true
	});
	const deprecated = warnings.filter(({ code }) => code.includes('deprecated'));
	if (!deprecated.length) return [];

	// Match directive names independently of their callbacks. Svelte reports only the first
	// class: directive per element, so collect every class on that element from the compiler AST.
	const directives = new Map();
	function visit(node) {
		if (!node || typeof node !== 'object') return;
		if (Array.isArray(node.attributes)) {
			const classes = node.attributes.filter((a) => a.type === 'ClassDirective');
			if (classes.length) {
				directives.set(
					classes[0].start,
					classes.map((a) => `${node.name} class:${a.name}`)
				);
			}
			for (const attr of node.attributes) {
				if (attr.type === 'UseDirective') {
					directives.set(attr.start, [`${node.name} use:${attr.name}`]);
				}
			}
		}
		for (const child of Object.values(node)) visit(child);
	}
	visit(ast.fragment);

	return deprecated.flatMap((warning) => {
		const { code, position } = warning;
		const syntax = position ? source.slice(...position).replace(/\s/g, '') : '';
		const keys = directives.get(position?.[0]) ?? [syntax];
		return keys.map((key) => ({ key: code + ' ' + key, warning }));
	});
}

function git(...args) {
	return execFileSync('git', args, { encoding: 'utf8' });
}

const base = process.argv[2] ?? 'HEAD';
const changes = git(
	'diff',
	'--relative',
	'--find-renames',
	'--name-status',
	'-z',
	'--diff-filter=AMR',
	base,
	'--',
	'src/*.svelte'
).split('\0');

for (let i = 0; i < changes.length - 1;) {
	const status = changes[i++];
	const original = changes[i++];
	const filename = status.startsWith('R') ? changes[i++] : original;
	const previous =
		status === 'A' ? [] : deprecations(original, git('show', `${base}:./${original}`));
	for (const { key, warning } of deprecations(filename, readFileSync(filename, 'utf8'))) {
		// Each previous occurrence covers one match in this component only.
		const index = previous.findIndex((entry) => entry.key === key);
		if (index !== -1) {
			previous.splice(index, 1);
			continue;
		}
		const location = warning.start ? `:${warning.start.line}:${warning.start.column + 1}` : '';
		console.error(`${filename}${location} — new ${key}\n${warning.message}`);
		process.exitCode = 1;
	}
}
