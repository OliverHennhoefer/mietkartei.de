import { beforeEach, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import type { Database } from './index';
import { chunk, chunkIds, rowsPerStatement, runBatch } from './batch';
import { accounts, properties, units } from './schema';
import { createSqliteDatabase } from './sqlite';

const address = { street: 'Lindenstraße 4', postalCode: '10115', city: 'Berlin' };

let db: Database;

beforeEach(async () => {
	db = createSqliteDatabase(':memory:');
	await db.insert(accounts).values({ id: 'a', name: 'Konto A' });
});

describe('runBatch', () => {
	it('runs all statements', async () => {
		await runBatch(db, [
			db.insert(properties).values({ accountId: 'a', name: 'Eins', ...address }),
			db.insert(properties).values({ accountId: 'a', name: 'Zwei', ...address }),
			db.update(properties).set({ city: 'Leipzig' }).where(eq(properties.name, 'Eins'))
		]);
		const rows = await db.select().from(properties);
		expect(rows.map((row) => [row.name, row.city]).sort()).toEqual([
			['Eins', 'Leipzig'],
			['Zwei', 'Berlin']
		]);
	});

	it('hands the statements to batch on D1 and skips an empty list', async () => {
		const batch = vi.fn(async () => []);
		const defer = { pragma: 'defer_foreign_keys' };
		const run = vi.fn(() => defer);
		const d1 = { batch, run } as unknown as Database;
		const statements = [db.insert(properties).values({ accountId: 'a', name: 'Eins', ...address })];
		await runBatch(d1, []);
		expect(batch).not.toHaveBeenCalled();
		await runBatch(d1, statements);
		// The foreign keys are checked at the end of the batch.
		expect(batch).toHaveBeenCalledWith([defer, ...statements]);
	});

	it('rolls everything back when one statement fails', async () => {
		await expect(
			runBatch(db, [
				db.insert(properties).values({ accountId: 'a', name: 'Eins', ...address }),
				db.insert(properties).values({ accountId: 'missing', name: 'Zwei', ...address })
			])
		).rejects.toThrow();
		expect(await db.select().from(properties)).toHaveLength(0);
	});

	it('checks the foreign keys at the end, so a parent may go before its children', async () => {
		const [property] = await db
			.insert(properties)
			.values({ accountId: 'a', name: 'Eins', ...address })
			.returning();
		await db
			.insert(units)
			.values({ accountId: 'a', propertyId: property.id, name: 'EG', kind: 'apartment' });
		await runBatch(db, [
			db.delete(properties).where(eq(properties.id, property.id)),
			db.delete(units).where(eq(units.propertyId, property.id))
		]);
		expect(await db.select().from(units)).toHaveLength(0);
		// A reference still broken at the end fails the whole batch.
		await expect(
			runBatch(db, [
				db.insert(units).values({ accountId: 'a', propertyId: 'x', name: 'EG', kind: 'apartment' })
			])
		).rejects.toThrow(/FOREIGN KEY/);
	});

	it('does nothing for an empty list', async () => {
		await runBatch(db, []);
		expect(await db.select().from(properties)).toHaveLength(0);
	});
});

describe('chunk', () => {
	it('splits into groups of the given size', () => {
		expect(chunk([1, 2, 3, 4, 5], 2)).toEqual([[1, 2], [3, 4], [5]]);
		expect(chunk([], 2)).toEqual([]);
	});
});

describe('rowsPerStatement', () => {
	it('keeps rows × columns below the 100 bound parameters of D1', async () => {
		const { bankTransactions, leaseTenants } = await import('./schema');
		for (const table of [bankTransactions, leaseTenants]) {
			const columns = Object.keys(table).length;
			const rows = rowsPerStatement(table);
			expect(rows * columns).toBeLessThanOrEqual(100);
			expect((rows + 1) * columns).toBeGreaterThan(100);
		}
	});
});

describe('chunkIds', () => {
	it('splits ids into groups that stay below the parameter limit', () => {
		const ids = Array.from({ length: 200 }, (_, index) => `id-${index}`);
		expect(chunkIds(ids).map((group) => group.length)).toEqual([90, 90, 20]);
	});
});
