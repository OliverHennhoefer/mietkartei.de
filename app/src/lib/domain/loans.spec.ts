import { expect, it } from 'vitest';
import { balanceAt, loanTotals } from './loans';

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
});
it('counts only disbursed principal and withholds an incomplete projection', () => {
	const future = { ...loan, disbursementDate: '2025-01-01' };
	expect(loanTotals([loan, loan, future], '2024-02-29')).toEqual({
		principal: 20000000,
		remaining: 19930000,
		repaid: 70000
	});
	expect(loanTotals([loan, { ...loan, fixedUntilDate: '2024-02-01' }], '2024-03-31')).toEqual({
		principal: 20000000,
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
		remaining: 9965000,
		repaid: 1235000
	});
});
