import { read, solve } from './solver.mjs';

// Each proof file asks these four questions in order. Only the two middle
// queries search for violations that must be impossible.
for (const model of [
	'deposit',
	'statement',
	'instalments',
	'heating-prepayment',
	'settlement-prepayment'
]) {
	solve(model, read(`./${model}.proof.smt2`), [
		{ label: 'Feasible example', expected: 'sat' },
		{ label: 'Existence', expected: 'unsat' },
		{ label: 'Uniqueness', expected: 'unsat' },
		{ label: 'Negative control', expected: 'sat' }
	]);
}
