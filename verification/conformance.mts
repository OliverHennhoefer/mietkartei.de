// Only this adapter imports app code. All inputs are synthetic integer cents or flags.
import { MAX_DEDUCTIONS, settlementFigures } from '../app/src/lib/domain/deposit-settlement.ts';
import { projectSettlement } from '../app/src/lib/domain/forecast.ts';
import { splitDesignation } from '../app/src/lib/domain/instalments.ts';
import { prepaymentBasis, projectPrepayments } from '../app/src/lib/domain/prepayment-forecast.ts';
import { referenceCases, referenceInput } from '../app/src/lib/domain/reference-cases.ts';
import {
	approveLease,
	computeStatement,
	type LeaseStatement
} from '../app/src/lib/domain/statement.ts';
import { solve } from './solver.mjs';

type Example = {
	inputs: Record<string, number | boolean>;
	// Preserve the original inputs when several examples have the same model values.
	details: object;
	observation: string;
};

function cents(value: number | null) {
	if (value === null || !Number.isSafeInteger(value)) {
		throw new Error(`Expected safe integer cents, got ${value}`);
	}
	return value < 0 ? `(- ${-value})` : String(value);
}

// Pin each input and the observed output in a fresh scope of the same contract
// used by the proof. A single unsatisfiable example is a conformance failure.
function compare(model: string, examples: Example[], count: number, declarations = '') {
	if (examples.length !== count) throw new Error(`${model}: expected ${count} examples`);
	const queries = examples.map(({ inputs, observation }) => {
		const bindings = Object.entries(inputs).map(
			([name, value]) => `(= ${name} ${typeof value === 'boolean' ? value : cents(value)})`
		);
		return `(push 1)
			(assert (and ${bindings.join(' ')} ${observation}))
			(check-sat)
			(pop 1)`;
	});
	solve(
		model,
		[declarations, ...queries].join('\n'),
		examples.map(({ inputs, details, observation }) => ({
			label: `${JSON.stringify({ ...inputs, ...details })} -> ${observation.replace(/\s+/g, ' ')}`,
			expected: 'sat'
		}))
	);
}

function deposit(
	held: number,
	interest: number,
	amounts: number[],
	arrears: number,
	useOffset: boolean
): Example {
	const deducted = amounts.reduce((sum, amount) => sum + amount, 0);
	const inputs = { held, interest, deducted, arrears, useOffset };
	const deductions = amounts.map((amount, i) => ({ amount, label: `Schaden ${i + 1}` }));
	const result = settlementFigures(
		{ held, received: Math.max(held, 0), returned: Math.max(-held, 0), interest: 0, withheld: 0 },
		{ date: '2026-02-15', interest, offsetArrears: useOffset, deductions },
		arrears
	);
	if (!result.ok) return { inputs, details: { amounts }, observation: '(not accepted)' };
	const f = result.figures;
	// The server books the returned items individually. Check non-negativity and sum in Z3.
	const items = f.deductions.map((item) => cents(item.amount));
	const itemChecks = items.length
		? `(= deducted ${cents(f.deducted)} (+ 0 ${items.join(' ')})) ${items.map((item) => `(>= ${item} 0)`).join(' ')}`
		: `(= deducted ${cents(f.deducted)} 0)`;
	return {
		inputs,
		details: { amounts },
		observation: `(and
			(valid ${cents(f.offset)} ${cents(f.payout)} ${cents(f.remaining)})
			(= funds ${cents(f.available)}) (= debt ${cents(f.arrears)})
			${itemChecks} (= interest ${cents(f.newInterest)}))`
	};
}

const deposits: Example[] = [];
const deductions = [
	[],
	[1],
	[2],
	[100],
	[30_000],
	[180_000],
	[181_201],
	[99, 1],
	Array<number>(MAX_DEDUCTIONS).fill(1)
];
for (const held of [-1, 0, 1, 2, 100, 180_000]) {
	for (const interest of [0, 1, 1200]) {
		for (const amounts of deductions) {
			for (const arrears of [-5000, 0, 1, 2, 100, 80_000, 200_000]) {
				for (const useOffset of [false, true]) {
					deposits.push(deposit(held, interest, amounts, arrears, useOffset));
				}
			}
		}
	}
}
deposits.push(deposit(Number.MAX_SAFE_INTEGER - 1, 1, [1, 2], 1, true));
compare('deposit', deposits, 2269);

// Start with a complete lease statement from the public examples. Vary only the
// approval inputs. A missing previous posting denotes a first approval.
const day = '2026-03-01';
const template = computeStatement(referenceInput(referenceCases[0]), { today: day }).leases[0];
function statement(
	balance: number,
	unpaid: number,
	previousPosting: number | undefined,
	leaseKind: LeaseStatement['leaseKind'],
	late: boolean,
	justified: boolean
): Example {
	const lease = {
		...template,
		leaseKind,
		late,
		costsTotal: template.prepaymentsTotal + balance,
		balance,
		unpaidPrepayments: unpaid
	};
	const approved = approveLease(lease, day, { previousPosting, lateApprovalJustified: justified });
	return {
		inputs: {
			balance,
			unpaid,
			previous: previousPosting ?? 0,
			residential: leaseKind === 'residential',
			late,
			justified
		},
		details: { leaseKind, firstApproval: previousPosting === undefined },
		observation: `(and (valid ${cents(approved.posted)} charge)
			(= unpaid ${cents(approved.unpaidPrepayments)}) (= balance ${cents(approved.balance)}))`
	};
}

const statements: Example[] = [];
for (const balance of [-100, -1, 0, 1, 60_000, 80_000]) {
	for (const unpaid of [0, 1, 20_000, 90_000]) {
		for (const previous of [undefined, -10_000, 0, 10_000]) {
			for (const kind of ['residential', 'commercial', 'parking'] as const) {
				for (const late of [false, true]) {
					for (const justified of [false, true]) {
						statements.push(statement(balance, unpaid, previous, kind, late, justified));
					}
				}
			}
		}
	}
}
// approveLease returns the claim only. Leave the corresponding charge symbolic.
compare('statement', statements, 1152, '(declare-const charge Int)');

// Only additional designated money can cover rates. Previously applied FIFO
// payments stay on the original rent until all rates are covered.
const instalments: Example[] = [];
for (const charge of [2, 80_000, Number.MAX_SAFE_INTEGER]) {
	for (const amount of [2, Math.max(2, Math.floor(charge / 2)), charge]) {
		const prior = charge - amount;
		for (const before of [0, Math.floor(prior / 2), prior]) {
			for (const designated of [0, before, before + 1, before + amount - 1, before + amount, charge]) {
				const result = splitDesignation({ amount, designatedAtStart: before }, designated);
				instalments.push({
					inputs: { charge, amount, before, designated },
					details: {},
					observation: `(valid ${cents(result.prior)} ${cents(result.scheduled)})`
				});
			}
		}
	}
}
compare('instalments', instalments, 162);

// Independently specified day counts and thousandths of the annual heating demand.
// Place half the time-based cost in hot water and include both short leases and a full year.
const heating: Example[] = [];
for (const [start, end, days, yearDays, share, measured] of [
	['2025-01-01', '2025-04-30', 120, 365, 530, 63_600],
	['2025-04-01', '2025-04-21', 21, 365, 56, 6_720],
	['2025-05-01', '2025-08-31', 123, 365, 80, 9_600],
	['2025-06-01', '2025-08-31', 92, 365, 40, 4_800],
	['2024-02-01', '2024-02-29', 29, 366, 150, 18_000],
	['2024-01-01', '2024-12-31', 366, 366, 1000, 120_000]
] as const) {
	const year = start.slice(0, 4);
	for (const [consumption, timed] of [[measured, 0], [measured + 1, 12_001], [0, 6_000]]) {
		const heatingSplit = { consumption, hotWater: Math.floor(timed / 2) };
		const basis = prepaymentBasis({
			period: { start: `${year}-01-01`, end: `${year}-12-31` },
			occupancy: { start, end, days },
			lines: [{ heating: true, betrkvItem: 6, amount: consumption + timed, heatingSplit }]
		});
		for (const change of [-1_000_000, -12_000, 0, 6, 12_000]) {
			const { heating: monthly } = projectPrepayments(basis, { priceChange: change });
			heating.push({
				inputs: { consumption, timed, share, days, yearDays, change },
				details: { start, end },
				observation: `(valid ${cents(monthly ?? -1)})`
			});
		}
	}
}
compare('heating-prepayment', heating, 90);

// Annual amounts around zero and the boundary between two whole-euro suggestions.
const estimates: Example[] = [];
const fullYear = { start: '2025-01-01', end: '2025-12-31' };
for (const costs of [-12_000, -100, -1, 0, 1, 1_199, 1_200, 1_201, 120_000]) {
	const basis = prepaymentBasis(
		{
			period: fullYear,
			occupancy: { ...fullYear, days: 365 },
			lines: [{ heating: false, betrkvItem: 1, amount: costs }]
		},
		'flat'
	);
	for (const advances of [0, 180_000]) {
		const row = projectSettlement({ basis, yearlyPrepayments: advances });
		estimates.push({
			inputs: { costs, advances },
			details: {},
			observation: `(valid ${cents(row.balance)} ${cents(row.suggestedPrepayment)})`
		});
	}
}
compare('settlement-prepayment', estimates, 18);
