import Sqlite from 'better-sqlite3';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { backUpDaily, backUpDatabase, keptDailyBackups } from './daily-backup';
import { createSqliteDatabase } from './sqlite';

const env = vi.hoisted(() => ({ BACKUP_DIR: '', DATA_DIR: '' }));
vi.mock('$app/env/private', async (original) => ({
	...(await original<Record<string, unknown>>()),
	get BACKUP_DIR() {
		return env.BACKUP_DIR;
	},
	get DATA_DIR() {
		return env.DATA_DIR;
	}
}));

let root: string;
let client: Sqlite.Database;

beforeEach(async () => {
	root = await mkdtemp(join(tmpdir(), 'mietkartei-daily-'));
	client = new Sqlite(join(root, 'mietkartei.db'));
	client.exec(`create table notes (text text); insert into notes values ('Zählerstand');
		create table documents (storage_key text); create table discarded_files (storage_key text)`);
});

afterEach(async () => {
	client.close();
	env.BACKUP_DIR = '';
	env.DATA_DIR = '';
	await rm(root, { recursive: true, force: true });
});

const day = (date: string) => new Date(`${date}T03:00:00Z`);
const backup = (now: Date) => ({
	databasePath: join(root, 'mietkartei.db'),
	documentsDirectory: join(root, 'documents'),
	backupDirectory: join(root, 'backups'),
	now
});

describe('backUpDaily', () => {
	it('writes one consistent copy a day and keeps the last seven', () => {
		mkdirSync(join(root, 'backups'));
		// A snapshot taken before a migration is not a daily copy and stays.
		writeFileSync(join(root, 'backups', 'mietkartei-before-0076_heated_area.db'), '');
		expect(backUpDaily(client, backup(day('2026-12-01')))).toBe(1);
		expect(backUpDaily(client, backup(day('2026-12-01')))).toBe(0);
		const copy = new Sqlite(join(root, 'backups', 'mietkartei-2026-12-01.db'), { readonly: true });
		expect(copy.prepare('select text from notes').all()).toEqual([{ text: 'Zählerstand' }]);
		copy.close();
		for (let date = 2; date <= 10; date += 1) {
			backUpDaily(client, backup(day(`2026-12-${String(date).padStart(2, '0')}`)));
		}
		const files = readdirSync(join(root, 'backups')).filter((file) => file.endsWith('.db'));
		expect(files.filter((file) => /\d{4}-\d{2}-\d{2}/.test(file))).toHaveLength(keptDailyBackups);
		expect(files).toContain('mietkartei-before-0076_heated_area.db');
		expect(files).toContain('mietkartei-2026-12-10.db');
		expect(files).not.toContain('mietkartei-2026-12-03.db');
	});

	it('mirrors the documents: new and changed files in, files the database forgot out', () => {
		const documents = join(root, 'documents', 'a');
		mkdirSync(documents, { recursive: true });
		writeFileSync(join(documents, 'eins'), 'Mietvertrag');
		writeFileSync(join(documents, 'zwei'), 'Rechnung');
		backUpDaily(client, backup(day('2026-12-01')));
		const mirror = join(root, 'backups', 'documents', 'a');
		expect(readdirSync(mirror).sort()).toEqual(['eins', 'zwei']);
		writeFileSync(join(documents, 'eins'), 'Mietvertrag, unterschrieben');
		writeFileSync(join(documents, 'drei'), 'Protokoll');
		rmSync(join(documents, 'zwei'));
		backUpDaily(client, backup(day('2026-12-02')));
		expect(readdirSync(mirror).sort()).toEqual(['drei', 'eins']);
		// A file gone from the source whose document still exists, or was deleted less than 30 days
		// ago, is lost there, not deleted: the mirror keeps it, with its content type.
		client.exec(
			`insert into documents values ('a/eins'); insert into discarded_files values ('a/drei')`
		);
		writeFileSync(join(documents, 'eins.type'), 'application/pdf');
		backUpDaily(client, backup(day('2026-12-03')));
		rmSync(join(root, 'documents', 'a'), { recursive: true });
		mkdirSync(join(root, 'documents', 'b'), { recursive: true });
		backUpDaily(client, backup(day('2026-12-04')));
		expect(readdirSync(mirror).sort()).toEqual(['drei', 'eins', 'eins.type']);
		client.exec(`delete from discarded_files`);
		backUpDaily(client, backup(day('2026-12-05')));
		expect(readdirSync(mirror).sort()).toEqual(['eins', 'eins.type']);
		expect(readFileSync(join(mirror, 'eins'), 'utf8')).toBe('Mietvertrag, unterschrieben');
	});

	it('keeps the mirror when the documents cannot be read', () => {
		const documents = join(root, 'documents', 'a');
		mkdirSync(documents, { recursive: true });
		writeFileSync(join(documents, 'eins'), 'Mietvertrag');
		backUpDaily(client, backup(day('2026-12-01')));
		rmSync(join(root, 'documents'), { recursive: true });
		backUpDaily(client, backup(day('2026-12-02')));
		expect(readdirSync(join(root, 'backups', 'documents', 'a'))).toEqual(['eins']);
	});

	it('mirrors the documents again within the day, after a copy of the database', () => {
		backUpDaily(client, backup(day('2026-12-01')));
		const documents = join(root, 'documents', 'a');
		mkdirSync(documents, { recursive: true });
		writeFileSync(join(documents, 'eins'), 'Mietvertrag');
		expect(backUpDaily(client, backup(new Date('2026-12-01T04:00:00Z')))).toBe(0);
		expect(readdirSync(join(root, 'backups', 'documents', 'a'))).toEqual(['eins']);
	});

	it('works without a documents directory', () => {
		expect(backUpDaily(client, backup(day('2026-12-01')))).toBe(1);
		expect(existsSync(join(root, 'backups', 'documents'))).toBe(false);
	});
});

describe('backUpDatabase', () => {
	it('backs up the open database next to it, or into BACKUP_DIR', async () => {
		const db = createSqliteDatabase(join(root, 'app.db'));
		expect(await backUpDatabase(db, day('2026-12-01'))).toBe(1);
		expect(readdirSync(join(root, 'backups'))).toContain('app-2026-12-01.db');
		env.BACKUP_DIR = join(root, 'zweite-platte');
		expect(await backUpDatabase(db, day('2026-12-01'))).toBe(1);
		expect(readdirSync(env.BACKUP_DIR)).toContain('app-2026-12-01.db');
		env.BACKUP_DIR = 'off';
		expect(await backUpDatabase(db, day('2026-12-02'))).toBe(0);
		(db as unknown as { $client: Sqlite.Database }).$client.close();
	});

	it('skips a database in memory', async () => {
		const db = createSqliteDatabase(':memory:');
		expect(await backUpDatabase(db, day('2026-12-01'))).toBe(0);
	});
});
