import type Sqlite from 'better-sqlite3';
import { checkSql, integrityChecks } from './integrity';

// The comparison of the migration rehearsal (scripts/rehearse-migrations.ts): a copy of the hosted
// database is read before and after the new migrations, and every row and value that was there
// before must still be there afterwards, as migrations.spec.ts demands of its synthetic rows. The
// report names tables, columns and counts only, never values, since it goes into a public log.

/** The rows of one table by primary key, each with its values in the order of `columns`. */
interface TableSnapshot {
	columns: string[];
	rows: Map<string, string[]>;
}

/** Every table of a database except SQLite's and the migration bookkeeping. */
export type Snapshot = Map<string, TableSnapshot>;

export const bookkeeping = /^(sqlite_|_cf_|d1_migrations$|__drizzle_migrations$)/;

const quoted = (name: string) => `"${name.replaceAll('"', '""')}"`;

/** Reads every row of every table, as SQL literals (`quote()`), so types count as well. */
export function snapshot(db: Sqlite.Database): Snapshot {
	const result: Snapshot = new Map();
	const tables = db
		.prepare(`select name from sqlite_master where type = 'table' order by name`)
		.pluck()
		.all() as string[];
	for (const table of tables) {
		if (bookkeeping.test(table)) continue;
		const info = db.pragma(`table_info(${quoted(table)})`) as { name: string; pk: number }[];
		const columns = info.map((column) => column.name);
		const keys = info
			.filter((column) => column.pk > 0)
			.sort((a, b) => a.pk - b.pk)
			.map((column) => `quote(${quoted(column.name)})`);
		const key = keys.length > 0 ? keys.join(` || ',' || `) : 'rowid';
		const values = columns.map((column) => `quote(${quoted(column)})`).join(', ');
		const rows = new Map<string, string[]>();
		for (const [id, ...row] of db
			.prepare(`select ${key}, ${values} from ${quoted(table)}`)
			.raw()
			.iterate() as Iterable<string[]>) {
			rows.set(String(id), row);
		}
		result.set(table, { columns, rows });
	}
	return result;
}

export interface Comparison {
	/** Rows or values that were lost or changed and are not among the intended changes. */
	problems: string[];
	/** What the migrations added or dropped as the rules allow, for the log. */
	notes: string[];
}

/**
 * What the migrations did to the rows that were there before. `intended` names the tables
 * (`table`) and columns (`table.column`) a migration is meant to change, such as a backfill that
 * rewrites a column; their changes are notes instead of problems.
 */
export function compareSnapshots(
	before: Snapshot,
	after: Snapshot,
	intended: ReadonlySet<string> = new Set()
): Comparison {
	const problems: string[] = [];
	const notes: string[] = [];
	const report = (name: string, message: string) =>
		(intended.has(name) || intended.has(name.split('.')[0]) ? notes : problems).push(message);
	for (const [table, old] of before) {
		const current = after.get(table);
		if (!current) {
			report(table, `table ${table} is gone with its ${old.rows.size} rows`);
			continue;
		}
		const shared = old.columns
			.map((column, index) => ({ column, index, now: current.columns.indexOf(column) }))
			.filter(({ now }) => now >= 0);
		// A dropped column loses its values just like a deleted row, so it is a problem unless the
		// migration names it as intended (the contract step of MIGRATIONS.md rule 3).
		old.columns.forEach((column, index) => {
			if (current.columns.includes(column)) return;
			const values = [...old.rows.values()].filter((row) => row[index] !== 'NULL').length;
			report(`${table}.${column}`, `column ${table}.${column} was dropped with ${values} values`);
		});
		for (const column of current.columns) {
			if (!old.columns.includes(column)) notes.push(`column ${table}.${column} was added`);
		}
		let lost = 0;
		const changed = new Map<string, number>();
		for (const [id, row] of old.rows) {
			const now = current.rows.get(id);
			if (!now) {
				lost++;
				continue;
			}
			for (const { column, index, now: at } of shared) {
				if (row[index] !== now[at]) changed.set(column, (changed.get(column) ?? 0) + 1);
			}
		}
		if (lost > 0) report(table, `${lost} of ${old.rows.size} rows of ${table} are gone`);
		for (const [column, count] of changed) {
			report(`${table}.${column}`, `${table}.${column} changed in ${count} rows`);
		}
		const added = [...current.rows.keys()].filter((id) => !old.rows.has(id)).length;
		if (added > 0) notes.push(`${added} rows were added to ${table}`);
	}
	for (const table of after.keys()) {
		if (!before.has(table)) notes.push(`table ${table} was added`);
	}
	return { problems, notes };
}

const word = (name: string) => new RegExp(`(^|[^\\w])${name.replace(/[^\w]/g, '\\$&')}($|[^\\w])`);

/**
 * Whether a check failed because a migration changed on purpose what it reads: the rules come
 * from the main branch, while the migrations may drop a table or column that a rule still names.
 * An intended `table.column` matches when the check reads the table and the error names the
 * column; an intended `table` when the error names the table.
 */
export function outdatedCheck(
	query: string,
	error: string,
	intended: ReadonlySet<string>
): boolean {
	return [...intended].some((name) => {
		const [table, column] = name.split('.');
		return column ? word(table).test(query) && word(column).test(error) : word(table).test(error);
	});
}

/**
 * The rules of integrity.ts on a copy, each on its own, so that one rule that cannot run does not
 * hide the others. A rule that fails over an intended change (see outdatedCheck) is a note.
 */
export function checkCopy(
	db: Sqlite.Database,
	intended: ReadonlySet<string> = new Set()
): Comparison {
	const problems: string[] = [];
	const notes: string[] = [];
	for (const row of db.pragma('foreign_key_check') as { table: string; parent: string }[]) {
		problems.push(`${row.table} points at a missing row of ${row.parent}`);
	}
	for (const { problem, query } of integrityChecks()) {
		const text = checkSql(query);
		try {
			const value = Number(db.prepare(text).pluck().get());
			if (value > 0) problems.push(`${value} ${problem}`);
		} catch (cause) {
			const error = cause instanceof Error ? cause.message : String(cause);
			(outdatedCheck(text, error, intended) ? notes : problems).push(
				`the check for ${problem} could not run: ${error}`
			);
		}
	}
	return { problems, notes };
}

/**
 * Parses checkCopy() problem lines into counts keyed by rule or foreign-key pair:
 * - `"N <rule>"` -> key `<rule>`, count `N`
 * - repeated identical lines (e.g. `"<table> points at a missing row of <parent>"`) -> count of occurrences
 */
function countProblems(problems: readonly string[]): Map<string, { count: number; line: string }> {
	const counts = new Map<string, { count: number; line: string }>();
	for (const line of problems) {
		const numbered = /^(\d+) (.+)$/.exec(line);
		const key = numbered ? numbered[2] : line;
		const value = numbered ? Number(numbered[1]) : 1;
		counts.set(key, { count: (counts.get(key)?.count ?? 0) + value, line });
	}
	return counts;
}

/**
 * Problems introduced or worsened by a migration: a rule or foreign-key pair counts as a
 * regression when its violation count increased, while partial fixes (count decreased) pass.
 */
export function rehearsalRegressions(
	before: readonly string[],
	after: readonly string[]
): string[] {
	const prev = countProblems(before);
	const next = countProblems(after);
	const broken: string[] = [];
	for (const [key, { count, line }] of next) {
		const had = prev.get(key)?.count ?? 0;
		if (count <= had) continue;
		broken.push(had > 0 ? `${line} (${count}, was ${had})` : line);
	}
	return broken;
}
