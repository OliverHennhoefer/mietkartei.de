import Sqlite from 'better-sqlite3';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { isRowLine, keepBackupLine } from './backup';

// Lines as `wrangler d1 export` writes them.
const audit = (entity: string, summary = "'Mieter Erika Muster angelegt'") =>
	`INSERT INTO "audit_log" ("id","account_id","user_id","created_at","entity","entity_id","action","summary") VALUES('l1','a1',NULL,1794676145979,'${entity}','x','create',${summary});`;

describe('keepBackupLine', () => {
	it('leaves out the rows of lettings and applicants but keeps their schema', () => {
		expect(
			keepBackupLine(
				`INSERT INTO "applicants" ("id","account_id","first_name") VALUES('p1','a1','Miriam');`
			)
		).toBe(false);
		expect(keepBackupLine(`INSERT INTO "lettings" ("id") VALUES('l1');`)).toBe(false);
		expect(keepBackupLine(`INSERT INTO "viewing_slots" ("id") VALUES('v1');`)).toBe(false);
		expect(keepBackupLine(`INSERT INTO viewing_slots VALUES ('v1');`)).toBe(false);
		expect(() => keepBackupLine(`INSERT INTO "audit_log" VALUES('l1','a1');`)).toThrow(
			'cannot be read'
		);
		expect(keepBackupLine('CREATE TABLE `applicants` (')).toBe(true);
		expect(
			keepBackupLine('CREATE INDEX `applicants_account_id_idx` ON `applicants` (`account_id`);')
		).toBe(true);
		expect(keepBackupLine(`INSERT INTO "accounts" ("id","name") VALUES('a1','Konto');`)).toBe(true);
		expect(keepBackupLine('PRAGMA defer_foreign_keys=TRUE;')).toBe(true);
		expect(keepBackupLine('')).toBe(true);
	});

	it('leaves out the log lines of applicants and keeps all others', () => {
		expect(keepBackupLine(audit('applicant'))).toBe(false);
		expect(
			keepBackupLine(
				audit('applicant', "replace('Zeile\\nmit Umbruch, und ''Quote''','\\n',char(10))")
			)
		).toBe(false);
		expect(keepBackupLine(audit('tenant'))).toBe(true);
		expect(keepBackupLine(audit('letting'))).toBe(true);
		// A quote in an earlier value does not shift the columns.
		expect(
			keepBackupLine(
				`INSERT INTO "audit_log" ("id","account_id","entity","summary") VALUES('it''s','a1','applicant','x');`
			)
		).toBe(false);
		// An expression before the entity, as the export writes a name with a line break, is one value.
		expect(
			keepBackupLine(
				`INSERT INTO "audit_log" ("id","actor_name","entity","summary") VALUES('l1',replace('Erika\\nMuster, Bonn','\\n',char(10)),'applicant','x');`
			)
		).toBe(false);
		expect(
			keepBackupLine(
				`INSERT INTO "audit_log" ("id","account_id","entity") VALUES(x'00','a1','applicant');`
			)
		).toBe(false);
		expect(keepBackupLine(`INSERT INTO "audit_log" ("id","account_id") VALUES('l1','a1');`)).toBe(
			true
		);
		// A line whose entity cannot be read stops the copy rather than slip through.
		expect(() => keepBackupLine(`INSERT INTO "audit_log" ("id","entity") VALUES('l1`)).toThrow(
			'cannot be read'
		);
		expect(() =>
			keepBackupLine(`INSERT INTO "audit_log" ("id","entity") VALUES('l1',lower('APPLICANT'));`)
		).toThrow('cannot be read');
	});
});

describe('the weekly copy', () => {
	// As the export of the hosted database has it for a rebuilt table such as users: it comes after
	// a table that refers to it, so its rows cannot go in before it exists.
	const exported = [
		'PRAGMA defer_foreign_keys=TRUE;',
		'CREATE TABLE "memberships" ("user_id" text NOT NULL REFERENCES "users"("id"));',
		`INSERT INTO "memberships" ("user_id") VALUES('u1');`,
		'CREATE TABLE "users" ("id" text PRIMARY KEY NOT NULL);',
		`INSERT INTO "users" ("id") VALUES('u1');`,
		`INSERT INTO "applicants" ("id") VALUES('i1');`,
		'CREATE TABLE "logs" ("id" integer PRIMARY KEY AUTOINCREMENT);',
		'INSERT INTO "logs" ("id") VALUES(7);',
		// At the end, the export sets the counters of the AUTOINCREMENT tables afresh.
		'DELETE FROM sqlite_sequence;',
		`INSERT INTO "sqlite_sequence" VALUES('logs',7);`
	].join('\n');

	const load = (sql: string) => {
		const db = new Sqlite(':memory:');
		db.pragma('foreign_keys = on');
		try {
			// D1 imports a file as one batch, in which the deferred foreign keys hold until the end.
			db.exec(`BEGIN;\n${sql}\nCOMMIT;`);
			return [
				db.prepare('select count(*) from memberships').pluck().get(),
				db.prepare('select count(*) from sqlite_sequence').pluck().get()
			];
		} finally {
			db.close();
		}
	};

	it('holds the whole schema before the rows, so D1 can import it', () => {
		expect(() => load(exported)).toThrow('no such table: main.users');
		const directory = mkdtempSync(join(tmpdir(), 'backup-'));
		try {
			writeFileSync(join(directory, 'export.sql'), exported);
			execFileSync(process.execPath, [
				'scripts/filter-backup.ts',
				join(directory, 'export.sql'),
				join(directory, 'copy.sql')
			]);
			const copy = readFileSync(join(directory, 'copy.sql'), 'utf8');
			expect(copy.split('\n').filter((line) => line.startsWith('INSERT'))).toEqual([
				`INSERT INTO "memberships" ("user_id") VALUES('u1');`,
				`INSERT INTO "users" ("id") VALUES('u1');`,
				'INSERT INTO "logs" ("id") VALUES(7);',
				`INSERT INTO "sqlite_sequence" VALUES('logs',7);`
			]);
			// The counters are cleared after the rows, as in the export, so each is there once.
			expect(load(copy)).toEqual([1, 1]);
			expect(existsSync(join(directory, 'copy.sql.rows'))).toBe(false);
		} finally {
			rmSync(directory, { recursive: true, force: true });
		}
	});

	it('counts every INSERT as a row and nothing else', () => {
		expect(isRowLine(`INSERT INTO "users" ("id") VALUES('u1');`)).toBe(true);
		expect(isRowLine('CREATE TABLE "users" ("id" text);')).toBe(false);
		expect(isRowLine('PRAGMA defer_foreign_keys=TRUE;')).toBe(false);
		expect(isRowLine('DELETE FROM sqlite_sequence;')).toBe(true);
	});
});
