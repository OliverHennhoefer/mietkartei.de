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

type LinkedPosting = Pick<Posting, 'id' | 'referenceId' | 'reversesChargeId' | 'amount'>;

/**
 * A delivery correction appends another reversal within the same statement.
 * A successor uses its own reference to cancel the remaining amount. Keep its
 * reference so an unchanged credit can still be matched to an earlier payout.
 * Group by charge id, even when several leases share the statement.
 */
export function statementPostings<C extends LinkedPosting>(rows: readonly C[]) {
	const byId = new Map(rows.map((row) => [row.id, row]));
	const adjustments = new Map<string, C[]>();
	for (const row of rows) {
		const parent = row.reversesChargeId && byId.get(row.reversesChargeId);
		if (!parent) continue;
		const entries = adjustments.get(parent.id) ?? [];
		entries.push(row);
		adjustments.set(parent.id, entries);
	}
	return rows
		.filter((row) => !row.reversesChargeId || !byId.has(row.reversesChargeId))
		.map((root) => {
			const entries = [root];
			let amount = root.amount;
			let successor: C | undefined;
			for (const entry of entries) {
				for (const adjustment of adjustments.get(entry.id) ?? []) {
					if (adjustment.referenceId !== root.referenceId) {
						successor = adjustment;
					} else {
						amount += adjustment.amount;
						entries.push(adjustment);
					}
				}
			}
			return { root, entries, amount, successor };
		});
}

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
	if (!refunds.length && !charges.some((row) => row.reversesChargeId))
		return { payouts, charges, payments };
	const postings = statementPostings(charges);
	const priorByCorrection = new Map<string, { amount: number; approvedOn: IsoDate }>();
	const credits = postings
		.filter(
			({ root, amount }) =>
				root.kind === 'statement_balance' &&
				amount < 0 &&
				root.dueDate !== null &&
				!root.reversesChargeId
		)
		.sort((a, b) => a.root.dueDate!.localeCompare(b.root.dueDate!));
	for (const { root, entries, amount, successor } of credits) {
		// A correction reposts every lease, even when only a neighbour's bill changed.
		const previous = root.referenceId ? priorByCorrection.get(root.referenceId) : undefined;
		const dueDate = root.dueDate!;
		const approvedOn =
			previous?.amount === amount ? previous.approvedOn : addDays(dueDate, -DUE_DAYS);
		if (successor) {
			if (successor.referenceId)
				priorByCorrection.set(successor.referenceId, { amount, approvedOn });
			continue;
		}
		const index = refunds.findIndex(
			(refund) => refund.amount === amount && refund.date >= approvedOn && refund.date <= dueDate
		);
		if (index < 0) continue;
		const [paid] = refunds.splice(index, 1);
		for (const entry of entries) payouts.set(entry, paid);
	}
	// A cancelled posting must never pay down unrelated older rent.
	const paidOut = new Set(payouts.values());
	return {
		payouts,
		charges: postings.flatMap(({ root, amount, successor }) => {
			if (payouts.has(root)) return [];
			const net = amount + (successor?.amount ?? 0);
			return net === 0 ? [] : [net === root.amount ? root : { ...root, amount: net }];
		}),
		payments: payments.filter((payment) => !paidOut.has(payment))
	};
}
