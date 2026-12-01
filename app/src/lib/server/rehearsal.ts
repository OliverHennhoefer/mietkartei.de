import type Sqlite from 'better-sqlite3';

// The comparison of the migration rehearsal (scripts/rehearse-migrations.ts): a copy of the hosted
// database is read before and after the new migrations, and every row and value that was there
// before must still be there afterwards, as migrations.spec.ts demands of its synthetic rows. The
// report names tables, columns and counts only, never values, since it goes into a public log.

/**
 * The tables (`table`) and columns (`table.column`) a migration is meant to change, by its file
 * name, such as a backfill that rewrites a column. The rehearsal reports their changes as notes
 * instead of failing. Never a way to let a migration lose data: since 2 November 2026 that is not
 * allowed at all (.github/MIGRATIONS.md).
 */
export const intendedChanges: Record<string, string[]> = {};

/** The rows of one table by primary key, each with its values in the order of `columns`. */
interface TableSnapshot {
	columns: string[];
	rows: Map<string, string[]>;
}

/** Every table of a database except SQLite's and the migration bookkeeping. */
export type Snapshot = Map<string, TableSnapshot>;

const bookkeeping = /^(sqlite_|_cf_|d1_migrations$|__drizzle_migrations$)/;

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
		for (const column of old.columns) {
			if (!current.columns.includes(column)) notes.push(`column ${table}.${column} was dropped`);
		}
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
