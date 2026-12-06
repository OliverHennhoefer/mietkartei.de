// Rewrites the table rebuilds drizzle-kit generated into a migration so they keep the rows of the
// tables pointing at the rebuilt one (see .github/MIGRATIONS.md, rule 4):
//   node scripts/rebuild-in-place.ts drizzle/<migration>.sql
// drizzle-kit creates `__new_<table>`, copies the rows, drops the table and renames the copy.
// Dropping the table leaves the rows pointing at it without their parent, and SQLite counts that
// as a deferred foreign key violation which the rename does not settle, so such a migration fails
// on commit. This form copies the rows aside, drops the table, creates it under its own name and
// copies the rows back: inserting them settles the violations.
import { readFileSync, writeFileSync } from 'node:fs';

const [file] = process.argv.slice(2);
if (!file) {
	console.error('Usage: node scripts/rebuild-in-place.ts drizzle/<migration>.sql');
	process.exit(2);
}

const breakpoint = '--> statement-breakpoint';
const statements = readFileSync(file, 'utf8')
	.split(breakpoint)
	.map((statement) => statement.trim())
	.filter((statement) => statement && !/^PRAGMA foreign_keys\s*=\s*(OFF|ON);$/i.test(statement));

const out = ['PRAGMA defer_foreign_keys = on;'];
let rebuilt = 0;
for (let index = 0; index < statements.length; index++) {
	const statement = statements[index];
	if (statement === out[0]) continue;
	const match = statement.match(/^CREATE TABLE `__new_(\w+)`/);
	if (!match) {
		out.push(statement);
		continue;
	}
	const table = match[1];
	const [insert, drop, rename] = statements.slice(index + 1, index + 4);
	if (
		!insert?.startsWith(`INSERT INTO \`__new_${table}\``) ||
		drop !== `DROP TABLE \`${table}\`;` ||
		rename !== `ALTER TABLE \`__new_${table}\` RENAME TO \`${table}\`;`
	) {
		console.error(`The rebuild of ${table} does not have the generated form; edit it by hand.`);
		process.exit(1);
	}
	const create = statement.replace(`CREATE TABLE \`__new_${table}\``, `CREATE TABLE \`${table}\``);
	const copyBack = insert
		.replace(`INSERT INTO \`__new_${table}\``, `INSERT INTO \`${table}\``)
		.replace(new RegExp(`FROM \`${table}\`;$`), `FROM \`__keep_${table}\`;`);
	if (
		create === statement ||
		copyBack === insert ||
		copyBack.includes(`\`__new_${table}\``) ||
		!copyBack.includes(`FROM \`__keep_${table}\`;`)
	) {
		console.error(`Rewriting the rebuild of ${table} failed; edit it by hand.`);
		process.exit(1);
	}
	out.push(
		`CREATE TABLE \`__keep_${table}\` AS SELECT * FROM \`${table}\`;`,
		drop,
		create,
		copyBack,
		`DROP TABLE \`__keep_${table}\`;`
	);
	rebuilt++;
	index += 3;
}
writeFileSync(file, out.join(`${breakpoint}\n`) + '\n');
console.log(`${rebuilt} rebuilt table(s) rewritten in ${file}`);
