import { expect, it } from 'vitest';
import { balanceAt, loanChains, loanStatus, loanTotals } from './loans';

const loan = {
	bank: 'Bank A',
	principal: 10000000,
	disbursementDate: '2024-01-31',
	annualRate: 3,
	payment: 60000,
	fixedUntilDate: '2034-01-31',
	leadMonths: 6
};
it('keeps the original payment day, rounds interest per month and stops at payoff', () => {
	expect(balanceAt(loan, '2024-01-01')).toBeNull();
	expect(balanceAt(loan, '2024-02-28')).toBe(10000000);
	expect(balanceAt(loan, '2024-02-29')).toBe(9965000);
	expect(balanceAt(loan, '2024-03-30')).toBe(9965000);
	expect(balanceAt(loan, '2024-03-31')).toBe(9929913);
	expect(balanceAt({ ...loan, annualRate: 0, payment: 6000000 }, '2024-03-31')).toBe(0);
	expect(balanceAt({ ...loan, payment: 25000 }, '2034-01-31')).toBe(10000000);
	expect(balanceAt(loan, '2034-02-01')).toBeNull();
	expect(balanceAt({ ...loan, settledDate: '2024-03-15' }, '2024-03-14')).toBe(9965000);
	expect(balanceAt({ ...loan, settledDate: '2024-03-15' }, '2024-03-15')).toBe(0);
});
it('counts only disbursed principal and withholds an incomplete projection', () => {
	const future = { ...loan, disbursementDate: '2025-01-01' };
	expect(loanTotals([loan, loan, future], '2024-02-29')).toEqual({
		principal: 20000000,
		currentPrincipal: 20000000,
		refinancingPrincipal: 0,
		remaining: 19930000,
		repaid: 70000
	});
	expect(loanTotals([loan, { ...loan, fixedUntilDate: '2024-02-01' }], '2024-03-31')).toEqual({
		principal: 20000000,
		currentPrincipal: 20000000,
		refinancingPrincipal: 0,
		remaining: null,
		repaid: null
	});
});

it('keeps a fully repaid loan at zero after fixation alongside active loans', () => {
	const repaid = {
		...loan,
		principal: 1200000,
		annualRate: 0,
		payment: 100000,
		disbursementDate: '2023-02-01',
		fixedUntilDate: '2024-02-01'
	};
	expect(balanceAt(repaid, '2024-02-01')).toBe(0);
	expect(balanceAt(repaid, '2024-02-29')).toBe(0);
	expect(loanTotals([repaid, loan], '2024-02-29')).toEqual({
		principal: 11200000,
		currentPrincipal: 10000000,
		refinancingPrincipal: 0,
		remaining: 9965000,
		repaid: 1235000
	});
});

it('chains Anschlussfinanzierungen without double-counting principal and evaluates by date', () => {
	const original = {
		id: 'loan-1',
		bank: 'Sparkasse',
		principal: 15000000,
		disbursementDate: '2016-01-01',
		annualRate: 1.55,
		payment: 46300,
		fixedUntilDate: '2026-01-01',
		leadMonths: 6
	};
	const followup = {
		id: 'loan-2',
		bank: 'Sparkasse',
		principal: 11500000,
		disbursementDate: '2026-01-01',
		annualRate: 3.26,
		payment: 60000,
		fixedUntilDate: '2031-01-01',
		leadMonths: 6,
		replacesLoanId: 'loan-1'
	};
	const third = {
		id: 'loan-3',
		bank: 'ING',
		principal: 9000000,
		disbursementDate: '2031-01-01',
		annualRate: 3.5,
		payment: 65000,
		fixedUntilDate: '2036-01-01',
		leadMonths: 6,
		replacesLoanId: 'loan-2'
	};

	expect(loanChains([third, original, followup]).map((c) => c.map((l) => l.id))).toEqual([
		['loan-1', 'loan-2', 'loan-3']
	]);

	// Historical evaluation during the first fixation period ignores the future refinancing.
	const historical = loanTotals([original, followup], '2020-01-01');
	expect(historical.principal).toBe(15000000);
	expect(historical.currentPrincipal).toBe(15000000);
	expect(historical.refinancingPrincipal).toBe(0);
	expect(historical.remaining).toBe(balanceAt(original, '2020-01-01'));
	expect(historical.repaid).toBe(15000000 - historical.remaining!);

	// On the refinancing start date: original principal stays 150k, remaining is 115k, repaid is 35k.
	expect(loanTotals([original, followup], '2026-01-01')).toEqual({
		principal: 15000000,
		currentPrincipal: 11500000,
		refinancingPrincipal: 11500000,
		remaining: 11500000,
		repaid: 3500000
	});

	// During the Anschlussfinanzierung: no 265k double count and remaining balance is known.
	const duringFollowup = loanTotals([original, followup], '2026-06-01');
	const expectedRemaining = balanceAt(followup, '2026-06-01')!;
	expect(duringFollowup).toEqual({
		principal: 15000000,
		currentPrincipal: 11500000,
		refinancingPrincipal: 11500000,
		remaining: expectedRemaining,
		repaid: 15000000 - expectedRemaining
	});

	// Across a third financing period.
	const duringThird = loanTotals([original, followup, third], '2031-03-01');
	const thirdRemaining = balanceAt(third, '2031-03-01')!;
	expect(duringThird).toEqual({
		principal: 15000000,
		currentPrincipal: 9000000,
		refinancingPrincipal: 9000000,
		remaining: thirdRemaining,
		repaid: 15000000 - thirdRemaining
	});
});

it('handles two parallel loans with separate Anschlussfinanzierungen and early settlement', () => {
	const kfw1 = {
		id: 'kfw-1',
		bank: 'KfW',
		principal: 5000000,
		disbursementDate: '2016-01-01',
		annualRate: 1.0,
		payment: 20000,
		fixedUntilDate: '2026-01-01',
		leadMonths: 6
	};
	const kfw2 = {
		id: 'kfw-2',
		bank: 'KfW',
		principal: 3000000,
		disbursementDate: '2026-01-01',
		annualRate: 3.0,
		payment: 25000,
		fixedUntilDate: '2031-01-01',
		leadMonths: 6,
		replacesLoanId: 'kfw-1'
	};
	const bank1 = {
		id: 'bank-1',
		bank: 'Hausbank',
		principal: 15000000,
		disbursementDate: '2016-01-01',
		annualRate: 1.55,
		payment: 46300,
		fixedUntilDate: '2026-01-01',
		leadMonths: 6
	};
	const bank2 = {
		id: 'bank-2',
		bank: 'Hausbank',
		principal: 11500000,
		disbursementDate: '2026-01-01',
		annualRate: 3.26,
		payment: 60000,
		fixedUntilDate: '2031-01-01',
		leadMonths: 6,
		replacesLoanId: 'bank-1'
	};
	expect(loanTotals([kfw1, kfw2, bank1, bank2], '2026-01-01')).toEqual({
		principal: 20000000,
		currentPrincipal: 14500000,
		refinancingPrincipal: 14500000,
		remaining: 14500000,
		repaid: 5500000
	});

	// Settling KfW early brings its remaining balance to zero while preserving total principal.
	const settledKfw = { ...kfw1, settledDate: '2024-06-01' };
	expect(loanTotals([settledKfw, bank1, bank2], '2026-01-01')).toEqual({
		principal: 20000000,
		currentPrincipal: 11500000,
		refinancingPrincipal: 11500000,
		remaining: 11500000,
		repaid: 8500000
	});
});

it('counts only the open follow-up when an interest-only loan is refinanced at face value', () => {
	const original = { ...loan, id: 'first', payment: 25000 };
	const followup = {
		...loan,
		id: 'next',
		replacesLoanId: original.id,
		disbursementDate: original.fixedUntilDate,
		fixedUntilDate: '2044-01-31',
		settledDate: '2035-01-31'
	};
	const parallel = { ...loan, principal: 5000000, fixedUntilDate: '2044-01-31', payment: 12500 };
	const plans = [original, followup, parallel];
	expect(loanTotals(plans, '2034-01-31')).toMatchObject({
		principal: 15000000,
		currentPrincipal: 15000000,
		refinancingPrincipal: 10000000
	});
	expect(loanTotals(plans, '2035-01-31')).toMatchObject({
		principal: 15000000,
		currentPrincipal: 5000000,
		refinancingPrincipal: 0
	});
});

it('derives loan statuses accurately without settling a loan on fixation expiry alone', () => {
	const original = {
		...loan,
		disbursementDate: '2016-01-01',
		fixedUntilDate: '2026-01-01'
	};
	const followup = {
		...loan,
		disbursementDate: '2026-03-01',
		fixedUntilDate: '2031-03-01'
	};
	expect(loanStatus(original, undefined, '2015-12-31')).toBe('upcoming');
	expect(loanStatus(original, undefined, '2020-01-01')).toBe('active');
	expect(loanStatus(original, undefined, '2026-02-01')).toBe('fixation_ended');
	expect(loanStatus(original, followup, '2025-12-01')).toBe('active');
	expect(loanStatus(original, followup, '2026-02-01')).toBe('fixation_ended');
	expect(loanStatus(original, followup, '2026-03-01')).toBe('refinanced');
	expect(loanStatus({ ...original, settledDate: '2022-05-01' }, undefined, '2022-04-30')).toBe(
		'active'
	);
	expect(loanStatus({ ...original, settledDate: '2022-05-01' }, undefined, '2022-05-01')).toBe(
		'settled'
	);
	expect(
		loanStatus(
			{ ...original, principal: 1200000, annualRate: 0, payment: 100000 },
			undefined,
			'2026-02-01'
		)
	).toBe('repaid');
});

it('keeps every loan when grouping malformed cyclic references', () => {
	const a = { ...loan, id: 'a', replacesLoanId: 'b' };
	const b = { ...loan, id: 'b', replacesLoanId: 'a' };
	expect(loanChains([a, b]).map((chain) => chain.map((row) => row.id))).toEqual([['a', 'b']]);
});
