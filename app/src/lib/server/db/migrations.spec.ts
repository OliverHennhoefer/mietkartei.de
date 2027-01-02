import Sqlite from 'better-sqlite3';
import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

// Migrations run on databases with data. Each runs in a transaction with foreign keys on, as the
// migrator and D1 do, so a cascade from dropping a rebuilt table shows here. See
// .github/MIGRATIONS.md.

const folder = 'drizzle';
const files = readdirSync(folder)
	.filter((name) => name.endsWith('.sql'))
	.sort();

function apply(db: Sqlite.Database, file: string) {
	db.transaction(() => {
		for (const statement of readFileSync(`${folder}/${file}`, 'utf8').split(
			'--> statement-breakpoint'
		)) {
			if (statement.trim()) db.exec(statement);
		}
	})();
}

/**
 * Rows (by table) and columns (by `table.column`) a migration was meant to drop. Data loss was
 * acceptable until 2 November 2026; since then a migration keeps every row and value. A column
 * may still be dropped once its values live elsewhere and a release no longer reads it
 * (MIGRATIONS.md rule 3); list it here and in scripts/rehearsal-intended.json.
 */
const intendedLosses: Record<string, string[]> = {
	// The sessions table was created anew: everyone signed in again.
	'0011_session_created_at': ['sessions'],
	'0027_drop_tenant_portal': ['documents.damage_report_id'],
	// The index values were refetched for all accounts at once.
	'0030_global_consumer_price_index': [
		'consumer_price_index.id',
		'consumer_price_index.account_id',
		'consumer_price_index.created_at',
		'consumer_price_index'
	],
	'0035_oauth': ['api_keys'],
	'0043_drop_founder': ['accounts.founder'],
	'0052_service_providers': ['tasks.contractor_id'],
	// Account and role moved into memberships; the focused test below checks that they arrived.
	'0070_memberships': ['users.account_id', 'users.role']
};

type Row = Record<string, unknown>;
type ForeignKey = { table: string; from: string; to: string | null };
type Column = { name: string; type: string; notnull: number };

const quote = (name: string) => `"${name.replaceAll('"', '""')}"`;

function tableNames(db: Sqlite.Database): string[] {
	return db
		.prepare(
			"select name from sqlite_master where type = 'table' and name not like 'sqlite_%' and name not like '__drizzle%'"
		)
		.all()
		.map((row) => (row as { name: string }).name);
}

/**
 * Adds one row to every table, each referencing the row just added to its parent tables and with
 * a distinct value in every other column, so no unique index refuses it. Nullable `_id` columns
 * without a foreign key stay null: a later migration may turn them into one.
 */
function addRows(db: Sqlite.Database, next: () => number) {
	db.transaction(() => {
		const tables = tableNames(db);
		const foreignKeys = new Map(
			tables.map((table) => [table, db.pragma(`foreign_key_list(${quote(table)})`) as ForeignKey[]])
		);
		const latest = new Map<string, Row>();
		const pending = new Set(tables);
		while (pending.size > 0) {
			const ready = [...pending].filter((table) =>
				foreignKeys.get(table)!.every((key) => key.table === table || !pending.has(key.table))
			);
			for (const table of ready.length > 0 ? ready : [[...pending][0]]) {
				pending.delete(table);
				const row: Row = {};
				for (const column of db.pragma(`table_info(${quote(table)})`) as Column[]) {
					const key = foreignKeys.get(table)!.find((key) => key.from === column.name);
					if (key) {
						const parent = key.table === table ? undefined : latest.get(key.table);
						if (parent) row[column.name] = parent[key.to ?? 'id'];
						else if (!column.notnull) row[column.name] = null;
					} else if (column.name.endsWith('_id') && !column.notnull) {
						row[column.name] = null;
					} else {
						const value = next();
						const type = column.type.toLowerCase();
						row[column.name] = type.includes('int')
							? value
							: type.includes('real')
								? value + 0.5
								: `v${value}`;
					}
				}
				const columns = Object.keys(row);
				db.prepare(
					`insert into ${quote(table)} (${columns.map(quote).join(', ')}) values (${columns.map(() => '?').join(', ')})`
				).run(columns.map((column) => row[column]));
				latest.set(table, row);
			}
		}
	})();
}

function snapshot(db: Sqlite.Database) {
	return new Map(
		tableNames(db).map((table) => [
			table,
			{
				columns: (db.pragma(`table_info(${quote(table)})`) as Column[]).map((c) => c.name),
				rows: db
					.prepare(`select * from ${quote(table)}`)
					.raw()
					.all() as unknown[][]
			}
		])
	);
}

function rowsMatchInOrder(
	before: unknown[][],
	after: unknown[][],
	kept: readonly (readonly [number, number])[]
): boolean {
	if (before.length !== after.length) return false;
	for (let r = 0; r < before.length; r++) {
		const oldRow = before[r];
		const newRow = after[r];
		for (const [oldIndex, newIndex] of kept) {
			if (!Object.is(oldRow[oldIndex], newRow[newIndex])) return false;
		}
	}
	return true;
}

/** Tables that lost rows or values, and dropped columns, from `before` to `after`. */
function losses(before: ReturnType<typeof snapshot>, after: ReturnType<typeof snapshot>) {
	const lost: string[] = [];
	for (const [table, old] of before) {
		const current = after.get(table);
		// A dropped or renamed table is a deliberate step the review sees in the migration.
		if (!current) continue;
		// A dropped column loses its values like a deleted row does (MIGRATIONS.md rule 3).
		const kept: [number, number][] = [];
		for (const [oldIndex, column] of old.columns.entries()) {
			const newIndex = current.columns.indexOf(column);
			if (newIndex === -1) lost.push(`${table}.${column}`);
			else kept.push([oldIndex, newIndex]);
		}
		if (rowsMatchInOrder(old.rows, current.rows, kept)) continue;
		const key = (row: unknown[], pick: 0 | 1) =>
			JSON.stringify(kept.map((pair) => row[pair[pick]]));
		const remaining = new Map<string, number>();
		for (const row of current.rows) {
			const k = key(row, 1);
			remaining.set(k, (remaining.get(k) ?? 0) + 1);
		}
		for (const row of old.rows) {
			const k = key(row, 0);
			const count = remaining.get(k) ?? 0;
			if (count === 0) {
				lost.push(table);
				break;
			}
			remaining.set(k, count - 1);
		}
	}
	return lost;
}

describe('the migrations', () => {
	it('are listed in the journal in order, so the migrator of the node target applies each', () => {
		const journal = JSON.parse(readFileSync(`${folder}/meta/_journal.json`, 'utf8')) as {
			entries: { idx: number; when: number; tag: string }[];
		};
		expect(journal.entries.map((entry) => `${entry.tag}.sql`)).toEqual(files);
		journal.entries.forEach((entry, index) => {
			expect(entry.idx).toBe(index);
			expect(entry.tag.startsWith(String(index).padStart(4, '0') + '_')).toBe(true);
			// The node migrator skips a migration older than the last one applied.
			if (index > 0) expect(entry.when).toBeGreaterThan(journal.entries[index - 1].when);
		});
	});

	// Replays every migration in order with rows in every table; grows with the migration count.
	it('keep every row and value of a database that has data in every table', () => {
		const db = new Sqlite(':memory:');
		db.pragma('foreign_keys = ON');
		let counter = 0;
		const next = () => ++counter;
		for (const [index, file] of files.entries()) {
			if (index > 0) addRows(db, next);
			const before = snapshot(db);
			apply(db, file);
			const tag = file.replace(/\.sql$/, '');
			expect({ tag, lost: losses(before, snapshot(db)) }).toEqual({
				tag,
				lost: intendedLosses[tag] ?? []
			});
			expect(db.pragma('foreign_key_check')).toEqual([]);
		}
	}, 30_000);

	it('index every foreign key column, so deleting a parent row needs no table scan', () => {
		const db = new Sqlite(':memory:');
		for (const file of files) apply(db, file);
		const unindexed = tableNames(db).flatMap((table) => {
			const leading = (db.pragma(`index_list(${quote(table)})`) as { name: string }[]).map(
				(index) => (db.pragma(`index_info(${quote(index.name)})`) as { name: string }[])[0]?.name
			);
			return (db.pragma(`foreign_key_list(${quote(table)})`) as ForeignKey[])
				.filter((key) => !leading.includes(key.from))
				.map((key) => `${table}.${key.from}`);
		});
		expect(unindexed).toEqual([]);
	});
});

describe('0028_rent_charge_reversal_link', () => {
	it('keeps a reversal and the charge it reverses', () => {
		const db = new Sqlite(':memory:');
		db.pragma('foreign_keys = ON');
		for (const file of files.filter((name) => name < '0028')) apply(db, file);
		db.exec(`
			insert into accounts (id, name) values ('a', 'A');
			insert into properties (id, account_id, name, street, postal_code, city)
				values ('p', 'a', 'Haus', 'Weg 1', '10115', 'Berlin');
			insert into units (id, account_id, property_id, name, kind) values ('u', 'a', 'p', 'EG', 'apartment');
			insert into leases (id, account_id, unit_id, start_date, base_rent) values ('l', 'a', 'u', '2025-01-01', 1);
			insert into rent_charges (id, account_id, lease_id, period, amount, kind, reference_id)
				values ('charge', 'a', 'l', '2025-01', 100, 'statement_balance', 's');
			insert into rent_charges (id, account_id, lease_id, period, amount, kind, reference_id, reverses_charge_id)
				values ('reversal', 'a', 'l', '2025-01', -100, 'statement_balance', 's2', 'charge');
		`);
		apply(
			db,
			files.find((name) => name.startsWith('0028'))!
		);
		expect(db.prepare('select id from rent_charges order by id').all()).toEqual([
			{ id: 'charge' },
			{ id: 'reversal' }
		]);
		expect(db.pragma('foreign_key_check')).toEqual([]);
		// The reference followed the rename: deleting the charge takes its reversal along.
		db.exec(`delete from rent_charges where id = 'charge'`);
		expect(db.prepare('select id from rent_charges').all()).toEqual([]);
	});
});

describe('0052_service_providers', () => {
	it('renames the Handwerker to Dienstleister and keeps the tasks that name them', () => {
		const db = new Sqlite(':memory:');
		db.pragma('foreign_keys = ON');
		for (const file of files.filter((name) => name < '0052')) apply(db, file);
		db.exec(`
			insert into accounts (id, name) values ('a', 'A');
			insert into contractors (id, account_id, name, trade) values ('c', 'a', 'Wendt', 'Sanitär');
			insert into tasks (id, account_id, title, contractor_id) values ('t', 'a', 'Leck', 'c');
			insert into expenses (id, account_id, date, amount, category, description, task_id)
				values ('e', 'a', '2026-01-01', 100, 'maintenance', 'Rechnung', 't');
		`);
		apply(
			db,
			files.find((name) => name.startsWith('0052'))!
		);
		expect(db.prepare('select id, name, service from service_providers').all()).toEqual([
			{ id: 'c', name: 'Wendt', service: 'Sanitär' }
		]);
		expect(db.prepare('select service_provider_id from tasks').all()).toEqual([
			{ service_provider_id: 'c' }
		]);
		db.exec(`update expenses set service_provider_id = 'c'`);
		expect(db.pragma('foreign_key_check')).toEqual([]);
		// The references followed the rename: an unknown Dienstleister is refused.
		expect(() => db.exec(`update tasks set service_provider_id = 'x'`)).toThrow();
		expect(() => db.exec(`update expenses set service_provider_id = 'x'`)).toThrow();
	});
});

describe('0057_push_channels', () => {
	it('drops the ntfy channels with their history and keeps the others', () => {
		const db = new Sqlite(':memory:');
		db.pragma('foreign_keys = ON');
		for (const file of files.filter((name) => name < '0057')) apply(db, file);
		db.exec(`
			insert into accounts (id, name) values ('a', 'A');
			insert into users (id, account_id, email, password_hash) values ('u', 'a', 'a@example.org', 'x');
			insert into notification_channels (id, account_id, user_id, kind, url, origin)
				values ('mail', 'a', 'u', 'email', null, 'https://app.example.org'),
					('phone', 'a', 'u', 'ntfy', 'https://ntfy.sh/haus', 'https://app.example.org'),
					('hook', 'a', 'u', 'webhook', 'https://n8n.example.de/x', 'https://app.example.org');
			insert into notification_deliveries (id, account_id, user_id, channel_id, summary)
				values ('d1', 'a', 'u', 'mail', '1 neu'), ('d2', 'a', 'u', 'phone', '1 neu');
		`);
		apply(
			db,
			files.find((name) => name.startsWith('0057'))!
		);
		expect(db.prepare('select id, label from notification_channels order by id').all()).toEqual([
			{ id: 'hook', label: null },
			{ id: 'mail', label: null }
		]);
		expect(db.prepare('select id from notification_deliveries').all()).toEqual([{ id: 'd1' }]);
	});
});

describe('0064_contra_accounts', () => {
	it('keeps the matching rules, names them after their unit and lets them name a Gegenkonto', () => {
		const db = new Sqlite(':memory:');
		db.pragma('foreign_keys = ON');
		for (const file of files.filter((name) => name < '0064')) apply(db, file);
		const insert = (table: string, row: Record<string, string | number>) =>
			db
				.prepare(
					`insert into ${table} (${Object.keys(row).join(', ')}) values (${Object.keys(row)
						.map(() => '?')
						.join(', ')})`
				)
				.run(...Object.values(row));
		insert('accounts', { id: 'a', name: 'A' });
		insert('properties', {
			id: 'p',
			account_id: 'a',
			name: 'Haus',
			street: 'Weg 1',
			postal_code: '12345',
			city: 'Ort'
		});
		insert('units', {
			id: 'u',
			account_id: 'a',
			property_id: 'p',
			name: 'EG links',
			kind: 'apartment'
		});
		insert('leases', {
			id: 'l',
			account_id: 'a',
			unit_id: 'u',
			start_date: '2025-01-01',
			base_rent: 60000
		});
		insert('matching_rules', {
			id: 'r',
			account_id: 'a',
			lease_id: 'l',
			field: 'counterpartIban',
			pattern: 'DE12',
			confirmed: 1
		});
		apply(
			db,
			files.find((name) => name.startsWith('0064'))!
		);
		expect(
			db
				.prepare('select id, lease_id, contra_account_id, name, confirmed from matching_rules')
				.all()
		).toEqual([
			{ id: 'r', lease_id: 'l', contra_account_id: null, name: 'Miete EG links', confirmed: 1 }
		]);
		insert('contra_accounts', {
			id: 'c',
			account_id: 'a',
			number: '4403',
			name: 'Wasser',
			kind: 'expense'
		});
		insert('matching_rules', {
			id: 'r2',
			account_id: 'a',
			contra_account_id: 'c',
			field: 'counterpartName',
			pattern: 'Stadtwerke'
		});
		expect(db.pragma('foreign_key_check')).toEqual([]);
		// Deleting the lease still takes its rules along.
		db.exec(`delete from leases where id = 'l'`);
		expect(db.prepare('select id from matching_rules').all()).toEqual([{ id: 'r2' }]);
	});
});

describe('0068_audit_actor_name', () => {
	it('names the log entries of the users that exist, by name or else by email address', () => {
		const db = new Sqlite(':memory:');
		db.pragma('foreign_keys = ON');
		for (const file of files.filter((name) => name < '0068')) apply(db, file);
		db.exec(`
			insert into accounts (id, name) values ('a', 'A');
			insert into users (id, account_id, email, password_hash, name, role)
				values ('owner', 'a', 'o@example.org', 'x', 'Vera Vermieterin', 'owner'),
					('manager', 'a', 'm@example.org', 'x', null, 'manager'),
					('viewer', 'a', 'v@example.org', 'x', ' ', 'viewer');
			insert into audit_log (id, account_id, user_id, entity, entity_id, action, summary)
				values ('e1', 'a', 'owner', 'property', 'p', 'create', 'Objekt angelegt'),
					('e2', 'a', 'manager', 'tenant', 't', 'update', 'Mieter geändert'),
					('e3', 'a', 'viewer', 'account', 'a', 'export', 'Export erstellt'),
					('e4', 'a', null, 'user', 'owner', 'reset', 'Passwort zurückgesetzt');
		`);
		apply(
			db,
			files.find((name) => name.startsWith('0068'))!
		);
		expect(db.prepare('select id, user_id, actor_name from audit_log order by id').all()).toEqual([
			{ id: 'e1', user_id: 'owner', actor_name: 'Vera Vermieterin' },
			{ id: 'e2', user_id: 'manager', actor_name: 'm@example.org' },
			{ id: 'e3', user_id: 'viewer', actor_name: 'v@example.org' },
			{ id: 'e4', user_id: null, actor_name: null }
		]);
	});
});

describe('0069_foreign_keys_without_actions', () => {
	function migrated() {
		const db = new Sqlite(':memory:');
		db.pragma('foreign_keys = ON');
		for (const file of files.filter((name) => name < '0070')) apply(db, file);
		db.exec(`
			insert into accounts (id, name) values ('a', 'A');
			insert into properties (id, account_id, name, street, postal_code, city)
				values ('p', 'a', 'Haus', 'Weg 1', '10115', 'Berlin');
			insert into meters (id, account_id, property_id, kind, unit) values ('m', 'a', 'p', 'heat', 'kWh');
			insert into meter_readings (id, account_id, meter_id, read_at, value)
				values ('r', 'a', 'm', '2026-01-01', 12.5);
		`);
		return db;
	}

	/** A rebuild of `meters` as drizzle-kit writes one, or in the form of MIGRATIONS.md. */
	function rebuildMeters(db: Sqlite.Database, form: 'generated' | 'in place') {
		const definition = (
			db.prepare(`select sql from sqlite_master where name = 'meters'`).get() as {
				sql: string;
			}
		).sql;
		db.transaction(() => {
			db.exec('PRAGMA defer_foreign_keys = on');
			if (form === 'generated') {
				db.exec(definition.replace('CREATE TABLE `meters`', 'CREATE TABLE `__new_meters`'));
				db.exec('INSERT INTO `__new_meters` SELECT * FROM `meters`');
				db.exec('DROP TABLE `meters`');
				db.exec('ALTER TABLE `__new_meters` RENAME TO `meters`');
			} else {
				db.exec('CREATE TABLE `__keep_meters` AS SELECT * FROM `meters`');
				db.exec('DROP TABLE `meters`');
				db.exec(definition);
				db.exec('INSERT INTO `meters` SELECT * FROM `__keep_meters`');
				db.exec('DROP TABLE `__keep_meters`');
			}
		})();
	}

	it('leaves no foreign key with a delete action', () => {
		const db = migrated();
		const actions = tableNames(db).flatMap((table) =>
			(db.pragma(`foreign_key_list(${quote(table)})`) as { on_delete: string }[])
				.map((key) => key.on_delete)
				.filter((action) => action !== 'NO ACTION')
				.map((action) => `${table}: ${action}`)
		);
		expect(actions).toEqual([]);
	});

	it('makes a generated rebuild of a parent table fail instead of deleting its children', () => {
		const db = migrated();
		expect(() => rebuildMeters(db, 'generated')).toThrow(/FOREIGN KEY/);
		expect(db.prepare('select id, value from meter_readings').all()).toEqual([
			{ id: 'r', value: 12.5 }
		]);
	});

	it('keeps the children of a table rebuilt in place', () => {
		const db = migrated();
		rebuildMeters(db, 'in place');
		expect(db.prepare('select id, value from meter_readings').all()).toEqual([
			{ id: 'r', value: 12.5 }
		]);
		expect(db.pragma('foreign_key_check')).toEqual([]);
	});
});

describe('memberships', () => {
	it('moves every user’s account and role into a membership and keeps sessions and codes', () => {
		const migration = files.find((name) => name.endsWith('_memberships.sql'))!;
		const db = new Sqlite(':memory:');
		db.pragma('foreign_keys = ON');
		for (const file of files.filter((name) => name < migration)) apply(db, file);
		db.exec(`
			insert into accounts (id, name) values ('a', 'Familie'), ('b', 'Andere');
			insert into users (id, account_id, email, password_hash, role, name, created_at)
				values ('owner', 'a', 'o@example.org', 'h1', 'owner', 'Oliver', 1000),
					('helper', 'a', 'm@example.org', 'h2', 'manager', null, 2000),
					('reader', 'a', 'v@example.org', 'h3', 'viewer', 'Vera', 3000),
					('other', 'b', 'b@example.org', 'h4', 'owner', null, 4000);
			insert into sessions (id, user_id, expires_at) values ('s1', 'owner', 9000), ('s2', 'other', 9000);
			insert into oauth_clients (id, name, redirect_uris) values ('c', 'Claude', '[]');
			insert into oauth_codes (id, client_id, user_id, scope, redirect_uri, code_challenge, expires_at)
				values ('code', 'c', 'helper', 'read', 'https://example.org/cb', 'x', 9000);
		`);
		apply(db, migration);
		expect(
			db
				.prepare('select user_id, account_id, role, created_at from memberships order by user_id')
				.all()
		).toEqual([
			{ user_id: 'helper', account_id: 'a', role: 'manager', created_at: 2000 },
			{ user_id: 'other', account_id: 'b', role: 'owner', created_at: 4000 },
			{ user_id: 'owner', account_id: 'a', role: 'owner', created_at: 1000 },
			{ user_id: 'reader', account_id: 'a', role: 'viewer', created_at: 3000 }
		]);
		expect(
			db.prepare('select id, email, password_hash, name from users order by id').all()
		).toEqual([
			{ id: 'helper', email: 'm@example.org', password_hash: 'h2', name: null },
			{ id: 'other', email: 'b@example.org', password_hash: 'h4', name: null },
			{ id: 'owner', email: 'o@example.org', password_hash: 'h1', name: 'Oliver' },
			{ id: 'reader', email: 'v@example.org', password_hash: 'h3', name: 'Vera' }
		]);
		expect(db.prepare('select id, user_id, account_id from sessions order by id').all()).toEqual([
			{ id: 's1', user_id: 'owner', account_id: 'a' },
			{ id: 's2', user_id: 'other', account_id: 'b' }
		]);
		expect(db.prepare('select id, user_id, account_id from oauth_codes').all()).toEqual([
			{ id: 'code', user_id: 'helper', account_id: 'a' }
		]);
		expect(() =>
			db.exec(`insert into memberships (user_id, account_id, role) values ('helper', 'b', 'owner')`)
		).toThrow(/UNIQUE/);
		expect(db.pragma('foreign_key_check')).toEqual([]);
	});
});

describe('0071_soft_references_as_foreign_keys', () => {
	it('keeps the links to rows that exist and clears those to rows that are gone', () => {
		const migration = files.find((name) => name.endsWith('_soft_references_as_foreign_keys.sql'))!;
		const db = new Sqlite(':memory:');
		db.pragma('foreign_keys = ON');
		for (const file of files.filter((name) => name < migration)) apply(db, file);
		db.exec(`
			insert into accounts (id, name) values ('a', 'A');
			insert into properties (id, account_id, name, street, postal_code, city)
				values ('p', 'a', 'Haus', 'Weg 1', '10115', 'Berlin');
			insert into units (id, account_id, property_id, name, kind) values ('u', 'a', 'p', 'EG', 'apartment');
			insert into tenants (id, account_id, first_name, last_name) values ('t', 'a', 'Eva', 'Muster');
			insert into leases (id, account_id, unit_id, start_date, base_rent, main_tenant_id)
				values ('l1', 'a', 'u', '2020-01-01', 1, 't'), ('l2', 'a', 'u', '2025-01-01', 1, 'gone');
			insert into operating_cost_statements (id, account_id, property_id, period_start, period_end, version, status, corrects_id)
				values ('s1', 'a', 'p', '2024-01-01', '2024-12-31', 1, 'approved', null),
					('s2', 'a', 'p', '2024-01-01', '2024-12-31', 2, 'draft', 's1'),
					('s3', 'a', 'p', '2023-01-01', '2023-12-31', 1, 'draft', 'gone');
			insert into tasks (id, account_id, title, follow_up_id)
				values ('k1', 'a', 'Rauchmelder', 'k2'), ('k2', 'a', 'Rauchmelder', 'gone');
		`);
		apply(db, migration);
		expect(db.prepare('select id, main_tenant_id from leases order by id').all()).toEqual([
			{ id: 'l1', main_tenant_id: 't' },
			{ id: 'l2', main_tenant_id: null }
		]);
		expect(
			db.prepare('select id, corrects_id from operating_cost_statements order by id').all()
		).toEqual([
			{ id: 's1', corrects_id: null },
			{ id: 's2', corrects_id: 's1' },
			{ id: 's3', corrects_id: null }
		]);
		expect(db.prepare('select id, follow_up_id from tasks order by id').all()).toEqual([
			{ id: 'k1', follow_up_id: 'k2' },
			{ id: 'k2', follow_up_id: null }
		]);
		expect(() => db.exec(`update tasks set follow_up_id = 'nope' where id = 'k1'`)).toThrow(
			/FOREIGN KEY/
		);
	});
});

describe('0080_rule_direction', () => {
	it('gives the rules of a lease the direction incoming and the others both', () => {
		const migration = files.find((name) => name.endsWith('_rule_direction.sql'))!;
		const db = new Sqlite(':memory:');
		db.pragma('foreign_keys = ON');
		for (const file of files.filter((name) => name < migration)) apply(db, file);
		db.exec(`
			insert into accounts (id, name) values ('a', 'A');
			insert into properties (id, account_id, name, street, postal_code, city)
				values ('p', 'a', 'Haus', 'Weg 1', '10115', 'Berlin');
			insert into units (id, account_id, property_id, name, kind) values ('u', 'a', 'p', 'EG', 'apartment');
			insert into leases (id, account_id, unit_id, start_date, base_rent) values ('l', 'a', 'u', '2025-01-01', 1);
			insert into contra_accounts (id, account_id, name, kind) values ('c', 'a', 'Hausordnung', 'expense');
			insert into matching_rules (id, account_id, lease_id, contra_account_id, name, field, pattern, confirmed)
				values ('rent', 'a', 'l', null, 'Miete EG', 'counterpartIban', 'DE02120300000000202051', 1),
					('cost', 'a', null, 'c', 'Hausordnung', 'counterpartName', 'Muster', 1);
		`);
		apply(db, migration);
		expect(
			db.prepare('select id, direction, confirmed from matching_rules order by id').all()
		).toEqual([
			{ id: 'cost', direction: 'both', confirmed: 1 },
			{ id: 'rent', direction: 'incoming', confirmed: 1 }
		]);
	});
});

it('0100 preserves existing recipients and copies a profile IBAN only within its account', () => {
	const db = new Sqlite(':memory:');
	try {
		for (const file of files.filter((name) => name < '0100')) apply(db, file);
		db.exec(`
			INSERT INTO accounts (id, name, landlord_name, iban, bank_name)
			VALUES ('a', 'Konto A', 'Erika', 'de89 3704 0044 0532 0130 00', 'Hausbank'),
			       ('b', 'owner@example.org', null, 'DE89370400440532013000', null),
			       ('c', 'Konto C', null, null, null),
			       ('d', 'Konto D', 'Anna', 'DE02120300000000202051', 'Neue Bank');
			INSERT INTO bank_accounts (id, account_id, name, holder, iban)
			VALUES ('kept', 'a', 'Bestehend', 'Andere', 'DE89370400440532013000');
		`);
		apply(db, '0100_rent_accounts.sql');
		expect(
			db
				.prepare(
					'SELECT account_id, name, holder, iban, from_profile FROM bank_accounts ORDER BY account_id'
				)
				.all()
		).toEqual([
			{
				account_id: 'a',
				name: 'Bestehend',
				holder: 'Andere',
				iban: 'DE89370400440532013000',
				from_profile: 0
			},
			{
				account_id: 'b',
				name: 'Mietkonto',
				holder: '',
				iban: 'DE89370400440532013000',
				from_profile: 1
			},
			{
				account_id: 'd',
				name: 'Neue Bank',
				holder: 'Anna',
				iban: 'DE02120300000000202051',
				from_profile: 1
			}
		]);
		expect(db.prepare("SELECT iban FROM accounts WHERE id = 'a'").get()).toEqual({
			iban: 'de89 3704 0044 0532 0130 00'
		});
		expect(db.pragma('foreign_key_check')).toEqual([]);
	} finally {
		db.close();
	}
});

it('0120 backfills non-empty account sender fields as one default sender profile per account', () => {
	const db = new Sqlite(':memory:');
	try {
		db.pragma('foreign_keys = ON');
		for (const file of files.filter((name) => name < '0120')) apply(db, file);
		db.exec(`
			INSERT INTO accounts (id, name, landlord_name, street, postal_code, city)
			VALUES ('a', 'Konto A', '  Erika Vermieter  ', 'Hauptstraße 1', ' 10115 ', 'Berlin'),
			       ('b', 'Konto B', null, 'Nebenweg 2', null, null),
			       ('c', 'Konto C', '   ', null, '', ' '),
			       ('d', 'Konto D', null, null, null, null);
		`);
		apply(db, '0120_sender_profiles.sql');
		expect(
			db
				.prepare(
					'SELECT account_id, landlord_name, street, postal_code, city, is_default FROM sender_profiles ORDER BY account_id'
				)
				.all()
		).toEqual([
			{
				account_id: 'a',
				landlord_name: 'Erika Vermieter',
				street: 'Hauptstraße 1',
				postal_code: '10115',
				city: 'Berlin',
				is_default: 1
			},
			{
				account_id: 'b',
				landlord_name: null,
				street: 'Nebenweg 2',
				postal_code: null,
				city: null,
				is_default: 1
			}
		]);
		expect(() =>
			db.exec(
				`INSERT INTO sender_profiles (id, account_id, landlord_name, is_default) VALUES ('dup', 'a', 'Second', 1)`
			)
		).toThrow(/UNIQUE/);
		expect(db.pragma('foreign_key_check')).toEqual([]);
	} finally {
		db.close();
	}
});
