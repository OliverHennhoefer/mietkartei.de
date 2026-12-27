import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

/** @param {string} name */
export function read(name) {
	return readFileSync(new URL(name, import.meta.url), 'utf8');
}

/**
 * Each run starts a fresh solver. Missing, extra and inconclusive answers are failures.
 * @param {string} model
 * @param {string} queries
 * @param {{label: string, expected: 'sat' | 'unsat'}[]} checks
 */
export function solve(model, queries, checks) {
	if (!checks.length) throw new Error(`${model}: no checks`);
	const input = read(`./${model}.smt2`) + '\n' + queries;
	const run = spawnSync('z3', ['-in', '-smt2'], { input, encoding: 'utf8', timeout: 15_000 });
	if (run.error) throw run.error;
	if (run.status !== 0 || run.stderr.trim()) {
		throw new Error(`${model}: ${run.stderr || run.stdout || 'Z3 failed'}`);
	}
	const results = run.stdout.trim() ? run.stdout.trim().split(/\r?\n/) : [];
	if (results.length !== checks.length) {
		throw new Error(`${model}: expected ${checks.length} answers, got ${results.length}`);
	}
	for (const [i, { label, expected }] of checks.entries()) {
		if (results[i] !== expected) {
			throw new Error(`${model}: ${label}: expected ${expected}, got ${results[i]}`);
		}
	}
	console.log(`${model}: ${checks.length} checks passed`);
}
