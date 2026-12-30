import { eq, sql } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import type { Database } from './db';
import {
	auditLog,
	depositTransactions,
	leasePersons,
	leaseTenants,
	leaseUnits,
	leases,
	operatingCostStatements,
	payments,
	rentCharges,
	rentChanges,
	statementResults
} from './db/schema';
import {
	addLeasePersons,
	createLease,
	deleteLeasePersons,
	endLease,
	getLease,
	isActive,
	leaseInputOf,
	leaseLabel,
	listLeasePersons,
	listLeases,
	listUnitsWithProperty,
	updateLease,
	addLeaseParty,
	partiesOn,
	updateLeaseParty
} from './leases';
import { leaseTenantName, greeting } from '../domain/addressee';
import { recipientLines } from './rent-adjustments';
import { deleteLease } from './deletion';
import { QUOTAS } from './quotas';
import { ensureCharges, postCharge } from './ledger';
import {
	contextA,
	contextB,
	integrityProblems,
	leaseInput,
	seedTenant,
	seedUnit,
	tenantInput,
	testDatabase
} from './testing';

let db: Database;

beforeEach(async () => {
	db = await testDatabase();
});

describe('isActive', () => {
	it('is active from the start date to the end date, inclusive', () => {
		const lease = { startDate: '2025-01-01', endDate: '2025-12-31' };
		expect(isActive(lease, '2024-12-31')).toBe(false);
		expect(isActive(lease, '2025-01-01')).toBe(true);
		expect(isActive(lease, '2025-12-31')).toBe(true);
		expect(isActive(lease, '2026-01-01')).toBe(false);
		expect(isActive({ startDate: '2025-01-01', endDate: null }, '2099-01-01')).toBe(true);
	});
});

describe('createLease', () => {
	it('creates the lease with tenants, extra units, the initial rent and an audit line', async () => {
		const { unitId, propertyId } = await seedUnit(db, 'a', { name: 'EG links' });
		const { unitId: parkingId } = await seedUnit(db, 'a', { name: 'Stellplatz 3' });
		const tenantId = await seedTenant(db, 'a');

		const result = await createLease(
			db,
			contextA,
			leaseInput(unitId, { tenantIds: [tenantId, tenantId], extraUnitIds: [parkingId, unitId] })
		);
		expect(result.ok).toBe(true);
		if (!result.ok) return;

		const lease = await getLease(db, 'a', result.id);
		expect(lease).toMatchObject({
			unit: { id: unitId, name: 'EG links' },
			property: { id: propertyId },
			baseRent: 60000,
			currentRent: { baseRent: 60000, operatingCostPrepayment: 15000, heatingCostPrepayment: 5000 },
			active: true
		});
		expect(leaseLabel(lease!)).toBe('EG links · Haus');
		// A property named after its unit does not name the unit twice.
		expect(
			leaseLabel({ unit: { name: 'Wohnung 14' }, property: { name: 'Parkallee 8, Wohnung 14' } })
		).toBe('Wohnung 14 · Parkallee 8');
		expect(leaseLabel({ unit: { name: 'Haus' }, property: { name: 'Haus' } })).toBe('Haus');
		// Only a whole part of the name counts, not a unit name that happens to be inside a word.
		expect(leaseLabel({ unit: { name: '1' }, property: { name: 'Parkallee 12' } })).toBe(
			'1 · Parkallee 12'
		);
		expect(leaseLabel({ unit: { name: 'Haus' }, property: { name: 'Hausstraße 8' } })).toBe(
			'Haus · Hausstraße 8'
		);
		expect(lease!.tenants.map((tenant) => tenant.id)).toEqual([tenantId]);
		// The main unit is never also an extra unit, and duplicates are dropped.
		expect(lease!.extraUnits.map((unit) => unit.id)).toEqual([parkingId]);

		const history = await db.select().from(rentChanges).where(eq(rentChanges.leaseId, result.id));
		expect(history).toHaveLength(1);
		expect(history[0]).toMatchObject({
			accountId: 'a',
			validFrom: '2025-01-01',
			reason: 'initial',
			status: 'approved',
			createdBy: 'user-a'
		});
		const persons = await db.select().from(leasePersons).where(eq(leasePersons.leaseId, result.id));
		expect(persons).toHaveLength(1);
		expect(persons[0]).toMatchObject({ accountId: 'a', validFrom: '2025-01-01', persons: 2 });
		const extra = await db.select().from(leaseUnits);
		expect(extra).toEqual([{ accountId: 'a', leaseId: result.id, unitId: parkingId }]);

		const audit = await db.select().from(auditLog).where(eq(auditLog.accountId, 'a'));
		expect(audit.map((entry) => [entry.entity, entry.entityId, entry.action])).toEqual([
			['lease', result.id, 'create']
		]);
	});

	it('refuses units and tenants of another account', async () => {
		const { unitId } = await seedUnit(db, 'a');
		const { unitId: foreignUnit } = await seedUnit(db, 'b');
		const foreignTenant = await seedTenant(db, 'b');

		expect(await createLease(db, contextA, leaseInput(foreignUnit))).toEqual({
			ok: false,
			reason: 'unknown-unit'
		});
		expect(
			await createLease(db, contextA, leaseInput(unitId, { extraUnitIds: [foreignUnit] }))
		).toEqual({ ok: false, reason: 'unknown-unit' });
		expect(
			await createLease(db, contextA, leaseInput(unitId, { tenantIds: [foreignTenant] }))
		).toEqual({ ok: false, reason: 'unknown-tenant' });
		expect(await listLeases(db, 'a')).toEqual([]);
		expect(await db.select().from(auditLog)).toEqual([]);
	});

	it('posts the opening balance with the lease, due at the ledger start', async () => {
		const { unitId } = await seedUnit(db, 'a');
		const result = await createLease(
			db,
			contextA,
			leaseInput(unitId, { startDate: '2020-01-01', ledgerStart: '2025-03-01' }),
			-4500
		);
		expect(result.ok).toBe(true);
		if (!result.ok) return;

		const charges = await db.select().from(rentCharges).where(eq(rentCharges.leaseId, result.id));
		// The rent charges come with the lease, from the ledger start on.
		const rents = charges.filter((charge) => charge.kind === 'rent');
		expect(rents.length).toBeGreaterThan(0);
		expect(rents.map((charge) => charge.period).sort()[0]).toBe('2025-03');
		expect(charges.filter((charge) => charge.kind !== 'rent')).toEqual([
			expect.objectContaining({
				accountId: 'a',
				kind: 'adjustment',
				period: '2025-03',
				dueDate: '2025-03-01',
				amount: -4500,
				note: 'Anfangssaldo'
			})
		]);
		const audit = await db.select().from(auditLog).where(eq(auditLog.accountId, 'a'));
		expect(audit.map((entry) => [entry.entityId, entry.action])).toEqual([
			[result.id, 'create'],
			[result.id, 'post']
		]);
	});
});

describe('explicit roles on a shared lease', () => {
	it('resolves inline names and keeps the postal contact independent of roles and entry order', async () => {
		const { unitId } = await seedUnit(db, 'a');
		const contact = await seedTenant(db, 'a', {
			firstName: 'Alex',
			lastName: 'Gast',
			street: 'Nebenweg 9',
			postalCode: '10115',
			city: 'Berlin'
		});
		const ben = await seedTenant(db, 'a', {
			firstName: 'Ben',
			lastName: 'Test',
			salutation: null,
			street: 'Weg 1',
			city: 'Kiel'
		});
		const anna = tenantInput({ firstName: 'Anna', lastName: 'Test', salutation: null });
		const input = leaseInput(unitId, {
			tenantIds: [contact, ben],
			mainTenantIds: [ben, 'new:Anna|Test'],
			contactTenantId: contact
		});
		const result = await createLease(db, contextA, input, null, [anna]);
		if (!result.ok) throw new Error(result.reason);
		const lease = (await getLease(db, 'a', result.id))!;
		expect(lease.mainTenantId).toBeNull();
		expect(leaseTenantName(lease.tenants)).toBe('Anna Test, Ben Test');
		expect(greeting(lease.tenants)).toBe('Guten Tag Anna Test, Ben Test,');
		expect(recipientLines(lease)).toEqual(['Anna Test', 'Ben Test', 'Nebenweg 9', '10115 Berlin']);
		const edit = leaseInputOf(lease);
		expect(edit.contactTenantId).toBe(contact);
		const annaId = edit.mainTenantIds!.find((id) => id !== ben)!;
		expect(
			await updateLease(db, contextA, result.id, {
				...edit,
				tenantIds: edit.tenantIds.reverse(),
				contactTenantId: annaId
			})
		).toEqual({ ok: true });
		const changed = (await getLease(db, 'a', result.id))!;
		expect(leaseTenantName(changed.tenants)).toBe('Anna Test, Ben Test');
		expect(leaseInputOf(changed).contactTenantId).toBe(annaId);
		expect(
			await updateLeaseParty(db, contextA, result.id, annaId, {
				joinedOn: null,
				leftOn: '2025-03-31'
			})
		).toEqual({ ok: true });
		const after = (await getLease(db, 'a', result.id))!;
		expect(leaseTenantName(after.tenants)).toBe('Ben Test');
		expect(after.tenants.some((t) => t.isContact)).toBe(false);
		expect(after.parties).toHaveLength(3);
		expect(
			await updateLeaseParty(db, contextA, result.id, ben, { joinedOn: null, leftOn: '2025-04-30' })
		).toEqual({ ok: false, reason: 'no-main-tenant' });
		expect(
			await updateLease(db, contextA, result.id, { ...edit, mainTenantIds: [annaId] })
		).toEqual({ ok: false, reason: 'no-main-tenant' });
		expect(
			await updateLease(db, contextA, result.id, { ...edit, mainTenantIds: ['other'] })
		).toEqual({ ok: false, reason: 'unknown-tenant' });
	});

	it('keeps legacy family addressing until an explicit edit and preserves dated additions', async () => {
		const { unitId } = await seedUnit(db, 'a');
		const a = await seedTenant(db, 'a', { firstName: 'Anna', lastName: 'Blau' });
		const b = await seedTenant(db, 'a', { firstName: 'Ben', lastName: 'Blau' });
		const c = await seedTenant(db, 'a', { firstName: 'Clara', lastName: 'Neu' });
		const input = leaseInput(unitId, { tenantIds: [b, a] });
		expect(await createLease(db, contextA, { ...input, contactTenantId: c })).toEqual({
			ok: false,
			reason: 'unknown-tenant'
		});
		const created = await createLease(db, contextA, input);
		if (!created.ok) throw new Error(created.reason);
		const read = async () => (await getLease(db, 'a', created.id))!;
		expect(
			await updateLease(db, contextA, created.id, { ...leaseInputOf(await read()), notes: 'Test' })
		).toEqual({ ok: true });
		expect(leaseTenantName((await read()).tenants)).toBe('Familie Blau');
		await updateLease(db, contextA, created.id, { ...input, mainTenantIds: [a, b] });
		expect(leaseTenantName((await read()).tenants)).toBe('Anna Blau, Ben Blau');
		await addLeaseParty(db, contextA, created.id, c, '2025-07-01');
		const joined = await read();
		expect(joined.parties.find((p) => p.tenant.id === c)?.tenant.isMainTenant).toBe(false);
		await updateLease(db, contextA, created.id, {
			...leaseInputOf(joined),
			mainTenantIds: [a, b, c]
		});
		expect(leaseTenantName(partiesOn((await read()).parties, '2025-06-30'))).toBe(
			'Anna Blau, Ben Blau'
		);
		expect(leaseTenantName(partiesOn((await read()).parties, '2025-07-01'))).toBe(
			'Anna Blau, Ben Blau, Clara Neu'
		);
	});
});

describe('the main tenant', () => {
	it('is the first tenant of the form, also a new one, and changes with the edit', async () => {
		const { unitId } = await seedUnit(db, 'a');
		const adler = await seedTenant(db, 'a', { firstName: 'Abe', lastName: 'Adler' });
		const zander = await seedTenant(db, 'a', { firstName: 'Zoe', lastName: 'Zander' });
		const created = await createLease(
			db,
			contextA,
			leaseInput(unitId, { tenantIds: [zander, adler] })
		);
		if (!created.ok) throw new Error('setup failed');
		const names = async (id: string) =>
			(await getLease(db, 'a', id))!.tenants.map((tenant) => tenant.lastName);
		expect(await names(created.id)).toEqual(['Zander', 'Adler']);

		await updateLease(db, contextA, created.id, leaseInput(unitId, { tenantIds: [adler, zander] }));
		expect(await names(created.id)).toEqual(['Adler', 'Zander']);

		// A new tenant typed first into the form is the main tenant of the new lease.
		const { unitId: other } = await seedUnit(db, 'a', { name: 'OG' });
		const typed = { ...tenantInput(), firstName: 'Mia', lastName: 'Neu' };
		const withNew = await createLease(
			db,
			contextA,
			leaseInput(other, { tenantIds: [adler] }),
			null,
			[typed],
			true
		);
		if (!withNew.ok) throw new Error('setup failed');
		expect(await names(withNew.id)).toEqual(['Neu', 'Adler']);
	});
});

describe('one lease per unit at a time', () => {
	it('refuses a lease that overlaps another of its main or extra units', async () => {
		const { unitId: flat } = await seedUnit(db, 'a', { name: 'Wohnung' });
		const { unitId: parking } = await seedUnit(db, 'a', { name: 'Stellplatz' });
		const first = await createLease(
			db,
			contextA,
			leaseInput(flat, { extraUnitIds: [parking], endDate: '2025-06-30' })
		);
		if (!first.ok) throw new Error('setup failed');

		// Two leases at once would split the unit's operating costs between them.
		expect(await createLease(db, contextA, leaseInput(flat, { startDate: '2025-06-30' }))).toEqual({
			ok: false,
			reason: 'overlap',
			date: '2025-01-01'
		});
		expect(
			await createLease(db, contextA, leaseInput(parking, { startDate: '2025-03-01' }))
		).toMatchObject({ ok: false, reason: 'overlap' });
		// The day after the end is free.
		const next = await createLease(db, contextA, leaseInput(flat, { startDate: '2025-07-01' }));
		expect(next).toEqual({ ok: true, id: expect.any(String) });
		if (!next.ok) return;

		// Neither an edit nor a later end may reach into the next lease.
		const lease = await getLease(db, 'a', first.id);
		expect(
			await updateLease(db, contextA, first.id, { ...leaseInputOf(lease!), endDate: null })
		).toEqual({ ok: false, reason: 'overlap', date: '2025-07-01' });
		expect(
			await updateLease(db, contextA, first.id, { ...leaseInputOf(lease!), baseRent: 61000 })
		).toEqual({ ok: true });
		expect(
			await endLease(db, contextA, first.id, {
				terminatedAt: '2025-03-01',
				terminatedBy: 'tenant',
				endDate: '2025-08-31'
			})
		).toEqual({ overlap: '2025-07-01' });
	});

	it('refuses the second of two leases saved at the same time', async () => {
		const { unitId: flat } = await seedUnit(db, 'a', { name: 'Wohnung' });
		const { unitId: parking } = await seedUnit(db, 'a', { name: 'Stellplatz' });
		// Both pass the check before their batch (two tabs, owner and Mitverwalter at once).
		const results = await Promise.all([
			createLease(db, contextA, leaseInput(flat)),
			createLease(
				db,
				contextA,
				leaseInput(parking, { extraUnitIds: [flat], startDate: '2025-06-01' })
			)
		]);
		expect(results.map((result) => result.ok)).toEqual([true, false]);
		expect(results[1]).toEqual({ ok: false, reason: 'overlap', date: '2025-01-01' });
		expect(await db.select().from(leases)).toHaveLength(1);
		expect(await integrityProblems(db)).toEqual([]);

		// An edit and an end that race a new lease into the same days are refused the same way.
		const first = results[0];
		if (!first.ok) throw new Error('setup failed');
		const ended = await endLease(db, contextA, first.id, {
			terminatedAt: '2025-03-01',
			terminatedBy: 'tenant',
			endDate: '2025-06-30'
		});
		expect(ended).toBe('ended');
		const lease = await getLease(db, 'a', first.id);
		const [edit, end, next] = await Promise.all([
			updateLease(db, contextA, first.id, { ...leaseInputOf(lease!), endDate: '2025-08-31' }),
			endLease(db, contextA, first.id, {
				terminatedAt: '2025-03-01',
				terminatedBy: 'tenant',
				endDate: '2025-09-30'
			}),
			createLease(db, contextA, leaseInput(flat, { startDate: '2025-07-01' }))
		]);
		expect(edit).toEqual({ ok: true });
		expect(end).toBe('ended');
		expect(next).toEqual({ ok: false, reason: 'overlap', date: '2025-01-01' });
		expect(await integrityProblems(db)).toEqual([]);
	});

	it('refuses an edit or an end that loses the race against another lease', async () => {
		const { unitId } = await seedUnit(db, 'a');
		const first = await createLease(db, contextA, leaseInput(unitId, { endDate: '2025-03-31' }));
		if (!first.ok) throw new Error('setup failed');
		const lease = await getLease(db, 'a', first.id);
		/** The database as a request sees it while another one saves a lease from `startDate` first. */
		const racing = (startDate: string) =>
			new Proxy(db, {
				get(target, key) {
					if (key !== 'transaction') return Reflect.get(target, key);
					return (run: () => void) => {
						target
							.insert(leases)
							.values({ ...leaseInput(unitId, { startDate, endDate: startDate }), accountId: 'a' })
							.run();
						return target.transaction(run);
					};
				}
			});
		expect(
			await updateLease(racing('2025-05-01'), contextA, first.id, {
				...leaseInputOf(lease!),
				endDate: '2025-05-31'
			})
		).toEqual({ ok: false, reason: 'overlap', date: '2025-05-01' });
		expect(
			await endLease(racing('2025-04-15'), contextA, first.id, {
				terminatedAt: '2025-03-01',
				terminatedBy: 'tenant',
				endDate: '2025-04-30'
			})
		).toEqual({ overlap: '2025-04-15' });
		expect((await getLease(db, 'a', first.id))?.endDate).toBe('2025-03-31');
		expect(await integrityProblems(db)).toEqual([]);
	});

	it('passes on a failed batch that is not an overlap', async () => {
		const { unitId } = await seedUnit(db, 'a');
		const first = await createLease(db, contextA, leaseInput(unitId, { endDate: '2025-06-30' }));
		if (!first.ok) throw new Error('setup failed');
		const lease = await getLease(db, 'a', first.id);
		await db.run(
			sql`create trigger refuse_audit before insert on audit_log begin select raise(abort, 'refused'); end`
		);
		await expect(
			createLease(db, contextA, leaseInput(unitId, { startDate: '2025-07-01' }))
		).rejects.toThrow('refused');
		await expect(
			updateLease(db, contextA, first.id, { ...leaseInputOf(lease!), baseRent: 61000 })
		).rejects.toThrow('refused');
		await expect(
			endLease(db, contextA, first.id, {
				terminatedAt: '2025-03-01',
				terminatedBy: 'tenant',
				endDate: '2025-05-31'
			})
		).rejects.toThrow('refused');
	});

	it('is checked by integrityProblems', async () => {
		const { unitId } = await seedUnit(db, 'a');
		const first = await createLease(db, contextA, leaseInput(unitId, { endDate: '2025-06-30' }));
		const second = await createLease(db, contextA, leaseInput(unitId, { startDate: '2025-07-01' }));
		if (!first.ok || !second.ok) throw new Error('setup failed');
		expect(await integrityProblems(db)).toEqual([]);
		await db.update(leases).set({ endDate: '2025-07-01' }).where(eq(leases.id, first.id));
		expect(await integrityProblems(db)).toEqual([
			'2 leases share a unit on a day with another lease'
		]);
	});

	it('does not look at the units of another account', async () => {
		const { unitId } = await seedUnit(db, 'a');
		expect((await createLease(db, contextA, leaseInput(unitId))).ok).toBe(true);
		const { unitId: foreign } = await seedUnit(db, 'b');
		expect((await createLease(db, contextB, leaseInput(foreign))).ok).toBe(true);
	});
});

describe('a refused charge sync', () => {
	/** Runs the command while the account may hold no more rent charges than it has. */
	async function withoutChargeRoom(command: () => Promise<unknown>) {
		const limit = QUOTAS.rentCharges.max;
		QUOTAS.rentCharges.max = (await db.select().from(rentCharges)).length;
		try {
			await expect(command()).rejects.toMatchObject({ status: 409 });
		} finally {
			QUOTAS.rentCharges.max = limit;
		}
	}

	it('creates no lease', async () => {
		const { unitId } = await seedUnit(db, 'a');
		await withoutChargeRoom(() => createLease(db, contextA, leaseInput(unitId)));
		expect(await listLeases(db, 'a')).toEqual([]);
		expect(await db.select().from(rentChanges)).toEqual([]);
		expect(await db.select().from(auditLog)).toEqual([]);
	});

	it('counts the opening balance against the limit', async () => {
		// The same lease in another account shows how many rent charges it generates.
		const { unitId: foreignUnit } = await seedUnit(db, 'b');
		await createLease(db, contextB, leaseInput(foreignUnit));
		const rents = await db.select().from(rentCharges).where(eq(rentCharges.accountId, 'b'));
		const { unitId } = await seedUnit(db, 'a');
		const limit = QUOTAS.rentCharges.max;
		QUOTAS.rentCharges.max = rents.length;
		try {
			await expect(createLease(db, contextA, leaseInput(unitId), -4500)).rejects.toMatchObject({
				status: 409
			});
		} finally {
			QUOTAS.rentCharges.max = limit;
		}
		expect(await listLeases(db, 'a')).toEqual([]);
		expect(await db.select().from(rentCharges).where(eq(rentCharges.accountId, 'a'))).toEqual([]);
	});

	it('leaves an edited lease as it was', async () => {
		const { unitId } = await seedUnit(db, 'a');
		const result = await createLease(db, contextA, leaseInput(unitId));
		if (!result.ok) throw new Error('setup failed');
		const before = await getLease(db, 'a', result.id);
		const history = await db.select().from(rentChanges);
		// An earlier start adds the months of 2024 to the ledger.
		await withoutChargeRoom(() =>
			updateLease(db, contextA, result.id, leaseInput(unitId, { startDate: '2024-01-01' }))
		);
		expect(await getLease(db, 'a', result.id)).toEqual(before);
		expect(await db.select().from(rentChanges)).toEqual(history);
		expect(await db.select().from(auditLog).where(eq(auditLog.action, 'update'))).toEqual([]);
	});
});

describe('listLeases and getLease', () => {
	it('lists only the leases of the account, newest start first', async () => {
		const { unitId } = await seedUnit(db, 'a');
		const { unitId: foreignUnit } = await seedUnit(db, 'b');
		await createLease(
			db,
			contextA,
			leaseInput(unitId, { startDate: '2020-01-01', endDate: '2022-12-31' })
		);
		await createLease(db, contextA, leaseInput(unitId, { startDate: '2023-01-01' }));
		await createLease(db, contextB, leaseInput(foreignUnit));

		const starts = (await listLeases(db, 'a')).map((lease) => [lease.startDate, lease.active]);
		expect(starts).toEqual([
			['2023-01-01', true],
			['2020-01-01', false]
		]);
	});

	it('filters by unit (including extra units) and tenant', async () => {
		const { unitId: flat } = await seedUnit(db, 'a', { name: 'Wohnung' });
		const { unitId: parking } = await seedUnit(db, 'a', {
			name: 'Stellplatz',
			propertyName: 'Garage'
		});
		const tenantId = await seedTenant(db, 'a');
		const withParking = await createLease(
			db,
			contextA,
			leaseInput(flat, { extraUnitIds: [parking], tenantIds: [tenantId], endDate: '2025-06-30' })
		);
		const parkingOnly = await createLease(
			db,
			contextA,
			leaseInput(parking, { startDate: '2025-07-01' })
		);
		if (!withParking.ok || !parkingOnly.ok) throw new Error('setup failed');

		const ids = (leases: { id: string }[]) => leases.map((lease) => lease.id).sort();
		expect(ids(await listLeases(db, 'a', { unitId: parking }))).toEqual(
			[withParking.id, parkingOnly.id].sort()
		);
		expect(ids(await listLeases(db, 'a', { unitId: flat }))).toEqual([withParking.id]);
		expect(ids(await listLeases(db, 'a', { tenantId }))).toEqual([withParking.id]);
	});

	it('does not return a lease of another account', async () => {
		const { unitId: foreignUnit } = await seedUnit(db, 'b');
		const result = await createLease(db, contextB, leaseInput(foreignUnit));
		if (!result.ok) throw new Error('setup failed');
		expect(await getLease(db, 'a', result.id)).toBeUndefined();
		expect(await getLease(db, 'b', result.id)).toBeDefined();
	});

	it('reports the rent valid today as the current rent', async () => {
		const { unitId } = await seedUnit(db, 'a');
		const result = await createLease(db, contextA, leaseInput(unitId, { startDate: '2020-01-01' }));
		if (!result.ok) throw new Error('setup failed');
		await db.insert(rentChanges).values({
			accountId: 'a',
			leaseId: result.id,
			validFrom: '2021-01-01',
			baseRent: 65000,
			operatingCostPrepayment: 15000,
			heatingCostPrepayment: 5000,
			reason: 'manual',
			status: 'approved'
		});
		await db.insert(rentChanges).values({
			accountId: 'a',
			leaseId: result.id,
			validFrom: '2099-01-01',
			baseRent: 99000,
			reason: 'manual',
			status: 'approved'
		});
		expect((await getLease(db, 'a', result.id))!.currentRent.baseRent).toBe(65000);
	});
});

describe('updateLease', () => {
	it('replaces tenants and extra units and moves the initial rent with the start date', async () => {
		const { unitId } = await seedUnit(db, 'a');
		const { unitId: parking } = await seedUnit(db, 'a', { name: 'Stellplatz' });
		const first = await seedTenant(db, 'a', { firstName: 'Eins' });
		const second = await seedTenant(db, 'a', { firstName: 'Zwei' });
		const result = await createLease(
			db,
			contextA,
			leaseInput(unitId, { tenantIds: [first], extraUnitIds: [parking] })
		);
		if (!result.ok) throw new Error('setup failed');
		await db.insert(rentChanges).values({
			accountId: 'a',
			leaseId: result.id,
			validFrom: '2026-01-01',
			baseRent: 65000,
			reason: 'manual'
		});

		const updated = await updateLease(
			db,
			contextA,
			result.id,
			leaseInput(unitId, {
				tenantIds: [second],
				extraUnitIds: [],
				startDate: '2025-02-01',
				baseRent: 61000,
				persons: 3
			})
		);
		expect(updated).toEqual({ ok: true });

		const lease = await getLease(db, 'a', result.id);
		expect(lease).toMatchObject({ startDate: '2025-02-01', baseRent: 61000, persons: 3 });
		expect(lease!.tenants.map((tenant) => tenant.firstName)).toEqual(['Zwei']);
		expect(lease!.extraUnits).toEqual([]);
		const persons = await db.select().from(leasePersons).where(eq(leasePersons.leaseId, result.id));
		expect(persons.map((row) => [row.validFrom, row.persons])).toEqual([['2025-02-01', 3]]);

		const history = await db
			.select({ validFrom: rentChanges.validFrom, baseRent: rentChanges.baseRent })
			.from(rentChanges)
			.where(eq(rentChanges.leaseId, result.id))
			.orderBy(rentChanges.validFrom);
		expect(history).toEqual([
			{ validFrom: '2025-02-01', baseRent: 61000 },
			{ validFrom: '2026-01-01', baseRent: 65000 }
		]);
	});

	it('refuses to update a lease of another account or with foreign references', async () => {
		const { unitId } = await seedUnit(db, 'a');
		const { unitId: foreignUnit } = await seedUnit(db, 'b');
		const own = await createLease(db, contextA, leaseInput(unitId));
		const foreign = await createLease(db, contextB, leaseInput(foreignUnit));
		if (!own.ok || !foreign.ok) throw new Error('setup failed');

		expect(await updateLease(db, contextA, foreign.id, leaseInput(unitId))).toEqual({
			ok: false,
			reason: 'missing'
		});
		expect(await updateLease(db, contextA, own.id, leaseInput(foreignUnit))).toEqual({
			ok: false,
			reason: 'unknown-unit'
		});
		expect((await getLease(db, 'a', own.id))!.unitId).toBe(unitId);
	});

	it('corrects the initial amounts, deposit and persons, and later rows that inherited them', async () => {
		const { unitId } = await seedUnit(db, 'a');
		const tenantId = await seedTenant(db, 'a');
		const result = await createLease(db, contextA, leaseInput(unitId, { tenantIds: [tenantId] }));
		if (!result.ok) throw new Error('setup failed');
		// A § 560 row copied the Kaltmiete of 600 €; a manual row set its own Kaltmiete of 700 €.
		await db.insert(rentChanges).values([
			{
				accountId: 'a',
				leaseId: result.id,
				validFrom: '2025-06-01',
				baseRent: 60000,
				operatingCostPrepayment: 17000,
				heatingCostPrepayment: 5000,
				reason: 'statement'
			},
			{
				accountId: 'a',
				leaseId: result.id,
				validFrom: '2026-01-01',
				baseRent: 70000,
				operatingCostPrepayment: 17000,
				heatingCostPrepayment: 5000,
				reason: 'manual'
			}
		]);
		// The Kaltmiete was typed as 600 € instead of 610 €, the heating prepayment as 50 € instead
		// of 55 €, the deposit and the persons wrong too.
		expect(
			await updateLease(
				db,
				contextA,
				result.id,
				leaseInput(unitId, {
					tenantIds: [tenantId],
					baseRent: 61000,
					heatingCostPrepayment: 5500,
					securityDeposit: 183000,
					persons: 3
				})
			)
		).toEqual({ ok: true });
		const history = await db
			.select()
			.from(rentChanges)
			.where(eq(rentChanges.leaseId, result.id))
			.orderBy(rentChanges.validFrom);
		// The § 560 row takes 610 € (it carried the old 600 €); the manual row keeps its 700 €. Both
		// carried the heating prepayment of 50 € and take 55 €.
		expect(
			history.map((row) => [row.validFrom, row.reason, row.baseRent, row.heatingCostPrepayment])
		).toEqual([
			['2025-01-01', 'initial', 61000, 5500],
			['2025-06-01', 'statement', 61000, 5500],
			['2026-01-01', 'manual', 70000, 5500]
		]);
		const lease = await getLease(db, 'a', result.id);
		expect(lease).toMatchObject({ securityDeposit: 183000, persons: 3 });
		const persons = await db.select().from(leasePersons).where(eq(leasePersons.leaseId, result.id));
		expect(persons.map((row) => [row.validFrom, row.persons])).toEqual([['2025-01-01', 3]]);
		const [entry] = await db
			.select()
			.from(auditLog)
			.where(eq(auditLog.action, 'update'))
			.orderBy(auditLog.at);
		expect(entry.summary).toBe(
			'Mietvertrag geändert: Kaltmiete bei Vertragsbeginn 610,00\u00a0€, Heizkostenvorauszahlung 55,00\u00a0€, Kaution 1.830,00\u00a0€, Personen bei Einzug 3 (gilt auch für 2 spätere Mietänderungen)'
		);
	});

	it('names a changed operating cost prepayment in the log, and nothing when nothing changed', async () => {
		const { unitId } = await seedUnit(db, 'a');
		const tenantId = await seedTenant(db, 'a');
		const result = await createLease(db, contextA, leaseInput(unitId, { tenantIds: [tenantId] }));
		if (!result.ok) throw new Error(result.reason);
		const update = (overrides: Parameters<typeof leaseInput>[1]) =>
			updateLease(
				db,
				contextA,
				result.id,
				leaseInput(unitId, { tenantIds: [tenantId], ...overrides })
			);
		const summaries = async () =>
			(await db.select().from(auditLog).where(eq(auditLog.action, 'update'))).map(
				(entry) => entry.summary
			);
		expect(await update({ operatingCostPrepayment: 16000 })).toEqual({ ok: true });
		expect(await summaries()).toEqual([
			'Mietvertrag geändert: Betriebskostenvorauszahlung 160,00\u00a0€'
		]);
		expect(await update({ operatingCostPrepayment: 16000 })).toEqual({ ok: true });
		expect((await summaries()).sort()).toEqual([
			'Mietvertrag geändert',
			'Mietvertrag geändert: Betriebskostenvorauszahlung 160,00\u00a0€'
		]);
	});

	it('names the tenants who joined or left the lease in the log', async () => {
		const { unitId } = await seedUnit(db, 'a');
		const anna = await seedTenant(db, 'a', { firstName: 'Anna', lastName: 'Alt' });
		const ben = await seedTenant(db, 'a', { firstName: 'Ben', lastName: 'Bleibt' });
		const clara = await seedTenant(db, 'a', { firstName: 'Clara', lastName: 'Neu' });
		const result = await createLease(db, contextA, leaseInput(unitId, { tenantIds: [anna, ben] }));
		if (!result.ok) throw new Error(result.reason);
		expect(
			await updateLease(db, contextA, result.id, leaseInput(unitId, { tenantIds: [ben, clara] }))
		).toEqual({ ok: true });
		const [entry] = await db.select().from(auditLog).where(eq(auditLog.action, 'update'));
		expect(entry.summary).toBe(
			'Mietvertrag geändert: Mieter hinzugefügt: Clara Neu, Mieter entfernt: Anna Alt'
		);
	});

	it('refuses a start date on or after a later rent change or persons row instead of failing', async () => {
		const { unitId } = await seedUnit(db, 'a');
		const tenantId = await seedTenant(db, 'a');
		const result = await createLease(db, contextA, leaseInput(unitId, { tenantIds: [tenantId] }));
		if (!result.ok) throw new Error('setup failed');
		await db.insert(rentChanges).values({
			accountId: 'a',
			leaseId: result.id,
			validFrom: '2026-01-01',
			baseRent: 65000,
			reason: 'graduated'
		});
		await db
			.insert(leasePersons)
			.values({ accountId: 'a', leaseId: result.id, validFrom: '2025-09-01', persons: 3 });
		const move = (startDate: string) =>
			updateLease(
				db,
				contextA,
				result.id,
				leaseInput(unitId, { tenantIds: [tenantId], startDate })
			);

		// On the day of the persons row (the unique index would have failed the batch) and after
		// the rent change: refused, naming the earliest blocking date.
		expect(await move('2025-09-01')).toEqual({
			ok: false,
			reason: 'start-after-changes',
			date: '2025-09-01'
		});
		expect(await move('2026-01-01')).toEqual({
			ok: false,
			reason: 'start-after-changes',
			date: '2025-09-01'
		});
		expect((await getLease(db, 'a', result.id))!.startDate).toBe('2025-01-01');
		// Before both rows: fine.
		expect(await move('2025-03-01')).toEqual({ ok: true });
	});

	it('keeps a unit in every property whose statement settled the lease', async () => {
		const home = await seedUnit(db, 'a', { propertyName: 'Haus' });
		const away = await seedUnit(db, 'a', { propertyName: 'Anderes Haus' });
		const result = await createLease(db, contextA, leaseInput(home.unitId));
		if (!result.ok) throw new Error('setup failed');
		const [statement] = await db
			.insert(operatingCostStatements)
			.values({
				accountId: 'a',
				propertyId: home.propertyId,
				periodStart: '2025-01-01',
				periodEnd: '2025-12-31',
				status: 'approved'
			})
			.returning({ id: operatingCostStatements.id });
		await db.insert(statementResults).values({
			accountId: 'a',
			statementId: statement.id,
			leaseId: result.id,
			balance: 0,
			result: '{}'
		});

		expect(await updateLease(db, contextA, result.id, leaseInput(away.unitId))).toEqual({
			ok: false,
			reason: 'settled-property'
		});
		// Another unit elsewhere may come along, as long as one stays in the settled property.
		expect(
			await updateLease(
				db,
				contextA,
				result.id,
				leaseInput(away.unitId, { extraUnitIds: [home.unitId] })
			)
		).toEqual({ ok: true });
		expect(await integrityProblems(db)).toEqual([]);
	});
});

describe('listLeases with many leases', () => {
	it('binds at most 100 parameters per statement (D1) and keeps tenants and units in order', async () => {
		const zed = await seedTenant(db, 'a', { firstName: 'Zoe', lastName: 'Zander' });
		const abe = await seedTenant(db, 'a', { firstName: 'Abe', lastName: 'Adler' });
		for (let index = 0; index < 120; index += 1) {
			const { unitId } = await seedUnit(db, 'a');
			const lease = await createLease(
				db,
				contextA,
				leaseInput(unitId, { tenantIds: [zed, abe], startDate: '2025-01-01' })
			);
			if (!lease.ok) throw new Error('setup failed');
		}
		// SQLite allows thousands of variables; D1 refuses more than 100. Count them here.
		const client = (db as unknown as { $client: { prepare: (sql: string) => unknown } }).$client;
		const prepare = client.prepare.bind(client);
		let most = 0;
		client.prepare = (sql: string) => {
			most = Math.max(most, (sql.match(/\?/g) ?? []).length);
			return prepare(sql);
		};
		try {
			const leases = await listLeases(db, 'a');
			expect(leases).toHaveLength(120);
			expect(leases.every((lease) => lease.currentRent.baseRent === 60000)).toBe(true);
			// The main tenant (the first of the form) first, the others by name.
			expect(leases[119].tenants.map((tenant) => tenant.lastName)).toEqual(['Zander', 'Adler']);
		} finally {
			client.prepare = prepare;
		}
		expect(most).toBeGreaterThan(0);
		expect(most).toBeLessThanOrEqual(100);
	});
});

describe('deleteLease', () => {
	it('deletes the lease with its links, rent history and rent charges, and logs it', async () => {
		const { unitId } = await seedUnit(db, 'a');
		const { unitId: parking } = await seedUnit(db, 'a', { name: 'Stellplatz' });
		const tenantId = await seedTenant(db, 'a');
		const result = await createLease(
			db,
			contextA,
			leaseInput(unitId, { tenantIds: [tenantId], extraUnitIds: [parking] })
		);
		if (!result.ok) throw new Error('setup failed');
		await ensureCharges(db, 'a', [result.id], '2025-03');

		expect(await deleteLease(db, contextA, result.id)).toBe('deleted');
		expect(await getLease(db, 'a', result.id)).toBeUndefined();
		expect(await db.select().from(leaseTenants)).toEqual([]);
		expect(await db.select().from(leaseUnits)).toEqual([]);
		expect(await db.select().from(leasePersons)).toEqual([]);
		expect(await db.select().from(rentChanges)).toEqual([]);
		expect(await db.select().from(rentCharges)).toEqual([]);
		const audit = await db.select().from(auditLog).where(eq(auditLog.action, 'delete'));
		expect(audit[0]?.summary).toBe('Mietvertrag EG links · Haus gelöscht');
	});

	it('does not delete a lease of another account', async () => {
		const { unitId: foreignUnit } = await seedUnit(db, 'b');
		const foreign = await createLease(db, contextB, leaseInput(foreignUnit));
		if (!foreign.ok) throw new Error('setup failed');
		expect(await deleteLease(db, contextA, foreign.id)).toBe('missing');
		expect(await getLease(db, 'b', foreign.id)).toBeDefined();
	});

	it('refuses to delete a lease with deposit movements on it', async () => {
		const { unitId } = await seedUnit(db, 'a');
		const result = await createLease(db, contextA, leaseInput(unitId));
		if (!result.ok) throw new Error('setup failed');
		await db.insert(depositTransactions).values({
			accountId: 'a',
			leaseId: result.id,
			date: '2025-01-03',
			amount: 60000,
			kind: 'received'
		});
		expect(await deleteLease(db, contextA, result.id)).toBe('in-use');
		expect(await getLease(db, 'a', result.id)).toBeDefined();
	});

	it('refuses to delete a lease with payments or corrections on it', async () => {
		const { unitId } = await seedUnit(db, 'a');
		const paid = await createLease(db, contextA, leaseInput(unitId, { endDate: '2025-06-30' }));
		const corrected = await createLease(
			db,
			contextA,
			leaseInput(unitId, { startDate: '2025-07-01' })
		);
		if (!paid.ok || !corrected.ok) throw new Error('setup failed');
		await db
			.insert(payments)
			.values({ accountId: 'a', leaseId: paid.id, date: '2025-02-03', amount: 80000 });
		await postCharge(db, contextA, {
			leaseId: corrected.id,
			kind: 'adjustment',
			period: '2025-01',
			dueDate: '2025-01-01',
			amount: 12000,
			note: 'Anfangssaldo'
		});
		expect(await deleteLease(db, contextA, paid.id)).toBe('in-use');
		expect(await deleteLease(db, contextA, corrected.id)).toBe('in-use');
		expect(await getLease(db, 'a', paid.id)).toBeDefined();
		expect(await getLease(db, 'a', corrected.id)).toBeDefined();
	});
});

describe('listUnitsWithProperty', () => {
	it('lists the units of the account with their property, sorted by property then unit', async () => {
		await seedUnit(db, 'a', { name: 'OG', propertyName: 'Haus B' });
		await seedUnit(db, 'a', { name: 'EG', propertyName: 'Haus A' });
		await seedUnit(db, 'b', { name: 'Fremd', propertyName: 'Haus 0' });
		const rows = await listUnitsWithProperty(db, 'a');
		expect(rows.map((row) => [row.property.name, row.unit.name])).toEqual([
			['Haus A', 'EG'],
			['Haus B', 'OG']
		]);
	});
});

describe('leaseInputOf', () => {
	it('turns a lease summary back into the input that created it', async () => {
		const { unitId } = await seedUnit(db, 'a');
		const { unitId: parking } = await seedUnit(db, 'a', { name: 'Stellplatz' });
		const tenantId = await seedTenant(db, 'a');
		const input = leaseInput(unitId, {
			tenantIds: [tenantId],
			extraUnitIds: [parking],
			rentDueDay: 5,
			ledgerStart: '2025-06-01',
			letterLanguage: 'en',
			notes: 'Hinweis'
		});
		const result = await createLease(db, contextA, input);
		if (!result.ok) throw new Error('setup failed');
		expect(leaseInputOf((await getLease(db, 'a', result.id))!)).toEqual(input);
	});
});

describe('endLease', () => {
	it('records the notice and the end date, logs it, and the ledger follows', async () => {
		const { unitId } = await seedUnit(db, 'a');
		const result = await createLease(db, contextA, leaseInput(unitId));
		if (!result.ok) throw new Error('setup failed');
		await ensureCharges(db, 'a', [result.id], '2025-12');

		expect(
			await endLease(db, contextA, result.id, {
				terminatedAt: '2025-03-02',
				terminatedBy: 'tenant',
				endDate: '2025-05-31'
			})
		).toBe('ended');
		expect(await getLease(db, 'a', result.id)).toMatchObject({
			terminatedAt: '2025-03-02',
			terminatedBy: 'tenant',
			endDate: '2025-05-31'
		});
		const audit = await db.select().from(auditLog).where(eq(auditLog.action, 'update'));
		expect(audit.map((entry) => entry.summary)).toEqual([
			'Mietvertrag EG links · Haus zum 31.05.2025 beendet (Kündigung vom 02.03.2025 durch Mieter)'
		]);

		// The months after the end leave the ledger with the change.
		const periods = (await db.select().from(rentCharges).where(eq(rentCharges.leaseId, result.id)))
			.map((row) => row.period)
			.sort();
		expect(periods).toEqual(['2025-01', '2025-02', '2025-03', '2025-04', '2025-05']);
	});

	it('refuses an end before the start and a lease of another account', async () => {
		const { unitId } = await seedUnit(db, 'a');
		const { unitId: foreignUnit } = await seedUnit(db, 'b');
		const own = await createLease(db, contextA, leaseInput(unitId));
		const foreign = await createLease(db, contextB, leaseInput(foreignUnit));
		if (!own.ok || !foreign.ok) throw new Error('setup failed');
		const input = {
			terminatedAt: '2024-10-01',
			terminatedBy: 'tenant' as const,
			endDate: '2024-12-31'
		};
		expect(await endLease(db, contextA, own.id, input)).toBe('before-start');
		expect(await endLease(db, contextA, foreign.id, { ...input, endDate: '2025-12-31' })).toBe(
			'missing'
		);
		expect((await getLease(db, 'b', foreign.id))!.endDate).toBeNull();
	});
});

describe('lease persons', () => {
	it('adds rows after the start, refuses duplicates and dates before the start', async () => {
		const { unitId } = await seedUnit(db, 'a');
		const result = await createLease(db, contextA, leaseInput(unitId));
		if (!result.ok) throw new Error('setup failed');

		const added = await addLeasePersons(db, contextA, result.id, {
			validFrom: '2025-09-01',
			persons: 3,
			note: 'Kind geboren'
		});
		expect(added.ok).toBe(true);
		expect(
			await addLeasePersons(db, contextA, result.id, {
				validFrom: '2025-09-01',
				persons: 4,
				note: null
			})
		).toEqual({ ok: false, reason: 'duplicate' });
		expect(
			await addLeasePersons(db, contextA, result.id, {
				validFrom: '2025-01-01',
				persons: 4,
				note: null
			})
		).toEqual({ ok: false, reason: 'duplicate' });
		expect(
			await addLeasePersons(db, contextA, result.id, {
				validFrom: '2024-12-31',
				persons: 4,
				note: null
			})
		).toEqual({ ok: false, reason: 'before-start' });

		const rows = await listLeasePersons(db, 'a', result.id);
		expect(rows.map((row) => [row.validFrom, row.persons, row.note])).toEqual([
			['2025-01-01', 2, null],
			['2025-09-01', 3, 'Kind geboren']
		]);
		const audit = await db.select().from(auditLog).where(eq(auditLog.action, 'update'));
		expect(audit.map((entry) => entry.summary)).toEqual([
			'Personenstand ab 01.09.2025: 3 Personen'
		]);
	});

	it('deletes later rows but keeps the initial one', async () => {
		const { unitId } = await seedUnit(db, 'a');
		const result = await createLease(db, contextA, leaseInput(unitId));
		if (!result.ok) throw new Error('setup failed');
		const added = await addLeasePersons(db, contextA, result.id, {
			validFrom: '2025-09-01',
			persons: 1,
			note: null
		});
		if (!added.ok) throw new Error('setup failed');
		const [initial] = await listLeasePersons(db, 'a', result.id);

		expect(await deleteLeasePersons(db, contextA, result.id, initial.id)).toBe('initial');
		expect(await deleteLeasePersons(db, contextA, result.id, added.id)).toBe('deleted');
		expect(await deleteLeasePersons(db, contextA, result.id, added.id)).toBe('missing');
		expect((await listLeasePersons(db, 'a', result.id)).map((row) => row.id)).toEqual([initial.id]);
		const audit = await db.select().from(auditLog).where(eq(auditLog.action, 'update'));
		expect(audit.at(-1)?.summary).toBe('Personenstand ab 01.09.2025 entfernt');
	});

	it('does not read or change the history of another account', async () => {
		const { unitId: foreignUnit } = await seedUnit(db, 'b');
		const foreign = await createLease(db, contextB, leaseInput(foreignUnit));
		if (!foreign.ok) throw new Error('setup failed');
		expect(await listLeasePersons(db, 'a', foreign.id)).toEqual([]);
		expect(
			await addLeasePersons(db, contextA, foreign.id, {
				validFrom: '2025-09-01',
				persons: 1,
				note: null
			})
		).toEqual({ ok: false, reason: 'missing' });
		const [row] = await listLeasePersons(db, 'b', foreign.id);
		expect(await deleteLeasePersons(db, contextA, foreign.id, row.id)).toBe('missing');
		expect(await listLeasePersons(db, 'b', foreign.id)).toHaveLength(1);
	});
});

describe('the parties to a lease over time', () => {
	async function couple() {
		const { unitId } = await seedUnit(db, 'a');
		const anna = await seedTenant(db, 'a', { firstName: 'Anna', lastName: 'Alt' });
		const ben = await seedTenant(db, 'a', { firstName: 'Ben', lastName: 'Bleibt' });
		const clara = await seedTenant(db, 'a', { firstName: 'Clara', lastName: 'Neu' });
		const result = await createLease(
			db,
			contextA,
			leaseInput(unitId, { tenantIds: [anna, ben], startDate: '2023-01-01' })
		);
		if (!result.ok) throw new Error(result.reason);
		return { unitId, leaseId: result.id, anna, ben, clara };
	}

	it('records a tenant leaving and another joining, and keeps them through an edit', async () => {
		const { unitId, leaseId, anna, ben, clara } = await couple();
		expect(
			await updateLeaseParty(db, contextA, leaseId, anna, { joinedOn: null, leftOn: '2025-03-31' })
		).toEqual({ ok: true });
		expect(await addLeaseParty(db, contextA, leaseId, clara, '2025-04-01')).toEqual({ ok: true });

		const lease = (await getLease(db, 'a', leaseId))!;
		// Today Ben and Clara are the parties; Anna stays on the lease with her last day.
		expect(lease.tenants.map((tenant) => tenant.firstName).sort()).toEqual(['Ben', 'Clara']);
		expect(
			lease.parties.map((party) => [party.tenant.firstName, party.joinedOn, party.leftOn])
		).toEqual([
			['Anna', null, '2025-03-31'],
			['Ben', null, null],
			['Clara', '2025-04-01', null]
		]);
		expect(partiesOn(lease.parties, '2024-06-01').map((tenant) => tenant.firstName)).toEqual([
			'Anna',
			'Ben'
		]);

		// The lease form keeps the dates of the tenants it keeps.
		expect(
			await updateLease(
				db,
				contextA,
				leaseId,
				leaseInput(unitId, { tenantIds: [anna, ben, clara], startDate: '2023-01-01' })
			)
		).toEqual({ ok: true });
		const rows = await db.select().from(leaseTenants).where(eq(leaseTenants.leaseId, leaseId));
		const datesOf = (tenantId: string) => {
			const row = rows.find((candidate) => candidate.tenantId === tenantId)!;
			return [row.joinedOn, row.leftOn];
		};
		expect([datesOf(anna), datesOf(ben), datesOf(clara)]).toEqual([
			[null, '2025-03-31'],
			[null, null],
			['2025-04-01', null]
		]);
		const summaries = (await db.select().from(auditLog).where(eq(auditLog.action, 'update'))).map(
			(entry) => entry.summary
		);
		expect(summaries).toContain('Anna Alt: ausgetreten zum 31.03.2025');
		expect(summaries).toContain('Clara Neu ab 01.04.2025 in den Mietvertrag eingetreten');
	});

	it('ends the lease with a tenant leaving later as a party to the end, not before one joins', async () => {
		const { leaseId, anna, clara } = await couple();
		await updateLeaseParty(db, contextA, leaseId, anna, { joinedOn: null, leftOn: '2025-06-30' });
		await addLeaseParty(db, contextA, leaseId, clara, '2025-09-01');
		const end = (endDate: string) =>
			endLease(db, contextA, leaseId, {
				terminatedAt: '2025-01-02',
				terminatedBy: 'tenant',
				endDate,
				earlyEndAgreed: true
			});
		expect(await end('2025-08-31')).toBe('party-dates');
		await db.delete(leaseTenants).where(eq(leaseTenants.tenantId, clara));
		expect(await end('2025-03-31')).toBe('ended');
		const lease = (await getLease(db, 'a', leaseId))!;
		expect(lease.parties.find((party) => party.tenant.id === anna)?.leftOn).toBeNull();
	});

	it('refuses dates outside the term, a lease without a party and a second entry', async () => {
		const { unitId, leaseId, anna, ben, clara } = await couple();
		const party = (input: { joinedOn: string | null; leftOn: string | null }, tenantId = anna) =>
			updateLeaseParty(db, contextA, leaseId, tenantId, input);
		expect(await party({ joinedOn: '2023-01-01', leftOn: null })).toEqual({
			ok: false,
			reason: 'joined-outside'
		});
		expect(await party({ joinedOn: null, leftOn: '2022-12-31' })).toEqual({
			ok: false,
			reason: 'left-outside'
		});
		expect(await party({ joinedOn: '2024-05-01', leftOn: '2024-04-30' })).toEqual({
			ok: false,
			reason: 'left-before-joined'
		});
		expect(await party({ joinedOn: null, leftOn: '2025-03-31' })).toEqual({ ok: true });
		// Ben cannot leave too: from 1 April 2025 nobody would rent the flat.
		expect(await party({ joinedOn: null, leftOn: '2025-06-30' }, ben)).toEqual({
			ok: false,
			reason: 'no-party'
		});
		// Nor can he join later than the start while Anna left: the start needs a party too.
		await party({ joinedOn: null, leftOn: null });
		await party({ joinedOn: null, leftOn: '2023-06-30' });
		expect(await party({ joinedOn: '2024-01-01', leftOn: null }, ben)).toEqual({
			ok: false,
			reason: 'no-party'
		});
		expect(await addLeaseParty(db, contextA, leaseId, ben, null)).toEqual({
			ok: false,
			reason: 'already-party'
		});
		// Nor can the lease form take Ben off: Anna left, so the flat would have nobody after her.
		expect(
			await updateLease(
				db,
				contextA,
				leaseId,
				leaseInput(unitId, { tenantIds: [anna], startDate: '2023-01-01' })
			)
		).toEqual({ ok: false, reason: 'party-dates' });
		expect(await addLeaseParty(db, contextA, leaseId, 'unbekannt', null)).toEqual({
			ok: false,
			reason: 'unknown-tenant'
		});
		expect(
			await updateLeaseParty(db, contextA, leaseId, clara, { joinedOn: null, leftOn: null })
		).toEqual({
			ok: false,
			reason: 'missing'
		});
		expect(await addLeaseParty(db, contextB, leaseId, clara, null)).toEqual({
			ok: false,
			reason: 'missing'
		});
	});
});
