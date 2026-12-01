// Rehearses the pending migrations on a copy of the hosted database before they reach it:
//   npx tsx scripts/rehearse-migrations.ts <export.sql>
// <export.sql> is a `wrangler d1 export` of the database. The script loads it into a local D1, lets
// wrangler apply there the migrations of drizzle/ that the copy has not applied yet (the same
// SQLite build and foreign key handling as the hosted database), and fails when one of them fails, loses a row or a
// value of a column that still exists, or breaks a rule of src/lib/server/integrity.ts that held
// before, except for the changes a migration names in scripts/rehearsal-intended.json. Used by
// .github/workflows/rehearse.yml; the log gets names and counts only, never values.
import Sqlite from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Database } from '../src/lib/server/db';
import { integrityProblems } from '../src/lib/server/integrity';
import { compareSnapshots, snapshot, type Snapshot } from '../src/lib/server/rehearsal';

/**
 * The tables (`table`) and columns (`table.column`) a migration is meant to change, by its file
 * name, such as a backfill that rewrites a column; the rehearsal reports their changes as notes
 * instead of failing. Never a way to let a migration lose data, which is not allowed at all since
 * 2 November 2026 (.github/MIGRATIONS.md). Data, not code, because the rehearsal of a branch reads
 * it from the branch.
 */
const intendedChanges = JSON.parse(
	readFileSync('scripts/rehearsal-intended.json', 'utf8')
) as Record<string, string[]>;

const [input] = process.argv.slice(2);
if (!input) {
	console.error('Usage: npx tsx scripts/rehearse-migrations.ts <export.sql>');
	process.exit(2);
}

const wrangler = (...args: string[]) =>
	execFileSync('npx', ['wrangler', ...args], {
		encoding: 'utf8',
		stdio: ['ignore', 'pipe', 'inherit']
	});

/** Reads the local copy: what it holds, which migrations it has, and what is inconsistent. */
async function read(path: string) {
	const client = new Sqlite(path, { readonly: true, fileMustExist: true });
	try {
		const applied = client.prepare('select name from d1_migrations').pluck().all() as string[];
		const problems = await integrityProblems(drizzle(client) as unknown as Database).catch(
			(cause: unknown) => [`the integrity check failed: ${String(cause)}`]
		);
		return { applied, problems, rows: snapshot(client) };
	} finally {
		client.close();
	}
}

const rowCount = (rows: Snapshot) => [...rows.values()].reduce((sum, t) => sum + t.rows.size, 0);

// The copy holds personal data, so it lives in a directory of its own that goes in any case.
const directory = mkdtempSync(join(tmpdir(), 'rehearsal-'));
let failed = false;
try {
	// An empty local D1 first, so the file is where the migrations of wrangler look for it. The
	// export is loaded with foreign keys off, since it may create a table after the rows of a
	// table that refers to it, and wrangler would refuse those rows.
	wrangler('d1', 'execute', 'DB', '--local', '--persist-to', directory, '--command', 'select 1');
	const store = join(directory, 'v3', 'd1', 'miniflare-D1DatabaseObject');
	const [file] = readdirSync(store).filter(
		(name) => name.endsWith('.sqlite') && name !== 'metadata.sqlite'
	);
	if (!file) throw new Error('wrangler wrote no local database');
	const path = join(store, file);
	const target = new Sqlite(path);
	try {
		target.pragma('foreign_keys = off');
		target.exec(readFileSync(input, 'utf8'));
	} finally {
		target.close();
	}

	const before = await read(path);
	const pending = readdirSync('drizzle')
		.filter((name) => name.endsWith('.sql') && !before.applied.includes(name))
		.sort();
	console.log(`The copy has ${before.rows.size} tables with ${rowCount(before.rows)} rows.`);
	for (const problem of before.problems) {
		console.log(`Already in the hosted database, not caused by a migration: ${problem}`);
	}
	if (pending.length === 0) {
		console.log('No migrations to rehearse.');
	} else {
		console.log(`Rehearsing ${pending.join(', ')}.`);
		wrangler('d1', 'migrations', 'apply', 'DB', '--local', '--persist-to', directory);
		const after = await read(path);
		const missing = pending.filter((name) => !after.applied.includes(name));
		const intended = new Set(pending.flatMap((name) => intendedChanges[name] ?? []));
		const { problems, notes } = compareSnapshots(before.rows, after.rows, intended);
		const broken = after.problems.filter((problem) => !before.problems.includes(problem));
		for (const note of notes) console.log(`- ${note}`);
		for (const name of missing) console.error(`::error::${name} was not applied`);
		for (const problem of problems) console.error(`::error::${problem}`);
		for (const problem of broken) console.error(`::error::After the migrations: ${problem}`);
		failed = missing.length + problems.length + broken.length > 0;
		console.log(
			failed
				? 'The rehearsal failed; the migrations must not reach the hosted database like this.'
				: `The migrations keep every row and value (${rowCount(after.rows)} rows afterwards).`
		);
	}
} finally {
	rmSync(directory, { recursive: true, force: true });
}
process.exit(failed ? 1 : 0);
