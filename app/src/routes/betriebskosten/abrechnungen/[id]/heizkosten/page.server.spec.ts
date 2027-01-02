import { operationByName } from '#lib/server/api/operations.ts';
import { runOperation } from '#lib/server/api/request.ts';
import { eq } from 'drizzle-orm';
import { describe, expect, it, vi } from 'vitest';
import type { HeatingSystem } from '#lib/domain/heating.ts';
import {
	bankAccounts,
	costItems,
	meters,
	meterReadings,
	operatingCostStatements,
	statementResults
} from '#lib/server/db/schema.ts';
import { storeDocument } from '#lib/server/documents.ts';
import { getLease } from '#lib/server/leases.ts';
import { ensureDefaults, listCategories } from '#lib/server/operating-costs.ts';
import {
	listPortalStatements,
	openStatementReceipt,
	portalStatementDetails,
	setReceiptShared
} from '#lib/server/portal-statements.ts';
import {
	approveStatement,
	createStatement,
	createCorrection,
	getStatement,
	heatingDraft,
	saveHeating,
	setDelivered
} from '#lib/server/statements.ts';
import {
	contextA,
	memoryStorage,
	ownerA,
	outcome,
	routeEvent,
	seedCostItem,
	seedLease,
	seedUnit,
	testDatabase
} from '#lib/server/testing.ts';
import { actions, load } from './+page.server';

const storage = memoryStorage();
vi.mock('#lib/server/storage/index.ts', async (original) => ({
	...(await original<typeof import('#lib/server/storage/index.ts')>()),
	getStorage: async () => storage
}));

async function setup(operatingCostModel: 'flat' | 'prepayment' = 'prepayment') {
	const db = await testDatabase();
	const { propertyId, unitId } = await seedUnit(db, 'a');
	const leaseId = await seedLease(db, 'a', unitId, { startDate: '2025-01-01', operatingCostModel });
	await ensureDefaults(db, 'a');
	const category = (await listCategories(db, 'a')).find((c) => c.betrkvItem === 4)!;
	const itemId = await seedCostItem(db, 'a', propertyId, {
		description: 'Heizöl',
		categoryId: category.id,
		allocationKeyId: category.allocationKeyId!,
		amount: 120000,
		fuel: 'oil',
		co2Kg: 2600,
		co2Cost: 10000
	});
	const [meter] = await db
		.insert(meters)
		.values({ unitId, propertyId, accountId: 'a', kind: 'heat', unit: 'kWh' })
		.returning();
	const start = '2025-01-01',
		end = '2025-12-31';
	await db.insert(meterReadings).values([
		{ accountId: 'a', meterId: meter.id, readAt: start, value: 0 },
		{ accountId: 'a', meterId: meter.id, readAt: end, value: 8000 }
	]);
	async function create(year: number) {
		const created = await createStatement(db, contextA, {
			propertyId,
			periodStart: `${year}-01-01`,
			periodEnd: `${year}-12-31`
		});
		if (!created.ok) throw new Error(created.message);
		return created.id;
	}
	const id = await create(2025);
	const system: HeatingSystem = {
		name: 'Ölkessel',
		source: 'oil',
		method: 'none',
		circleId: '',
		heatKey: category.allocationKeyId!,
		waterKey: '',
		totalKwh: '',
		meterId: '',
		waterKwh: '',
		volume: '',
		temperature: '',
		reason: '',
		heatingValue: '10',
		opening: [],
		closing: '200',
		bills: [{ itemId, role: 'fuel', date: '2025-01-03', quantity: '1000' }]
	};
	const systems = JSON.stringify([system]);
	const act = (raw = systems, previous = '', user = ownerA) =>
		outcome(() =>
			actions.default(routeEvent(db, { params: { id }, form: { systems: raw, previous }, user }))
		);
	const approve = (expectedHeating?: string | null) =>
		approveStatement(
			db,
			contextA,
			id,
			{ lateApprovalJustified: false, note: null, expectedHeating },
			{ today: '2026-03-01' }
		);
	return { db, id, propertyId, unitId, leaseId, itemId, system, systems, act, create, approve };
}

it('round trips fuel stock through the agent editor without changing cents or skipping the review', async () => {
	const { db, id, system } = await setup();
	await db.insert(bankAccounts).values({
		id: 'rent',
		accountId: 'a',
		name: 'Mieten',
		iban: 'DE02120300000000202051',
		holder: 'Erika Muster'
	});
	const caller = {
		user: { ...ownerA, amountInput: 'datev' as const },
		keyId: 'agent',
		scope: 'write' as const
	};
	const run = (name: string, extra: Record<string, unknown> = {}) =>
		runOperation(db, caller, operationByName.get(name)!, { id, ...extra });
	await expect(
		runOperation(
			db,
			{ ...caller, user: { ...caller.user, role: 'viewer' } },
			operationByName.get('get_statement_heating')!,
			{ id }
		)
	).rejects.toMatchObject({ status: 403 });
	const opening = [{ quantity: '200', cost: 18000, co2Kg: '500', co2Cost: 2000 }];
	await run('set_statement_heating', { systems: [{ ...system, opening }] });
	const { systems, previous } = (await run('get_statement_heating')) as {
		systems: unknown[];
		previous: string;
	};
	expect(systems).toMatchObject([{ opening }]);
	expect(previous).toMatch(/^[a-f0-9]{64}$/);
	await expect(
		run('set_statement_heating', { systems: [], previous: 'old' })
	).rejects.toMatchObject({ status: 400 });
	await run('set_statement_heating', { systems, previous });
	const { result } = (await getStatement(db, 'a', id, { bankLinks: true }))!;
	expect(result.property.costsTotal).toBe(114000);
	expect(result.leases[0].paymentSource?.bankId).toBe('rent');
	await expect(run('approve_statement', { heating: previous })).rejects.toMatchObject({
		status: 400,
		code: 'invalid_input'
	});
	await expect(run('approve_statement')).rejects.toMatchObject({ status: 400 });
	const review = (await run('get_statement_allocation_review')) as {
		recipientVersion: string;
		allocationVersion: string;
	};
	expect(review).toHaveProperty('heatingVersion', previous);
	expect(review).not.toHaveProperty('heating');
	expect(
		await run('approve_statement', {
			recipientVersion: review.recipientVersion,
			allocationVersion: review.allocationVersion,
			allocationConfirmed: true
		})
	).toMatchObject({ approved: true });
});

it('requires a new allocation review when receipt shares change but the tenant balance does not', async () => {
	const { db, id, itemId, act, propertyId } = await setup();
	await act();
	const power = (await listCategories(db, 'a')).find((c) => c.betrkvItem === 11)!;
	const powerId = await seedCostItem(db, 'a', propertyId, {
		description: 'Strom',
		categoryId: power.id,
		allocationKeyId: power.allocationKeyId!,
		amount: 30000
	});
	const run = (name: string, extra: Record<string, unknown> = {}) =>
		runOperation(db, { user: ownerA, keyId: 'owner', scope: 'write' }, operationByName.get(name)!, {
			id,
			...extra
		});
	const review = () =>
		run('get_statement_allocation_review') as Promise<{
			recipientVersion: string;
			allocationVersion: string;
		}>;
	const before = await review();
	await db.update(costItems).set({ amount: 100000 }).where(eq(costItems.id, itemId));
	await db.update(costItems).set({ amount: 46000 }).where(eq(costItems.id, powerId));
	const after = await review();
	expect(after.recipientVersion).toBe(before.recipientVersion);
	expect(after.allocationVersion).not.toBe(before.allocationVersion);
	await expect(
		run('approve_statement', {
			allocationVersion: before.allocationVersion,
			recipientVersion: before.recipientVersion,
			allocationConfirmed: true
		})
	).rejects.toMatchObject({ status: 409, code: 'stale_review' });
	expect(
		await run('approve_statement', {
			allocationVersion: after.allocationVersion,
			recipientVersion: after.recipientVersion,
			allocationConfirmed: true
		})
	).toMatchObject({ approved: true });
});

describe('heating in a draft', () => {
	it('refuses viewers on both load and submit', async () => {
		const { db, id, systems, act } = await setup();
		const viewer = { ...ownerA, role: 'viewer' as const, id: 'viewer-a' };
		expect(
			await outcome(() => load(routeEvent(db, { params: { id }, user: viewer })))
		).toMatchObject({ error: 403 });
		expect(await act(systems, '', viewer)).toMatchObject({ error: 403 });
	});
	it('keeps DATEV amounts in euros when the next editor uses a decimal comma', async () => {
		const { db, id, system, act } = await setup();
		system.opening = [{ quantity: '200', cost: '18000', co2Kg: '500', co2Cost: '2000' }];
		expect(
			await act(JSON.stringify([system]), '', { ...ownerA, amountInput: 'datev' })
		).toHaveProperty('redirect');
		// 200 l from stock for €180 plus 800 l of the new delivery at €1.20/l.
		expect((await getStatement(db, 'a', id))!.result.property.costsTotal).toBe(114000);
		const draft = (await heatingDraft(db, 'a', id))!;
		expect(draft.systems[0].opening[0]).toEqual({
			quantity: '200',
			cost: '180,00',
			co2Kg: '500',
			co2Cost: '20,00'
		});
		expect(await act(JSON.stringify(draft.systems), draft.previous!)).toHaveProperty('redirect');
		expect((await getStatement(db, 'a', id))!.result.property.costsTotal).toBe(114000);
	});
	it('checks account, inputs and stale pages, recomputes receipts and allows a reset', async () => {
		const { db, id, itemId, act, systems, approve } = await setup();
		const user = { ...ownerA, accountId: 'b', id: 'user-b' };
		expect(await outcome(() => load(routeEvent(db, { params: { id }, user })))).toMatchObject({
			error: 404
		});
		expect(await act(systems, '', user)).toMatchObject({ error: 404 });
		expect(await outcome(() => load(routeEvent(db, { params: { id } })))).toMatchObject({
			data: { input: { items: [{ id: itemId }] }, systems: [] }
		});
		expect(await act('{')).toMatchObject({ fail: 400 });
		expect(await act(systems.replace(itemId, 'unknown'))).toMatchObject({ fail: 400 });
		expect(await act()).toEqual({ redirect: `/betriebskosten/abrechnungen/${id}` });
		expect(await act('[]')).toMatchObject({ fail: 400 });
		await db.update(costItems).set({ amount: 100000 }).where(eq(costItems.id, itemId));
		expect((await getStatement(db, 'a', id))!.result.property.costsTotal).toBe(80000);
		await db.update(costItems).set({ allocable: false }).where(eq(costItems.id, itemId));
		expect((await approve()).ok).toBe(false);
		expect(await act('[]', systems)).toHaveProperty('redirect');
		expect((await heatingDraft(db, 'a', id))?.previous).toBeNull();
	});
	it('freezes values on approval, copies the setup to corrections and carries stock forward', async () => {
		const { db, id, itemId, systems, act, create, approve } = await setup();
		await act();
		expect(await approve(null)).toMatchObject({
			ok: false,
			message: expect.stringContaining('inzwischen')
		});
		expect(await approve(systems)).toMatchObject({ ok: true });
		expect(await act('[]', systems)).toMatchObject({ fail: 400 });
		expect(await heatingDraft(db, 'a', id)).toBeUndefined();
		await db.update(costItems).set({ amount: 100000 }).where(eq(costItems.id, itemId));
		const view = (await getStatement(db, 'a', id))!;
		expect(view.result.property.costsTotal).toBe(96000);
		expect(view.result.leases[0].heatingNotes?.join(' ')).toContain('800 von 1.000 l');
		const nextId = await create(2026);
		const next = await heatingDraft(db, 'a', nextId);
		const lot = { quantity: '200', cost: 24000, co2Kg: '520', co2Cost: 2000 };
		expect(
			await runOperation(
				db,
				{ user: ownerA, keyId: 'owner', scope: 'read' },
				operationByName.get('get_statement_heating')!,
				{ id: nextId }
			)
		).toMatchObject({
			stocks: [{ closing: [lot] }],
			carriedSystems: [{ opening: [lot] }]
		});
		expect(next?.stocks).toMatchObject([
			{
				source: 'oil',
				closing: [{ quantity: '200', cost: '240,00', co2Kg: '520', co2Cost: '20,00' }]
			}
		]);
		const corrected = await createCorrection(db, contextA, id);
		if (!corrected.ok) throw new Error(corrected.message);
		expect((await heatingDraft(db, 'a', corrected.id))?.previous).toBe(systems);
		expect((await getStatement(db, 'a', corrected.id))?.result.property.costsTotal).toBe(80000);
	});
	it('uses the last approved closing lots once, and never across a gap', async () => {
		const { db, propertyId, act, create, approve } = await setup();
		await act();
		expect(await approve()).toMatchObject({ ok: true });
		const category = (await listCategories(db, 'a')).find((c) => c.betrkvItem === 4)!;
		const delivery = await seedCostItem(db, 'a', propertyId, {
			description: 'Heizöl',
			categoryId: category.id,
			allocationKeyId: category.allocationKeyId!,
			periodStart: '2026-04-01',
			periodEnd: '2026-04-01',
			amount: 100000,
			fuel: 'oil'
		});
		const nextId = await create(2026);
		const missingStock = expect.objectContaining({
			code: 'heating_setup',
			blocking: false,
			message: expect.stringContaining('Ölkessel')
		});
		expect((await getStatement(db, 'a', nextId))!.result.property.warnings).toContainEqual(
			missingStock
		);
		const next = (await heatingDraft(db, 'a', nextId))!;
		const [system] = next.carriedSystems;
		expect(system.opening).toEqual(next.stocks[0].closing);
		expect(system.opening[0]).not.toBe(next.stocks[0].closing[0]);
		system.bills = [{ itemId: delivery, role: 'fuel', date: '2026-04-01', quantity: '1000' }];
		system.closing = '200';
		expect(await saveHeating(db, contextA, nextId, JSON.stringify([system]), null)).toMatchObject({
			ok: true
		});
		// 200 l left from 2025 at €1.20 plus 800 l of this year's delivery at €1.
		const { property } = (await getStatement(db, 'a', nextId))!.result;
		expect(property.costsTotal).toBe(104000);
		expect(property.warnings).not.toContainEqual(missingStock);
		expect((await heatingDraft(db, 'a', nextId))!.systems[0].opening).toHaveLength(1);
		const gap = (await heatingDraft(db, 'a', await create(2027)))!;
		expect(gap.carriedSystems[0].opening).toEqual([]);
	});

	it.each(['flat', 'prepayment'] as const)(
		'shares the original power receipt once for %s operating costs',
		async (model) => {
			const { db, propertyId, id, leaseId, system, act, approve } = await setup(model);
			const lighting = (await listCategories(db, 'a')).find((c) => c.betrkvItem === 11)!;
			const costItemId = await seedCostItem(db, 'a', propertyId, {
				description: 'Strom',
				categoryId: lighting.id,
				allocationKeyId: lighting.allocationKeyId!,
				amount: 30000
			});
			const file = await storeDocument(db, contextA, {
				name: 'Strom.pdf',
				mimeType: 'application/pdf',
				bytes: new TextEncoder().encode('%PDF-1.7'),
				links: { propertyId, costItemId }
			});
			if (!file.ok) throw new Error(file.reason);
			system.bills.push({
				itemId: costItemId,
				role: 'power',
				date: '',
				quantity: '',
				electricityKwh: '1000',
				powerKwh: '200'
			});
			expect(await act(JSON.stringify([system]))).toHaveProperty('redirect');
			expect(await approve()).toMatchObject({ ok: true });
			expect(await setDelivered(db, contextA, id, leaseId, '2026-03-01')).toMatchObject({
				ok: true
			});
			const [result] = await db.select().from(statementResults);
			const access = { accountId: 'a', lease: (await getLease(db, 'a', leaseId))! };
			const [version] = await listPortalStatements(db, 'a', leaseId);
			expect(version.receipts).toMatchObject([
				{ id: file.id, line: expect.stringContaining('Betriebsstrom'), shared: false }
			]);
			const open = () => openStatementReceipt(db, access, result.id, file.id);
			const share = (value: boolean) =>
				setReceiptShared(db, contextA, leaseId, result.id, file.id, value);
			expect(await open()).toBeUndefined();
			expect(await share(true)).toBe('changed');
			expect((await open())?.document.id).toBe(file.id);
			const details = (await portalStatementDetails(db, access, result.id))!;
			const withFile = details.lines.filter((line) =>
				line.receipts.some((receipt) => receipt.id === file.id)
			);
			expect(withFile).toHaveLength(model === 'flat' ? 1 : 2);
			expect(withFile).toContainEqual(
				expect.objectContaining({ itemId: `power-${costItemId}`, amount: 6000 })
			);
			expect(await share(false)).toBe('changed');
			expect(await open()).toBeUndefined();
		}
	);

	it('lets the landlord replace invalid restored data and blocks approval until then', async () => {
		const { db, id, act, systems, approve } = await setup();
		await db
			.update(operatingCostStatements)
			.set({ heating: 'bad' })
			.where(eq(operatingCostStatements.id, id));
		expect((await approve()).ok).toBe(false);
		expect(await act(systems, 'bad')).toHaveProperty('redirect');
	});
	it('carries stable plant settings forward to the next year while clearing period data and stale ids', async () => {
		const { db, propertyId, unitId, system, act, create, approve } = await setup();
		const [waterMeter] = await db
			.insert(meters)
			.values({
				propertyId,
				accountId: 'a',
				kind: 'heat',
				unit: 'kWh'
			})
			.returning();
		const [unitHotWater] = await db
			.insert(meters)
			.values({
				unitId,
				propertyId,
				accountId: 'a',
				kind: 'hot_water',
				unit: 'm³'
			})
			.returning();
		await db.insert(meterReadings).values([
			{ accountId: 'a', meterId: unitHotWater.id, readAt: '2025-01-01', value: 0 },
			{ accountId: 'a', meterId: unitHotWater.id, readAt: '2025-12-31', value: 30 }
		]);
		const waterKey = (await listCategories(db, 'a')).find(
			(c) => c.betrkvItem === 5
		)!.allocationKeyId!;
		const configured: HeatingSystem = {
			...system,
			method: 'volume',
			meterId: waterMeter.id,
			waterKwh: '2500',
			totalKwh: '12000',
			volume: '30',
			temperature: '60',
			reason: 'Kein Wärmezähler am Speicher',
			waterKey
		};
		const saved = JSON.stringify([configured]);
		expect(await act(saved)).toHaveProperty('redirect');
		expect(await approve(saved)).toMatchObject({ ok: true });

		const nextId = await create(2026);
		const withMeter = (await heatingDraft(db, 'a', nextId))!;
		expect(withMeter.systems).toEqual([]);
		expect(withMeter.carriedFrom).toEqual({ start: '2025-01-01', end: '2025-12-31' });
		expect(withMeter.carriedSystems).toEqual([
			{
				name: 'Ölkessel',
				circleId: '',
				source: 'oil',
				method: 'volume',
				meterId: waterMeter.id,
				waterKwh: '',
				totalKwh: '',
				volume: '',
				temperature: '60',
				reason: 'Kein Wärmezähler am Speicher',
				heatKey: configured.heatKey,
				waterKey,
				heatingValue: '10',
				opening: [{ quantity: '200', cost: '240,00', co2Kg: '520', co2Cost: '20,00' }],
				closing: '',
				bills: []
			}
		]);

		// Remove the old heat meter so carry-over must clear the stale meterId.
		await db.delete(meters).where(eq(meters.id, waterMeter.id));
		const next = (await heatingDraft(db, 'a', nextId))!;
		expect(next.carriedSystems[0]?.meterId).toBe('');

		// Once the new draft has saved systems, carry-over must not override them.
		await db
			.update(operatingCostStatements)
			.set({ heating: saved })
			.where(eq(operatingCostStatements.id, nextId));
		const withSaved = (await heatingDraft(db, 'a', nextId))!;
		expect(withSaved.systems).toHaveLength(1);
		expect(withSaved.carriedSystems).toEqual([]);
		expect(withSaved.carriedFrom).toBeNull();
	});
});
