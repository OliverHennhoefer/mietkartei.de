import type Sqlite from 'better-sqlite3';
import {
	copyFileSync,
	mkdirSync,
	readdirSync,
	renameSync,
	rmSync,
	statSync,
	type Dirent
} from 'node:fs';
import { basename, dirname, join, relative } from 'node:path';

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
};

/** `mietkartei-2026-12-05.db`, the copy of one day; other files in the directory are left alone. */
function dailyName(databasePath: string, day: string): string {
	return `${basename(databasePath).replace(/\.db$/, '')}-${day}.db`;
}

/**
 * Brings the mirror of the documents up to date, then writes today's copy of the database unless
 * there is one and keeps the last `keptDailyBackups`. Returns 1 when it wrote a copy, else 0. The
 * mirror is brought up to date on every run, so one that failed is retried an hour later.
 */
export function backUpDaily(client: Sqlite.Database, backup: DailyBackup): number {
	const { databasePath, documentsDirectory, backupDirectory, now } = backup;
	mkdirSync(backupDirectory, { recursive: true });
	mirrorDocuments(documentsDirectory, join(backupDirectory, 'documents'));
	const day = now.toISOString().slice(0, 10);
	const target = join(backupDirectory, dailyName(databasePath, day));
	const existing = readdirSync(backupDirectory);
	if (existing.includes(basename(target))) return 0;
	// Written under another name first, so a copy cut short never counts as the day's copy.
	const partial = `${target}.partial`;
	rmSync(partial, { force: true });
	client.prepare('VACUUM INTO ?').run(partial);
	renameSync(partial, target);
	const pattern = new RegExp(
		`^${escape(basename(databasePath).replace(/\.db$/, ''))}-\\d{4}-\\d{2}-\\d{2}\\.db$`
	);
	const copies = readdirSync(backupDirectory)
		.filter((file) => pattern.test(file))
		.sort();
	for (const old of copies.slice(0, -keptDailyBackups)) rmSync(join(backupDirectory, old));
	return 1;
}

function escape(text: string): string {
	return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Every file below `root`, as paths relative to it; undefined when it cannot be read. */
function files(root: string): Map<string, number> | undefined {
	const found = new Map<string, number>();
	let entries: Dirent[];
	try {
		entries = readdirSync(root, { recursive: true, withFileTypes: true });
	} catch {
		return undefined;
	}
	for (const entry of entries) {
		if (!entry.isFile()) continue;
		const path = join(entry.parentPath, entry.name);
		found.set(relative(root, path), statSync(path).size);
	}
	return found;
}

/**
 * Copies the documents that are new or changed into the mirror and removes the files gone from
 * the source. A deleted document's file stays in the source for 30 days (discarded_files), so it
 * stays in the mirror as long. A source that cannot be read, such as a DATA_DIR whose disk is
 * gone, leaves the mirror as it is: that is when it is needed.
 */
function mirrorDocuments(source: string, mirror: string) {
	const wanted = files(source);
	if (!wanted) return;
	const present = files(mirror) ?? new Map<string, number>();
	for (const [path, size] of wanted) {
		if (present.get(path) === size) continue;
		mkdirSync(dirname(join(mirror, path)), { recursive: true });
		copyFileSync(join(source, path), join(mirror, path));
	}
	for (const path of present.keys()) {
		if (!wanted.has(path)) rmSync(join(mirror, path));
	}
}

/** The daily backup of the database the app has open, as the hourly jobs run it. */
export async function backUpDatabase(db: unknown, now = new Date()): Promise<number> {
	const { BACKUP_DIR } = await import('$app/env/private');
	if (BACKUP_DIR === 'off') return 0;
	const client = (db as { $client?: Sqlite.Database }).$client;
	// A database in memory (the tests) has nothing to keep.
	if (!client || client.memory) return 0;
	const { documentsDirectory } = await import('../storage/fs');
	return backUpDaily(client, {
		databasePath: client.name,
		documentsDirectory: documentsDirectory(),
		backupDirectory: BACKUP_DIR || join(dirname(client.name), 'backups'),
		now
	});
}
