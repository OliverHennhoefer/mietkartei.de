import { addDays, type IsoDate } from '../dates';
import type { RentChargeKind } from '../server/db/schema';
import { DUE_DAYS } from './statement';

type Payment = { date: IsoDate; amount: number };
type Posting = {
	id: string;
	kind: RentChargeKind;
	amount: number;
	dueDate: IsoDate | null;
	referenceId: string | null;
	reversesChargeId: string | null;
};

/**
 * One lease at a time. An approved statement credit can be paid out before its due date.
 * Match the exact amount, as the bank suggestion does, only from approval through the due
 * date. Pair oldest first and use each payment once. Recomputing from the bookings also
 * handles existing payments, edits and undo without changing the approved statement.
 * Keep all postings for the ledger, but return only unsettled entries for FIFO.
 */
export function reconcileStatementCredits<C extends Posting, P extends Payment>(
	charges: readonly C[],
	payments: readonly P[]
) {
	const payouts = new Map<C, P>();
	const refunds = payments
		.filter((payment) => payment.amount < 0)
		.sort((a, b) => a.date.localeCompare(b.date));
	const reversals = new Map<string, C>();
	for (const row of charges) if (row.reversesChargeId) reversals.set(row.reversesChargeId, row);
	if (!refunds.length && !reversals.size) return { payouts, charges, payments };
	const cancelled = new Set<C>();
	const priorByCorrection = new Map<string, { amount: number; approvedOn: IsoDate }>();
	const credits = charges
		.filter(
			(charge): charge is C & { dueDate: IsoDate } =>
				charge.kind === 'statement_balance' &&
				charge.amount < 0 &&
				charge.dueDate !== null &&
				charge.reversesChargeId === null
		)
		.sort((a, b) => a.dueDate.localeCompare(b.dueDate));
	for (const credit of credits) {
		// A correction reverses and reposts every lease, even when only a neighbour's
		// bill changed. An unchanged credit keeps its original approval date.
		const previous = credit.referenceId ? priorByCorrection.get(credit.referenceId) : undefined;
		const approvedOn =
			previous?.amount === credit.amount ? previous.approvedOn : addDays(credit.dueDate, -DUE_DAYS);
		const reversal = reversals.get(credit.id);
		if (reversal) {
			// A fully cancelled credit would otherwise pay down older rent and
			// leave its reversal as a new debt with a later due date.
			if (reversal.amount === -credit.amount && reversal.dueDate === credit.dueDate) {
				cancelled.add(credit);
				cancelled.add(reversal);
			}
			if (reversal.referenceId) {
				priorByCorrection.set(reversal.referenceId, { amount: credit.amount, approvedOn });
			}
			continue;
		}
		const index = refunds.findIndex(
			(refund) =>
				refund.amount === credit.amount &&
				refund.date >= approvedOn &&
				refund.date <= credit.dueDate
		);
		if (index >= 0) payouts.set(credit, refunds.splice(index, 1)[0]);
	}
	const paidOut = new Set(payouts.values());
	return {
		payouts,
		charges: charges.filter((charge) => !cancelled.has(charge) && !payouts.has(charge)),
		payments: payments.filter((payment) => !paidOut.has(payment))
	};
}
