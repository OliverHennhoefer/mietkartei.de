import { describe, expect, it } from 'vitest';
import { earlyStatementPayouts, withoutEarlyPayouts } from './statement-payouts';

const credit = {
	id: 'credit',
	kind: 'statement_balance' as const,
	amount: -654,
	reversesChargeId: null,
	dueDate: '2027-01-02'
};
const payout = { date: '2026-12-19', amount: -654 };

describe('earlyStatementPayouts', () => {
	it('matches the exact amount from approval through the due date, across years', () => {
		for (const date of ['2026-12-03', '2026-12-19', '2027-01-02']) {
			const payment = { ...payout, date };
			expect(earlyStatementPayouts([credit], [payment]).get(credit)).toBe(payment);
		}
		const others = [
			{ ...payout, date: '2026-12-02' },
			{ ...payout, date: '2027-01-03' },
			{ ...payout, amount: -653 },
			{ ...payout, amount: 654 }
		];
		expect(earlyStatementPayouts([credit], others).size).toBe(0);
	});

	it('leaves corrections, reversed credits, manual adjustments and undated charges alone', () => {
		const reversed = { ...credit, id: 'old' };
		const reversal = { ...credit, id: 'reversal', amount: 654, reversesChargeId: 'old' };
		const charges = [
			reversed,
			reversal,
			{ ...credit, id: 'cancel-debit', reversesChargeId: 'debit' },
			{ ...credit, id: 'adjustment', kind: 'adjustment' as const },
			{ ...credit, id: 'undated', dueDate: null }
		];
		expect(earlyStatementPayouts(charges, [payout]).size).toBe(0);
	});

	it('pairs oldest first and never consumes the same credit or refund twice', () => {
		const laterCredit = { ...credit, id: 'later', dueDate: '2027-01-10' };
		const laterRefund = { ...payout, date: '2026-12-23' };
		expect(withoutEarlyPayouts([laterCredit, credit], [payout])).toEqual({
			charges: [laterCredit],
			payments: []
		});
		expect(withoutEarlyPayouts([credit], [laterRefund, payout])).toEqual({
			charges: [],
			payments: [laterRefund]
		});
	});
});
