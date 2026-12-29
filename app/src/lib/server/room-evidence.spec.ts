import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { operationByName } from './api/operations';
import { runOperation } from './api/request';
import type { Database } from './db';
import { rentCharges } from './db/schema';
import { getLease } from './leases';
import { ensureDefaults, listCategories, listKeys, replaceUnitAmounts } from './operating-costs';
import { portalStatementDetails } from './portal-statements';
import { saveRoomRule } from './room-plans';
import { saveRoom } from './rooms';
import {
	approveStatement,
	createCorrection,
	createStatement,
	getStatement,
	saveRoomEvidence,
	setDelivered,
	type StatementView
} from './statements';
import { createPortalLink, openPortal, portalStatement, portalView } from './tenant-portal';
import {
	contextA,
	ownerA,
	seedCostItem,
	seedLease,
	seedTenant,
	seedUnit,
	testDatabase
} from './testing';

const period = { periodStart: '2025-01-01', periodEnd: '2025-12-31' };
const noPrepayments = { operatingCostPrepayment: 0, heatingCostPrepayment: 0 };
const originalNote = 'Interne Messakte 4721';
const correctionNote = 'Interne Nachmeldung 8153';

beforeEach(() => {
	vi.useFakeTimers({ toFake: ['Date'] });
	vi.setSystemTime(new Date('2026-03-16T10:00:00Z'));
});

afterEach(() => {
	vi.useRealTimers();
});

function fields(values: Record<string, string>) {
	const form = new FormData();
	for (const [key, value] of Object.entries(values)) form.set(key, value);
	return form;
}

function evidence(view: StatementView, note: string, amounts: Record<string, string>) {
	const [review] = view.result.property.roomReviews!;
	const form = fields({
		key: review.key,
		basis: review.basis,
		previous: view.statement.roomEvidence ?? '',
		method: 'external',
		note
	});
	// Room ids determine the row order, so enter each amount against its own lease.
	review.rows.forEach((row, i) => form.set('value-' + i, amounts[row.leaseId ?? 'vacant']));
	return form;
}

async function setup() {
	const db = await testDatabase();
	const { unitId, propertyId } = await seedUnit(db, 'a', { floorArea: 60 });
	const room = { floorArea: 20, startDate: period.periodStart, endDate: null };
	const north = await saveRoom(db, contextA, unitId, { ...room, name: 'Nord' });
	const south = await saveRoom(db, contextA, unitId, { ...room, name: 'Süd' });
	if (!north.ok || !south.ok) throw new Error('Missing rooms');
	const plan = fields({
		rule: 'plan',
		validFrom: period.periodStart,
		sharedKey: 'equal',
		costKey: 'area',
		vacancyPersons: '1'
	});
	expect(await saveRoomRule(db, contextA, unitId, plan)).toBeNull();

	const former = await seedTenant(db, 'a', {
		lastName: 'Linde',
		street: 'Birkenweg 4',
		postalCode: '10115',
		city: 'Berlin'
	});
	const outgoing = await seedLease(db, 'a', unitId, {
		...noPrepayments,
		roomId: north.id,
		tenantIds: [former],
		endDate: '2025-06-30'
	});
	const neighbour = await seedLease(db, 'a', unitId, {
		...noPrepayments,
		roomId: south.id,
		tenantIds: [await seedTenant(db, 'a', { lastName: 'Buche' })]
	});
	await ensureDefaults(db, 'a');
	const heat = (await listCategories(db, 'a')).find((category) => category.betrkvItem === 4)!;
	const direct = (await listKeys(db, 'a')).find((key) => key.kind === 'direct')!;
	const itemId = await seedCostItem(db, 'a', propertyId, {
		description: 'Wärme laut Messdienst',
		categoryId: heat.id,
		allocationKeyId: direct.id,
		amount: 30000
	});
	await replaceUnitAmounts(db, contextA, itemId, [{ unitId, leaseId: null, amount: 30000 }]);
	const draft = await createStatement(db, contextA, { propertyId, ...period });
	if (!draft.ok) throw new Error(draft.message);
	const get = async (id = draft.id) => (await getStatement(db, 'a', id))!;
	const approve = (view: StatementView) =>
		approveStatement(db, contextA, view.statement.id, {
			lateApprovalJustified: false,
			note: null,
			expectedRoomEvidence: view.statement.roomEvidence
		});
	const amounts = { [outgoing]: '82,40', vacant: '41,60', [neighbour]: '176,00' };
	const save = (view: StatementView) =>
		saveRoomEvidence(db, contextA, view.statement.id, evidence(view, originalNote, amounts));
	return {
		db,
		unitId,
		north: north.id,
		outgoing,
		neighbour,
		itemId,
		id: draft.id,
		get,
		approve,
		save
	};
}

async function portal(db: Database, leaseId: string) {
	const { token } = await createPortalLink(db, contextA, (await getLease(db, 'a', leaseId))!);
	return (await openPortal(db, token))!;
}

it('requires a new review when a lease fills the exact vacancy in a correction', async () => {
	const { db, unitId, north, outgoing, neighbour, id, get, approve, save } = await setup();
	expect(await save(await get())).toMatchObject({ ok: true });
	expect(await approve(await get())).toMatchObject({ ok: true });
	const correction = await createCorrection(db, contextA, id);
	if (!correction.ok) throw new Error(correction.message);
	const before = await get(correction.id);
	const prior = before.result.property.roomReviews![0];
	expect(prior.proof?.note).toBe(originalNote);
	expect(prior.rows).toContainEqual(
		expect.objectContaining({
			roomId: north,
			leaseId: null,
			start: '2025-07-01',
			end: '2025-12-31'
		})
	);
	const incoming = await seedLease(db, 'a', unitId, {
		...noPrepayments,
		roomId: north,
		tenantIds: [await seedTenant(db, 'a', { lastName: 'Tanne' })],
		startDate: '2025-07-01'
	});

	// The bill, dates and row count are unchanged. The vacant period now belongs to a lease.
	const after = await get(correction.id);
	const [review] = after.result.property.roomReviews!;
	expect(review).toMatchObject({ amount: 30000, key: prior.key });
	expect(review.rows).toHaveLength(3);
	expect(review.proof).toBeUndefined();
	expect(after.blocking).toMatchObject([{ code: 'room_allocation', href: '#zimmernachweise' }]);
	expect(await save(before)).toMatchObject({
		ok: false,
		message: expect.stringContaining('inzwischen')
	});
	expect(await approve(after)).toMatchObject({
		ok: false,
		message: expect.stringContaining('Nachweis')
	});
	expect(
		await db.select().from(rentCharges).where(eq(rentCharges.referenceId, correction.id))
	).toEqual([]);

	const form = evidence(after, correctionNote, {
		[outgoing]: '90,00',
		[incoming]: '34,00',
		[neighbour]: '176,00'
	});
	expect(await saveRoomEvidence(db, contextA, correction.id, form)).toMatchObject({ ok: true });
	expect(await approve(await get(correction.id))).toMatchObject({ ok: true });
	const corrected = (await get(correction.id)).result;
	expect(corrected.property.vacancyShare).toBe(0);
	expect(Object.fromEntries(corrected.leases.map((l) => [l.leaseId, l.costsTotal]))).toEqual({
		[outgoing]: 9000,
		[incoming]: 3400,
		[neighbour]: 17600
	});
	expect((await get()).result.property).toMatchObject({
		vacancyShare: 4160,
		roomReviews: [{ proof: { note: originalNote } }]
	});
});

it('invalidates reviewed amounts when the supplier moves a cent between leases', async () => {
	const { db, id, itemId, unitId, outgoing, neighbour, get, approve } = await setup();
	const split = (first: number, second: number) =>
		replaceUnitAmounts(db, contextA, itemId, [
			{ unitId, leaseId: outgoing, amount: first },
			{ unitId, leaseId: neighbour, amount: second }
		]);
	const entered = { [outgoing]: '120,00', [neighbour]: '180,00', vacant: '0,00' };
	expect(await split(12000, 18000)).toBe('updated');
	const original = evidence(await get(), originalNote, entered);
	expect(await saveRoomEvidence(db, contextA, id, original)).toMatchObject({ ok: true });
	const reviewed = await get();
	expect(reviewed.blocking).toEqual([]);

	expect(await split(11999, 18001)).toBe('updated');
	expect(await approve(reviewed)).toMatchObject({
		ok: false,
		message: expect.stringContaining('Nachweis')
	});
	const changed = await get();
	expect(changed.result.property.roomReviews![0].proof).toBeUndefined();
	// Even with the current basis and the right sum, the old per-lease amounts no longer match.
	expect(
		await saveRoomEvidence(db, contextA, id, evidence(changed, correctionNote, entered))
	).toMatchObject({
		ok: false,
		message: expect.stringContaining('Aufteilung je Vertrag')
	});
});

it('keeps the delivered room amount private and current until this lease receives its correction', async () => {
	const { db, id, outgoing, neighbour, get, save, approve } = await setup();
	expect(await save(await get())).toMatchObject({ ok: true });
	expect(await approve(await get())).toMatchObject({ ok: true });
	const former = await portal(db, outgoing);
	const other = await portal(db, neighbour);
	const deliver = (statementId: string, leaseId: string) =>
		setDelivered(db, contextA, statementId, leaseId, '2026-03-16');
	expect(await deliver(id, outgoing)).toMatchObject({ ok: true });
	const [original] = (await portalView(db, former)).statements;
	const details = () => portalStatementDetails(db, former, original.id);
	expect(await details()).toMatchObject({
		claim: 8240,
		lines: [{ amount: 8240, share: expect.stringContaining('Nord') }]
	});
	expect(await portalStatementDetails(db, other, original.id)).toBeUndefined();
	expect(await portalStatement(db, other, original.id)).toBeUndefined();

	const correction = await createCorrection(db, contextA, id);
	if (!correction.ok) throw new Error(correction.message);
	const form = evidence(await get(correction.id), correctionNote, {
		[outgoing]: '77,40',
		vacant: '41,60',
		[neighbour]: '181,00'
	});
	expect(await saveRoomEvidence(db, contextA, correction.id, form)).toMatchObject({ ok: true });
	expect(await approve(await get(correction.id))).toMatchObject({ ok: true });
	expect(await deliver(correction.id, neighbour)).toMatchObject({ ok: true });
	const [theirVersion] = (await portalView(db, other)).statements;
	expect(await portalStatementDetails(db, former, theirVersion.id)).toBeUndefined();
	expect((await portalView(db, former)).statements).toEqual([original]);
	expect(await details()).toMatchObject({ claim: 8240, superseded: false });

	expect(await deliver(correction.id, outgoing)).toMatchObject({ ok: true });
	const view = await portalView(db, former);
	expect(view.statements).toMatchObject([
		{ version: 2, claim: 7740, superseded: false },
		{ id: original.id, version: 1, claim: 8240, superseded: true }
	]);
	const updated = await portalStatementDetails(db, former, view.statements[0].id);
	const previous = await details();
	expect(updated).toMatchObject({ costsTotal: 7740, lines: [{ amount: 7740 }] });
	expect(previous).toMatchObject({ costsTotal: 8240, lines: [{ amount: 8240 }] });
	const visible = JSON.stringify([view, updated, previous]);
	for (const privateValue of [originalNote, correctionNote, 'Buche', 'Süd', neighbour, '181,00']) {
		expect(visible).not.toContain(privateValue);
	}
});

function apiApproval(db: Database, id: string, extra: Record<string, unknown> = {}) {
	return runOperation(
		db,
		{ user: ownerA, scope: 'write', keyId: 'key-a' },
		operationByName.get('approve_statement')!,
		{ id, ...extra }
	);
}

it('blocks API approval of missing room evidence and replay of a saved web review', async () => {
	const { db, id, get, save } = await setup();
	await expect(apiApproval(db, id)).rejects.toMatchObject({
		status: 400,
		code: 'refused',
		message: expect.stringContaining('Nachweis')
	});
	expect(await save(await get())).toMatchObject({ ok: true });
	const reviewed = await get();
	expect(reviewed.blocking).toEqual([]);
	await expect(apiApproval(db, id)).rejects.toMatchObject({ status: 400, code: 'refused' });
	await expect(
		apiApproval(db, id, { roomEvidence: reviewed.statement.roomEvidence })
	).rejects.toMatchObject({
		status: 400,
		code: 'invalid_input'
	});
	expect(await get()).toMatchObject({ statement: { status: 'draft' }, leaseResults: [] });
});

it.each([
	{ extra: {}, posted: 0 },
	{
		extra: { lateApprovalJustified: true, note: 'Verspätete Rechnung trotz Mahnung' },
		posted: 30000
	}
])(
	'posts $posted cents for a late residential statement approved by API',
	async ({ extra, posted }) => {
		vi.setSystemTime(new Date('2027-01-15T10:00:00Z'));
		const db = await testDatabase();
		const { propertyId, unitId } = await seedUnit(db, 'a');
		await seedLease(db, 'a', unitId, noPrepayments);
		await seedCostItem(db, 'a', propertyId, { amount: 30000 });
		const draft = await createStatement(db, contextA, { propertyId, ...period });
		if (!draft.ok) throw new Error(draft.message);
		await expect(apiApproval(db, draft.id, extra)).resolves.toMatchObject({ approved: true });
		expect((await getStatement(db, 'a', draft.id))!.result.leases).toMatchObject([
			{ balance: 30000, posted }
		]);
	}
);
