import { describe, expect, it } from 'vitest';
import { reconcileStatementCredits } from './statement-payouts';

const credit = {
	id: 'credit',
	kind: 'statement_balance' as const,
	amount: -654,
	referenceId: 'original',
	reversesChargeId: null,
	dueDate: '2027-01-02'
};
const payout = { date: '2026-12-19', amount: -654 };

describe('reconcileStatementCredits', () => {
	it('nets a late delivery and its correction against their own claim before allocating payments', () => {
		const debit = { ...credit, id: 'debit', amount: 45000 };
		const reversal = { ...credit, id: 'storno', amount: -15000, reversesChargeId: debit.id };
		const restore = { ...credit, id: 'restore', amount: 15000, reversesChargeId: reversal.id };
		expect(reconcileStatementCredits([debit, reversal], []).charges).toEqual([
			{ ...debit, amount: 30000 }
		]);
		expect(reconcileStatementCredits([restore, debit, reversal], []).charges).toEqual([debit]);
		expect(reconcileStatementCredits([debit, { ...reversal, amount: -45000 }], []).charges).toEqual(
			[]
		);
	});

	it('matches a protected credit after late delivery and ignores all superseded amounts', () => {
		const debit = { ...credit, id: 'first', amount: 3776 };
		const late = { ...credit, id: 'late', amount: -14343, reversesChargeId: debit.id };
		const paid = { ...payout, amount: -10567 };
		const settled = reconcileStatementCredits([debit, late], [paid]);
		expect(settled.charges).toEqual([]);
		expect(settled.payments).toEqual([]);
		expect(settled.payouts.get(debit)).toBe(paid);
		expect(settled.payouts.get(late)).toBe(paid);
		const restore = { ...credit, id: 'again', amount: 14343, reversesChargeId: late.id };
		const next = {
			...credit,
			id: 'next',
			referenceId: 'successor',
			amount: -3776,
			reversesChargeId: debit.id
		};
		expect(reconcileStatementCredits([next, late, restore, debit], []).charges).toEqual([]);
	});
	it('matches the exact amount from approval through the due date, across years', () => {
		for (const date of ['2026-12-03', '2026-12-19', '2027-01-02']) {
			const payment = { ...payout, date };
			expect(reconcileStatementCredits([credit], [payment]).payouts.get(credit)).toBe(payment);
		}
		const others = [
			{ ...payout, date: '2026-12-02' },
			{ ...payout, date: '2027-01-03' },
			{ ...payout, amount: -653 },
			{ ...payout, amount: 654 }
		];
		expect(reconcileStatementCredits([credit], others).payouts.size).toBe(0);
	});

	it('removes a fully reversed credit from FIFO without consuming a refund', () => {
		const reversed = { ...credit, id: 'old' };
		const reversal = { ...credit, id: 'reversal', amount: 654, reversesChargeId: 'old' };
		const charges = [
			reversed,
			reversal,
			{ ...credit, id: 'cancel-debit', reversesChargeId: 'debit' },
			{ ...credit, id: 'adjustment', kind: 'adjustment' as const },
			{ ...credit, id: 'undated', dueDate: null }
		];
		expect(reconcileStatementCredits(charges, [payout])).toEqual({
			payouts: new Map(),
			charges: charges.slice(2),
			payments: [payout]
		});
		expect(reconcileStatementCredits(charges, []).charges).toEqual(charges.slice(2));
	});

	it('does not carry a payout over to a changed amount or an unrelated statement', () => {
		const reversal = {
			...credit,
			id: 'undo',
			referenceId: 'corrected',
			amount: 654,
			reversesChargeId: credit.id
		};
		const later = { ...credit, id: 'new', referenceId: 'corrected', dueDate: '2027-01-25' };
		const changed = { ...later, amount: -700 };
		const unrelated = { ...later, referenceId: 'other' };
		expect(
			reconcileStatementCredits(
				[credit, reversal, changed, unrelated],
				[payout, { ...payout, amount: -700 }]
			).payouts.size
		).toBe(0);
	});

	it('pairs oldest first and never consumes the same credit or refund twice', () => {
		const laterCredit = { ...credit, id: 'later', dueDate: '2027-01-10' };
		const laterRefund = { ...payout, date: '2026-12-23' };
		expect(reconcileStatementCredits([laterCredit, credit], [payout])).toMatchObject({
			charges: [laterCredit],
			payments: []
		});
		expect(reconcileStatementCredits([credit], [laterRefund, payout])).toMatchObject({
			charges: [],
			payments: [laterRefund]
		});
	});
});
