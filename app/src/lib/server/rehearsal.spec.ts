import Sqlite from 'better-sqlite3';
import { describe, expect, it } from 'vitest';
import { createSqliteDatabase } from './db/sqlite';
import {
	checkCopy,
	compareSnapshots,
	outdatedCheck,
	rehearsalRegressions,
	snapshot
} from './rehearsal';

/** An empty database with the schema of the migrations. */
const migrated = () =>
	(createSqliteDatabase(':memory:') as unknown as { $client: Sqlite.Database }).$client;

function database() {
	const db = new Sqlite(':memory:');
	db.exec(`
		create table d1_migrations (id integer primary key, name text);
		create table parents (id text primary key, name text, amount integer);
		create table links (a text, b text, kind text, primary key (a, b));
		insert into d1_migrations (name) values ('0000_init.sql');
		insert into parents values ('p1', 'Erika', 1250), ('p2', 'Max', 800);
		insert into links values ('p1', 'p2', 'main');
	`);
	return db;
}

describe('compareSnapshots', () => {
	it('accepts added tables, columns and rows and intended dropped columns as notes', () => {
		const db = database();
		const before = snapshot(db);
		db.exec(`
			alter table parents add column note text;
			alter table links drop column kind;
			insert into parents (id, name, amount) values ('p3', 'Lea', 1);
			create table extra (id text primary key);
		`);
		expect(compareSnapshots(before, snapshot(db), new Set(['links.kind']))).toEqual({
			problems: [],
			notes: [
				'column links.kind was dropped with 1 values',
				'column parents.note was added',
				'1 rows were added to parents',
				'table extra was added'
			]
		});
	});

	it('reports a dropped column that is not intended, as it loses its values', () => {
		const db = database();
		const before = snapshot(db);
		db.exec(`alter table links drop column kind;`);
		expect(compareSnapshots(before, snapshot(db)).problems).toEqual([
			'column links.kind was dropped with 1 values'
		]);
	});

	it('reports lost rows, lost tables and changed values, with counts and no values', () => {
		const db = database();
		const before = snapshot(db);
		db.exec(`
			delete from parents where id = 'p2';
			update parents set amount = '12,50';
			drop table links;
		`);
		const { problems } = compareSnapshots(before, snapshot(db));
		expect(problems).toEqual([
			'table links is gone with its 1 rows',
			'1 of 2 rows of parents are gone',
			'parents.amount changed in 1 rows'
		]);
		expect(problems.join()).not.toMatch(/Erika|1250|12,50/);
	});

	it('takes a value of another type as a change', () => {
		const db = database();
		const before = snapshot(db);
		db.exec(`update parents set name = cast(name as blob) where id = 'p1'`);
		expect(compareSnapshots(before, snapshot(db)).problems).toEqual([
			'parents.name changed in 1 rows'
		]);
	});

	it('leaves out the migration bookkeeping', () => {
		const db = database();
		const before = snapshot(db);
		db.exec(`insert into d1_migrations (name) values ('0001_next.sql')`);
		expect([...before.keys()]).toEqual(['links', 'parents']);
		expect(compareSnapshots(before, snapshot(db))).toEqual({ problems: [], notes: [] });
	});

	it('turns the changes a migration intends into notes', () => {
		const db = database();
		const before = snapshot(db);
		db.exec(`update parents set amount = amount * 100; delete from links;`);
		expect(compareSnapshots(before, snapshot(db), new Set(['parents.amount', 'links']))).toEqual({
			problems: [],
			notes: ['1 of 1 rows of links are gone', 'parents.amount changed in 2 rows']
		});
	});
});

describe('outdatedCheck', () => {
	const query =
		'select count(*) as value from "sessions" child join "users" parent on parent.id = child.user_id';
	it('matches a dropped column of a table the check reads', () => {
		expect(
			outdatedCheck(query, 'no such column: parent.account_id', new Set(['users.account_id']))
		).toBe(true);
		expect(
			outdatedCheck(query, 'no such column: parent.account_id', new Set(['leases.account_id']))
		).toBe(false);
		expect(
			outdatedCheck(query, 'no such column: parent.account_ids', new Set(['users.account_id']))
		).toBe(false);
	});

	it('matches a dropped table by the error', () => {
		expect(outdatedCheck(query, 'no such table: sessions', new Set(['sessions']))).toBe(true);
		expect(outdatedCheck(query, 'no such table: sessions', new Set(['oauth_codes']))).toBe(false);
	});
});

describe('checkCopy', () => {
	it('runs every rule and keeps a rule broken by an intended change as a note', () => {
		const db = migrated();
		expect(checkCopy(db)).toEqual({ problems: [], notes: [] });
		db.exec('drop table audit_log');
		const plain = checkCopy(db);
		expect(plain.notes).toEqual([]);
		expect(plain.problems).toContainEqual(
			expect.stringMatching(/could not run: no such table: audit_log/)
		);
		const intended = checkCopy(db, new Set(['audit_log']));
		expect(intended.problems).toEqual([]);
		expect(intended.notes.length).toBe(plain.problems.length);
	});

	it('reports rows that break a rule and references to missing rows', () => {
		const db = migrated();
		db.pragma('foreign_keys = off');
		db.exec(`insert into audit_log (id, account_id, user_id, entity, entity_id, action, summary)
			values ('a1', 'missing', 'gone', 'lease', 'l1', 'create', '')`);
		const { problems } = checkCopy(db);
		expect(problems).toContain('1 log entries of a user do not keep the user’s name');
		expect(problems).toContainEqual(
			expect.stringMatching(/^audit_log points at a missing row of /)
		);
	});
});

describe('rehearsalRegressions', () => {
	it('flags increased foreign-key or rule counts and accepts unchanged or improved counts', () => {
		const fk = 'leases points at a missing row of units';
		expect(rehearsalRegressions([fk], [fk, fk, fk])).toEqual([`${fk} (3, was 1)`]);
		expect(rehearsalRegressions(['2 broken rules'], ['1 broken rules'])).toEqual([]);
		expect(rehearsalRegressions(['1 broken rules'], ['1 broken rules'])).toEqual([]);
		expect(rehearsalRegressions(['1 broken rules'], ['3 broken rules'])).toEqual([
			'3 broken rules (3, was 1)'
		]);
		expect(rehearsalRegressions([], ['1 new problem'])).toEqual(['1 new problem']);
	});
});
