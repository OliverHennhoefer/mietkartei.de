import type Sqlite from 'better-sqlite3';
import { is } from 'drizzle-orm';
import { getTableConfig, SQLiteTable } from 'drizzle-orm/sqlite-core';
import { excludedAuditEntities, excludedTables } from './backup';
import * as schema from './db/schema';

// Restoring one account from a backup of the whole database, for support: a landlord deleted a
// property by mistake, and rolling everyone back with Time Travel is not an answer. From a copy of
// the database at an earlier time (Time Travel restored into a new database, or a weekly copy from
// R2, migrated to the current schema), accountRestoreSql writes the SQL that replaces the
// account's data in the live database with the copy's: every row keeps its id, so documents,
// links and the Mieterportal codes on paper stay valid. The logins of the account stay as they
// are now. scripts/restore-account.ts runs it; .github/MIGRATIONS.md has the steps. It imports
// only the schema, so the script can use it outside the app.

/**
 * Tables of the account that stay as they are in the live database: the users, their memberships
 * and what belongs to a login (sessions, OAuth codes, API keys, calendar feeds, pending e-mail
 * changes and invitations, the Hinweise and their channels). The landlord's data is everything
 * else with an account_id.
 */
const keptTables = new Set([
	'users',
	'memberships',
	'sessions',
	'oauth_codes',
	'api_keys',
	'calendar_feeds',
	'email_changes',
	'invitations',
	'notification_channels',
	'notification_states',
	'notification_deliveries',
	'dismissed_hints'
]);

interface AccountTable {
	name: string;
	/** Columns that point at a user: users of the copy who are gone now become null. */
	userColumns: Set<string>;
	/** Columns that point at another row of the same table. */
	selfColumns: string[];
	/** Tables it points at. */
	parents: Set<string>;
}

/**
 * The tables with rows of an account, parents before children; lease_tenants has no account_id
 * of its own.
 */
function accountTables(): AccountTable[] {
	const tables = new Map<string, AccountTable>();
	for (const table of Object.values(schema)) {
		if (!is(table, SQLiteTable)) continue;
		const config = getTableConfig(table);
		const scoped =
			config.name === 'lease_tenants' ||
			config.columns.some((column) => column.name === 'account_id');
		if (!scoped || config.name === 'accounts') continue;
		const references = config.foreignKeys.map((foreignKey) => {
			const reference = foreignKey.reference();
			return {
				column: reference.columns[0].name,
				parent: getTableConfig(reference.foreignTable).name
			};
		});
		tables.set(config.name, {
			name: config.name,
			userColumns: new Set(references.filter((r) => r.parent === 'users').map((r) => r.column)),
			selfColumns: references.filter((r) => r.parent === config.name).map((r) => r.column),
			parents: new Set(references.map((r) => r.parent).filter((p) => p !== config.name))
		});
	}
	const sorted: AccountTable[] = [];
	const placed = new Set<string>();
	const place = (table: AccountTable) => {
		if (placed.has(table.name)) return;
		placed.add(table.name);
		for (const parent of table.parents) {
			const entry = tables.get(parent);
			if (entry) place(entry);
		}
		sorted.push(table);
	};
	for (const table of tables.values()) place(table);
	return sorted;
}

/** The tables whose rows of the account the restore replaces, parents before children. */
export function replacedTables(): AccountTable[] {
	return accountTables().filter(({ name }) => !keptTables.has(name));
}

const quoted = (name: string) => `"${name.replaceAll('"', '""')}"`;

/** The condition that a row of the table belongs to the account. */
function ofAccount(table: string, accountId: string): string {
	const id = `'${accountId}'`;
	return table === 'lease_tenants'
		? `lease_id in (select id from leases where account_id = ${id})`
		: `account_id = ${id}`;
}

/**
 * The statements that make the account's data in a live database equal to `copy`'s, which has
 * the schema of this version. They delete the account's rows children first and insert the copy's
 * parents first, so they work whether or not the database runs them in one transaction, and they
 * can run again after a failure. What the live database has that the copy lacks is lost: export
 * the account before. `weekly` marks a weekly copy from R2, which leaves out the Mietinteressenten.
 */
export function accountRestoreSql(
	copy: Sqlite.Database,
	accountId: string,
	{ weekly = false }: { weekly?: boolean } = {}
): string[] {
	if (!/^[A-Za-z0-9-]+$/.test(accountId)) throw new Error(`Not an account id: ${accountId}`);
	const exists = copy.prepare('select 1 from accounts where id = ?').get(accountId);
	if (!exists) throw new Error(`The copy has no account ${accountId}`);
	// A weekly copy holds no Mietinteressenten (backup.ts): the live ones stay, with their lines in
	// the log, instead of being replaced by nothing.
	const kept = new Set<string>([...keptTables, ...(weekly ? excludedTables : [])]);
	const tables = accountTables().filter(({ name }) => !kept.has(name));
	const statements = [
		'PRAGMA defer_foreign_keys = on',
		// The files of the account's documents now are noted as discarded, as on deleting them: a
		// document the copy has again keeps its file (the key is the same), one uploaded after the
		// copy loses it TRASH_DAYS later instead of staying in storage for good.
		`INSERT INTO "discarded_files" ("storage_key") SELECT "storage_key" FROM "documents" WHERE account_id = '${accountId}' ON CONFLICT ("storage_key") DO UPDATE SET "discarded_at" = excluded."discarded_at"`
	];
	// No foreign key has a delete action (.github/MIGRATIONS.md), and checks wait for the commit, so
	// the kept rows may point at replaced rows while those are deleted and inserted again.
	for (const { name } of [...tables].reverse()) {
		const keptLines =
			weekly && name === 'audit_log'
				? ` AND entity NOT IN (${excludedAuditEntities.map((entity) => `'${entity}'`).join(', ')})`
				: '';
		statements.push(`DELETE FROM ${quoted(name)} WHERE ${ofAccount(name, accountId)}${keptLines}`);
	}
	for (const table of tables) {
		const columns = (copy.pragma(`table_info(${quoted(table.name)})`) as { name: string }[]).map(
			(column) => column.name
		);
		const values = columns
			.map((column) =>
				table.userColumns.has(column)
					? // The user may be gone by now; the reference then becomes null, as on deleting them.
						`'(select id from users where id = ' || quote(${quoted(column)}) || ')'`
					: `quote(${quoted(column)})`
			)
			.join(` || ', ' || `);
		const rows = copy
			.prepare(
				`select ${table.selfColumns.map((c) => `${quoted(c)} as "self:${c}", `).join('')}id_value, ${values} as row
				from (select *, ${columns.includes('id') ? 'id' : 'rowid'} as id_value from ${quoted(table.name)})
				where ${ofAccount(table.name, accountId)}`
			)
			.all() as Record<string, string>[];
		const insert = `INSERT INTO ${quoted(table.name)} (${columns.map(quoted).join(', ')}) VALUES `;
		for (const row of parentsFirst(rows, table.selfColumns)) {
			statements.push(`${insert}(${row.row})`);
		}
	}
	if (weekly) {
		// The live Mietinteressenten stay, but the tenants and units they point at are now the copy's.
		// What the copy lacks is treated as if it had been deleted (db/dependents.ts): an applicant's
		// link to a tenant created after the copy is cleared, and a letting of a unit created after
		// the copy goes with its applicants. Otherwise the deferred checks would fail the commit.
		const id = `'${accountId}'`;
		const orphanedLettings = `SELECT id FROM "lettings" WHERE account_id = ${id} AND unit_id NOT IN (SELECT id FROM "units")`;
		statements.push(
			`UPDATE "applicants" SET tenant_id = NULL WHERE account_id = ${id} AND tenant_id NOT IN (SELECT id FROM "tenants")`,
			`DELETE FROM "applicants" WHERE account_id = ${id} AND letting_id IN (${orphanedLettings})`,
			`DELETE FROM "viewing_slots" WHERE account_id = ${id} AND letting_id IN (${orphanedLettings})`,
			`DELETE FROM "lettings" WHERE id IN (${orphanedLettings})`
		);
	}
	return statements;
}

/** Rows that point at another row of their table after that row (a reversal after its charge). */
function parentsFirst(rows: Record<string, string>[], selfColumns: string[]) {
	if (selfColumns.length === 0) return rows;
	const byId = new Map(rows.map((row) => [row.id_value, row]));
	const sorted: Record<string, string>[] = [];
	const placed = new Set<string>();
	const place = (row: Record<string, string>, path: Set<string>) => {
		if (placed.has(row.id_value) || path.has(row.id_value)) return;
		path.add(row.id_value);
		for (const column of selfColumns) {
			const parent = byId.get(row[`self:${column}`]);
			if (parent) place(parent, path);
		}
		placed.add(row.id_value);
		sorted.push(row);
	};
	for (const row of rows) place(row, new Set());
	return sorted;
}
