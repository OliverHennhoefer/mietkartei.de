// Checks a database against the rules of src/lib/server/integrity.ts and fails when one is broken.
//   npx tsx scripts/check-integrity.ts --d1 [--env demo]   the hosted database (or the demo's), read
//                                                           through `wrangler d1 execute --remote`
//   npx tsx scripts/check-integrity.ts --file <db.sqlite>  a SQLite file, such as a Docker database
// Used every night by .github/workflows/integrity.yml and after the demo's migrations in the deploy
// job. It prints how many rows break which rule and nothing about the rows themselves, because the
// log of a workflow in a public repository is public.
import Sqlite from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { execFileSync } from 'node:child_process';
import { checkSql, integrityChecks, integrityProblems } from '../src/lib/server/integrity';
import type { Database } from '../src/lib/server/db';

const args = process.argv.slice(2);
const usage =
	'Usage: npx tsx scripts/check-integrity.ts --d1 [--env <environment>] | --file <db.sqlite>';

/** The problems of the remote D1 database of wrangler.jsonc, in the words of integrityProblems. */
function remoteProblems(env: string | undefined): string[] {
	const checks = integrityChecks();
	const command = ['pragma foreign_key_check', ...checks.map(({ query }) => checkSql(query))].join(
		';\n'
	);
	const output = execFileSync(
		'npx',
		[
			'wrangler',
			'd1',
			'execute',
			'DB',
			'--remote',
			'--json',
			...(env ? ['--env', env] : []),
			'--command',
			command
		],
		{ encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'], maxBuffer: 64 * 1024 * 1024 }
	);
	const results = JSON.parse(output) as { results: Record<string, unknown>[]; success: boolean }[];
	if (results.length !== checks.length + 1 || results.some((result) => !result.success)) {
		throw new Error(`wrangler answered ${results.length} results for ${checks.length + 1} queries`);
	}
	const [foreignKeys, ...counts] = results;
	const problems = foreignKeys.results.map(
		(row) => `${row.table} points at a missing row of ${row.parent}`
	);
	counts.forEach(({ results: [row] }, index) => {
		const value = Number(row.value);
		if (value > 0) problems.push(`${value} ${checks[index].problem}`);
	});
	return problems;
}

async function fileProblems(path: string): Promise<string[]> {
	const client = new Sqlite(path, { readonly: true, fileMustExist: true });
	try {
		return await integrityProblems(drizzle(client) as unknown as Database);
	} finally {
		client.close();
	}
}

let problems: string[];
let what: string;
if (args[0] === '--d1') {
	const env = args[1] === '--env' ? args[2] : undefined;
	if (args[1] === '--env' && !env) throw new Error(usage);
	what = env ? `the ${env} database` : 'the hosted database';
	problems = remoteProblems(env);
} else if (args[0] === '--file' && args[1]) {
	what = args[1];
	problems = await fileProblems(args[1]);
} else {
	console.error(usage);
	process.exit(2);
}

// Aggregated over every foreign key violation, so the log says which tables, not which rows.
const lines = new Map<string, number>();
for (const problem of problems) lines.set(problem, (lines.get(problem) ?? 0) + 1);
if (lines.size === 0) {
	console.log(`No integrity problems in ${what} (${integrityChecks().length + 1} checks).`);
} else {
	console.error(`Integrity problems in ${what}:`);
	for (const [problem, times] of lines) {
		console.error(`- ${problem}${times > 1 ? ` (${times} rows)` : ''}`);
	}
	process.exit(1);
}
