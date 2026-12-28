import { count, eq, sum } from 'drizzle-orm';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { decodeCsv, parseCsv } from '../csv';
import type { Database } from './db';
import { expenses, leases, payments, properties, tenants, units } from './db/schema';
import { createDemoData } from './demo';
import { readableCsv, readableTables } from './export-csv';
import { commitImport, loadImportContext, planImport, proposeMapping } from './import';
import {
	contextA,
	memoryStorage,
	seedLease,
	seedTenant,
	seedUnit,
	snapshotAndClose,
	testDatabase
} from './testing';

let source: Database;
let target: Database;

async function totals(db: Database) {
	const counted = async (
		table: typeof properties | typeof units | typeof tenants | typeof leases
	) => (await db.select({ n: count() }).from(table).where(eq(table.accountId, 'a')))[0].n;
	const [paid] = await db
		.select({ n: count(), total: sum(payments.amount) })
		.from(payments)
		.where(eq(payments.accountId, 'a'));
	const [spent] = await db
		.select({ n: count(), total: sum(expenses.amount) })
		.from(expenses)
		.where(eq(expenses.accountId, 'a'));
	return {
		expenses: spent.n,
		spent: Number(spent.total),
		properties: await counted(properties),
		units: await counted(units),
		tenants: await counted(tenants),
		leases: await counted(leases),
		payments: paid.n,
		paid: Number(paid.total)
	};
}

/** Imports the readable tables of the source into the empty target, as a landlord would. */
async function importAll() {
	for (const table of readableTables) {
		const text = await readableCsv(source, 'a', table);
		expect(text.startsWith('﻿')).toBe(true);
		const rows = parseCsv(decodeCsv(new TextEncoder().encode(text)));
		const proposal = proposeMapping(table.kind, rows);
		// Every column maps onto its field, in order.
		expect(Object.values(proposal.mapping)).toEqual(rows[0].map((_, index) => index));
		const context = await loadImportContext(target, 'a', table.kind);
		const plan = planImport(table.kind, rows, proposal.headerIndex, proposal.mapping, context);
		const skipped = plan.rows.filter((row) => row.reason !== undefined);
		expect(skipped, table.file).toEqual([]);
		await commitImport(target, contextA, plan);
	}
}

it('lists both main tenants before the separate contact in a lease CSV', async () => {
	const db = await testDatabase();
	const { unitId } = await seedUnit(db, 'a', { name: 'WG' });
	const contact = await seedTenant(db, 'a', { firstName: 'Ada', lastName: 'Amsel' });
	const ben = await seedTenant(db, 'a', { firstName: 'Ben', lastName: 'Berg' });
	const clara = await seedTenant(db, 'a', { firstName: 'Clara', lastName: 'Clemens' });
	await seedLease(db, 'a', unitId, {
		tenantIds: [contact, clara, ben],
		mainTenantIds: [clara, ben],
		contactTenantId: contact
	});
	const table = readableTables.find((candidate) => candidate.kind === 'leases')!;
	const rows = await table.rows(db, 'a');
	expect(rows[0][2]).toBe('Berg, Ben; Clemens, Clara; Amsel, Ada');
});

describe('readable tables', () => {
	let openDemo: () => Database;

	beforeAll(async () => {
		const original = await testDatabase();
		const created = await createDemoData(original, contextA, { storage: memoryStorage() });
		if (!created.ok) throw new Error(created.reason);
		openDemo = snapshotAndClose(original);
	});

	beforeEach(async () => {
		source = openDemo();
		target = await testDatabase();
	});

	it('writes CSV files with the import columns that import into an empty account again', async () => {
		await importAll();
		const before = await totals(source);
		expect(before.leases).toBeGreaterThan(0);
		expect(await totals(target)).toEqual(before);
	});

	it('names a tenant by e-mail where another has the same name', async () => {
		for (const email of ['max@example.org', 'max.muster@example.org']) {
			const { unitId } = await seedUnit(source, 'a', { propertyName: `Haus ${email}` });
			const tenantId = await seedTenant(source, 'a', {
				firstName: 'Max',
				lastName: 'Muster',
				email
			});
			await seedLease(source, 'a', unitId, { tenantIds: [tenantId] });
		}
		await importAll();
		expect((await totals(target)).leases).toBe((await totals(source)).leases);
	});
});
