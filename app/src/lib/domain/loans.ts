import { addMonths, type IsoDate } from '../dates';

/** Fixed-rate annuity, paid monthly in arrears. All amounts are cents, annualRate is a percentage. */
export type Loan = {
	bank: string;
	principal: number;
	disbursementDate: IsoDate;
	annualRate: number;
	payment: number;
	fixedUntilDate: IsoDate;
	leadMonths: number;
	replacesLoanId?: string | null;
	settledDate?: IsoDate | null;
};

export type LoanStatus =
	'upcoming' | 'active' | 'refinanced' | 'repaid' | 'settled' | 'fixation_ended';

export const monthlyInterest = (balance: number, annualRate: number) =>
	Math.round((balance * annualRate) / 1200);

/** No assumptions about refinancing. Use the original payout day even after a short month. */
export function balanceAt(loan: Loan, date: IsoDate): number | null {
	if (date < loan.disbursementDate) return null;
	if (loan.settledDate && date >= loan.settledDate) return 0;
	const asOf = date > loan.fixedUntilDate ? loan.fixedUntilDate : date;
	const [year, month] = asOf.split('-').map(Number);
	const [firstYear, firstMonth] = loan.disbursementDate.split('-').map(Number);
	let payments = (year - firstYear) * 12 + month - firstMonth;
	if (addMonths(loan.disbursementDate, payments) > asOf) payments--;
	let balance = loan.principal;
	for (let i = 0; i < payments && balance > 0; i++) {
		const paid = loan.payment - monthlyInterest(balance, loan.annualRate);
		if (paid <= 0) break;
		balance = Math.max(0, balance - paid);
	}
	// A paid-off loan stays at zero. Only a balance requiring refinancing is unknown.
	return date > loan.fixedUntilDate && balance > 0 ? null : balance;
}

/** Derived status of a single loan period as of `date`. Fixation expiry alone does not settle it. */
export function loanStatus(
	loan: Loan,
	successor: Pick<Loan, 'disbursementDate'> | undefined,
	date: IsoDate
): LoanStatus {
	if (date < loan.disbursementDate) return 'upcoming';
	if (successor && date >= successor.disbursementDate) return 'refinanced';
	if (loan.settledDate && date >= loan.settledDate) return 'settled';
	const balance = balanceAt(loan, date);
	if (balance === 0) return 'repaid';
	if (balance === null) return 'fixation_ended';
	return 'active';
}

/**
 * Groups loans into chronological financing chains (root -> Anschlussfinanzierung -> ...).
 * Loans without an `id` or whose predecessor is absent form standalone chains.
 */
export function loanChains<T extends Loan & { id?: string }>(loans: readonly T[]): T[][] {
	const indexById = new Map<string, number>();
	for (const [index, loan] of loans.entries()) {
		if (loan.id) indexById.set(loan.id, index);
	}
	const successorOf = new Map<string, number>();
	for (const [index, loan] of loans.entries()) {
		if (
			loan.replacesLoanId &&
			indexById.has(loan.replacesLoanId) &&
			loan.replacesLoanId !== loan.id
		) {
			successorOf.set(loan.replacesLoanId, index);
		}
	}
	const visited = new Set<number>();
	const chains: T[][] = [];
	const walk = (startIndex: number) => {
		const chain: T[] = [];
		let currentIndex: number | undefined = startIndex;
		while (currentIndex !== undefined && !visited.has(currentIndex)) {
			visited.add(currentIndex);
			const current: T = loans[currentIndex];
			chain.push(current);
			currentIndex = current.id ? successorOf.get(current.id) : undefined;
		}
		if (chain.length > 0) chains.push(chain);
	};
	for (const [index, loan] of loans.entries()) {
		if (
			!loan.replacesLoanId ||
			!indexById.has(loan.replacesLoanId) ||
			loan.replacesLoanId === loan.id
		) {
			walk(index);
		}
	}
	for (let index = 0; index < loans.length; index++) {
		if (!visited.has(index)) walk(index);
	}
	return chains;
}

/**
 * Financing totals as of `date`. Each financing chain counts its original principal once (from its
 * first disbursed loan). The current principal covers open periods only, with the amount from
 * follow-up loans tracked separately. Never present an incomplete balance as a total.
 */
export function loanTotals(loans: readonly (Loan & { id?: string })[], date: IsoDate) {
	let principal = 0,
		currentPrincipal = 0,
		refinancingPrincipal = 0,
		remaining = 0;
	let known = true;
	for (const chain of loanChains(loans)) {
		const disbursed = chain.filter((loan) => loan.disbursementDate <= date);
		if (disbursed.length === 0) continue;
		const root = disbursed[0];
		const current = disbursed[disbursed.length - 1];
		principal += root.principal;
		const balance = balanceAt(current, date);
		// Expired fixation leaves the loan open with an unknown balance until payoff or refinancing.
		if (balance === 0) continue;
		currentPrincipal += current.principal;
		if (disbursed.length > 1) refinancingPrincipal += current.principal;
		if (balance === null) known = false;
		else remaining += balance;
	}
	return {
		principal,
		currentPrincipal,
		refinancingPrincipal,
		remaining: known ? remaining : null,
		repaid: known ? Math.max(0, principal - remaining) : null
	};
}
