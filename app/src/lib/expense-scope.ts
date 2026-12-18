// The scope select of the expense forms, shared by the pages in the browser; it imports nothing
// from the server modules.

/**
 * The scope a new expense starts with: the property when the account has only one, so it lands in
 * that property's Anlage V; otherwise none, the whole portfolio.
 */
export function initialScope(groups: readonly { options: readonly { value: string }[] }[]): string {
	return groups.length === 1 ? (groups[0].options[0]?.value ?? '') : '';
}
