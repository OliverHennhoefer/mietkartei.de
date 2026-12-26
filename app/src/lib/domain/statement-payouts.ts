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
 */
export function earlyStatementPayouts<C extends Posting, P extends Payment>(
	charges: readonly C[],
	payments: readonly P[]
): Map<C, P> {
	const payouts = new Map<C, P>();
	const refunds = payments
		.filter((payment) => payment.amount < 0)
		.sort((a, b) => a.date.localeCompare(b.date));
	if (refunds.length === 0) return payouts;
	const reversals = new Map(charges.map((row) => [row.reversesChargeId, row]));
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
	return payouts;
}

/** Only the remaining entries participate in FIFO, both for arrears and paid prepayments. */
export function withoutEarlyPayouts<C extends Posting, P extends Payment>(
	charges: readonly C[],
	payments: readonly P[]
) {
	const payouts = earlyStatementPayouts(charges, payments);
	if (!payouts.size) return { charges, payments };
	const paidOut = new Set(payouts.values());
	return {
		charges: charges.filter((charge) => !payouts.has(charge)),
		payments: payments.filter((payment) => !paidOut.has(payment))
	};
}
