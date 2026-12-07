import { getTableColumns, sql, type SQL, type Table } from 'drizzle-orm';
import type { BatchItem } from 'drizzle-orm/batch';
import type { SQLiteInsertValue, SQLiteTable } from 'drizzle-orm/sqlite-core';
import type { Database } from './index';

// D1 has no interactive transactions, only `batch`, which runs statements atomically. better-sqlite3
// has no `batch`, but its statements run synchronously, so a transaction can run the same list.

type Statement = BatchItem<'sqlite'>;

const deferForeignKeys = sql`PRAGMA defer_foreign_keys = on`;

/**
 * Runs all statements atomically on either driver. Statements are built on `db` as usual. The
 * foreign keys are checked once at the end, so a batch may delete a parent before its children
 * (see deleteWithDependents).
 */
export async function runBatch(db: Database, statements: Statement[]): Promise<void> {
	if (statements.length === 0) return;
	if ('batch' in db && typeof db.batch === 'function') {
		await (db.batch as (items: [Statement, ...Statement[]]) => Promise<unknown>)([
			db.run(deferForeignKeys) as Statement,
			...statements
		]);
		return;
	}
	const sync = db as unknown as { transaction(fn: () => void): void; run(query: SQL): unknown };
	sync.transaction(() => {
		sync.run(deferForeignKeys);
		for (const statement of statements) (statement as unknown as { run(): unknown }).run();
	});
}

/**
 * D1 allows at most 100 bound parameters per statement, so bulk inserts are split into groups of
 * `size` rows. Use `rowsPerStatement(table)` for the size of an insert.
 */
export function chunk<T>(items: readonly T[], size: number): T[][] {
	const groups: T[][] = [];
	for (let index = 0; index < items.length; index += size) {
		groups.push(items.slice(index, index + size));
	}
	return groups;
}

/**
 * How many rows one `insert(table).values([...])` may carry: every column is bound, including
 * the `id` default (generated in JS), so rows × columns must stay below 100.
 */
export function rowsPerStatement(table: Table): number {
	return Math.max(1, Math.floor(100 / Object.keys(getTableColumns(table)).length));
}

/** Builds chunked `db.insert(table).values(...)` statements respecting D1's 100-parameter limit. */
export function insertInChunks<T extends SQLiteTable>(
	db: Database,
	table: T,
	rows: readonly SQLiteInsertValue<T>[]
) {
	return chunk(rows, rowsPerStatement(table)).map((group) => db.insert(table).values(group));
}

/**
 * Splits a list of ids for `inArray`, which binds one parameter per id: for the statements of a
 * batch. Reads go through selectInChunks.
 */
export function chunkIds<T>(ids: readonly T[]): T[][] {
	return chunk(ids, 90);
}

/**
 * Runs `query` once per group of ids (chunkIds), the groups side by side, and concatenates their
 * rows; no query at all without ids.
 */
export async function selectInChunks<I, T>(
	ids: readonly I[],
	query: (ids: I[]) => Promise<T[]>
): Promise<T[]> {
	const groups = await Promise.all(chunkIds(ids).map((group) => query(group)));
	return groups.flat();
}
