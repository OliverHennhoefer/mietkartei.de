import { count, eq, getTableName, is } from 'drizzle-orm';
import { getTableConfig, SQLiteTable } from 'drizzle-orm/sqlite-core';
import { beforeEach, describe, expect, it } from 'vitest';
import {
	integrityProblems,
	seedCostItem,
	seedLease,
	seedTenant,
	seedUnit,
	testDatabase
} from '../testing';
import type { Database } from './index';
import { runBatch } from './batch';
import { deleteWithDependents, dependents } from './dependents';
import * as schema from './schema';

/**
 * Foreign keys that keep the row they point at from being deleted while they reference it: the
 * app refuses, ends or archives instead, or clears them itself before deleting. A new key goes
 * into `dependents` or here, with the reason.
 */
const blocking = new Set([
	// An assigned rent account must be unlinked before deleting it.
	'properties.rent_bank_account_id',
	'leases.rent_bank_account_id',
	// An assigned sender profile must be unlinked before deleting it.
	'properties.sender_profile_id',
	// A profile in use stays in the ownership history.
	'property_shares.co_owner_id',
	// History: a lease keeps its tenants and units, a statement its leases.
	'lease_tenants.tenant_id',
	'lease_units.unit_id',
	'leases.unit_id',
	'leases.room_id',
	'statement_results.lease_id',
	'instalment_agreements.lease_id',
	// A cost item keeps its category and key; deleting a key in use is refused.
	'cost_items.category_id',
	'cost_items.allocation_key_id',
	// Bookings keep their bank transaction; undoing an assignment deletes the booking first.
	'deposit_transactions.bank_transaction_id',
	'expenses.bank_transaction_id',
	'other_bookings.bank_transaction_id',
	'payments.bank_transaction_id',
	// The bookings of a Kautionsabrechnung are deleted with it.
	'deposit_transactions.settlement_id',
	'payments.settlement_id',
	// Deleting a Gegenkonto, task or Dienstleister clears these first.
	'deposit_transactions.contra_account_id',
	'expenses.contra_account_id',
	'other_bookings.contra_account_id',
	'payments.contra_account_id',
	'documents.task_id',
	'expenses.task_id',
	'expenses.service_provider_id',
	'equipment.service_provider_id',
	'tasks.service_provider_id'
]);

const tables: SQLiteTable[] = Object.values(schema).flatMap((value) =>
	is(value, SQLiteTable) ? [value] : []
);

describe('dependents', () => {
	it('names what deleting a row does for every foreign key, so no key relies on the schema', () => {
		const listed = new Set(
			[...dependents.values()].flat().map(([column]) => {
				return `${getTableName(column.table)}.${column.name}`;
			})
		);
		const unclassified: string[] = [];
		for (const table of tables) {
			const config = getTableConfig(table);
			for (const key of config.foreignKeys) {
				const reference = key.reference();
				const name = `${config.name}.${reference.columns[0].name}`;
				// The database checks the keys itself; none may take rows along on a rebuild.
				expect(key.onDelete ?? 'no action', name).toBe('no action');
				if (getTableName(reference.foreignTable) === 'accounts') continue; // accounts.ts
				if (!listed.has(name) && !blocking.has(name)) unclassified.push(name);
			}
		}
		expect(unclassified).toEqual([]);
	});

	it('lists only columns that point at the table they are listed under', () => {
		for (const [parent, list] of dependents) {
			for (const [column] of list) {
				const keys = getTableConfig(column.table as SQLiteTable).foreignKeys.map((key) =>
					key.reference()
				);
				const key = keys.find((reference) => reference.columns[0] === column);
				expect(key && getTableName(key.foreignTable), column.name).toBe(getTableName(parent));
			}
		}
	});
});

describe('deleteWithDependents', () => {
	let db: Database;

	beforeEach(async () => {
		db = await testDatabase();
	});

	const rows = async (table: SQLiteTable) => {
		const [row] = await db.select({ value: count() }).from(table);
		return row.value;
	};

	it('takes a property’s units, meters and cost items along and unlinks its documents', async () => {
		const { propertyId, unitId } = await seedUnit(db, 'a');
		await seedCostItem(db, 'a', propertyId);
		const [meter] = await db
			.insert(schema.meters)
			.values({ accountId: 'a', propertyId: propertyId, unitId, kind: 'heat', unit: 'kWh' })
			.returning();
		await db
			.insert(schema.meterReadings)
			.values({ accountId: 'a', meterId: meter.id, readAt: '2026-01-01', value: 1 });
		await db.insert(schema.documents).values({
			accountId: 'a',
			name: 'Grundriss.pdf',
			mimeType: 'application/pdf',
			size: 1,
			storageKey: 'a/plan',
			propertyId: propertyId,
			unitId
		});

		await runBatch(
			db,
			deleteWithDependents(db, schema.properties, eq(schema.properties.id, propertyId))
		);

		expect(await rows(schema.properties)).toBe(0);
		expect(await rows(schema.units)).toBe(0);
		expect(await rows(schema.meters)).toBe(0);
		expect(await rows(schema.meterReadings)).toBe(0);
		expect(await rows(schema.costItems)).toBe(0);
		const [document] = await db.select().from(schema.documents);
		expect(document).toMatchObject({ propertyId: null, unitId: null });
		expect(await integrityProblems(db)).toEqual([]);
	});

	it('leaves a referenced row in place and fails, as the schema did with restrict', async () => {
		const { unitId } = await seedUnit(db, 'a');
		await seedLease(db, 'a', unitId);
		await expect(
			runBatch(db, deleteWithDependents(db, schema.units, eq(schema.units.id, unitId)))
		).rejects.toThrow(/FOREIGN KEY/);
		expect(await rows(schema.units)).toBe(1);
	});

	it('deletes a tenant without leases and keeps the applicant who became them', async () => {
		const tenantId = await seedTenant(db, 'a');
		await runBatch(db, deleteWithDependents(db, schema.tenants, eq(schema.tenants.id, tenantId)));
		expect(await rows(schema.tenants)).toBe(0);
	});

	it('refuses to run without a condition', () => {
		expect(() => deleteWithDependents(db, schema.properties, undefined)).toThrow();
	});
});
