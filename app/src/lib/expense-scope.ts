// The scope select of the expense forms, shared by the pages in the browser; it imports nothing
// from the server modules. Its values are `property:<id>`, `unit:<id>` or PORTFOLIO_SCOPE; ''
// means nothing chosen yet, which the form refuses.

/** The select value of an expense for the portfolio as a whole, in no Anlage V. */
export const PORTFOLIO_SCOPE = 'portfolio';

/**
 * The scope a new expense starts with: the property when the account has only one, so it lands in
 * that property's Anlage V; otherwise none, so the landlord picks one rather than booking to the
 * whole portfolio, which no Anlage V holds, by default.
 */
export function initialScope(groups: readonly { options: readonly { value: string }[] }[]): string {
	return groups.length === 1 ? (groups[0].options[0]?.value ?? '') : '';
}
