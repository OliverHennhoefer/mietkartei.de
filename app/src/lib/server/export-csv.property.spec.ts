import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { decodeCsv, parseCsv } from '../csv';
import { expenseCategories, expenses } from './db/schema';
import { readableCsv, readableTables } from './export-csv';
import { emptyImportContext, planImport, proposeMapping } from './import';
import { testDatabase } from './testing';

// Property-based round trip of the readable expenses table: whatever expenses an account holds,
// its own tabellen/ausgaben.csv plans back into exactly those expenses. This generalises the
// refund case in import.spec.ts (a negative amount is a refund and keeps its sign) to any mix of
// signs, including a file that holds refunds only, which the bank-statement sign rule would
// otherwise turn into costs.

const table = readableTables.find((candidate) => candidate.kind === 'expenses')!;

const isoDate = fc
	.date({
		min: new Date('2000-01-01T00:00:00Z'),
		max: new Date('2040-12-31T00:00:00Z'),
		noInvalidDate: true
	})
	.map((date) => date.toISOString().slice(0, 10));

const expense = fc.record({
	date: isoDate,
	amount: fc.integer({ min: -10_000_000, max: 10_000_000 }).filter((cents) => cents !== 0),
	category: fc.constantFrom(...expenseCategories),
	// Trimmed and non-empty, as the expense form stores it; `;` and `"` exercise the CSV quoting.
	description: fc.stringMatching(/^[A-Za-zÄÖÜäöüß0-9][A-Za-zÄÖÜäöüß0-9 .,;"-]{0,40}[A-Za-z0-9]$/)
});

// Distinct by the import's duplicate key, so the duplicate check is not what is tested.
const ledger = fc.uniqueArray(expense, {
	minLength: 1,
	maxLength: 12,
	selector: (entry) => `${entry.date}|${entry.amount}|${entry.description.toLowerCase()}`
});

type Entry = { date: string; amount: number; category: string; description: string };

async function roundTrip(entries: Entry[]): Promise<Entry[]> {
	const db = await testDatabase();
	await db.insert(expenses).values(
		entries.map((entry) => ({
			accountId: 'a',
			...entry,
			category: entry.category as (typeof expenseCategories)[number]
		}))
	);
	const text = await readableCsv(db, 'a', table);
	const rows = parseCsv(decodeCsv(new TextEncoder().encode(text)));
	const proposal = proposeMapping('expenses', rows);
	const plan = planImport(
		'expenses',
		rows,
		proposal.headerIndex,
		proposal.mapping,
		emptyImportContext
	);
	if (plan.kind !== 'expenses') throw new Error('expected an expenses plan');
	expect(plan.rows.filter((row) => row.reason !== undefined)).toEqual([]);
	return plan.expenses.map(({ date, amount, category, description }) => ({
		date,
		amount,
		category,
		description
	}));
}

const sorted = (entries: Entry[]) =>
	[...entries].sort(
		(a, b) =>
			a.date.localeCompare(b.date) ||
			a.amount - b.amount ||
			a.description.localeCompare(b.description)
	);

describe('readable expenses table (property)', () => {
	it('imports back into the same expenses, signs included', async () => {
		await fc.assert(
			fc.asyncProperty(ledger, async (entries) => {
				expect(sorted(await roundTrip(entries))).toEqual(sorted(entries));
			}),
			{ numRuns: 200 }
		);
	});
});
