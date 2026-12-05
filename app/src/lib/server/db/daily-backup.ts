import Sqlite from 'better-sqlite3';
import {
	existsSync,
	mkdirSync,
	readdirSync,
	renameSync,
	rmSync,
	statSync,
	type Dirent
} from 'node:fs';
import { copyFile, mkdir, statfs } from 'node:fs/promises';
import { basename, dirname, join, relative, sep } from 'node:path';

// The daily backup of the node target (Docker): once a day, the hourly jobs write a consistent copy
// of the database into the backup directory and mirror the documents next to it, so a broken
// database file, a mistaken restore or a lost data folder can be undone. Pointed at a second disk
// or share with BACKUP_DIR, it also survives the disk the data is on. The hosted app has D1 Time
// Travel and the weekly copies instead.

/** How many daily copies of the database are kept. */
export const keptDailyBackups = 7;

export type DailyBackup = {
	/** The database file the client has open. */
	databasePath: string;
	/** Where the documents are stored (DATA_DIR). */
	documentsDirectory: string;
	/** Where the copies go. */
	backupDirectory: string;
	now: Date;
	/** Free and total bytes on the disk of a directory; the real disk unless a test says otherwise. */
	spaceLeft?: (directory: string) => Promise<{ free: number; total: number }>;
};

/** `mietkartei-2026-12-05.db`, the copy of one day; other files in the directory are left alone. */
function dailyName(databasePath: string, day: string): string {
	return `${basename(databasePath).replace(/\.db$/, '')}-${day}.db`;
}

/**
 * Writes today's copy of the database unless there is one, then brings the mirror of the
 * documents up to date and keeps the last `keptDailyBackups` copies. Returns 1 when it wrote a copy, else 0. The
 * mirror is brought up to date on every run, so one that failed is retried an hour later. Files are
 * copied without blocking the app; when the disk of the backup directory would run (nearly) full,
 * nothing is written and the run fails, so the hourly jobs report it in the log.
 */
export async function backUpDaily(client: Sqlite.Database, backup: DailyBackup): Promise<number> {
	const { databasePath, documentsDirectory, backupDirectory, now } = backup;
	const spaceLeft = backup.spaceLeft ?? freeSpace;
	mkdirSync(backupDirectory, { recursive: true });
	const pattern = new RegExp(
		`^${escape(basename(databasePath).replace(/\.db$/, ''))}-\\d{4}-\\d{2}-\\d{2}\\.db$`
	);
	const copies = () =>
		readdirSync(backupDirectory)
			.filter((file) => pattern.test(file))
			.sort();
	const target = join(backupDirectory, dailyName(databasePath, now.toISOString().slice(0, 10)));
	const copyDue = !existsSync(target);
	const mirror = join(backupDirectory, 'documents');
	const changedFiles = () => {
		const wanted = files(documentsDirectory);
		const present = files(mirror) ?? new Map<string, number>();
		const changed = wanted ? [...wanted].filter(([path, size]) => present.get(path) !== size) : [];
		return { wanted, present, changed };
	};
	const estimate = changedFiles().changed;
	const needed =
		estimate.reduce((sum, [, size]) => sum + size, 0) + (copyDue ? databaseSize(client) : 0);
	const { free, total } = await spaceLeft(backupDirectory);
	const reserve = Math.min(maximumReserve, Math.max(minimumReserve, total * reserveShare));
	if (needed > 0 && free - needed < reserve) {
		throw new Error(
			`Daily backup skipped: it needs ${megabytes(needed)} MB, but only ${megabytes(free)} MB are free in ${backupDirectory} and ${megabytes(reserve)} MB stay free for the app. Free space there or point BACKUP_DIR at a larger disk.`
		);
	}
	// The database first and the documents after it: a document stores its file before its row, so
	// every document in the copy has its file in the mirror once the mirror below is through.
	if (copyDue) {
		// Written under another name first, so a copy cut short never counts as the day's copy.
		const partial = `${target}.partial`;
		rmSync(partial, { force: true });
		client.prepare('VACUUM INTO ?').run(partial);
		renameSync(partial, target);
	}
	const { wanted, present, changed } = changedFiles();
	if (wanted) {
		for (const [path] of changed) {
			await mkdir(dirname(join(mirror, path)), { recursive: true });
			await copyFile(join(documentsDirectory, path), join(mirror, path));
		}
		const known = knownKeys(
			client,
			copies().map((file) => join(backupDirectory, file))
		);
		// A file leaves the mirror only once no database, neither the open one nor a daily copy,
		// knows its key, i.e. its document was deleted and its 30 days in discarded_files are over.
		// The copies matter after a lost data folder: the app then starts on an empty database, and
		// the mirror has to keep the documents of the copy that is restored. When a copy cannot be
		// read, nothing leaves the mirror.
		if (known) {
			for (const path of present.keys()) {
				// The content type of a document lies next to its file as `<key>.type`.
				const key = path
					.split(sep)
					.join('/')
					.replace(/\.type$/, '');
				if (!wanted.has(path) && !known.has(key)) rmSync(join(mirror, path));
			}
		}
	}
	// Only a backup with every document counts: until then, the older copies stay too.
	if (wanted === null) {
		throw new Error(
			`Daily backup incomplete: the documents in ${documentsDirectory} cannot be read.`
		);
	}
	const missing = (
		client.prepare('select storage_key from documents').pluck().all() as string[]
	).filter((key) => !existsSync(join(mirror, ...key.split('/'))));
	if (missing.length > 0) {
		throw new Error(
			`Daily backup incomplete: ${missing.length} documents are neither in ${documentsDirectory} nor in the backup, for example ${missing[0]}.`
		);
	}
	if (!copyDue) return 0;
	for (const old of copies().slice(0, -keptDailyBackups)) rmSync(join(backupDirectory, old));
	return 1;
}

/**
 * What always stays free on the disk of the backup directory: 5 % of it, at least 256 MB and at
 * most 5 GB, so a large disk that is fairly full still takes the backup.
 */
const minimumReserve = 256 * 1024 * 1024;
const maximumReserve = 5 * 1024 * 1024 * 1024;
const reserveShare = 0.05;

function megabytes(bytes: number): number {
	return Math.round(bytes / 1024 / 1024);
}

function databaseSize(client: Sqlite.Database): number {
	const pages = client.pragma('page_count', { simple: true }) as number;
	const size = client.pragma('page_size', { simple: true }) as number;
	return pages * size;
}

async function freeSpace(directory: string): Promise<{ free: number; total: number }> {
	const stats = await statfs(directory);
	return { free: stats.bavail * stats.bsize, total: stats.blocks * stats.bsize };
}

function escape(text: string): string {
	return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Every file below `root`, as paths relative to it; undefined when there is no such directory and
 * null when it cannot be read.
 */
function files(root: string): Map<string, number> | undefined | null {
	const found = new Map<string, number>();
	let entries: Dirent[];
	try {
		entries = readdirSync(root, { recursive: true, withFileTypes: true });
	} catch (error) {
		return (error as NodeJS.ErrnoException).code === 'ENOENT' ? undefined : null;
	}
	for (const entry of entries) {
		if (!entry.isFile()) continue;
		const path = join(entry.parentPath, entry.name);
		found.set(relative(root, path), statSync(path).size);
	}
	return found;
}

/**
 * The storage keys the open database and the daily copies know: those of their documents and of
 * the discarded files whose 30 days are not over. Undefined when a copy cannot be read.
 */
function knownKeys(client: Sqlite.Database, copies: string[]): Set<string> | undefined {
	const query = 'select storage_key from documents union select storage_key from discarded_files';
	const known = new Set(client.prepare(query).pluck().all() as string[]);
	for (const path of copies) {
		let copy: Sqlite.Database | undefined;
		try {
			copy = new Sqlite(path, { readonly: true, fileMustExist: true });
			for (const key of copy.prepare(query).pluck().all() as string[]) known.add(key);
		} catch {
			return undefined;
		} finally {
			copy?.close();
		}
	}
	return known;
}

/** The daily backup of the database the app has open, as the hourly jobs run it. */
export async function backUpDatabase(db: unknown, now = new Date()): Promise<number> {
	const { BACKUP_DIR } = await import('$app/env/private');
	if (BACKUP_DIR === 'off') return 0;
	const client = (db as { $client?: Sqlite.Database }).$client;
	// A database in memory (the tests) has nothing to keep.
	if (!client || client.memory) return 0;
	const { documentsDirectory } = await import('../storage/fs');
	return await backUpDaily(client, {
		databasePath: client.name,
		documentsDirectory: documentsDirectory(),
		backupDirectory: BACKUP_DIR || join(dirname(client.name), 'backups'),
		now
	});
}
