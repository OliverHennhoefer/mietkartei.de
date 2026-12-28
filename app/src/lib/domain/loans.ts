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
};

export const monthlyInterest = (balance: number, annualRate: number) =>
	Math.round((balance * annualRate) / 1200);

/** No assumptions about refinancing. Use the original payout day even after a short month. */
export function balanceAt(loan: Loan, date: IsoDate): number | null {
	if (date < loan.disbursementDate) return null;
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

/** Never present an incomplete balance as a total. A future loan has not been paid out yet. */
export function loanTotals(loans: Loan[], date: IsoDate) {
	let principal = 0,
		remaining = 0;
	let known = true;
	for (const loan of loans) {
		if (loan.disbursementDate > date) continue;
		principal += loan.principal;
		const balance = balanceAt(loan, date);
		if (balance === null) known = false;
		else remaining += balance;
	}
	return {
		principal,
		remaining: known ? remaining : null,
		repaid: known ? principal - remaining : null
	};
}
