// Filters an export of the hosted database for its weekly copy in R2: drops the rows that
// keepBackupLine leaves out, reports how many, and writes the whole schema before the rows, so
// D1 can import the copy (see isRowLine). Used by .github/workflows/backup.yml as
//   node scripts/filter-backup.ts <export.sql> <copy.sql>
// A copy written before the rows came last is put in order the same way before a restore.
import { createReadStream, createWriteStream, rmSync } from 'node:fs';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { pipeline } from 'node:stream/promises';
import { isRowLine, keepBackupLine } from '../src/lib/server/backup.ts';

const [input, output] = process.argv.slice(2);
if (!input || !output) {
	console.error('Usage: node scripts/filter-backup.ts <export.sql> <copy.sql>');
	process.exit(2);
}

const rowsPath = `${output}.rows`;
const schema = createWriteStream(output);
const rows = createWriteStream(rowsPath);
let kept = 0;
let dropped = 0;
try {
	for await (const line of createInterface({
		input: createReadStream(input),
		crlfDelay: Infinity
	})) {
		if (keepBackupLine(line)) {
			kept++;
			const out = isRowLine(line) ? rows : schema;
			if (!out.write(`${line}\n`)) await once(out, 'drain');
		} else {
			dropped++;
		}
	}
	rows.end();
	await once(rows, 'finish');
	await pipeline(createReadStream(rowsPath), schema);
} finally {
	rows.destroy();
	schema.destroy();
	rmSync(rowsPath, { force: true });
}
console.log(`Kept ${kept} lines, left out ${dropped} rows of Mietinteressenten.`);
