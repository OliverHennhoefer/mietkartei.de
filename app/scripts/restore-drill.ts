// Restores a weekly copy of the hosted database the way .github/MIGRATIONS.md describes it and
// checks that the result is usable:
//   npx tsx scripts/restore-drill.ts <copy.sql>
// <copy.sql> is a copy from the R2 bucket mietkartei-backups, unzipped. The script imports it into
// a local D1 with `wrangler d1 execute --file`, the command a restore uses, so D1 checks foreign
// keys and the order of the statements as it would there. It then applies the migrations the copy
// does not have yet, as the deploy after a restore would, and fails when the import fails, the
// copy holds no accounts, a migration fails, or a foreign key or a rule of
// src/lib/server/integrity.ts is broken. Used by .github/workflows/backup.yml right after
// each copy is written; the log gets names and counts only, never values.
import Sqlite from 'better-sqlite3';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { bookkeeping, checkCopy } from '../src/lib/server/rehearsal';

const [input] = process.argv.slice(2);
if (!input) {
	console.error('Usage: npx tsx scripts/restore-drill.ts <copy.sql>');
	process.exit(2);
}

// wrangler prints a result for every statement it imports, many megabytes for a real copy, which
// nothing here reads; its errors still reach the log.
const wrangler = (...args: string[]) =>
	execFileSync('npx', ['wrangler', ...args], { stdio: ['ignore', 'ignore', 'inherit'] });

// The copy holds personal data, so it lives in a directory of its own that goes in any case.
const directory = mkdtempSync(join(tmpdir(), 'restore-drill-'));
const failures: string[] = [];
try {
	try {
		wrangler('d1', 'execute', 'DB', '--local', '--persist-to', directory, '--file', input);
	} catch (cause) {
		throw new Error(
			'D1 refused to import the copy with the command of the restore; see the error above.',
			{ cause }
		);
	}
	wrangler('d1', 'migrations', 'apply', 'DB', '--local', '--persist-to', directory);
	const store = join(directory, 'v3', 'd1', 'miniflare-D1DatabaseObject');
	const [file] = readdirSync(store).filter(
		(name) => name.endsWith('.sqlite') && name !== 'metadata.sqlite'
	);
	if (!file) throw new Error('wrangler wrote no local database');
	const path = join(store, file);

	const client = new Sqlite(path, { readonly: true, fileMustExist: true });
	try {
		// Counts only: the rows themselves are personal data that need not be read here.
		const tables = (
			client
				.prepare(`select name from sqlite_master where type = 'table'`)
				.pluck()
				.all() as string[]
		).filter((name) => !bookkeeping.test(name));
		const count = (table: string) =>
			client
				.prepare(`select count(*) from "${table.replaceAll('"', '""')}"`)
				.pluck()
				.get() as number;
		const accounts = tables.includes('accounts') ? count('accounts') : 0;
		const total = tables.reduce((sum, table) => sum + count(table), 0);
		console.log(
			`The restored copy has ${tables.length} tables with ${total} rows, ${accounts} accounts.`
		);
		if (accounts === 0) failures.push('The copy holds no accounts.');
		const applied = new Set(client.prepare('select name from d1_migrations').pluck().all());
		const missing = readdirSync('drizzle').filter(
			(name) => name.endsWith('.sql') && !applied.has(name)
		);
		for (const name of missing) failures.push(`${name} was not applied to the copy`);
		// One line per broken rule, however many rows break it.
		failures.push(...new Set(checkCopy(client).problems));
	} finally {
		client.close();
	}
} finally {
	rmSync(directory, { recursive: true, force: true });
}
for (const failure of failures) console.error(`::error::${failure}`);
console.log(
	failures.length > 0
		? 'The copy cannot be restored as it is.'
		: 'The copy restores and passes every check.'
);
process.exit(failures.length > 0 ? 1 : 0);
