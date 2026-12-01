import Sqlite from 'better-sqlite3';
import { describe, expect, it } from 'vitest';
import { compareSnapshots, snapshot } from './rehearsal';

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
	it('accepts added tables, columns and rows and dropped columns as notes', () => {
		const db = database();
		const before = snapshot(db);
		db.exec(`
			alter table parents add column note text;
			alter table links drop column kind;
			insert into parents (id, name, amount) values ('p3', 'Lea', 1);
			create table extra (id text primary key);
		`);
		expect(compareSnapshots(before, snapshot(db))).toEqual({
			problems: [],
			notes: [
				'column links.kind was dropped',
				'column parents.note was added',
				'1 rows were added to parents',
				'table extra was added'
			]
		});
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
