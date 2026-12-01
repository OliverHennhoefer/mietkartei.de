// Writes the SQL that restores one account of the hosted database from a copy of an earlier time:
//   npx tsx scripts/restore-account.ts <copy.sql> <account id> <restore.sql>
// <copy.sql> is a `wrangler d1 export` of a database restored with Time Travel or a weekly copy
// from R2 (gunzipped). The script loads it into a local D1, brings it to the schema of this
// version with the migrations of drizzle/, and writes the statements of accountRestoreSql
// (src/lib/server/account-restore.ts) to <restore.sql>. Running that against the hosted database
// replaces the account's data with the copy's; the steps are in .github/MIGRATIONS.md.
import Sqlite from 'better-sqlite3';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { accountRestoreSql } from '../src/lib/server/account-restore';
import { excludedTables } from '../src/lib/server/backup';

const [input, accountId, output] = process.argv.slice(2);
if (!input || !accountId || !output) {
	console.error('Usage: npx tsx scripts/restore-account.ts <copy.sql> <account id> <restore.sql>');
	process.exit(2);
}

const wrangler = (...args: string[]) =>
	execFileSync('npx', ['wrangler', ...args], {
		encoding: 'utf8',
		stdio: ['ignore', 'pipe', 'inherit']
	});

// The copy holds every account's personal data: a directory of its own that goes in any case.
const directory = mkdtempSync(join(tmpdir(), 'account-restore-'));
try {
	// An empty local D1, filled with foreign keys off (an export may create a parent table after
	// rows that refer to it), then migrated by wrangler like the hosted database.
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
	wrangler('d1', 'migrations', 'apply', 'DB', '--local', '--persist-to', directory);
	const copy = new Sqlite(path, { readonly: true, fileMustExist: true });
	try {
		// A weekly copy has the tables of the Mietinteressenten but none of their rows.
		const weekly = excludedTables.every(
			(table) => copy.prepare(`select count(*) from "${table}"`).pluck().get() === 0
		);
		if (weekly) {
			console.log('A weekly copy without Mietinteressenten: the account keeps its current ones.');
		}
		const statements = accountRestoreSql(copy, accountId, { weekly });
		writeFileSync(output, statements.map((statement) => `${statement};\n`).join(''));
		const inserts = statements.filter((statement) => statement.startsWith('INSERT')).length;
		console.log(`Wrote ${output}: ${inserts} rows of account ${accountId}.`);
	} finally {
		copy.close();
	}
} finally {
	rmSync(directory, { recursive: true, force: true });
}
