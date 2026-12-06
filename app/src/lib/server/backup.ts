// What the weekly copy of the hosted database leaves out (see .github/workflows/backup.yml).
// Mietinteressenten have a deletion deadline of their own (the DSK allows at most six months after
// the Absage), so their lettings with the viewing slots, their answers and the log lines that name them stay out of the
// copies, which R2 keeps for 12 weeks. D1 Time Travel still covers them for 30 days.
//
// `wrangler d1 export` writes one statement per line: newlines inside a value come out as
// replace('…\n…','\n',char(10)), so dropping a line drops exactly one row. Kept is everything
// else, including the schema, so a restored copy has the tables and its migrations stay in step.
//
// The export lists each table's CREATE TABLE and then its rows, in the order the tables were
// created. A table rebuilt by a later migration (such as tenants or users) thus comes after tables
// that refer to it, and D1, which checks foreign keys, refuses their rows on import with "no such
// table". Every weekly copy before 5 December 2026 had that problem.
// The copy therefore holds the whole schema first and the rows after it (isRowLine).

/** The tables whose rows stay out of the weekly copy; their schema stays in. */
export const excludedTables = ['applicants', 'lettings', 'viewing_slots'] as const;

/** The audit entities whose log lines stay out of the weekly copy. */
export const excludedAuditEntities = ['applicant'] as const;

const insert =
	/^INSERT INTO (?:"([^"]+)"|([A-Za-z_][A-Za-z0-9_]*))(?:\s*\(([^)]*)\))?\s+VALUES\s*\(/i;

/**
 * The leading values of a VALUES list, split at the commas outside strings and parentheses, so an
 * expression such as replace('…','\n',char(10)) counts as one value. A plain string comes back
 * unquoted, NULL as null and anything else as `{ expression }`. Undefined when the list ends
 * before `count` values.
 */
function leadingValues(
	values: string,
	count: number
): (string | null | { expression: string })[] | undefined {
	const result: (string | null | { expression: string })[] = [];
	let start = 0;
	let depth = 0;
	let index = 0;
	while (result.length < count) {
		if (index >= values.length) return undefined;
		const char = values[index];
		if (char === "'") {
			const end = values.indexOf("'", index + 1);
			if (end === -1) return undefined;
			// A doubled quote inside a string is read as the end of one string and the start of the next.
			index = end + 1;
			continue;
		}
		if (char === '(') depth++;
		if (char === ')') depth--;
		if ((char === ',' && depth === 0) || depth < 0) {
			result.push(value(values.slice(start, index).trim()));
			start = index + 1;
		}
		index++;
	}
	return result;
}

function value(text: string): string | null | { expression: string } {
	if (/^NULL$/i.test(text)) return null;
	if (/^'(?:[^']|'')*'$/.test(text)) return text.slice(1, -1).replaceAll("''", "'");
	return { expression: text };
}

/**
 * Whether a line of the export belongs to the rows, which the copy puts after the whole schema.
 * That includes the export's clearing of the AUTOINCREMENT counters before it sets them, which has
 * to stay after the rows: inserting them sets the counters again, and they would be there twice.
 */
export function isRowLine(line: string): boolean {
	return line.startsWith('INSERT INTO ') || line === 'DELETE FROM sqlite_sequence;';
}

/** Whether a line of the export goes into the weekly copy. */
export function keepBackupLine(line: string): boolean {
	const match = insert.exec(line);
	if (!match) return true;
	const prefix = match[0];
	const table = match[1] ?? match[2];
	const columnList = match[3];
	if ((excludedTables as readonly string[]).includes(table)) return false;
	if (table !== 'audit_log') return true;
	if (!columnList) {
		throw new Error(`The columns of a line of audit_log cannot be read: ${line.slice(0, 80)}`);
	}
	const columns = columnList.split(',').map((column) => column.trim().replace(/^"|"$/g, ''));
	const position = columns.indexOf('entity');
	if (position === -1) return true;
	const entity = leadingValues(line.slice(prefix.length), position + 1)?.[position];
	// A log line whose entity cannot be read might be one of an applicant: the copy is not written
	// rather than written with it.
	if (entity === undefined || (entity !== null && typeof entity !== 'string')) {
		throw new Error(`The entity of a line of audit_log cannot be read: ${line.slice(0, 80)}`);
	}
	return !(excludedAuditEntities as readonly string[]).includes(entity ?? '');
}
