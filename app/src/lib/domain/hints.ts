// Only stable IDs, dates, codes and raw values. No labels, links or formatted amounts.
// Tuples have a fixed order in JSON, including after a statement is frozen and read back.
export type HintFact = string | number | boolean | null | readonly HintFact[];
export type HintIdentity = readonly [rule: string, ...facts: HintFact[]];

/** Unordered rows must not depend on database order or the runtime's locale. */
export function factSet(rows: readonly HintFact[]): string[] {
	return rows.map((row) => JSON.stringify(row)).sort();
}
