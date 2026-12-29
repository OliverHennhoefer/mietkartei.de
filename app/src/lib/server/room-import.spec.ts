import { asc, eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { parseCsv } from '../csv';
import type { AuditContext } from './audit';
import type { Database } from './db';
import { isConflictError } from './db/errors';
import { auditLog, leases, leaseTenants, payments, rentCharges, tenants } from './db/schema';
import { readableCsv, readableTables } from './export-csv';
import {
	commitImport,
	loadImportContext,
	planImport,
	proposeMapping,
	type ImportKind
} from './import';
import { saveRoom } from './rooms';
import {
	contextA,
	contextB,
	integrityProblems,
	seedLease,
	seedTenant,
	seedUnit,
	testDatabase
} from './testing';

const year = { startDate: '2025-01-01', endDate: '2025-12-31' };
const firstHalf = { ...year, endDate: '2025-06-30' };
const secondHalf = { ...year, startDate: '2025-07-01' };

async function apartment(db: Database, context: AuditContext) {
	const { unitId } = await seedUnit(db, context.accountId, { name: 'EG', floorArea: 40 });
	const room = async (name: string, period: typeof year) => {
		const saved = await saveRoom(db, context, unitId, { name, floorArea: 15, ...period });
		if (!saved.ok) throw new Error(saved.message);
		return saved.id;
	};
	// The two registrations for Nord share a name and never overlap.
	const previous = await room('Nord', firstHalf);
	const north = await room('Nord', secondHalf);
	const south = await room('Süd', year);
	return { unitId, previous, north, south };
}

async function preview(db: Database, accountId: string, kind: ImportKind, csv: string) {
	const rows = parseCsv(csv);
	const { headerIndex, mapping } = proposeMapping(kind, rows);
	return planImport(kind, rows, headerIndex, mapping, await loadImportContext(db, accountId, kind));
}

describe('room history in CSV imports', () => {
	it('matches equal payments by room and date when tenants share a surname', async () => {
		const db = await testDatabase();
		const source = await apartment(db, contextA);
		const target = await apartment(db, contextB);
		for (const [firstName, roomId, period, date, note] of [
			['Ben', source.previous, firstHalf, '2025-06-30', 'A'],
			['Eva', source.north, secondHalf, '2025-07-01', 'B'],
			['Ada', source.south, year, '2025-07-01', 'C']
		] as const) {
			const tenantId = await seedTenant(db, 'a', { firstName, lastName: 'Beispiel' });
			const leaseId = await seedLease(db, 'a', source.unitId, {
				...period,
				roomId,
				tenantIds: [tenantId]
			});
			await db.insert(payments).values({ accountId: 'a', leaseId, date, amount: 40000, note });
		}

		// The receiving account must resolve the exported names to its own room ids.
		for (const kind of ['tenants', 'leases', 'payments'] as const) {
			const table = readableTables.find((table) => table.kind === kind)!;
			const plan = await preview(db, 'b', kind, await readableCsv(db, 'a', table));
			expect(await commitImport(db, contextB, plan)).toMatchObject({ count: 3, skipped: [] });
		}
		const posted = await db
			.select({ note: payments.note, room: leases.roomId, tenant: tenants.firstName })
			.from(payments)
			.innerJoin(leases, eq(leases.id, payments.leaseId))
			.innerJoin(leaseTenants, eq(leaseTenants.leaseId, leases.id))
			.innerJoin(tenants, eq(tenants.id, leaseTenants.tenantId))
			.where(eq(payments.accountId, 'b'))
			.orderBy(asc(payments.note));
		expect(posted).toEqual([
			{ note: 'A', room: target.previous, tenant: 'Ben' },
			{ note: 'B', room: target.north, tenant: 'Eva' },
			{ note: 'C', room: target.south, tenant: 'Ada' }
		]);
		expect(await integrityProblems(db)).toEqual([]);
	});

	it('rejects terms spanning two registrations and rolls back a batch if a room is retired after preview', async () => {
		const db = await testDatabase();
		const { unitId, north, south } = await apartment(db, contextA);
		await seedTenant(db, 'a', { lastName: 'Beispiel' });
		await seedTenant(db, 'a', { lastName: 'Muster' });
		const plan = await preview(
			db,
			'a',
			'leases',
			[
				'Objekt;Einheit;Mieter;Beginn;Ende;Kaltmiete;Zimmername;Anfangssaldo',
				'Haus;EG;Beispiel;01.01.2025;01.07.2025;350;Nord;',
				'Haus;EG;Beispiel;01.07.2025;;350;Nord;',
				'Haus;EG;Muster;01.07.2025;31.12.2025;350;Süd;50',
				'Haus;EG;Beispiel;01.07.2025;31.12.2025;350;nord;25'
			].join('\n')
		);
		expect(plan).toMatchObject({
			leases: [{ input: { roomId: south } }, { input: { roomId: north } }]
		});
		expect(plan.rows.slice(0, 2)).toMatchObject([
			{ reason: expect.stringContaining('Vertragszeitraum') },
			{ reason: expect.stringContaining('Vertragszeitraum') }
		]);

		const room = { ...secondHalf, name: 'Nord', floorArea: 15 };
		const shortened = { ...room, endDate: '2025-12-30' };
		expect(await saveRoom(db, contextA, unitId, shortened, north)).toMatchObject({ ok: true });
		await expect(commitImport(db, contextA, plan)).rejects.toSatisfy(isConflictError);
		expect(await db.select().from(leases)).toEqual([]);
		expect(await db.select().from(rentCharges)).toEqual([]);
		expect(await db.select().from(auditLog).where(eq(auditLog.entity, 'import'))).toEqual([]);
		expect(await saveRoom(db, contextA, unitId, room, north)).toMatchObject({ ok: true });
		expect(await commitImport(db, contextA, plan)).toMatchObject({ count: 2 });
		expect(await integrityProblems(db)).toEqual([]);
	});
});
