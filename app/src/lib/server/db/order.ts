/**
 * Orders rows of a self-referencing table so every referenced parent row comes before the rows
 * that refer to it (e.g., a rent charge before its reversal). Cycles are broken without looping.
 */
export function orderParentsFirst<Row, Id>(
	rows: Row[],
	idOf: (row: Row) => Id,
	parentIdsOf: (row: Row) => Iterable<Id>
): Row[] {
	const byId = new Map(rows.map((row) => [idOf(row), row]));
	const sorted: Row[] = [];
	const placed = new Set<Id>();
	const place = (row: Row, path: Set<Id>) => {
		const id = idOf(row);
		if (placed.has(id) || path.has(id)) return;
		path.add(id);
		for (const parentId of parentIdsOf(row)) {
			const parent = byId.get(parentId);
			if (parent) place(parent, path);
		}
		placed.add(id);
		sorted.push(row);
	};
	for (const row of rows) place(row, new Set());
	return sorted;
}
