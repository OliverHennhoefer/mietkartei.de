import { describe, it, expect } from 'vitest';
import { testDatabase, contextA, integrityProblems, seedUnit, leaseInput } from './testing';
import { createLease, getLease, leaseInputOf, updateLease, endLease } from './leases';
import { unitsWithOccupancy, updateUnit } from './properties';
import { deleteRoom, saveRoom, listRooms } from './rooms';
import { roomLayouts, saveRoomRule } from './room-plans';
import { allocationKeys, costCategories, costItems, costItemUnitAmounts } from './db/schema';
import { approveStatement, createStatement, getStatement, saveRoomEvidence } from './statements';
import { nextTenancy } from './tenant-turnover';

const room = { name: 'Nord', floorArea: 15, startDate: '2025-01-01', endDate: null };
async function setup() {
	const db = await testDatabase();
	const { unitId, propertyId } = await seedUnit(db, 'a', { floorArea: 40 });
	const first = await saveRoom(db, contextA, unitId, room);
	const second = await saveRoom(db, contextA, unitId, { ...room, name: 'Süd' });
	if (!first.ok || !second.ok) throw Error('setup');
	return { db, unitId, propertyId, north: first.id, south: second.id };
}
describe('room leases', () => {
	it('isolates rooms by account and validates use periods, areas and names', async () => {
		const { db, unitId, north } = await setup();
		const { unitId: other } = await seedUnit(db, 'b');
		expect(await listRooms(db, 'b', unitId)).toEqual([]);
		expect((await saveRoom(db, contextA, other, room)).ok).toBe(false);
		for (const invalid of [
			{ name: '' },
			{ floorArea: 0 },
			{ name: 'West', floorArea: 11 },
			{ startDate: '2025-02-31' },
			{ name: 'nord' },
			{ endDate: '2024-12-31' }
		]) {
			expect((await saveRoom(db, contextA, unitId, { ...room, ...invalid })).ok).toBe(false);
		}
		expect((await saveRoom(db, contextA, unitId, room, 'missing')).ok).toBe(false);
		const { unitId: second } = await seedUnit(db, 'a');
		expect((await createLease(db, contextA, leaseInput(second, { roomId: north }))).ok).toBe(false);
		expect(
			(
				await createLease(
					db,
					contextA,
					leaseInput(unitId, { roomId: north, startDate: '2024-12-31' })
				)
			).ok
		).toBe(false);
		expect(
			(await saveRoom(db, contextA, unitId, { ...room, endDate: '2025-12-31' }, north)).ok
		).toBe(true);
		expect((await createLease(db, contextA, leaseInput(unitId, { roomId: north }))).ok).toBe(false);
	});
	it('allows parallel room leases and protects the whole apartment and any extra unit', async () => {
		const { db, propertyId, unitId, north, south } = await setup();
		const { unitId: garage } = await seedUnit(db, 'a');
		const first = await createLease(
			db,
			contextA,
			leaseInput(unitId, { roomId: north, extraUnitIds: [garage] })
		);
		if (!first.ok) throw Error('setup');
		expect(
			await createLease(db, contextA, leaseInput(unitId, { roomId: south, extraUnitIds: [garage] }))
		).toMatchObject({ reason: 'overlap' });
		expect((await createLease(db, contextA, leaseInput(unitId, { roomId: south }))).ok).toBe(true);
		expect(
			(await saveRoom(db, contextA, unitId, { ...room, endDate: '2025-05-30' }, north)).ok
		).toBe(false);
		expect(await createLease(db, contextA, leaseInput(unitId))).toMatchObject({
			reason: 'overlap'
		});
		const lease = (await getLease(db, 'a', first.id))!;
		expect(lease.unit.name).toContain('Nord');
		expect(
			await updateLease(db, contextA, first.id, { ...leaseInputOf(lease), roomId: south })
		).toEqual({ ok: false, reason: 'unknown-unit' });
		expect(
			await updateLease(db, contextA, first.id, { ...leaseInputOf(lease), baseRent: 65000 })
		).toEqual({ ok: true });
		const [occupied] = await unitsWithOccupancy(db, 'a', propertyId, '2025-03-01');
		expect(occupied.occupancies.map((o) => o.roomName).sort()).toEqual(['Nord', 'Süd']);
		expect(
			await updateUnit(db, contextA, unitId, {
				name: 'EG',
				kind: 'commercial',
				floorArea: 40,
				heatedArea: null,
				floor: null,
				rooms: null,
				notes: null
			})
		).toBe(false);
		expect(
			await updateUnit(db, contextA, unitId, {
				name: 'EG',
				kind: 'apartment',
				floorArea: 25,
				heatedArea: null,
				floor: null,
				rooms: null,
				notes: null
			})
		).toBe(false);
		expect(
			await endLease(db, contextA, first.id, {
				terminatedAt: '2025-02-01',
				terminatedBy: 'tenant',
				endDate: '2025-05-31'
			})
		).toBe('ended');
		expect(
			await createLease(
				db,
				contextA,
				leaseInput(unitId, { roomId: north, startDate: '2025-05-31' })
			)
		).toMatchObject({ reason: 'overlap' });
		expect(
			(
				await createLease(
					db,
					contextA,
					leaseInput(unitId, { roomId: north, startDate: '2025-07-01', endDate: '2025-12-31' })
				)
			).ok
		).toBe(true);
		expect((await nextTenancy(db, 'a', unitId, '2025-05-31', north))?.vacantDays).toBe(30);
		expect(
			(await saveRoom(db, contextA, unitId, { ...room, endDate: '2025-12-31' }, north)).ok
		).toBe(true);
		expect(
			await endLease(db, contextA, first.id, {
				terminatedAt: '2025-02-01',
				terminatedBy: 'tenant',
				endDate: '2026-01-15'
			})
		).toBe('outside-room');
		expect(await integrityProblems(db)).toEqual([]);
	});
	it('deletes unused rooms and keeps referenced rooms protected', async () => {
		const { db, unitId, north, south } = await setup();
		expect(await deleteRoom(db, contextA, unitId, 'missing')).toMatchObject({ ok: false });
		expect(await deleteRoom(db, { accountId: 'b', userId: null }, unitId, north)).toMatchObject({
			ok: false
		});
		const lease = await createLease(db, contextA, leaseInput(unitId, { roomId: north }));
		if (!lease.ok) throw Error('setup');
		expect(await deleteRoom(db, contextA, unitId, north)).toMatchObject({ ok: false });
		expect(await deleteRoom(db, contextA, unitId, south)).toEqual({ ok: true });
		expect((await listRooms(db, 'a', unitId)).map((r) => r.id)).toEqual([north]);
	});
	it('protects against simultaneous writes and a room lease inside a whole lease', async () => {
		const { db, unitId, north } = await setup();
		await createLease(db, contextA, leaseInput(unitId, { endDate: '2025-01-31' }));
		expect(await createLease(db, contextA, leaseInput(unitId, { roomId: north }))).toMatchObject({
			reason: 'overlap'
		});
		const results = await Promise.all(
			[1, 2].map(() =>
				createLease(db, contextA, leaseInput(unitId, { roomId: north, startDate: '2025-02-01' }))
			)
		);
		expect(results.filter((x) => x.ok)).toHaveLength(1);
		expect(await integrityProblems(db)).toEqual([]);
	});
});

function fields(data: Record<string, string>) {
	const form = new FormData();
	for (const [k, v] of Object.entries(data)) form.set(k, v);
	return form;
}

it('checks agreements within the account, blocks missing rules and freezes room and vacancy shares', async () => {
	const { db, unitId, propertyId, north, south } = await setup();
	const { deleteRoomRule } = await import('./room-plans');
	const { deleteCategory } = await import('./operating-costs/categories');
	const l = await createLease(db, contextA, leaseInput(unitId, { roomId: north }));
	if (!l.ok) throw Error('setup');
	const validFrom = room.startDate;
	await db
		.insert(allocationKeys)
		.values({ id: 'units', accountId: 'a', name: 'Einheiten', kind: 'units' });
	await db.insert(costCategories).values([
		{ id: 'care', accountId: 'a', name: 'Hauswart', betrkvItem: 14, allocable: true },
		{ id: 'unused', accountId: 'a', name: 'Sonstiges', betrkvItem: 17, allocable: true },
		{ id: 'nonalloc', accountId: 'a', name: 'Verwaltung', betrkvItem: null, allocable: false }
	]);
	await db.insert(costItems).values({
		accountId: 'a',
		propertyId,
		categoryId: 'care',
		allocationKeyId: 'units',
		amount: 10001,
		periodStart: validFrom,
		periodEnd: '2025-12-31',
		description: 'Hauswart'
	});
	const draft = await createStatement(db, contextA, {
		propertyId,
		periodStart: validFrom,
		periodEnd: '2025-12-31'
	});
	if (!draft.ok) throw Error(draft.message);
	const approve = () =>
		approveStatement(
			db,
			contextA,
			draft.id,
			{ lateApprovalJustified: false, note: null },
			{ today: '2026-03-15' }
		);
	expect((await approve()).ok).toBe(false);
	const plan = {
		rule: 'plan',
		validFrom,
		sharedKey: 'equal',
		costKey: 'fixed',
		vacancyPersons: '1',
		['share-' + north]: '40,00',
		['share-' + south]: '60'
	};
	const save = (data: Record<string, string>) => saveRoomRule(db, contextA, unitId, fields(data));
	const { unitId: emptyUnit } = await seedUnit(db, 'a', { floorArea: 50 });
	expect(await saveRoomRule(db, contextA, emptyUnit, fields(plan))).toBeTruthy();
	expect(await save({ ...plan, validFrom: 'not-a-date' })).toBeTruthy();
	expect(await save({ ...plan, rule: 'other' })).toBeTruthy();
	expect(await save({ ...plan, sharedKey: 'bad' })).toBeTruthy();
	expect(await save({ ...plan, vacancyPersons: '0' })).toBeTruthy();
	expect(await save({ ...plan, ['share-' + north]: 'abc' })).toBeTruthy();
	expect(await save({ ...plan, ['share-' + north]: '101' })).toBeTruthy();
	expect(await save({ ...plan, ['share-' + north]: '41' })).toBeTruthy();
	expect(await save(plan)).toBeNull();
	expect((await roomLayouts(db, 'b', propertyId)).size).toBe(0);
	const rule = {
		rule: 'agreement',
		leaseId: l.id,
		categoryId: 'care',
		costKey: 'fixed',
		share: '50',
		billing: 'prepayment',
		validFrom
	};
	expect(await save({ ...rule, costKey: 'bad' })).toBeTruthy();
	expect(await save({ ...rule, billing: 'bad' })).toBeTruthy();
	expect(await save({ ...rule, leaseId: 'missing' })).toBeTruthy();
	expect(await save({ ...rule, validFrom: '2024-12-31' })).toBeTruthy();
	expect(await save({ ...rule, categoryId: 'missing' })).toBeTruthy();
	expect(await save({ ...rule, categoryId: 'nonalloc' })).toBeTruthy();
	expect(await save({ ...rule, share: 'bad' })).toBeTruthy();
	expect(await save(rule)).toBeNull();
	expect((await approve()).ok).toBe(false);
	expect(await save({ ...rule, share: '40' })).toBeNull();
	expect(
		await save({ ...rule, categoryId: 'unused', costKey: 'plan', billing: 'flat' })
	).toBeNull();
	expect(await approve()).toMatchObject({ ok: true });
	expect(await save({ ...plan, costKey: 'equal' })).toBeNull();
	const { result } = (await getStatement(db, 'a', draft.id))!;
	expect(result.property.vacancyShare).toBe(6001);
	expect(result.property.roomParts).toHaveLength(2);
	expect(result.leases[0].costsTotal).toBe(4000);
	expect(JSON.stringify(result.leases[0])).not.toContain(south);

	// Deleting a category removes dependent roomAgreements cleanly; deleting saved rules works and guards ownership.
	expect(await deleteCategory(db, contextA, 'unused')).toBe('deleted');
	const layout = (await roomLayouts(db, 'a', propertyId)).get(unitId)!;
	expect(await deleteRoomRule(db, contextA, unitId, fields({ rule: 'plan', id: '' }))).toBeTruthy();
	expect(
		await deleteRoomRule(db, contextA, unitId, fields({ rule: 'other', id: 'x' }))
	).toBeTruthy();
	expect(
		await deleteRoomRule(db, contextA, unitId, fields({ rule: 'plan', id: 'missing' }))
	).toBeTruthy();
	expect(
		await deleteRoomRule(db, contextA, unitId, fields({ rule: 'agreement', id: 'missing' }))
	).toBeTruthy();
	expect(
		await deleteRoomRule(
			db,
			contextA,
			unitId,
			fields({ rule: 'agreement', id: layout.agreements[0].id! })
		)
	).toBeNull();
	expect(
		await deleteRoomRule(db, contextA, unitId, fields({ rule: 'plan', id: layout.plans[0].id! }))
	).toBeNull();
	expect(await integrityProblems(db)).toEqual([]);
});

it('only approves the reviewed external room bill and keeps its evidence out of the tenant record', async () => {
	const { db, unitId, propertyId, north } = await setup();
	const lease = await createLease(db, contextA, leaseInput(unitId, { roomId: north }));
	if (!lease.ok) throw Error('setup');
	const validFrom = room.startDate,
		periodEnd = '2025-12-31';
	await saveRoomRule(
		db,
		contextA,
		unitId,
		fields({ rule: 'plan', validFrom, sharedKey: 'equal', costKey: 'area', vacancyPersons: '1' })
	);
	await db
		.insert(allocationKeys)
		.values({ id: 'mess', accountId: 'a', name: 'Messdienst', kind: 'direct' });
	await db
		.insert(costCategories)
		.values({ id: 'heat', accountId: 'a', name: 'Heizung', betrkvItem: 4, consumptionBased: true });
	await db.insert(costItems).values({
		id: 'bill',
		accountId: 'a',
		propertyId,
		categoryId: 'heat',
		allocationKeyId: 'mess',
		amount: 15000,
		periodStart: validFrom,
		periodEnd,
		description: 'Messdienst',
		fuel: 'gas',
		co2Kg: 1600,
		co2Cost: 2000,
		co2AlreadyDeducted: true
	});
	await db
		.insert(costItemUnitAmounts)
		.values({ costItemId: 'bill', accountId: 'a', unitId, amount: 15000, leaseId: null });
	const draft = await createStatement(db, contextA, {
		propertyId,
		periodStart: validFrom,
		periodEnd
	});
	if (!draft.ok) throw Error(draft.message);
	const get = async () => (await getStatement(db, 'a', draft.id))!;
	const approve = (expectedRoomEvidence: string | null) =>
		approveStatement(
			db,
			contextA,
			draft.id,
			{ lateApprovalJustified: false, note: null, expectedRoomEvidence },
			{ today: '2026-03-15' }
		);
	expect((await approve(null)).ok).toBe(false);
	const review = (await get()).result.property.roomReviews![0];
	expect(review.amount).toBe(15000);
	const form = fields({
		previous: '',
		key: review.key,
		basis: review.basis,
		method: 'external',
		note: 'Privates Aktenzeichen WG 88'
	});
	review.rows.forEach((r, i) => form.set('value-' + i, r.leaseId ? '100,00' : '50,00'));
	const save = () => saveRoomEvidence(db, contextA, draft.id, form);
	expect((await saveRoomEvidence(db, { accountId: 'b', userId: null }, draft.id, form)).ok).toBe(
		false
	);
	// Unknown review key, mismatched basis and invalid sum all fail cleanly.
	const wrongKey = fields({ ...Object.fromEntries(form), key: '["missing"]' });
	expect((await saveRoomEvidence(db, contextA, draft.id, wrongKey)).ok).toBe(false);
	const wrongBasis = fields({ ...Object.fromEntries(form), basis: 'stale' });
	expect((await saveRoomEvidence(db, contextA, draft.id, wrongBasis)).ok).toBe(false);
	const wrongSum = fields({ ...Object.fromEntries(form), 'value-0': '10,00' });
	expect((await saveRoomEvidence(db, contextA, draft.id, wrongSum)).ok).toBe(false);

	expect(await save()).toMatchObject({ ok: true });
	expect((await save()).ok).toBe(false);
	expect((await approve(null)).ok).toBe(false);
	const previous = (await get()).statement.roomEvidence;
	expect(await approve(previous)).toMatchObject({ ok: true });
	const { result } = await get();
	expect(result.property.vacancyShare).toBe(5000);
	expect(result.property.roomReviews![0].proof?.note).toBe('Privates Aktenzeichen WG 88');
	expect(result.leases[0].costsTotal).toBe(10000);
	expect(JSON.stringify(result.leases)).not.toContain('Privates Aktenzeichen');

	// Tenant letter notes that the provider already deducted the landlord CO₂ share.
	const { statementLetter } = await import('../domain/statement-letter');
	expect(JSON.stringify(statementLetter(result.leases[0]))).toContain(
		'Der Messdienst hat den Betrag bereits abgezogen.'
	);

	// Creating a correction carries roomEvidence over so unchanged reviews remain valid.
	const { createCorrection } = await import('./statements');
	const { operatingCostStatements } = await import('./db/schema');
	const { eq } = await import('drizzle-orm');
	const corr = await createCorrection(db, contextA, draft.id);
	if (!corr.ok) throw Error(corr.message);
	const corrView = (await getStatement(db, 'a', corr.id))!;
	expect(corrView.statement.roomEvidence).toBe(previous);
	expect(corrView.result.property.warnings.filter((w) => w.blocking)).toEqual([]);
	// Corrupted or non-array stored JSON falls back safely without throwing.
	await db
		.update(operatingCostStatements)
		.set({ roomEvidence: '{bad-json' })
		.where(eq(operatingCostStatements.id, corr.id));
	expect(
		(await getStatement(db, 'a', corr.id))!.result.property.roomReviews![0].proof
	).toBeUndefined();
	await db
		.update(operatingCostStatements)
		.set({ roomEvidence: '{}' })
		.where(eq(operatingCostStatements.id, corr.id));
	expect(
		(await getStatement(db, 'a', corr.id))!.result.property.roomReviews![0].proof
	).toBeUndefined();

	form.set('previous', previous!);
	expect((await save()).ok).toBe(false);
});
