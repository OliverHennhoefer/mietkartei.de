/** A total is provisional even if the lease under review adds zero cents. */
export type ArrearsSummary = {
	overdue: number;
	instalmentReviewHref: string | null;
};

export function instalmentReviewHref(leaseId: string): string {
	return `/vertraege/${encodeURIComponent(leaseId)}/mietkonto#ratenvereinbarung`;
}

/** Multiple affected leases are all visible in the arrears filter, including ended leases. */
export function arrearsSummary(
	balances: readonly { leaseId: string; overdue: number; instalmentReview?: boolean }[]
): ArrearsSummary {
	let overdue = 0;
	let review: string | null = null;
	for (const balance of balances) {
		overdue += balance.overdue;
		if (balance.instalmentReview)
			review = review ? '/mietkonto?filter=rueckstaende' : instalmentReviewHref(balance.leaseId);
	}
	return { overdue, instalmentReviewHref: review };
}
