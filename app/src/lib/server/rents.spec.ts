import { beforeEach, describe, expect, it } from 'vitest';
import type { Database } from './db';
import { createLease } from './leases';
import { listRentChanges } from './rents';
import { contextA, contextB, leaseInput, seedUnit, testDatabase } from './testing';

let db: Database;
let leaseId: string;
let foreignLeaseId: string;

beforeEach(async () => {
	db = await testDatabase();
	const { unitId } = await seedUnit(db, 'a');
	const { unitId: foreignUnit } = await seedUnit(db, 'b');
	const own = await createLease(db, contextA, leaseInput(unitId, { startDate: '2025-01-01' }));
	const foreign = await createLease(db, contextB, leaseInput(foreignUnit));
	if (!own.ok || !foreign.ok) throw new Error('setup failed');
	leaseId = own.id;
	foreignLeaseId = foreign.id;
});

describe('listRentChanges', () => {
	it('starts with the initial rent of the lease', async () => {
		const history = await listRentChanges(db, 'a', leaseId);
		expect(history.map((change) => [change.validFrom, change.baseRent, change.reason])).toEqual([
			['2025-01-01', 60000, 'initial']
		]);
	});

	it('does not read the history of another account', async () => {
		expect(await listRentChanges(db, 'a', foreignLeaseId)).toEqual([]);
	});
});
