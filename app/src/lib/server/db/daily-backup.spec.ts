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
	it('writes one consistent copy a day and keeps the last seven', async () => {
		mkdirSync(join(root, 'backups'));
		// A snapshot taken before a migration is not a daily copy and stays.
		writeFileSync(join(root, 'backups', 'mietkartei-before-0076_heated_area.db'), '');
		expect(await backUpDaily(client, backup(day('2026-12-01')))).toBe(1);
		expect(await backUpDaily(client, backup(day('2026-12-01')))).toBe(0);
		const copy = new Sqlite(join(root, 'backups', 'mietkartei-2026-12-01.db'), { readonly: true });
		expect(copy.prepare('select text from notes').all()).toEqual([{ text: 'Zählerstand' }]);
		copy.close();
		for (let date = 2; date <= 10; date += 1) {
			await backUpDaily(client, backup(day(`2026-12-${String(date).padStart(2, '0')}`)));
		}
		const files = readdirSync(join(root, 'backups')).filter((file) => file.endsWith('.db'));
		expect(files.filter((file) => /\d{4}-\d{2}-\d{2}/.test(file))).toHaveLength(keptDailyBackups);
		expect(files).toContain('mietkartei-before-0076_heated_area.db');
		expect(files).toContain('mietkartei-2026-12-10.db');
		expect(files).not.toContain('mietkartei-2026-12-03.db');
	});

	it('mirrors the documents: new and changed files in, files the database forgot out', async () => {
		const documents = join(root, 'documents', 'a');
		mkdirSync(documents, { recursive: true });
		writeFileSync(join(documents, 'eins'), 'Mietvertrag');
		writeFileSync(join(documents, 'zwei'), 'Rechnung');
		await backUpDaily(client, backup(day('2026-12-01')));
		const mirror = join(root, 'backups', 'documents', 'a');
		expect(readdirSync(mirror).sort()).toEqual(['eins', 'zwei']);
		writeFileSync(join(documents, 'eins'), 'Mietvertrag, unterschrieben');
		writeFileSync(join(documents, 'drei'), 'Protokoll');
		rmSync(join(documents, 'zwei'));
		await backUpDaily(client, backup(day('2026-12-02')));
		expect(readdirSync(mirror).sort()).toEqual(['drei', 'eins']);
		// A file gone from the source whose document still exists, or was deleted less than 30 days
		// ago, is lost there, not deleted: the mirror keeps it, with its content type.
		client.exec(
			`insert into documents values ('a/eins'); insert into discarded_files values ('a/drei')`
		);
		writeFileSync(join(documents, 'eins.type'), 'application/pdf');
		await backUpDaily(client, backup(day('2026-12-03')));
		rmSync(join(root, 'documents', 'a'), { recursive: true });
		mkdirSync(join(root, 'documents', 'b'), { recursive: true });
		await backUpDaily(client, backup(day('2026-12-04')));
		expect(readdirSync(mirror).sort()).toEqual(['drei', 'eins', 'eins.type']);
		// Its 30 days are over, but the daily copies still know it until they roll over.
		client.exec(`delete from discarded_files`);
		await backUpDaily(client, backup(day('2026-12-05')));
		expect(readdirSync(mirror).sort()).toEqual(['drei', 'eins', 'eins.type']);
		for (let date = 6; date <= 12; date += 1) {
			await backUpDaily(client, backup(day(`2026-12-${String(date).padStart(2, '0')}`)));
		}
		expect(readdirSync(mirror).sort()).toEqual(['eins', 'eins.type']);
		expect(readFileSync(join(mirror, 'eins'), 'utf8')).toBe('Mietvertrag, unterschrieben');
	});

	it('fails and keeps the mirror and the older copies when documents are missing', async () => {
		const documents = join(root, 'documents', 'a');
		mkdirSync(documents, { recursive: true });
		writeFileSync(join(documents, 'eins'), 'Mietvertrag');
		client.exec(`insert into documents values ('a/eins')`);
		for (let date = 1; date <= keptDailyBackups; date += 1) {
			await backUpDaily(client, backup(day(`2026-12-0${date}`)));
		}
		rmSync(join(root, 'documents'), { recursive: true });
		// The file is still in the mirror: the backup is complete.
		expect(await backUpDaily(client, backup(day('2026-12-08')))).toBe(1);
		expect(readdirSync(join(root, 'backups', 'documents', 'a'))).toEqual(['eins']);
		// A document that is in neither place makes the run fail, and no older copy goes.
		client.exec(`insert into documents values ('a/zwei')`);
		await expect(backUpDaily(client, backup(day('2026-12-09')))).rejects.toThrow(
			'1 documents are neither'
		);
		const copies = readdirSync(join(root, 'backups')).filter((file) => file.endsWith('.db'));
		expect(copies).toHaveLength(keptDailyBackups + 1);
	});

	it('fails when the documents cannot be read, after copying the database', async () => {
		// A file where the folder should be cannot be listed, like a folder without permission.
		writeFileSync(join(root, 'documents'), '');
		await expect(backUpDaily(client, backup(day('2026-12-01')))).rejects.toThrow('cannot be read');
		expect(readdirSync(join(root, 'backups'))).toContain('mietkartei-2026-12-01.db');
	});

	it('mirrors the documents again within the day, after a copy of the database', async () => {
		await backUpDaily(client, backup(day('2026-12-01')));
		const documents = join(root, 'documents', 'a');
		mkdirSync(documents, { recursive: true });
		writeFileSync(join(documents, 'eins'), 'Mietvertrag');
		expect(await backUpDaily(client, backup(new Date('2026-12-01T04:00:00Z')))).toBe(0);
		expect(readdirSync(join(root, 'backups', 'documents', 'a'))).toEqual(['eins']);
	});

	it('keeps the documents of the daily copies after the data folder was lost', async () => {
		const documents = join(root, 'documents', 'a');
		mkdirSync(documents, { recursive: true });
		writeFileSync(join(documents, 'eins'), 'Mietvertrag');
		client.exec(`insert into documents values ('a/eins')`);
		await backUpDaily(client, backup(day('2026-12-01')));
		// The data folder is gone: the app starts again on an empty database and an empty folder.
		client.close();
		rmSync(join(root, 'mietkartei.db'));
		rmSync(join(root, 'documents'), { recursive: true });
		mkdirSync(join(root, 'documents'));
		client = new Sqlite(join(root, 'mietkartei.db'));
		client.exec(
			`create table documents (storage_key text); create table discarded_files (storage_key text)`
		);
		await backUpDaily(client, backup(day('2026-12-02')));
		expect(readdirSync(join(root, 'backups', 'documents', 'a'))).toEqual(['eins']);
	});

	it('removes nothing from the mirror while a daily copy cannot be read', async () => {
		const documents = join(root, 'documents', 'a');
		mkdirSync(documents, { recursive: true });
		writeFileSync(join(documents, 'eins'), 'Mietvertrag');
		await backUpDaily(client, backup(day('2026-12-01')));
		writeFileSync(join(root, 'backups', 'mietkartei-2026-11-30.db'), 'kaputt');
		rmSync(join(documents, 'eins'));
		await backUpDaily(client, backup(day('2026-12-02')));
		expect(readdirSync(join(root, 'backups', 'documents', 'a'))).toEqual(['eins']);
	});

	it('writes nothing when the disk would run full', async () => {
		const documents = join(root, 'documents', 'a');
		mkdirSync(documents, { recursive: true });
		writeFileSync(join(documents, 'eins'), 'Mietvertrag');
		const full = {
			...backup(day('2026-12-01')),
			spaceLeft: async () => ({ free: 256 * 2 ** 20 + 1000, total: 2 ** 30 })
		};
		await expect(backUpDaily(client, full)).rejects.toThrow(/Daily backup skipped/);
		expect(readdirSync(join(root, 'backups'))).toEqual([]);
		// Nothing to write, nothing to check.
		const roomy = { ...full, spaceLeft: async () => ({ free: 2 ** 40, total: 2 ** 41 }) };
		expect(await backUpDaily(client, roomy)).toBe(1);
		expect(await backUpDaily(client, { ...full, spaceLeft: roomy.spaceLeft })).toBe(0);
		expect(await backUpDaily(client, full)).toBe(0);
	});

	it('keeps at most 5 GB free on a large disk', async () => {
		// 20 TB with 900 GB free: 5 % would be 1 TB, the backup still runs.
		const large = {
			...backup(day('2026-12-01')),
			spaceLeft: async () => ({ free: 900 * 2 ** 30, total: 20 * 2 ** 40 })
		};
		expect(await backUpDaily(client, large)).toBe(1);
		const nearlyFull = {
			...backup(day('2026-12-02')),
			spaceLeft: async () => ({ free: 4 * 2 ** 30, total: 20 * 2 ** 40 })
		};
		await expect(backUpDaily(client, nearlyFull)).rejects.toThrow(/Daily backup skipped/);
	});

	it('works without a documents directory', async () => {
		expect(await backUpDaily(client, backup(day('2026-12-01')))).toBe(1);
		expect(existsSync(join(root, 'backups', 'documents'))).toBe(false);
	});

	it('prunes old copies on a later run the same day after a missing file is restored', async () => {
		const documents = join(root, 'documents', 'a');
		mkdirSync(documents, { recursive: true });
		writeFileSync(join(documents, 'eins'), 'Mietvertrag');
		client.exec(`insert into documents values ('a/eins')`);
		for (let date = 1; date <= keptDailyBackups; date += 1) {
			await backUpDaily(client, backup(day(`2026-12-0${date}`)));
		}
		client.exec(`insert into documents values ('a/zwei')`);
		await expect(backUpDaily(client, backup(day('2026-12-08')))).rejects.toThrow('neither');
		writeFileSync(join(documents, 'zwei'), 'Nachtrag');
		expect(await backUpDaily(client, backup(new Date('2026-12-08T04:00:00Z')))).toBe(0);
		const copies = readdirSync(join(root, 'backups')).filter((file) => file.endsWith('.db'));
		expect(copies).toHaveLength(keptDailyBackups);
	});

	it('still cleans the mirror when an older daily copy predates discarded_files', async () => {
		const documents = join(root, 'documents', 'a');
		mkdirSync(documents, { recursive: true });
		writeFileSync(join(documents, 'eins'), 'Mietvertrag');
		writeFileSync(join(documents, 'alt'), 'Veraltet');
		await backUpDaily(client, backup(day('2026-12-02')));
		// Pre-0073 backup has only `documents`, not `discarded_files`.
		const oldCopy = new Sqlite(join(root, 'backups', 'mietkartei-2026-12-01.db'));
		oldCopy.exec(
			`create table documents (storage_key text); insert into documents values ('a/eins')`
		);
		oldCopy.close();
		rmSync(join(documents, 'alt'));
		await backUpDaily(client, backup(day('2026-12-03')));
		expect(readdirSync(join(root, 'backups', 'documents', 'a'))).toEqual(['eins']);
	});

	it('cleans up partial snapshots when VACUUM INTO fails', async () => {
		client.close();
		await expect(backUpDaily(client, backup(day('2026-12-01')))).rejects.toThrow();
		expect(readdirSync(join(root, 'backups'))).toEqual([]);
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
