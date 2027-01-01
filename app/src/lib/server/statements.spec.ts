import { isHttpError } from '@sveltejs/kit';
import { and, asc, eq, lte, sql, sum } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { addDays, formatDate, today } from '../dates';
import { formatArea } from '../format';
import { computeStatement, type LeaseStatement } from '../domain/statement';
import { paymentGroups } from '../domain/statement-payment';
import type { Database } from './db';
import {
	allocationKeyShares,
	allocationKeys,
	auditLog,
	bankAccounts,
	billingCircleUnits,
	billingCircles,
	costCategories,
	costItemUnitAmounts,
	costItems,
	leases,
	leaseTenants,
	meterReadings,
	meters,
	operatingCostStatements,
	payments,
	properties,
	rentChanges,
	rentCharges,
	statementResults,
	tenants,
	units
} from './db/schema';
import { ensureCharges, listBalances } from './ledger';
import { changeAssociationKey, listAssociationKeys } from './association-keys';
import { getLease, leaseInputOf, updateLease, updateLeaseParty } from './leases';
import { leaseEndChecks } from './tenant-turnover';
import { QUOTAS } from './quotas';
import { reminderState } from './reminders';
import {
	approveStatement,
	createCorrection,
	createStatement,
	deleteDraft,
	getLeaseResult,
	getStatement,
	listPropertiesForStatements,
	listStatements,
	loadStatementInput,
	setDelivered
} from './statements';
import { checkRows, statementFilename, statementLetter } from '../domain/statement-letter';
import {
	contextA,
	contextB,
	createLeaseWithoutCharges,
	integrityProblems,
	leaseInput,
	seedUnit,
	testDatabase
} from './testing';

let db: Database;

beforeEach(async () => {
	db = await testDatabase();
	travelTo('2026-06-15');
});

afterEach(() => {
	vi.useRealTimers();
});

/** Lets `today()` (Berlin) return the given day; the database keeps working on real time. */
function travelTo(day: string) {
	vi.useFakeTimers({ toFake: ['Date'] });
	vi.setSystemTime(new Date(`${day}T10:00:00Z`));
}

const period = { start: '2025-01-01', end: '2025-12-31' };

/**
 * Pays the rent account of each lease up to December 2025 in full, with one payment on
 * 31.12.2025: the statement credits the paid prepayments only.
 */
async function payRent(db: Database, accountId: string, leaseIds: string[]) {
	await ensureCharges(db, accountId, leaseIds, '2025-12');
	for (const leaseId of leaseIds) {
		const [{ total }] = await db
			.select({ total: sum(rentCharges.amount) })
			.from(rentCharges)
			.where(and(eq(rentCharges.leaseId, leaseId), lte(rentCharges.period, '2025-12')));
		await db
			.insert(payments)
			.values({ accountId, leaseId, date: '2025-12-31', amount: Number(total) });
	}
}

/**
 * The reference scenario of domain/statement.spec.ts as rows (see there for the hand
 * calculation): Lindenstraße 4 with EG, OG (tenant change on 30 June) and DG (vacant from
 * 1 September), the five cost items and the heat meters; every rent paid.
 */
async function seedScenario(db: Database, accountId: string) {
	const [property] = await db
		.insert(properties)
		.values({
			accountId,
			name: 'Lindenstraße 4',
			street: 'Lindenstraße 4',
			postalCode: '10115',
			city: 'Berlin',
			vacancyPersons: 1
		})
		.returning({ id: properties.id });
	const unitRows = await db
		.insert(units)
		.values([
			{ accountId, propertyId: property.id, name: 'EG', kind: 'apartment', floorArea: 72.5 },
			{ accountId, propertyId: property.id, name: 'OG', kind: 'apartment', floorArea: 64 },
			{ accountId, propertyId: property.id, name: 'DG', kind: 'apartment', floorArea: 48 }
		])
		.returning({ id: units.id, name: units.name });
	const unit = Object.fromEntries(unitRows.map((row) => [row.name, row.id]));
	const tenantRows = await db
		.insert(tenants)
		.values([
			{ accountId, salutation: 'Herr', firstName: 'Max', lastName: 'Müller' },
			{
				accountId,
				salutation: 'Frau',
				firstName: 'Anna',
				lastName: 'Alt',
				street: 'Am See 2',
				postalCode: '01067',
				city: 'Dresden'
			},
			{ accountId, salutation: 'Herr', firstName: 'Bernd', lastName: 'Neu' },
			{
				accountId,
				salutation: 'Frau',
				firstName: 'Dora',
				lastName: 'Dach',
				street: 'Allee 4',
				postalCode: '20095',
				city: 'Hamburg'
			}
		])
		.returning({ id: tenants.id, lastName: tenants.lastName });
	const tenant = Object.fromEntries(tenantRows.map((row) => [row.lastName, row.id]));
	const context = { accountId, userId: `user-${accountId}` };
	const lease = async (input: ReturnType<typeof leaseInput>) => {
		const result = await createLeaseWithoutCharges(db, context, input);
		if (!result.ok) throw new Error(result.reason);
		return result.id;
	};
	const leaseIds = {
		eg: await lease(
			leaseInput(unit.EG, {
				tenantIds: [tenant.Müller],
				startDate: '2024-06-01',
				ledgerStart: '2025-02-01',
				persons: 2
			})
		),
		ogA: await lease(
			leaseInput(unit.OG, {
				tenantIds: [tenant.Alt],
				startDate: '2023-01-01',
				endDate: '2025-06-30',
				operatingCostPrepayment: 12000,
				heatingCostPrepayment: 6000,
				persons: 2
			})
		),
		ogB: await lease(
			leaseInput(unit.OG, {
				tenantIds: [tenant.Neu],
				startDate: '2025-07-01',
				operatingCostPrepayment: 10000,
				heatingCostPrepayment: 5000,
				persons: 1
			})
		),
		dg: await lease(
			leaseInput(unit.DG, {
				tenantIds: [tenant.Dach],
				startDate: '2022-01-01',
				endDate: '2025-08-31',
				operatingCostPrepayment: 8000,
				heatingCostPrepayment: 4000,
				persons: 1
			})
		)
	};

	const categoryRows = await db
		.insert(costCategories)
		.values([
			{ accountId, name: 'Grundsteuer', betrkvItem: 1 },
			{ accountId, name: 'Müllbeseitigung', betrkvItem: 8 },
			{ accountId, name: 'Hauswart', betrkvItem: 14 },
			{ accountId, name: 'Heizung', betrkvItem: 4, consumptionBased: true },
			{ accountId, name: 'Verwaltungskosten (nicht umlagefähig)', allocable: false }
		])
		.returning({ id: costCategories.id, name: costCategories.name });
	const category = Object.fromEntries(categoryRows.map((row) => [row.name, row.id]));
	const keyRows = await db
		.insert(allocationKeys)
		.values([
			{ accountId, name: 'Wohnfläche', kind: 'area' },
			{ accountId, name: 'Personen', kind: 'persons' },
			{ accountId, name: 'Einheiten', kind: 'units' },
			{ accountId, name: 'Heizung 70/30', kind: 'mixed', meterKind: 'heat', consumptionPercent: 70 }
		])
		.returning({ id: allocationKeys.id, name: allocationKeys.name });
	const key = Object.fromEntries(keyRows.map((row) => [row.name, row.id]));
	const item = (
		description: string,
		categoryId: string,
		allocationKeyId: string,
		amount: number,
		extra: Partial<typeof costItems.$inferInsert> = {}
	) => ({
		accountId,
		propertyId: property.id,
		categoryId,
		allocationKeyId,
		description,
		periodStart: '2025-01-01',
		periodEnd: '2025-12-31',
		amount,
		...extra
	});
	await db.insert(costItems).values([
		item('Grundsteuer 2025', category.Grundsteuer, key.Wohnfläche, 120000),
		item('Müllabfuhr', category.Müllbeseitigung, key.Personen, 60000),
		item('Hausmeister', category.Hauswart, key.Einheiten, 90000),
		item('Gasrechnung', category.Heizung, key['Heizung 70/30'], 300000, {
			fuel: 'gas',
			fuelKwh: 25000,
			co2Kg: 5025,
			co2Cost: 30000
		}),
		item('Hausverwaltung', category['Verwaltungskosten (nicht umlagefähig)'], key.Einheiten, 50000)
	]);
	const meterRows = await db
		.insert(meters)
		.values([
			{ accountId, propertyId: property.id, unitId: unit.EG, kind: 'heat', unit: 'kWh' },
			{ accountId, propertyId: property.id, unitId: unit.OG, kind: 'heat', unit: 'kWh' },
			{ accountId, propertyId: property.id, unitId: unit.DG, kind: 'heat', unit: 'kWh' }
		])
		.returning({ id: meters.id, unitId: meters.unitId });
	const meter = Object.fromEntries(meterRows.map((row) => [row.unitId!, row.id]));
	await db.insert(meterReadings).values([
		{ accountId, meterId: meter[unit.EG], readAt: '2025-01-01', value: 0 },
		{ accountId, meterId: meter[unit.EG], readAt: '2025-12-31', value: 1000 },
		{ accountId, meterId: meter[unit.OG], readAt: '2025-01-01', value: 0 },
		{ accountId, meterId: meter[unit.OG], readAt: '2025-06-30', value: 600 },
		{ accountId, meterId: meter[unit.OG], readAt: '2025-12-31', value: 1000 },
		{ accountId, meterId: meter[unit.DG], readAt: '2025-01-01', value: 0 },
		{ accountId, meterId: meter[unit.DG], readAt: '2025-12-31', value: 200 }
	]);
	await payRent(db, accountId, Object.values(leaseIds));
	return { propertyId: property.id, unit, leaseIds, meter, key, category };
}

async function chargesOf(db: Database, leaseId: string) {
	return db
		.select()
		.from(rentCharges)
		.where(and(eq(rentCharges.leaseId, leaseId), eq(rentCharges.kind, 'statement_balance')))
		.orderBy(asc(rentCharges.createdAt), asc(rentCharges.id));
}

/**
 * The statement_balance postings of a lease, statement by statement in the given order: for each
 * one first its reversals, then its own posting (rows of one batch share their timestamp).
 */
async function postings(db: Database, leaseId: string, statementIds: string[]) {
	const rows = await chargesOf(db, leaseId);
	return statementIds.flatMap((statementId) => {
		const own = rows.filter((row) => row.referenceId === statementId);
		return [
			...own.filter((row) => row.reversesChargeId !== null),
			...own.filter((row) => row.reversesChargeId === null)
		].map((row) => row.amount);
	});
}

async function draft(db: Database, propertyId: string) {
	const created = await createStatement(db, contextA, {
		propertyId,
		periodStart: period.start,
		periodEnd: period.end
	});
	if (!created.ok) throw new Error(created.message);
	return created.id;
}

async function turnoverClaim(leaseId: string) {
	const lease = (await getLease(db, 'a', leaseId))!;
	return (await leaseEndChecks(db, 'a', lease)).statements[0].latest?.balance;
}

describe('the final statement on tenant turnover', () => {
	it('shows the reading the statement uses to split the outgoing tenant’s consumption', async () => {
		const { propertyId, unit, meter, leaseIds } = await seedScenario(db, 'a');
		const meterId = meter[unit.OG];
		// Move-out on 30 June (600 kWh) and move-in on 1 July (602 kWh).
		await db
			.insert(meterReadings)
			.values({ accountId: 'a', meterId, readAt: '2025-07-01', value: 602 });
		const input = (await loadStatementInput(db, 'a', propertyId, period))!;
		const outgoing = computeStatement(input).leases.find((row) => row.leaseId === leaseIds.ogA)!;
		expect(outgoing.lines.find((line) => line.heating)?.share).toContain(
			'602 kWh laut Zwischenablesung'
		);
		const lease = (await getLease(db, 'a', leaseIds.ogA))!;
		const checks = await leaseEndChecks(db, 'a', lease);
		expect(checks.meters[0].reading).toMatchObject({ readAt: '2025-07-01', value: 602 });
	});

	it('no longer shows a charge reversed on late delivery', async () => {
		travelTo('2026-12-15');
		const { propertyId, leaseIds } = await seedScenario(db, 'a');
		const id = await draft(db, propertyId);
		await approveStatement(db, contextA, id, { lateApprovalJustified: false, note: null });
		expect(await turnoverClaim(leaseIds.ogA)).toBe(10599);
		travelTo('2027-01-05');
		expect(await setDelivered(db, contextA, id, leaseIds.ogA, today(), true)).toEqual({
			ok: true,
			reversed: 10599
		});
		expect(await turnoverClaim(leaseIds.ogA)).toBe(0);
		const printable = (await getLeaseResult(db, 'a', id, leaseIds.ogA))!;
		expect(printable).toMatchObject({ balance: 10599, posted: 0 });
		const letter = JSON.stringify(
			statementLetter({
				...printable,
				landlord: { ...printable.landlord, iban: 'DE02120300000000202051' }
			})
		);
		expect(letter).not.toContain('Bitte überweisen');
		expect(letter).not.toContain('giroCode');
		const record = (date: string, confirmed = true) =>
			setDelivered(db, contextA, id, leaseIds.ogA, date, confirmed);
		expect(await record('2026-12-30', false)).toMatchObject({ ok: false });
		expect(await turnoverClaim(leaseIds.ogA)).toBe(0);
		expect(await record('2026-12-30')).toEqual({ ok: true, reversed: -10599 });
		expect(await record('2026-12-30')).toEqual({ ok: true, reversed: 0 });
		expect(await turnoverClaim(leaseIds.ogA)).toBe(10599);
		expect((await chargesOf(db, leaseIds.ogA)).map((row) => row.dueDate)).toEqual(
			Array(3).fill('2027-01-29')
		);
		expect(await record('2027-01-04', false)).toMatchObject({ ok: false });
		expect(await record('2027-01-04')).toEqual({ ok: true, reversed: 10599 });
		expect(await turnoverClaim(leaseIds.ogA)).toBe(0);
		expect(
			(await getStatement(db, 'a', id))!.leaseResults.find((r) => r.leaseId === leaseIds.ogA)
		).toMatchObject({ reversedOnDelivery: 10599, dueDate: null });
		const log = await db.select().from(auditLog).where(eq(auditLog.action, 'update'));
		expect(log.some((row) => row.summary.includes('berichtigt von 05.01.2027'))).toBe(true);
	});
});

describe('loadStatementInput', () => {
	it('freezes the recipient per lease, independent of the sender and later bank changes', async () => {
		travelTo('2026-03-15');
		const { propertyId, leaseIds } = await seedScenario(db, 'a');
		const banks = [
			{
				id: 'home',
				name: 'Mieten',
				holder: 'Haus GmbH',
				iban: 'DE02120300000000202051',
				accountId: 'a'
			},
			{
				id: 'other',
				name: 'Sonderkonto',
				holder: 'Erika Muster',
				iban: 'DE89370400440532013000',
				accountId: 'a'
			}
		];
		await db.insert(bankAccounts).values(banks);
		await db
			.update(properties)
			.set({ rentBankAccountId: 'home' })
			.where(eq(properties.id, propertyId));
		await db.update(leases).set({ rentBankAccountId: 'other' }).where(eq(leases.id, leaseIds.ogA));
		const id = await draft(db, propertyId);
		const review = (await getStatement(db, 'a', id))!;
		const groups = paymentGroups(review.result.leases, review.paymentPreviews, false);
		expect(groups.map((group) => group.destination)).toEqual(
			expect.arrayContaining(
				banks.map((bank) => ({ kind: 'transfer', holder: bank.holder, iban: bank.iban }))
			)
		);
		expect(review.paymentPreviews[leaseIds.ogA]).toMatchObject({
			amount: 10599,
			destination: { holder: banks[1].holder }
		});
		expect(review.paymentPreviews[leaseIds.ogB]).toMatchObject({
			amount: 4597,
			destination: { holder: banks[0].holder }
		});
		expect(review.paymentPreviews[leaseIds.eg].destination).toBeNull();
		await approveStatement(db, contextA, id, {
			lateApprovalJustified: false,
			note: null,
			recipientVersion: review.recipientVersion!
		});
		await db.update(leases).set({ rentBankAccountId: null }).where(eq(leases.id, leaseIds.ogA));
		await db
			.update(bankAccounts)
			.set({ holder: 'Neuer Name' })
			.where(eq(bankAccounts.accountId, 'a'));
		const a = (await getLeaseResult(db, 'a', id, leaseIds.ogA))!;
		const b = (await getLeaseResult(db, 'a', id, leaseIds.ogB))!;
		expect(a.landlord.name).toBe(b.landlord.name);
		expect(a.paymentRoute).toBe('transfer');
		expect(a.paymentSource).toBeUndefined();
		expect(JSON.stringify(statementLetter(a))).toContain(
			'an Erika Muster (IBAN DE89 3704 0044 0532 0130 00).'
		);
		expect((await getStatement(db, 'a', id))!.paymentPreviews).toEqual({});
		expect(b.landlord).toMatchObject({ iban: banks[0].iban, paymentHolder: banks[0].holder });
		const [code] = statementLetter(a).blocks!.flatMap((block) =>
			'giroCode' in block ? [block.giroCode] : []
		);
		expect(code.payload.split('\n').slice(5, 7)).toEqual([banks[1].holder, banks[1].iban]);
	});

	it('groups only positive claims by the missing detail and never borrows a foreign account', async () => {
		const { propertyId, leaseIds } = await seedScenario(db, 'a');
		const id = await draft(db, propertyId);
		const account = {
			accountId: 'a',
			name: 'Mieten',
			iban: 'DE02120300000000202051',
			holder: 'Erika'
		};
		await db.insert(bankAccounts).values({ ...account, accountId: 'b' });
		const groups = async () => {
			const view = (await getStatement(db, 'a', id, { bankLinks: true }))!;
			return paymentGroups(view.result.leases, view.paymentPreviews, false);
		};
		const [missing] = await groups();
		expect(missing.destination).toEqual({ kind: 'manual', issue: 'none' });
		expect(missing.entries.map(({ lease }) => lease.leaseId).sort()).toEqual(
			[leaseIds.ogA, leaseIds.ogB].sort()
		);
		await db.insert(bankAccounts).values({ ...account, id: 'migrated', holder: ' ' });
		expect(await groups()).toMatchObject([
			{ destination: { issue: 'holder' }, sharedBankId: 'migrated' }
		]);
		await db
			.insert(bankAccounts)
			.values({ ...account, id: 'extra', iban: 'DE89370400440532013000' });
		expect(await groups()).toMatchObject([{ destination: { issue: 'unassigned' } }]);
		await db
			.update(leases)
			.set({ rentBankAccountId: 'migrated' })
			.where(eq(leases.id, leaseIds.ogA));
		expect((await groups()).map(({ key }) => key).sort()).toEqual(['holder', 'unassigned']);
		await db
			.update(bankAccounts)
			.set({ holder: 'Erika', iban: 'DE02120300000000202052' })
			.where(eq(bankAccounts.id, 'migrated'));
		expect((await groups()).map(({ key }) => key).sort()).toEqual(['iban', 'unassigned']);
		await db
			.update(bankAccounts)
			.set({ holder: 'Doğan', iban: account.iban })
			.where(eq(bankAccounts.id, 'migrated'));
		expect((await groups()).map(({ key }) => key).sort()).toEqual(['spelling', 'unassigned']);
		await db.update(bankAccounts).set({ holder: '' });
		await db
			.update(properties)
			.set({ rentBankAccountId: 'extra' })
			.where(eq(properties.id, propertyId));
		const [combined] = await groups();
		expect(combined.entries).toHaveLength(2);
		expect(combined.sharedBankId).toBeUndefined();
	});

	it('does not subtract an early statement payout from the prepayments of the next year', async () => {
		travelTo('2026-01-24');
		const { propertyId, leaseId } = await seedSingleLease(db, 2025, 12);
		// 2,400 € prepaid less 2,393.46 € of costs. The 6.54 € credit falls due on 02.02.
		await db.update(costItems).set({ amount: 239346 }).where(eq(costItems.propertyId, propertyId));
		const id = await draft(db, propertyId);
		expect(
			await approveStatement(
				db,
				contextA,
				id,
				{ lateApprovalJustified: false, note: null },
				{ today: '2026-01-03' }
			)
		).toEqual({ ok: true, id });
		await db.insert(payments).values([
			{ accountId: 'a', leaseId, date: '2026-01-05', amount: 20000 },
			{ accountId: 'a', leaseId, date: '2026-01-19', amount: -654 }
		]);
		const input = await loadStatementInput(db, 'a', propertyId, {
			start: '2026-01-01',
			end: '2026-12-31'
		});
		const [lease] = computeStatement(input!).leases;
		expect(lease.prepayments[0]).toMatchObject({ period: '2026-01', amount: 20000 });
		expect((await getLeaseResult(db, 'a', id, leaseId))!.dueDate).toBe('2026-02-02');
	});

	it('passes on the figures of the WEG an item has, and none for the others', async () => {
		const { propertyId } = await seedScenario(db, 'a');
		const [first] = await db.select().from(costItems).where(eq(costItems.accountId, 'a'));
		await db
			.update(costItems)
			.set({
				associationTotal: 420000,
				associationKey: 'MEA',
				associationKeyTotal: 1000,
				associationKeyShare: 85
			})
			.where(eq(costItems.id, first.id));
		const input = (await loadStatementInput(db, 'a', propertyId, period))!;
		expect(input.items.find((item) => item.id === first.id)?.association).toEqual({
			total: 420000,
			key: 'MEA',
			keyTotal: 1000,
			keyShare: 85
		});
		expect(input.items.filter((item) => item.association === null)).toHaveLength(4);
		await db
			.update(costItems)
			.set({
				agreedKey: 'Wohnfläche',
				agreedKeyTotal: 900,
				agreedKeyShare: 72.3
			})
			.where(eq(costItems.id, first.id));
		const edited = (await loadStatementInput(db, 'a', propertyId, period))!;
		expect(edited.items.find((item) => item.id === first.id)?.association).toMatchObject({
			key: 'MEA',
			keyShare: 85,
			agreed: { key: 'Wohnfläche', keyTotal: 900, keyShare: 72.3 }
		});
	});

	it('loads the scenario and reproduces the hand-computed balances', async () => {
		const { propertyId, leaseIds } = await seedScenario(db, 'a');
		await seedScenario(db, 'b');
		const input = (await loadStatementInput(db, 'a', propertyId, period))!;
		expect(input.property.name).toBe('Lindenstraße 4');
		expect(input.units).toHaveLength(3);
		expect(input.leases.map((lease) => lease.id).sort()).toEqual(Object.values(leaseIds).sort());
		expect(input.items).toHaveLength(5);
		expect(input.meters).toHaveLength(3);
		// The ledger was synced: EG has rent charges from the ledger start (February) to December.
		const eg = input.leases.find((lease) => lease.id === leaseIds.eg)!;
		expect(eg.charges.map((charge) => charge.period)).toEqual([
			'2025-02',
			'2025-03',
			'2025-04',
			'2025-05',
			'2025-06',
			'2025-07',
			'2025-08',
			'2025-09',
			'2025-10',
			'2025-11',
			'2025-12'
		]);
		expect(eg.tenants).toEqual([
			{
				id: expect.any(String),
				salutation: 'Herr',
				companyName: null,
				firstName: 'Max',
				lastName: 'Müller',
				street: null,
				postalCode: null,
				city: null
			}
		]);

		const result = computeStatement(input, { today: '2026-03-15' });
		const balances = Object.fromEntries(
			result.leases.map((lease) => [lease.leaseId, lease.balance])
		);
		// The same numbers as domain/statement.spec.ts: EG −105,67, OG A +105,99, OG B +45,97, DG −202,13.
		expect(balances).toEqual({
			[leaseIds.eg]: -10567,
			[leaseIds.ogA]: 10599,
			[leaseIds.ogB]: 4597,
			[leaseIds.dg]: -20213
		});
		expect(result.leases.every((lease) => lease.unpaidPrepayments === 0)).toBe(true);
		expect(result.property.vacancyShare).toBe(39584);
		expect(result.property.landlordCo2Share).toBe(12000);
	});

	it('addresses the tenants who are parties today, not a co-tenant who left', async () => {
		const { propertyId, leaseIds } = await seedScenario(db, 'a');
		const [former] = await db
			.insert(tenants)
			.values({ accountId: 'a', firstName: 'Fritz', lastName: 'Früher', city: 'Köln' })
			.returning({ id: tenants.id });
		await db
			.insert(leaseTenants)
			.values({ leaseId: leaseIds.eg, tenantId: former.id, leftOn: '2025-03-31' });
		const input = (await loadStatementInput(db, 'a', propertyId, period))!;
		const eg = input.leases.find((lease) => lease.id === leaseIds.eg)!;
		expect(eg.tenants.map((tenant) => tenant.lastName)).toEqual(['Müller']);
	});

	it('is undefined for a property of another account', async () => {
		const { propertyId } = await seedScenario(db, 'b');
		expect(await loadStatementInput(db, 'a', propertyId, period)).toBeUndefined();
	});

	it('loads extra units of leases elsewhere, billing circles, direct amounts and custom shares', async () => {
		const { propertyId, unit, category } = await seedScenario(db, 'a');
		const [garage] = await db
			.insert(units)
			.values({ accountId: 'a', propertyId, name: 'Garage', kind: 'parking', floorArea: null })
			.returning({ id: units.id });
		// A tenant of another house rents the garage as an extra unit of their lease.
		const other = await seedUnit(db, 'a', { propertyName: 'Nachbarhaus' });
		const created = await createLeaseWithoutCharges(
			db,
			contextA,
			leaseInput(other.unitId, { extraUnitIds: [garage.id], startDate: '2025-03-01' })
		);
		if (!created.ok) throw new Error(created.reason);

		const [circle] = await db
			.insert(billingCircles)
			.values({ accountId: 'a', propertyId, name: 'Aufzug' })
			.returning({ id: billingCircles.id });
		await db.insert(billingCircleUnits).values([
			{ accountId: 'a', circleId: circle.id, unitId: unit.OG },
			{ accountId: 'a', circleId: circle.id, unitId: unit.DG }
		]);
		const [ownKey, direct, foreignKey] = await db
			.insert(allocationKeys)
			.values([
				{ accountId: 'a', propertyId, name: 'MEA', kind: 'custom' },
				{ accountId: 'a', name: 'Messdienst', kind: 'direct' },
				{ accountId: 'a', propertyId: other.propertyId, name: 'MEA Nachbarhaus', kind: 'custom' }
			])
			.returning({ id: allocationKeys.id });
		await db.insert(allocationKeyShares).values([
			{ accountId: 'a', keyId: ownKey.id, unitId: unit.EG, share: 400 },
			{ accountId: 'a', keyId: ownKey.id, unitId: unit.OG, share: 600 }
		]);
		const [water] = await db
			.insert(costItems)
			.values({
				accountId: 'a',
				propertyId,
				categoryId: category.Hauswart,
				allocationKeyId: direct.id,
				billingCircleId: circle.id,
				description: 'Wasser laut Messdienst',
				periodStart: '2025-01-01',
				periodEnd: '2025-12-31',
				amount: 30000
			})
			.returning({ id: costItems.id });
		await db.insert(costItemUnitAmounts).values([
			{ accountId: 'a', costItemId: water.id, unitId: unit.OG, amount: 10000 },
			{ accountId: 'a', costItemId: water.id, unitId: unit.DG, amount: 20000 }
		]);

		const input = (await loadStatementInput(db, 'a', propertyId, period))!;
		const garageLease = input.leases.find((lease) => lease.id === created.id)!;
		// Only the garage is in this property; the main unit of the lease is not.
		expect(garageLease.unitIds).toEqual([garage.id]);
		// Its prepayments are credited in the Nachbarhaus statement, not here as well.
		expect(garageLease.prepaymentsElsewhere).toBe(true);
		expect(
			input.leases.every((lease) => lease === garageLease || !lease.prepaymentsElsewhere)
		).toBe(true);
		expect(input.circles).toEqual([
			{ id: circle.id, name: 'Aufzug', unitIds: expect.arrayContaining([unit.OG, unit.DG]) }
		]);
		expect(input.items.find((item) => item.id === water.id)!.unitAmounts).toEqual(
			expect.arrayContaining([
				{ unitId: unit.OG, leaseId: null, amount: 10000 },
				{ unitId: unit.DG, leaseId: null, amount: 20000 }
			])
		);
		const keyIds = input.keys.map((key) => key.id);
		expect(keyIds).toContain(direct.id);
		expect(keyIds).not.toContain(foreignKey.id);
		expect(input.keys.find((key) => key.id === ownKey.id)!.shares).toEqual(
			expect.arrayContaining([
				{ unitId: unit.EG, share: 400 },
				{ unitId: unit.OG, share: 600 }
			])
		);
	});
});

describe('createStatement and getStatement', () => {
	it('creates a draft without a stored result and computes it on view', async () => {
		const { propertyId } = await seedScenario(db, 'a');
		const id = await draft(db, propertyId);
		const view = (await getStatement(db, 'a', id))!;
		expect(view.statement).toMatchObject({ status: 'draft', version: 1, correctsId: null });
		expect(view.periodLabel).toBe('2025');
		expect(view.result.leases).toHaveLength(4);
		expect(view.result.property.costsTotal).toBe(620000);
		expect(view.blocking).toEqual([]);
		expect(view.leaseResults).toEqual([]);
		expect(view.correctedBy).toBeNull();
		expect(view.superseded).toBe(false);

		const [row] = await db.select().from(operatingCostStatements);
		expect(row.result).toBeNull();
		const audit = await db.select().from(auditLog).where(eq(auditLog.entity, 'statement'));
		expect(audit.map((entry) => [entry.action, entry.summary])).toEqual([
			['create', 'Betriebskostenabrechnung 2025 für Lindenstraße 4 als Entwurf angelegt']
		]);

		const groups = await listStatements(db, 'a');
		expect(groups).toHaveLength(1);
		expect(groups[0].property.name).toBe('Lindenstraße 4');
		expect(groups[0].statements[0]).toMatchObject({
			id,
			periodLabel: '2025',
			status: 'draft',
			leaseCount: 4,
			nachzahlungen: 10599 + 4597,
			guthaben: 10567 + 20213,
			superseded: false
		});
		expect(await listPropertiesForStatements(db, 'a')).toEqual([
			{ id: propertyId, name: 'Lindenstraße 4', hasCostItems: true }
		]);
	});

	it('shows the same totals for a draft in the list as on its page after a cost changes', async () => {
		const { propertyId } = await seedScenario(db, 'a');
		const id = await draft(db, propertyId);
		const [item] = await db.select().from(costItems).where(eq(costItems.propertyId, propertyId));
		await db
			.update(costItems)
			.set({ amount: item.amount + 60000 })
			.where(eq(costItems.id, item.id));
		const view = (await getStatement(db, 'a', id))!;
		expect(view.result.property.costsTotal).toBe(620000 + 60000);
		const [group] = await listStatements(db, 'a');
		expect(group.statements[0]).toMatchObject({
			costsTotal: view.result.property.costsTotal,
			nachzahlungen: view.result.property.nachzahlungen,
			guthaben: view.result.property.guthaben
		});
	});

	it('refuses a second statement for the same period and an invalid period', async () => {
		const { propertyId } = await seedScenario(db, 'a');
		await draft(db, propertyId);
		expect(
			await createStatement(db, contextA, {
				propertyId,
				periodStart: period.start,
				periodEnd: period.end
			})
		).toEqual({
			ok: false,
			message: 'Für dieses Objekt und diesen Zeitraum gibt es schon einen Entwurf.'
		});
		expect(
			await createStatement(db, contextA, {
				propertyId,
				periodStart: '2024-01-01',
				periodEnd: '2025-01-31'
			})
		).toMatchObject({ ok: false, message: expect.stringContaining('höchstens 12 Monate') });
		expect(
			await createStatement(db, contextA, {
				propertyId,
				periodStart: '2024-01-15',
				periodEnd: '2025-01-14'
			})
		).toMatchObject({ ok: false, message: expect.stringContaining('am Ersten eines Monats') });
	});

	it('refuses a period that overlaps another statement of the property', async () => {
		const { propertyId } = await seedScenario(db, 'a');
		const id = await draft(db, propertyId);
		const overlapping = {
			propertyId,
			periodStart: '2025-07-01',
			periodEnd: '2026-06-30'
		};
		expect(await createStatement(db, contextA, overlapping)).toEqual({
			ok: false,
			message:
				'Der Zeitraum überschneidet sich mit der Abrechnung 2025 (Entwurf); jeder Monat darf nur einmal abgerechnet werden.'
		});
		await approveStatement(db, contextA, id, { lateApprovalJustified: false, note: null });
		expect(
			await createStatement(db, contextA, {
				propertyId,
				periodStart: '2024-07-01',
				periodEnd: '2025-01-31'
			})
		).toMatchObject({ ok: false, message: expect.stringContaining('2025 (freigegeben)') });
		// The year before and the year after are fine, and so is the same year in another account.
		expect(
			(
				await createStatement(db, contextA, {
					propertyId,
					periodStart: '2024-01-01',
					periodEnd: '2024-12-31'
				})
			).ok
		).toBe(true);
		expect(
			(
				await createStatement(db, contextA, {
					propertyId,
					periodStart: '2026-01-01',
					periodEnd: '2026-06-30'
				})
			).ok
		).toBe(true);
		const { propertyId: other } = await seedScenario(db, 'b');
		expect((await createStatement(db, contextB, { ...overlapping, propertyId: other })).ok).toBe(
			true
		);
	});

	it('refuses the second of two overlapping periods created at the same time', async () => {
		const { propertyId } = await seedScenario(db, 'a');
		// Both pass the check before their batch (a double click, two tabs).
		const results = await Promise.all([
			createStatement(db, contextA, {
				propertyId,
				periodStart: '2025-01-01',
				periodEnd: '2025-12-31'
			}),
			createStatement(db, contextA, {
				propertyId,
				periodStart: '2025-07-01',
				periodEnd: '2026-06-30'
			}),
			createStatement(db, contextA, {
				propertyId,
				periodStart: '2025-01-01',
				periodEnd: '2025-12-31'
			})
		]);
		expect(results).toEqual([
			{ ok: true, id: expect.any(String) },
			{
				ok: false,
				message:
					'Der Zeitraum überschneidet sich mit der Abrechnung 2025 (Entwurf); jeder Monat darf nur einmal abgerechnet werden.'
			},
			{ ok: false, message: 'Für dieses Objekt und diesen Zeitraum gibt es schon einen Entwurf.' }
		]);
		expect(await db.select().from(operatingCostStatements)).toHaveLength(1);
		expect(await integrityProblems(db)).toEqual([]);
	});

	it('passes on a failed batch that is not an overlap', async () => {
		const { propertyId } = await seedScenario(db, 'a');
		await db.run(
			sql`create trigger refuse_audit before insert on audit_log begin select raise(abort, 'refused'); end`
		);
		await expect(
			createStatement(db, contextA, {
				propertyId,
				periodStart: '2025-01-01',
				periodEnd: '2025-12-31'
			})
		).rejects.toThrow('refused');
		expect(await db.select().from(operatingCostStatements)).toHaveLength(0);
	});

	it('lets integrityProblems find overlapping periods but not corrections', async () => {
		const { propertyId } = await seedScenario(db, 'a');
		const id = await draft(db, propertyId);
		await approveStatement(db, contextA, id, { lateApprovalJustified: false, note: null });
		expect((await createCorrection(db, contextA, id)).ok).toBe(true);
		expect(await integrityProblems(db)).toEqual([]);
		await db.insert(operatingCostStatements).values({
			accountId: 'a',
			propertyId,
			periodStart: '2025-07-01',
			periodEnd: '2026-06-30'
		});
		expect(await integrityProblems(db)).toEqual(['3 statements share a month with another period']);
	});
});

/**
 * One lease of 600\u00a0€ rent plus 150 + 50\u00a0€ prepayments from 1 January of the year, a
 * Grundsteuer bill of 3.000\u00a0€ for the year (by area) and the rent of the first `paidMonths`
 * months paid on 31 December. All paid, the balance is 3.000 − 12 × 200 = 600\u00a0€ Nachzahlung.
 */
async function seedSingleLease(db: Database, year: number, paidMonths: number) {
	const { propertyId, unitId } = await seedUnit(db, 'a');
	const lease = await createLeaseWithoutCharges(
		db,
		contextA,
		leaseInput(unitId, { startDate: `${year}-01-01` })
	);
	if (!lease.ok) throw new Error(lease.reason);
	const [category] = await db
		.insert(costCategories)
		.values({ accountId: 'a', name: 'Grundsteuer' })
		.returning({ id: costCategories.id });
	const [key] = await db
		.insert(allocationKeys)
		.values({ accountId: 'a', name: 'Wohnfläche', kind: 'area' })
		.returning({ id: allocationKeys.id });
	await db.insert(costItems).values({
		accountId: 'a',
		propertyId,
		categoryId: category.id,
		allocationKeyId: key.id,
		description: `Grundsteuer ${year}`,
		periodStart: `${year}-01-01`,
		periodEnd: `${year}-12-31`,
		amount: 300000
	});
	if (paidMonths > 0) {
		await db.insert(payments).values({
			accountId: 'a',
			leaseId: lease.id,
			date: `${year}-12-31`,
			amount: paidMonths * 80000
		});
	}
	return { propertyId, leaseId: lease.id };
}

describe('approveStatement', () => {
	it('checks the current approved heating advance without changing the frozen statement', async () => {
		const { propertyId, leaseId } = await seedSingleLease(db, 2025, 12);
		const id = await draft(db, propertyId);
		await approveStatement(db, contextA, id, { lateApprovalJustified: false, note: null });
		const view = async () => (await getStatement(db, 'a', id))!;
		const before = await view();
		expect(before.leaseResults[0].expectsHeating).toBe(true);

		const change = {
			accountId: 'a',
			leaseId,
			reason: 'manual' as const,
			baseRent: 600_00,
			operatingCostPrepayment: 150_00,
			heatingCostPrepayment: 50_00
		};
		await db.insert(rentChanges).values([
			{ ...change, validFrom: '2026-04-01', heatingCostPrepayment: 0 },
			{ ...change, validFrom: '2026-06-01', status: 'proposed' },
			{ ...change, validFrom: '2026-07-01' }
		]);
		const after = await view();
		expect(after.leaseResults[0].expectsHeating).toBe(false);
		expect(after.result.leases).toEqual(before.result.leases);
		travelTo('2026-07-01');
		expect((await view()).leaseResults[0].expectsHeating).toBe(true);
	});

	it('checks an exact 90-cent change in the WEG basis without blocking approval or changing frozen statements', async () => {
		const { propertyId, leaseId } = await seedSingleLease(db, 2025, 0);
		await db.update(properties).set({ kind: 'condominium' }).where(eq(properties.id, propertyId));
		const [item] = await db
			.update(costItems)
			.set({
				description: 'Wartung 2025',
				amount: 2160,
				associationTotal: 180000,
				associationKey: 'Rauchmelder',
				associationKeyShare: 3,
				associationKeyTotal: 250
			})
			.where(eq(costItems.propertyId, propertyId))
			.returning();
		await db.insert(costItems).values({
			...item,
			id: 'prior',
			periodStart: '2024-01-01',
			periodEnd: '2024-12-31',
			description: 'Wartung 2024',
			amount: 2250,
			associationKeyTotal: 240
		});
		const id = await draft(db, propertyId);
		const read = async () => (await getStatement(db, 'a', id))!;
		const current = await read();
		const warning = current.result.property.warnings.find(
			(row) => row.code === 'association_key_change'
		);
		expect(warning).toMatchObject({
			blocking: false,
			itemId: item.id,
			href: '/betriebskosten/belege/' + item.id,
			message: expect.stringContaining('3 von 250, im Vorjahr 3 von 240')
		});
		expect(
			current.result.property.warnings.some((row) => row.code === 'association_mismatch')
		).toBe(false);
		const template = { name: 'Rauchmelder', fromYear: 2024, share: 3, total: 240 };
		await changeAssociationKey(db, contextA, propertyId, { action: 'create', input: template });
		const updated = await read();
		const check = updated.result.property.warnings.find(
			(row) => row.code === 'association_key_change'
		)!;
		expect(check.message).toContain('in der Vorlage 3 von 240');
		expect(check.identity).not.toEqual(warning?.identity);
		expect(updated.result.leases).toEqual(current.result.leases);
		expect(updated.blocking).toEqual([]);
		expect(
			await approveStatement(db, contextA, id, { lateApprovalJustified: false, note: null })
		).toEqual({ ok: true, id });
		const frozen = await getLeaseResult(db, 'a', id, leaseId);
		const approved = (await read()).result;
		const [version] = await listAssociationKeys(db, 'a', propertyId);
		await changeAssociationKey(db, contextA, propertyId, {
			action: 'update',
			id: version.id,
			input: { ...template, total: 250 }
		});
		await changeAssociationKey(db, contextA, propertyId, { action: 'delete', id: version.id });
		expect((await read()).result).toEqual(approved);
		expect(await getLeaseResult(db, 'a', id, leaseId)).toEqual(frozen);
		expect(await db.select().from(costItems).where(eq(costItems.id, item.id))).toEqual([item]);
	});

	it('freezes the language per lease when approving a statement', async () => {
		travelTo('2026-12-15');
		const { propertyId, leaseIds } = await seedScenario(db, 'a');
		const setLanguage = (letterLanguage: 'de' | 'en') =>
			db.update(leases).set({ letterLanguage }).where(eq(leases.id, leaseIds.eg));
		await setLanguage('en');
		const id = await draft(db, propertyId);
		expect(
			await approveStatement(db, contextA, id, { lateApprovalJustified: false, note: null })
		).toEqual({ ok: true, id });
		await setLanguage('de');
		const frozen = (await getLeaseResult(db, 'a', id, leaseIds.eg))!;
		expect(frozen.letterLanguage).toBe('en');
		expect(statementLetter(frozen).appendices?.[1].language).toBe('en-GB');
		const german = (await getLeaseResult(db, 'a', id, leaseIds.ogA))!;
		expect(statementLetter(german).appendices).toBeUndefined();
	});

	it.each([0, 12])(
		'requires a reason before reversing advances with no costs (%i months paid)',
		async (months) => {
			const { propertyId, leaseId } = await seedSingleLease(db, 2025, months);
			const id = await draft(db, propertyId);
			await db
				.update(costItems)
				.set({ periodStart: '2024-01-01', periodEnd: '2024-12-31' })
				.where(eq(costItems.propertyId, propertyId));
			const approve = (emptyConfirmed: boolean, note: string | null) =>
				approveStatement(db, contextA, id, { lateApprovalJustified: false, emptyConfirmed, note });
			expect(await approve(false, 'geprüft')).toMatchObject({ ok: false });
			expect(await approve(true, null)).toMatchObject({ ok: false });
			expect(await chargesOf(db, leaseId)).toHaveLength(0);
			expect(await approve(true, 'Eigentümer trägt alle Kosten')).toEqual({ ok: true, id });
			expect((await chargesOf(db, leaseId))[0].amount).toBe(-240000);
		}
	);
	it('keeps rent earmarked for January out of the prior December advances', async () => {
		const { propertyId, leaseId } = await seedSingleLease(db, 2025, 11);
		await db.insert(payments).values({
			accountId: 'a',
			leaseId,
			date: '2025-12-30',
			amount: 80000,
			rentPeriod: '2026-01'
		});
		const id = await draft(db, propertyId);
		const view = await getStatement(db, 'a', id);
		expect(view?.result.leases[0]).toMatchObject({
			prepaymentsTotal: 220000,
			unpaidPrepayments: 20000
		});
	});

	it('keeps an advance payment above the agreed rent consistent before and after the ledger opens', async () => {
		travelTo('2026-03-01');
		const { propertyId, leaseId } = await seedSingleLease(db, 2025, 11);
		await db.insert(payments).values({
			accountId: 'a',
			leaseId,
			date: '2025-12-30',
			amount: 100000,
			rentPeriod: '2026-01'
		});
		const id = await draft(db, propertyId);
		const advances = async () =>
			(await getStatement(db, 'a', id))!.result.leases[0].unpaidPrepayments;
		// Of the 1,000 €, only 800 € belong to January. The remaining 200 € settle December advances.
		expect(await advances()).toBe(0);
		for (const untilMonth of ['2025-12', '2026-01']) {
			const [balance] = await listBalances(db, 'a', {
				untilMonth,
				asOf: '2025-12-31',
				leaseIds: [leaseId]
			});
			expect(balance.overdue).toBe(60000);
			expect(await advances()).toBe(0);
		}
	});

	it('freezes the results and posts one charge per lease', async () => {
		const { propertyId, leaseIds } = await seedScenario(db, 'a');
		const id = await draft(db, propertyId);
		expect(
			await approveStatement(db, contextA, id, { lateApprovalJustified: false, note: null })
		).toEqual({
			ok: true,
			id
		});

		const view = (await getStatement(db, 'a', id))!;
		const approvedOn = today();
		expect(view.statement).toMatchObject({ status: 'approved', approvedBy: 'user-a' });
		expect(view.statement.approvedAt).toBeInstanceOf(Date);
		const creditDue = addDays(approvedOn, 30);
		expect(view.result.property).toMatchObject({ approvedOn, costsTotal: 620000 });
		// A Guthaben is due 30 days after the approval, a Nachzahlung only once delivered.
		expect(
			view.leaseResults.map((row) => [row.leaseId, row.balance, row.deliveredOn, row.dueDate])
		).toEqual(
			expect.arrayContaining([
				[leaseIds.eg, -10567, null, creditDue],
				[leaseIds.ogA, 10599, null, null],
				[leaseIds.ogB, 4597, null, null],
				[leaseIds.dg, -20213, null, creditDue]
			])
		);
		for (const lease of view.result.leases) {
			expect(lease.approvedOn).toBe(approvedOn);
			expect(lease.posted).toBe(lease.balance);
			expect(lease.dueDate).toBe(lease.balance > 0 ? null : creditDue);
		}

		// One statement_balance charge per lease; a Nachzahlung has no due date before delivery.
		const charges = await db
			.select()
			.from(rentCharges)
			.where(and(eq(rentCharges.accountId, 'a'), eq(rentCharges.kind, 'statement_balance')));
		expect(charges.map((charge) => [charge.leaseId, charge.amount, charge.dueDate]).sort()).toEqual(
			[
				[leaseIds.eg, -10567, creditDue],
				[leaseIds.ogA, 10599, null],
				[leaseIds.ogB, 4597, null],
				[leaseIds.dg, -20213, creditDue]
			].sort()
		);
		for (const charge of charges) {
			expect(charge).toMatchObject({ period: '2025-12', referenceId: id, reversesChargeId: null });
		}
		expect(charges.find((charge) => charge.leaseId === leaseIds.ogA)!.note).toBe(
			'Betriebskostenabrechnung 2025; fällig 30 Tage nach Zugang'
		);

		const audit = await db.select().from(auditLog).where(eq(auditLog.action, 'approve'));
		expect(audit).toHaveLength(1);
		expect(audit[0].summary).toBe(
			'Betriebskostenabrechnung 2025 für Lindenstraße 4 freigegeben: 4\u00a0Mietverträge, Nachzahlungen 151,96\u00a0€, Guthaben 307,80\u00a0€'
		);

		// The frozen per-lease result is what the PDF reads.
		const frozen = (await getLeaseResult(db, 'a', id, leaseIds.eg))!;
		expect(frozen).toMatchObject({ leaseId: leaseIds.eg, balance: -10567, approvedOn });
		expect(await getLeaseResult(db, 'b', id, leaseIds.eg)).toBeUndefined();
	});

	it('permits larger property and lease results on local SQLite', async () => {
		const { propertyId } = await seedSingleLease(db, 2025, 12);
		const id = await draft(db, propertyId);
		await db.update(costItems).set({ description: 'ü'.repeat(1_000_000) });
		expect(
			await approveStatement(db, contextA, id, { lateApprovalJustified: false, note: null })
		).toEqual({ ok: true, id });
		const [property] = await db.select().from(operatingCostStatements);
		const [lease] = await db.select().from(statementResults);
		for (const row of [property, lease]) {
			expect(new TextEncoder().encode(row.result ?? '').byteLength).toBeGreaterThan(2_000_000);
		}
	});

	it('refuses a second approval and a draft with a blocking warning', async () => {
		const { propertyId, meter, unit } = await seedScenario(db, 'a');
		const id = await draft(db, propertyId);
		// Without the end reading of the EG meter the heating cost cannot be split.
		await db
			.delete(meterReadings)
			.where(
				and(eq(meterReadings.meterId, meter[unit.EG]), eq(meterReadings.readAt, '2025-12-31'))
			);
		const view = (await getStatement(db, 'a', id))!;
		expect(view.blocking.map((warning) => warning.code)).toEqual(['missing_reading']);
		const blocked = await approveStatement(db, contextA, id, {
			lateApprovalJustified: false,
			note: null
		});
		expect(blocked).toMatchObject({
			ok: false,
			message: expect.stringContaining('kann noch nicht freigegeben werden')
		});
		await db.insert(meterReadings).values({
			accountId: 'a',
			meterId: meter[unit.EG],
			readAt: '2025-12-31',
			value: 1000,
			estimated: true
		});
		expect(
			(await approveStatement(db, contextA, id, { lateApprovalJustified: false, note: null })).ok
		).toBe(true);
		expect(
			await approveStatement(db, contextA, id, { lateApprovalJustified: false, note: null })
		).toEqual({
			ok: false,
			message: 'Diese Abrechnung ist schon freigegeben.'
		});
		expect(await deleteDraft(db, contextA, id)).toBe(false);
	});

	it('posts 0 for a late residential Nachzahlung unless the delay is justified', async () => {
		// A statement for 2024 approved today (2026): the deadline of 31 December 2025 has passed.
		const { propertyId, leaseId } = await seedSingleLease(db, 2024, 12);
		const create = async () =>
			createStatement(db, contextA, {
				propertyId,
				periodStart: '2024-01-01',
				periodEnd: '2024-12-31'
			});

		const first = await create();
		if (!first.ok) throw new Error(first.message);
		const view = (await getStatement(db, 'a', first.id))!;
		expect(view.result.property.late).toBe(true);
		expect(view.result.property.warnings.map((w) => w.code)).toContain('deadline_passed');
		expect(view.result.leases[0].balance).toBe(60000);
		// The checkbox without a note is refused.
		expect(
			await approveStatement(db, contextA, first.id, { lateApprovalJustified: true, note: null })
		).toMatchObject({
			ok: false
		});
		expect(
			(await approveStatement(db, contextA, first.id, { lateApprovalJustified: false, note: null }))
				.ok
		).toBe(true);
		const [charge] = await chargesOf(db, leaseId);
		expect(charge.amount).toBe(0);
		expect(charge.note).toBe(
			'Betriebskostenabrechnung 2024; Nachzahlung 600,00\u00a0€ nach Ablauf der Abrechnungsfrist nicht verlangt (§ 556 Abs. 3 BGB)'
		);
		const frozen = (await getLeaseResult(db, 'a', first.id, leaseId))!;
		expect(frozen).toMatchObject({ balance: 60000, posted: 0, late: true });

		// A correction approved with the justification posts the Nachzahlung.
		const correction = await createCorrection(db, contextA, first.id);
		if (!correction.ok) throw new Error(correction.message);
		expect(
			(
				await approveStatement(db, contextA, correction.id, {
					lateApprovalJustified: true,
					note: 'Belege kamen verspätet'
				})
			).ok
		).toBe(true);
		const charges = await chargesOf(db, leaseId);
		expect(charges.map((row) => `${row.amount} ${row.reversesChargeId === null}`).sort()).toEqual([
			'0 false',
			'0 true',
			'60000 true'
		]);
		expect((await getStatement(db, 'a', correction.id))!.statement).toMatchObject({
			lateApprovalJustified: true,
			note: 'Belege kamen verspätet'
		});
	});
});

describe('paid prepayments', () => {
	it('credits only the paid prepayments and posts the claim less the unpaid ones', async () => {
		// December's rent of 800\u00a0€ is open: 11 × 200\u00a0€ prepayments paid, 200\u00a0€ not.
		const { propertyId, leaseId } = await seedSingleLease(db, 2025, 11);
		const id = await draft(db, propertyId);
		const lease = (await getStatement(db, 'a', id))!.result.leases[0];
		expect(lease.prepayments.at(-1)).toEqual({
			period: '2025-12',
			charged: 20000,
			operatingCostPrepayment: 0,
			heatingCostPrepayment: 0,
			amount: 0,
			source: 'ledger'
		});
		expect(lease).toMatchObject({
			prepaymentsTotal: 220000,
			unpaidPrepayments: 20000,
			balance: 80000
		});
		await approveStatement(db, contextA, id, { lateApprovalJustified: false, note: null });

		// The claim is the Nachzahlung of 800\u00a0€. The open December rent still holds 200\u00a0€ of
		// it, so the posting is 600\u00a0€: the rent account adds up to the claim, nothing twice.
		const frozen = (await getLeaseResult(db, 'a', id, leaseId))!;
		expect(frozen).toMatchObject({ balance: 80000, posted: 80000, dueDate: null });
		const [posting] = await chargesOf(db, leaseId);
		expect(posting).toMatchObject({ amount: 60000, dueDate: null });
		expect(posting.note).toBe(
			'Betriebskostenabrechnung 2025; abzüglich 200,00\u00a0€ nicht geleisteter Vorauszahlungen, die schon als Soll gebucht sind; fällig 30 Tage nach Zugang'
		);
		const letter = statementLetter(frozen);
		const tables = letter.blocks!.flatMap((block) => ('table' in block ? [block.table] : []));
		expect(tables[1].rows.at(-1)).toEqual([
			'Dezember 2025',
			'200,00\u00a0€',
			'0,00\u00a0€',
			'0,00\u00a0€',
			'0,00\u00a0€'
		]);
		expect(tables[1].footer).toEqual(['Summe', '2.400,00\u00a0€', '', '', '2.200,00\u00a0€']);
		const paragraphs = letter.blocks!.flatMap((block) =>
			'paragraph' in block ? [block.paragraph] : []
		);
		expect(paragraphs).toContain(
			'Von den Vorauszahlungen für den Abrechnungszeitraum (2.400,00\u00a0€) haben Sie 200,00\u00a0€ nicht geleistet. Die Abrechnung rechnet nur die geleisteten an; die offenen Vorauszahlungen sind im Ergebnis enthalten und werden nicht zusätzlich verlangt.'
		);
		expect(paragraphs).toContain(
			'Kosten gesamt 3.000,00\u00a0€, geleistete Vorauszahlungen 2.200,00\u00a0€: Nachzahlung 800,00\u00a0€.'
		);
		expect(paragraphs).toContain(
			'Die Nachzahlung von 800,00\u00a0€ ist innerhalb von 30 Tagen nach Zugang dieser Abrechnung fällig. Bitte stimmen Sie den Zahlungsweg mit uns ab.'
		);
	});

	it('keeps the unpaid prepayments claimable after the deadline', async () => {
		// 2024, approved today after the deadline: the Nachzahlung of 800\u00a0€ is excluded except for
		// the 200\u00a0€ of December's prepayments the tenant did not pay (BGH VIII ZR 261/06).
		const { propertyId, leaseId } = await seedSingleLease(db, 2024, 11);
		const created = await createStatement(db, contextA, {
			propertyId,
			periodStart: '2024-01-01',
			periodEnd: '2024-12-31'
		});
		if (!created.ok) throw new Error(created.message);
		const review = (await getStatement(db, 'a', created.id))!;
		expect(review.paymentPreviews[leaseId]).toMatchObject({
			amount: 20000,
			justifiedAmount: 80000
		});
		expect(
			paymentGroups(review.result.leases, review.paymentPreviews, true)[0].entries[0].amount
		).toBe(80000);
		await approveStatement(db, contextA, created.id, { lateApprovalJustified: false, note: null });
		const frozen = (await getLeaseResult(db, 'a', created.id, leaseId))!;
		expect(frozen).toMatchObject({ balance: 80000, unpaidPrepayments: 20000, posted: 20000 });
		// The open December rent holds the 200\u00a0€ already; the posting adds nothing.
		expect((await chargesOf(db, leaseId)).map((row) => row.amount)).toEqual([0]);
		const paragraphs = statementLetter(frozen).blocks!.flatMap((block) =>
			'paragraph' in block ? [block.paragraph] : []
		);
		expect(paragraphs).toContain(
			'Die Abrechnung erreicht Sie nach Ablauf der Abrechnungsfrist (§ 556 Abs. 3 BGB); von der Nachzahlung verlangen wir nur die 200,00\u00a0€ Vorauszahlungen, die Sie nicht geleistet haben. Die Nachzahlung von 200,00\u00a0€ ist innerhalb von 30 Tagen nach Zugang dieser Abrechnung fällig. Bitte stimmen Sie den Zahlungsweg mit uns ab.'
		);
	});

	it('refuses to approve a period that has not ended', async () => {
		travelTo('2025-12-31');
		const { propertyId } = await seedSingleLease(db, 2025, 12);
		const id = await draft(db, propertyId);
		expect(
			await approveStatement(db, contextA, id, { lateApprovalJustified: false, note: null })
		).toEqual({
			ok: false,
			message:
				'Der Abrechnungszeitraum endet am 31.12.2025; freigeben kannst du die Abrechnung erst danach.'
		});
		travelTo('2026-01-01');
		expect(
			(await approveStatement(db, contextA, id, { lateApprovalJustified: false, note: null })).ok
		).toBe(true);
	});
});

describe('Vorjahresvergleich', () => {
	async function approveYear(db: Database, propertyId: string, year: number) {
		const created = await createStatement(db, contextA, {
			propertyId,
			periodStart: `${year}-01-01`,
			periodEnd: `${year}-12-31`
		});
		if (!created.ok) throw new Error(created.message);
		const approved = await approveStatement(db, contextA, created.id, {
			lateApprovalJustified: false,
			note: null
		});
		if (!approved.ok) throw new Error(approved.message);
		return created.id;
	}

	it('compares with the last approved statement before the period', async () => {
		travelTo('2025-03-01');
		const { propertyId, leaseId } = await seedSingleLease(db, 2024, 12);
		const first = await approveYear(db, propertyId, 2024);
		expect((await getStatement(db, 'a', first))!.result.property.comparison).toBeNull();

		// 2025: the Grundsteuer rises from 3.000 to 3.300 €.
		const [grundsteuer] = await db.select().from(costItems).where(eq(costItems.accountId, 'a'));
		await db.insert(costItems).values({
			accountId: 'a',
			propertyId,
			categoryId: grundsteuer.categoryId,
			allocationKeyId: grundsteuer.allocationKeyId,
			description: 'Grundsteuer 2025',
			periodStart: '2025-01-01',
			periodEnd: '2025-12-31',
			amount: 330000
		});
		travelTo('2026-03-01');
		const input = (await loadStatementInput(db, 'a', propertyId, period))!;
		expect(input.previous).toEqual({
			start: '2024-01-01',
			end: '2024-12-31',
			categories: [{ name: 'Grundsteuer', total: 300000 }]
		});
		// The 2024 period has no approved statement before it.
		const earlier = { start: '2024-01-01', end: '2024-12-31' };
		expect((await loadStatementInput(db, 'a', propertyId, earlier))!.previous).toBeUndefined();

		const second = await approveYear(db, propertyId, 2025);
		const letter = statementLetter((await getLeaseResult(db, 'a', second, leaseId))!);
		const table = letter
			.blocks!.flatMap((block) => ('table' in block ? [block.table] : []))
			.find((candidate) => candidate.title?.startsWith('Vergleich'))!;
		expect(table.title).toBe('Vergleich mit der Abrechnung 2024');
		expect(table.columns.map((column) => column.label)).toEqual([
			'Kostenart',
			'2024',
			'2025',
			'Veränderung'
		]);
		expect(table.rows).toEqual([
			['Grundsteuer', '3.000,00\u00a0€', '3.300,00\u00a0€', '+10\u00a0%']
		]);
	});

	it('skips drafts', async () => {
		travelTo('2025-03-01');
		const { propertyId } = await seedSingleLease(db, 2024, 12);
		const created = await createStatement(db, contextA, {
			propertyId,
			periodStart: '2024-01-01',
			periodEnd: '2024-12-31'
		});
		expect(created.ok).toBe(true);
		travelTo('2026-03-01');
		expect((await loadStatementInput(db, 'a', propertyId, period))!.previous).toBeUndefined();
	});
});

describe('quotas', () => {
	it('refuses statements and results beyond the limits with 409', async () => {
		const { propertyId } = await seedScenario(db, 'a');
		const statementMax = QUOTAS.operatingCostStatements.max;
		const resultMax = QUOTAS.statementResults.max;
		try {
			QUOTAS.operatingCostStatements.max = 0;
			const refused = await draft(db, propertyId).catch((error) => error);
			expect(isHttpError(refused, 409)).toBe(true);
			QUOTAS.operatingCostStatements.max = statementMax;
			const id = await draft(db, propertyId);
			// Four leases, four results: one too many.
			QUOTAS.statementResults.max = 3;
			const blocked = await approveStatement(db, contextA, id, {
				lateApprovalJustified: false,
				note: null
			}).catch((error) => error);
			expect(isHttpError(blocked, 409)).toBe(true);
			expect(await db.select().from(statementResults)).toEqual([]);
		} finally {
			QUOTAS.operatingCostStatements.max = statementMax;
			QUOTAS.statementResults.max = resultMax;
		}
	});
});

describe('approving a correction after the deadline', () => {
	it.each([true, false])(
		'checks missing delivery before a January correction (received in December: %s)',
		async (received) => {
			travelTo('2026-12-20');
			const { propertyId, leaseId } = await seedSingleLease(db, 2025, 12);
			const id = await draft(db, propertyId);
			const approval = { lateApprovalJustified: false, note: null };
			await approveStatement(db, contextA, id, approval);
			travelTo('2027-01-03');
			const next = await createCorrection(db, contextA, id);
			if (!next.ok) throw new Error(next.message);
			const preview = (await getStatement(db, 'a', next.id))!;
			expect(preview.reviewPreviousDelivery).toBe(true);
			expect(paymentGroups(preview.result.leases, preview.paymentPreviews, false)).toEqual([]);
			expect(
				paymentGroups(preview.result.leases, preview.paymentPreviews, true)[0].entries[0].amount
			).toBe(60000);
			expect(await approveStatement(db, contextA, next.id, approval)).toMatchObject({
				ok: false,
				message: expect.stringContaining('Zustelldaten')
			});
			expect(await postings(db, leaseId, [id, next.id])).toEqual([60000]);
			if (received) {
				expect((await setDelivered(db, contextA, id, leaseId, '2026-12-30')).ok).toBe(true);
				expect((await getStatement(db, 'a', next.id))!.reviewPreviousDelivery).toBe(false);
				expect(
					await approveStatement(db, contextA, next.id, {
						...approval,
						recipientVersion: preview.recipientVersion!
					})
				).toMatchObject({ ok: false, message: expect.stringContaining('Zahlungsangaben') });
			}
			expect(
				(
					await approveStatement(db, contextA, next.id, {
						...approval,
						previousDeliveriesConfirmed: !received
					})
				).ok
			).toBe(true);
			const expected = received ? 60000 : 0;
			const letter = (await getLeaseResult(db, 'a', next.id, leaseId))!;
			expect(letter.posted).toBe(expected);
			expect(JSON.stringify(statementLetter(letter)).includes('Zahlungsweg')).toBe(received);
			travelTo('2027-01-04');
			expect(await setDelivered(db, contextA, next.id, leaseId, today())).toEqual({
				ok: true,
				reversed: 0
			});
			expect((await getLeaseResult(db, 'a', next.id, leaseId))!.posted).toBe(expected);
		}
	);

	it('keeps the result that was claimed in time', async () => {
		// The 2025 statement is approved on 15.06.2026, in time: EG −105,67, OG A +105,99,
		// OG B +45,97, DG −202,13 are posted.
		travelTo('2026-06-15');
		const { propertyId, leaseIds, category, key } = await seedScenario(db, 'a');
		const id = await draft(db, propertyId);
		await approveStatement(db, contextA, id, { lateApprovalJustified: false, note: null });
		for (const leaseId of Object.values(leaseIds)) {
			expect((await setDelivered(db, contextA, id, leaseId, today())).ok).toBe(true);
		}

		// A forgotten Grundsteuer bill of 365 € by area, corrected on 10.02.2027 after the
		// deadline of 31.12.2026: EG 143,43, OG 126,61 (A 62,78, B 63,83), DG 94,96 (lease 63,22,
		// vacancy 31,74), so the balances become EG +37,76, OG A +168,77, OG B +109,80, DG −138,91.
		travelTo('2027-02-10');
		await db.insert(costItems).values({
			accountId: 'a',
			propertyId,
			categoryId: category.Grundsteuer,
			allocationKeyId: key.Wohnfläche,
			description: 'Grundsteuer Nachveranlagung',
			periodStart: '2025-01-01',
			periodEnd: '2025-12-31',
			amount: 36500
		});
		const correction = await createCorrection(db, contextA, id);
		if (!correction.ok) throw new Error(correction.message);
		expect(
			(
				await approveStatement(db, contextA, correction.id, {
					lateApprovalJustified: false,
					note: null
				})
			).ok
		).toBe(true);

		// Each lease: the old posting, its reversal, and the new posting, which § 556 Abs. 3 BGB
		// holds to the old one: no Nachzahlung above it, no Guthaben below it.
		const amounts = (leaseId: string) => postings(db, leaseId, [id, correction.id]);
		expect(await amounts(leaseIds.eg)).toEqual([-10567, 10567, -10567]);
		expect(await amounts(leaseIds.ogA)).toEqual([10599, -10599, 10599]);
		expect(await amounts(leaseIds.ogB)).toEqual([4597, -4597, 4597]);
		expect(await amounts(leaseIds.dg)).toEqual([-20213, 20213, -20213]);
		const frozen = (await getLeaseResult(db, 'a', correction.id, leaseIds.ogA))!;
		expect(frozen).toMatchObject({ balance: 16877, posted: 10599, late: true });
		expect(await turnoverClaim(leaseIds.ogA)).toBe(10599);
		const posted = (await chargesOf(db, leaseIds.ogA)).find(
			(row) => row.referenceId === correction.id && row.reversesChargeId === null
		)!;
		expect(posted.note).toContain(
			'Ergebnis 168,77\u00a0€ nach Ablauf der Abrechnungsfrist auf 105,99\u00a0€ begrenzt'
		);
		const paragraphs = statementLetter(frozen).blocks!.flatMap((block) =>
			'paragraph' in block ? [block.paragraph] : []
		);
		expect(paragraphs).toContain(
			'Nach Ablauf der Abrechnungsfrist (§ 556 Abs. 3 BGB) gilt das rechtzeitig abgerechnete Ergebnis. Die Nachzahlung von 105,99\u00a0€ ist innerhalb von 30 Tagen nach Zugang dieser Abrechnung fällig. Bitte stimmen Sie den Zahlungsweg mit uns ab.'
		);

		// A lower result still lowers the claim: a credit note of 730 € by area.
		await db.insert(costItems).values({
			accountId: 'a',
			propertyId,
			categoryId: category.Grundsteuer,
			allocationKeyId: key.Wohnfläche,
			description: 'Grundsteuer Erstattung',
			periodStart: '2025-01-01',
			periodEnd: '2025-12-31',
			amount: -73000
		});
		const second = await createCorrection(db, contextA, correction.id);
		if (!second.ok) throw new Error(second.message);
		await approveStatement(db, contextA, second.id, { lateApprovalJustified: false, note: null });
		// OG's share of −730 € is −253,22 €, A's −125,57 € (181 / 365 days, with the remainder):
		// 168,77 − 125,57 = 43,20 €, below the 105,99 € claimed in time, so it is posted.
		const ogA = (await getLeaseResult(db, 'a', second.id, leaseIds.ogA))!;
		expect(ogA).toMatchObject({ balance: 4320, posted: 4320 });
		expect(await postings(db, leaseIds.ogA, [second.id])).toEqual([-10599, 4320]);
	});

	it('holds a correction delivered after the deadline to the version delivered in time', async () => {
		// The 2025 statement reaches OG A in time on 15.06.2026 with +105,99 €.
		travelTo('2026-06-15');
		await db.insert(bankAccounts).values({
			accountId: 'a',
			name: 'Mieten',
			iban: 'DE02120300000000202051',
			holder: 'Erika Muster'
		});
		const { propertyId, leaseIds, category, key } = await seedScenario(db, 'a');
		const id = await draft(db, propertyId);
		await approveStatement(db, contextA, id, { lateApprovalJustified: false, note: null });
		await setDelivered(db, contextA, id, leaseIds.ogA, '2026-06-15');
		await setDelivered(db, contextA, id, leaseIds.eg, '2026-06-15');
		await setDelivered(db, contextA, id, leaseIds.dg, '2026-06-15');

		// The Grundsteuer correction (OG A +168,77 €) is approved on 15.12.2026, before the deadline,
		// but reaches OG A only on 05.01.2027: the 62,78 € above the first version are reversed.
		travelTo('2026-12-15');
		await db.insert(costItems).values({
			accountId: 'a',
			propertyId,
			categoryId: category.Grundsteuer,
			allocationKeyId: key.Wohnfläche,
			description: 'Grundsteuer Nachveranlagung',
			periodStart: '2025-01-01',
			periodEnd: '2025-12-31',
			amount: 36500
		});
		const correction = await createCorrection(db, contextA, id);
		if (!correction.ok) throw new Error(correction.message);
		await approveStatement(db, contextA, correction.id, {
			lateApprovalJustified: false,
			note: null
		});
		travelTo('2027-01-10');
		expect(
			await setDelivered(db, contextA, correction.id, leaseIds.ogA, '2027-01-05', true)
		).toEqual({
			ok: true,
			reversed: 6278
		});
		expect(await postings(db, leaseIds.ogA, [id, correction.id])).toEqual([
			10599, -10599, -6278, 16877
		]);
		expect(await turnoverClaim(leaseIds.ogA)).toBe(10599);
		const printable = (await getLeaseResult(db, 'a', correction.id, leaseIds.ogA))!;
		expect(printable).toMatchObject({ balance: 16877, posted: 10599 });
		const qr = statementLetter(printable).blocks!.flatMap((block) =>
			'giroCode' in block ? [block.giroCode.payload] : []
		);
		expect(qr[0]).toContain('EUR105.99');
		const reversal = (await chargesOf(db, leaseIds.ogA)).find(
			(row) => row.referenceId === correction.id && row.amount === -6278
		)!;
		expect(reversal.dueDate).toBe('2027-02-04');
		expect(reversal.note).toContain('in Höhe von 62,78\u00a0€ ausgeschlossen');
		expect(
			(await getStatement(db, 'a', correction.id))!.leaseResults.find(
				(row) => row.leaseId === leaseIds.ogA
			)
		).toMatchObject({ reversedOnDelivery: 6278 });

		// The same cap protects a timely credit, even when the new result changes sign.
		for (const [leaseId, balance, credit] of [
			[leaseIds.dg, -13891, -20213],
			[leaseIds.eg, 3776, -10567]
		] as const) {
			const delivered = (date: string, confirmed = false) =>
				setDelivered(db, contextA, correction.id, leaseId, date, confirmed);
			expect(await delivered('2027-01-05')).toMatchObject({ ok: false });
			expect(await delivered('2027-01-05', true)).toEqual({ ok: true, reversed: balance - credit });
			const letter = (await getLeaseResult(db, 'a', correction.id, leaseId))!;
			expect(letter).toMatchObject({ balance, posted: credit, dueDate: '2027-01-14' });
			expect(JSON.stringify(statementLetter(letter))).toContain('bis zum 14.01.2027');
			expect(
				(await getStatement(db, 'a', correction.id))!.leaseResults.find(
					(row) => row.leaseId === leaseId
				)
			).toMatchObject({ dueDate: '2027-01-14' });
			const rows = await chargesOf(db, leaseId);
			expect(rows.reduce((sum, row) => sum + row.amount, 0)).toBe(credit);
			expect(
				rows.filter((row) => row.referenceId === correction.id && row.dueDate === '2027-01-14')
			).toHaveLength(2);
			expect(await delivered('2026-12-30', true)).toEqual({ ok: true, reversed: credit - balance });
			expect((await chargesOf(db, leaseId)).reduce((sum, row) => sum + row.amount, 0)).toBe(
				balance
			);
		}
		// A further correction takes back only what is left of that posting and posts no more.
		const second = await createCorrection(db, contextA, correction.id);
		if (!second.ok) throw new Error(second.message);
		// OG B has no known delivery date for the first correction.
		expect(
			await approveStatement(db, contextA, second.id, {
				lateApprovalJustified: false,
				previousDeliveriesConfirmed: true,
				note: null
			})
		).toMatchObject({ ok: true });
		expect(await postings(db, leaseIds.ogA, [second.id])).toEqual([-10599, 10599]);
		expect(await setDelivered(db, contextA, second.id, leaseIds.ogA, '2027-01-10', true)).toEqual({
			ok: true,
			reversed: 0
		});
		expect(await turnoverClaim(leaseIds.ogA)).toBe(10599);
		// EG's corrected delivery in December sets a newer timely limit.
		expect(await setDelivered(db, contextA, second.id, leaseIds.eg, '2027-01-10', true)).toEqual({
			ok: true,
			reversed: 0
		});
		expect((await getLeaseResult(db, 'a', second.id, leaseIds.eg))?.posted).toBe(3776);
		const total = (await chargesOf(db, leaseIds.ogA)).reduce((sum, row) => sum + row.amount, 0);
		expect(total).toBe(10599);
	});
});

describe('createCorrection', () => {
	it('keeps unpaid rent and its interest intact when the reversed credit falls due', async () => {
		travelTo('2026-01-03');
		const { propertyId, leaseId } = await seedSingleLease(db, 2025, 12);
		await db.update(costItems).set({ amount: 239346 }).where(eq(costItems.propertyId, propertyId));
		const id = await draft(db, propertyId);
		const approval = { lateApprovalJustified: false, note: null };
		await approveStatement(db, contextA, id, approval);
		await db.insert(payments).values({ accountId: 'a', leaseId, date: '2026-01-19', amount: -654 });

		travelTo('2026-01-24');
		const asOf = '2026-02-03';
		const { items, interest } = await reminderState(db, 'a', leaseId, asOf);
		expect(items).toMatchObject([{ open: 80000 }]);
		const correction = await createCorrection(db, contextA, id);
		if (!correction.ok) throw new Error(correction.message);
		expect((await approveStatement(db, contextA, correction.id, approval)).ok).toBe(true);
		expect(await reminderState(db, 'a', leaseId, asOf)).toMatchObject({ items, interest });
		const [balance] = await listBalances(db, 'a', { leaseIds: [leaseId], asOf });
		expect(balance.lastDue).toEqual({
			date: items[0].dueDate,
			amount: 80000,
			rent: true,
			open: 80000
		});
	});

	it('keeps an unchanged credit settled when a meter reading in another unit is corrected', async () => {
		travelTo('2026-01-03');
		const { propertyId, leaseIds, meter, unit } = await seedScenario(db, 'a');
		const leaseId = leaseIds.dg;
		const id = await draft(db, propertyId);
		const approval = { lateApprovalJustified: false, note: null };
		await approveStatement(db, contextA, id, approval);
		const credit = (await getLeaseResult(db, 'a', id, leaseId))!.posted!;
		expect(credit).toBeLessThan(0);
		await db
			.insert(payments)
			.values({ accountId: 'a', leaseId, date: '2026-01-19', amount: credit });

		travelTo('2026-01-24');
		const correction = await createCorrection(db, contextA, id);
		if (!correction.ok) throw new Error(correction.message);
		await db
			.update(meterReadings)
			.set({ value: 450 })
			.where(
				and(eq(meterReadings.meterId, meter[unit.OG]), eq(meterReadings.readAt, '2025-06-30'))
			);
		await approveStatement(db, contextA, correction.id, approval);
		expect((await getLeaseResult(db, 'a', correction.id, leaseId))!.posted).toBe(credit);
		const [balance] = await listBalances(db, 'a', { leaseIds: [leaseId] });
		expect(balance).toMatchObject({ balance: 0, overdue: 0 });
		expect((await reminderState(db, 'a', leaseId)).items).toEqual([]);
	});

	it('creates a new version whose approval reverses the old charges', async () => {
		const { propertyId, leaseIds, category, key } = await seedScenario(db, 'a');
		const id = await draft(db, propertyId);
		expect(await createCorrection(db, contextA, id)).toEqual({
			ok: false,
			message: 'Nur eine freigegebene Abrechnung kann korrigiert werden.'
		});
		await approveStatement(db, contextA, id, { lateApprovalJustified: false, note: null });
		expect(await createCorrection(db, contextA, 'missing')).toMatchObject({ ok: false });

		// A forgotten receipt: 365\u00a0€ more Grundsteuer, 1\u00a0€ per day.
		await db.insert(costItems).values({
			accountId: 'a',
			propertyId,
			categoryId: category.Grundsteuer,
			allocationKeyId: key.Wohnfläche,
			description: 'Grundsteuer Nachveranlagung',
			periodStart: '2025-01-01',
			periodEnd: '2025-12-31',
			amount: 36500
		});
		const correction = await createCorrection(db, contextA, id);
		expect(correction.ok).toBe(true);
		if (!correction.ok) return;
		const draftView = (await getStatement(db, 'a', correction.id))!;
		expect(draftView.statement).toMatchObject({ status: 'draft', version: 2, correctsId: id });
		expect(draftView.corrects).toEqual({ id, version: 1 });
		expect(draftView.result.property.costsTotal).toBe(620000 + 36500);
		// The original now knows about its correction, but is not superseded by a draft.
		const original = (await getStatement(db, 'a', id))!;
		expect(original.correctedBy).toEqual({ id: correction.id, version: 2, status: 'draft' });
		expect(original.superseded).toBe(false);
		expect(await createCorrection(db, contextA, id)).toEqual({
			ok: false,
			message: 'Zu dieser Abrechnung gibt es schon einen Korrekturentwurf.'
		});
		const groups = await listStatements(db, 'a');
		expect(groups[0].statements.map((s) => [s.version, s.status])).toEqual([
			[2, 'draft'],
			[1, 'approved']
		]);

		expect(
			(
				await approveStatement(db, contextA, correction.id, {
					lateApprovalJustified: false,
					note: null
				})
			).ok
		).toBe(true);
		expect((await getStatement(db, 'a', id))!.superseded).toBe(true);
		expect((await listStatements(db, 'a'))[0].statements[1].superseded).toBe(true);

		// EG: the old charge −105,67\u00a0€, its reversal +105,67\u00a0€ and the new balance. The extra
		// 365 € × 72,5 / 184,5 m² = 143,428… → 143,43\u00a0€ make the new balance 37,76\u00a0€.
		const eg = await chargesOf(db, leaseIds.eg);
		const firstCharge = eg.find((row) => row.referenceId === id)!;
		const reversal = eg.find((row) => row.reversesChargeId !== null)!;
		const posted = eg.find((row) => row.referenceId === correction.id && !row.reversesChargeId)!;
		expect(eg).toHaveLength(3);
		expect(firstCharge.amount).toBe(-10567);
		// The reversal is due when the posting it cancels is; the new Nachzahlung once delivered.
		expect(reversal).toMatchObject({
			amount: 10567,
			reversesChargeId: firstCharge.id,
			dueDate: firstCharge.dueDate
		});
		expect(posted).toMatchObject({ amount: 3776, dueDate: null });
		expect(reversal.note).toContain('Storno');
		// Every lease got its reversal and its new posting.
		for (const leaseId of Object.values(leaseIds)) {
			expect(await chargesOf(db, leaseId)).toHaveLength(3);
		}
		expect(await createCorrection(db, contextA, id)).toEqual({
			ok: false,
			message: 'Diese Abrechnung wurde schon korrigiert; korrigiere die neueste Version.'
		});
		const audit = await db.select().from(auditLog).where(eq(auditLog.action, 'correct'));
		expect(audit[0].summary).toBe(
			'Korrektur (Version 2) der Betriebskostenabrechnung 2025 für Lindenstraße 4 als Entwurf angelegt'
		);
	});
});

describe('setDelivered and deleteDraft', () => {
	it('records the delivery date and the Einwendungsfrist', async () => {
		travelTo('2026-03-10');
		const { propertyId, leaseIds } = await seedScenario(db, 'a');
		const id = await draft(db, propertyId);
		expect(await setDelivered(db, contextA, id, leaseIds.eg, '2026-03-15')).toEqual({
			ok: false,
			message: 'Zu diesem Mietvertrag gibt es kein Ergebnis.'
		});
		await approveStatement(db, contextA, id, { lateApprovalJustified: false, note: null });
		travelTo('2026-03-20');
		expect(await setDelivered(db, contextA, id, leaseIds.eg, '2026-03-15')).toEqual({
			ok: true,
			reversed: 0
		});
		const view = (await getStatement(db, 'a', id))!;
		// § 556 Abs. 3 Satz 5 BGB: received 15.03.2026, objections until the end of March 2027.
		expect(view.leaseResults.find((row) => row.leaseId === leaseIds.eg)).toMatchObject({
			deliveredOn: '2026-03-15',
			objectionDeadline: '2027-03-31',
			reversedOnDelivery: 0,
			active: true
		});
		// The DG lease ended in August 2025: no prepayment adjustment for it.
		expect(view.leaseResults.find((row) => row.leaseId === leaseIds.dg)?.active).toBe(false);
		const audit = await db.select().from(auditLog).where(eq(auditLog.action, 'update'));
		expect(audit[0].summary).toBe(
			'Betriebskostenabrechnung 2025 für EG · Max Müller am 15.03.2026 zugestellt'
		);
	});

	it('refuses a delivery before the approval or in the future', async () => {
		travelTo('2026-03-10');
		const { propertyId, leaseIds } = await seedScenario(db, 'a');
		const id = await draft(db, propertyId);
		await approveStatement(db, contextA, id, { lateApprovalJustified: false, note: null });
		expect(await setDelivered(db, contextA, id, leaseIds.eg, '2026-03-09')).toEqual({
			ok: false,
			message:
				'Die Abrechnung wurde am 10.03.2026 freigegeben; sie kann nicht vorher zugestellt worden sein.'
		});
		expect(await setDelivered(db, contextA, id, leaseIds.eg, '2026-03-11')).toEqual({
			ok: false,
			message: 'Das Datum der Zustellung liegt in der Zukunft.'
		});
		expect((await getStatement(db, 'a', id))!.leaseResults[0].deliveredOn).toBeNull();
	});

	it('reverses a Nachzahlung that reaches the tenant after the deadline', async () => {
		// Approved on 15.12.2026, before the deadline of 31.12.2026: OG A +105,99 and OG B +45,97
		// are posted. OG A receives it on 20.12.2026, OG B only on 05.01.2027, too late.
		travelTo('2026-12-15');
		const { propertyId, leaseIds } = await seedScenario(db, 'a');
		const id = await draft(db, propertyId);
		await approveStatement(db, contextA, id, { lateApprovalJustified: false, note: null });
		travelTo('2027-01-10');
		expect(await setDelivered(db, contextA, id, leaseIds.ogA, '2026-12-20')).toEqual({
			ok: true,
			reversed: 0
		});
		// OG A's Nachzahlung falls due 30 days after the delivery.
		const [ogAPosting] = await chargesOf(db, leaseIds.ogA);
		expect(ogAPosting).toMatchObject({ amount: 10599, dueDate: '2027-01-19' });
		expect(
			(await getStatement(db, 'a', id))!.leaseResults.find((row) => row.leaseId === leaseIds.ogA)
		).toMatchObject({ deliveredOn: '2026-12-20', dueDate: '2027-01-19' });
		// Correcting the date moves the due date along.
		await setDelivered(db, contextA, id, leaseIds.ogA, '2026-12-22');
		expect((await chargesOf(db, leaseIds.ogA))[0].dueDate).toBe('2027-01-21');
		expect(await setDelivered(db, contextA, id, leaseIds.ogB, '2027-01-05', true)).toEqual({
			ok: true,
			reversed: 4597
		});
		// A Guthaben stays, however late it arrives.
		expect(await setDelivered(db, contextA, id, leaseIds.eg, '2027-01-05')).toEqual({
			ok: true,
			reversed: 0
		});
		const ogB = await chargesOf(db, leaseIds.ogB);
		const original = ogB.find((row) => row.reversesChargeId === null)!;
		const reversal = ogB.find((row) => row.reversesChargeId !== null)!;
		expect(original).toMatchObject({ amount: 4597, dueDate: '2027-02-04' });
		expect(reversal).toMatchObject({
			amount: -4597,
			reversesChargeId: original.id,
			referenceId: id,
			dueDate: '2027-02-04'
		});
		expect(reversal.note).toContain('nach Ablauf der Abrechnungsfrist am 31.12.2026');
		expect((await chargesOf(db, leaseIds.ogA)).map((row) => row.amount)).toEqual([10599]);
		const view = (await getStatement(db, 'a', id))!;
		expect(view.leaseResults.find((row) => row.leaseId === leaseIds.ogB)).toMatchObject({
			deliveredOn: '2027-01-05',
			reversedOnDelivery: 4597
		});
		const audit = await db.select().from(auditLog).where(eq(auditLog.action, 'update'));
		expect(audit.map((entry) => entry.summary)).toContain(
			'Betriebskostenabrechnung 2025 für OG · Bernd Neu am 05.01.2027 zugestellt; Nachzahlung 45,97\u00a0€ nach Ablauf der Abrechnungsfrist storniert'
		);
		// Saving another late date reverses nothing twice.
		expect(await setDelivered(db, contextA, id, leaseIds.ogB, '2027-01-06')).toEqual({
			ok: true,
			reversed: 0
		});
		expect(await chargesOf(db, leaseIds.ogB)).toHaveLength(2);

		expect((await setDelivered(db, contextA, id, leaseIds.dg, '2026-12-22')).ok).toBe(true);

		// A correction approved now (late) keeps the claims that reached the tenants in time: OG A
		// its 105,99 €, OG B nothing; the reversed posting is not reversed again.
		const correction = await createCorrection(db, contextA, id);
		if (!correction.ok) throw new Error(correction.message);
		expect(
			(
				await approveStatement(db, contextA, correction.id, {
					lateApprovalJustified: false,
					note: null
				})
			).ok
		).toBe(true);
		// Statement 1: its reversal on delivery, then its posting; the correction: its new posting.
		expect(await postings(db, leaseIds.ogB, [id, correction.id])).toEqual([-4597, 4597, 0]);
		expect(await postings(db, leaseIds.ogA, [id, correction.id])).toEqual([10599, -10599, 10599]);
		// The reversal of OG A's delivered posting is due with it; the new posting once delivered.
		const ogA = await chargesOf(db, leaseIds.ogA);
		expect(ogA.find((row) => row.reversesChargeId !== null)!.dueDate).toBe('2027-01-21');
		expect(
			ogA.find((row) => row.referenceId === correction.id && row.reversesChargeId === null)!.dueDate
		).toBeNull();
	});

	it('deletes a draft with an audit line', async () => {
		const { propertyId } = await seedScenario(db, 'a');
		const id = await draft(db, propertyId);
		expect(await deleteDraft(db, contextA, id)).toBe(true);
		expect(await getStatement(db, 'a', id)).toBeUndefined();
		expect(await deleteDraft(db, contextA, id)).toBe(false);
		const audit = await db.select().from(auditLog).where(eq(auditLog.action, 'delete'));
		expect(audit[0].summary).toBe(
			'Entwurf der Betriebskostenabrechnung 2025 für Lindenstraße 4 gelöscht'
		);
	});
});

describe('account isolation', () => {
	it('does not leak into another account', async () => {
		const { propertyId, leaseIds } = await seedScenario(db, 'a');
		const id = await draft(db, propertyId);
		expect(
			await createStatement(db, contextB, {
				propertyId,
				periodStart: period.start,
				periodEnd: period.end
			})
		).toEqual({ ok: false, message: 'Dieses Objekt gibt es nicht.' });
		expect(await getStatement(db, 'b', id)).toBeUndefined();
		expect(await listStatements(db, 'b')).toEqual([]);
		expect(await listPropertiesForStatements(db, 'b')).toEqual([]);
		expect(
			await approveStatement(db, contextB, id, { lateApprovalJustified: false, note: null })
		).toEqual({
			ok: false,
			message: 'Diese Abrechnung gibt es nicht.'
		});
		expect(await deleteDraft(db, contextB, id)).toBe(false);
		await approveStatement(db, contextA, id, { lateApprovalJustified: false, note: null });
		expect(await createCorrection(db, contextB, id)).toMatchObject({ ok: false });
		expect(await setDelivered(db, contextB, id, leaseIds.eg, today())).toMatchObject({
			ok: false
		});
		expect(await getLeaseResult(db, 'b', id, leaseIds.eg)).toBeUndefined();
		expect(
			await db.select().from(statementResults).where(eq(statementResults.accountId, 'b'))
		).toEqual([]);
		expect(await db.select().from(auditLog).where(eq(auditLog.accountId, 'b'))).toEqual([]);
	});
});

describe('statementLetter', () => {
	it('freezes all main tenants and the separate contact when approving one shared statement', async () => {
		const { propertyId, leaseIds } = await seedScenario(db, 'a');
		const leaseId = leaseIds.eg;
		const [anna, contact] = await db
			.insert(tenants)
			.values([
				{ accountId: 'a', firstName: 'Anna', lastName: 'Müller', salutation: 'Frau' },
				{
					accountId: 'a',
					firstName: 'Ben',
					lastName: 'Kontakt',
					street: 'Weg 12',
					city: 'Hamburg',
					postalCode: '20095'
				}
			])
			.returning({ id: tenants.id });
		const input = leaseInputOf((await getLease(db, 'a', leaseId))!);
		expect(
			await updateLease(db, contextA, leaseId, {
				...input,
				tenantIds: [...input.tenantIds, anna.id, contact.id],
				mainTenantIds: [...input.tenantIds, anna.id],
				contactTenantId: contact.id
			})
		).toEqual({ ok: true });
		const id = await draft(db, propertyId);
		expect(
			await approveStatement(db, contextA, id, { lateApprovalJustified: false, note: null })
		).toMatchObject({ ok: true });
		const letter = async () => statementLetter((await getLeaseResult(db, 'a', id, leaseId))!);
		const approved = await letter();
		expect(approved.recipient).toEqual([
			'Frau Anna Müller',
			'Herr Max Müller',
			'Weg 12',
			'20095 Hamburg'
		]);
		expect(JSON.stringify(approved.blocks)).toContain(
			'Guten Tag Frau Anna Müller, Herr Max Müller,'
		);
		for (const tenantId of [anna.id, contact.id]) {
			expect(
				await updateLeaseParty(db, contextA, leaseId, tenantId, { joinedOn: null, leftOn: today() })
			).toEqual({ ok: true });
		}
		travelTo('2026-06-16');
		const live = (await loadStatementInput(db, 'a', propertyId, period))!;
		expect(live.leases.find((l) => l.id === leaseId)?.tenants.map((t) => t.firstName)).toEqual([
			'Max'
		]);
		expect(await letter()).toEqual(approved);
	});

	it('prints the frozen result with the four elements of a valid statement', async () => {
		const { propertyId, leaseIds } = await seedScenario(db, 'a');
		const id = await draft(db, propertyId);
		await approveStatement(db, contextA, id, { lateApprovalJustified: false, note: null });
		const ogA = (await getLeaseResult(db, 'a', id, leaseIds.ogA))!;
		const letter = statementLetter(ogA);
		expect(letter.subject).toBe('Betriebskostenabrechnung 2025 – Lindenstraße 4, OG');
		expect(letter.sender).toEqual(['Konto A']);
		expect(letter.recipient).toEqual(['Frau Anna Alt', 'Am See 2', '01067 Dresden']);
		expect(letter.date).toBe(`Berlin, ${today().split('-').reverse().join('.')}`);
		const blocks = letter.blocks!;
		const tables = blocks.flatMap((block) => ('table' in block ? [block.table] : []));
		expect(tables[0].columns.map((column) => column.label)).toEqual([
			'Kostenart',
			'Gesamtkosten',
			'Umlageschlüssel',
			'Ihr Anteil'
		]);
		expect(tables[0].rows.map(([name]) => name.split('\n')[0])).toEqual([
			'Grundsteuer',
			'Heizung',
			'Müllbeseitigung',
			'Hauswart'
		]);
		// The deducted CO₂ share and the allocated rest, each on its own line.
		expect(tables[0].rows[1][1]).toBe('3.000,00\u00a0€\n− 120,00\u00a0€ CO2\n= 2.880,00\u00a0€');
		expect(tables[0].rows[1][3]).toBe('698,44\u00a0€');
		expect(tables[0].footer).toEqual(['Summe', '', '', '1.185,99\u00a0€']);
		expect(tables[1].title).toBe('Geleistete Vorauszahlungen');
		expect(tables[1].columns.map((column) => column.label)).toEqual([
			'Monat',
			'Soll',
			'Betriebskosten',
			'Heizkosten',
			'Geleistet'
		]);
		expect(tables[1].rows).toHaveLength(6);
		expect(tables[1].rows[0]).toEqual([
			'Januar 2025',
			'180,00\u00a0€',
			'120,00\u00a0€',
			'60,00\u00a0€',
			'180,00\u00a0€'
		]);
		expect(tables[1].footer).toEqual(['Summe', '1.080,00\u00a0€', '', '', '1.080,00\u00a0€']);
		const paragraphs = blocks.flatMap((block) => ('paragraph' in block ? [block.paragraph] : []));
		expect(paragraphs[0]).toBe('Guten Tag Frau Alt,');
		expect(paragraphs[1]).toContain('01.01.2025 bis 30.06.2025 (181 von 365 Tagen)');
		expect(paragraphs.find((p) => p.startsWith('CO2-Kostenaufteilung'))).toContain(
			'Vermieteranteil 40 %: vom CO2-Preis 300,00\u00a0€ trägt der Vermieter 120,00\u00a0€'
		);
		expect(paragraphs).toContain(
			'Kosten gesamt 1.185,99\u00a0€, geleistete Vorauszahlungen 1.080,00\u00a0€: Nachzahlung 105,99\u00a0€.'
		);
		// A Nachzahlung is due 30 days after the letter reached the tenant.
		expect(paragraphs).toContain(
			'Die Nachzahlung von 105,99\u00a0€ ist innerhalb von 30 Tagen nach Zugang dieser Abrechnung fällig. Bitte stimmen Sie den Zahlungsweg mit uns ab.'
		);
		expect(paragraphs.some((p) => p.includes('nicht geleistet'))).toBe(false);
		expect(letter.closing).toEqual(['Mit freundlichen Grüßen', '', 'Konto A']);
		expect(await statementFilename(ogA)).toMatch(
			/^Betriebskostenabrechnung 2025 - Lindenstraße 4 - OG - Nutzung 01\.01\.2025 bis 30\.06\.2025 - V1 [a-f0-9]{12}\.pdf$/
		);

		const eg = (await getLeaseResult(db, 'a', id, leaseIds.eg)) as LeaseStatement;
		const egParagraphs = statementLetter(eg).blocks!.flatMap((block) =>
			'paragraph' in block ? [block.paragraph] : []
		);
		expect(egParagraphs).toContain(
			`Das Guthaben von 105,67\u00a0€ erstatten wir Ihnen bis zum ${addDays(today(), 30).split('-').reverse().join('.')} oder verrechnen es mit der nächsten Miete.`
		);
	});
});

describe('statementLetter § 35a EStG', () => {
	it('certifies the labor cost in each share of a residential lease', async () => {
		const { propertyId, leaseIds } = await seedScenario(db, 'a');
		// The Hausmeister bill of 900 € holds 720 € labor cost: 80 % of each share.
		await db
			.update(costItems)
			.set({ taxRelief: 'household_service', laborCost: 72000 })
			.where(and(eq(costItems.accountId, 'a'), eq(costItems.description, 'Hausmeister')));
		// The Wartung of the heating, 300 € of labor only, by units: 100 € for the EG.
		const [heating] = await db
			.select()
			.from(costItems)
			.where(and(eq(costItems.accountId, 'a'), eq(costItems.description, 'Gasrechnung')));
		const [units] = await db
			.select({ id: allocationKeys.id })
			.from(allocationKeys)
			.where(and(eq(allocationKeys.accountId, 'a'), eq(allocationKeys.name, 'Einheiten')));
		await db.insert(costItems).values({
			accountId: 'a',
			propertyId,
			categoryId: heating.categoryId,
			allocationKeyId: units.id,
			description: 'Wartung der Heizung',
			periodStart: '2025-01-01',
			periodEnd: '2025-12-31',
			amount: 30000,
			taxRelief: 'craftsman',
			laborCost: 30000
		});
		const id = await draft(db, propertyId);
		await approveStatement(db, contextA, id, { lateApprovalJustified: false, note: null });
		const eg = (await getLeaseResult(db, 'a', id, leaseIds.eg)) as LeaseStatement;
		const blocks = statementLetter(eg).blocks!;
		const table = blocks
			.flatMap((block) => ('table' in block ? [block.table] : []))
			.find((entry) => entry.title === 'Bescheinigung nach § 35a EStG')!;
		expect(table.rows).toHaveLength(2);
		expect(table.rows).toContainEqual([
			'Hauswart\nHausmeister',
			'Haushaltsnahe Dienstleistung\n§ 35a Abs. 2 EStG',
			'240,00\u00a0€'
		]);
		expect(table.rows).toContainEqual([
			'Heizung\nWartung der Heizung',
			'Handwerkerleistung\n§ 35a Abs. 3 EStG',
			'100,00\u00a0€'
		]);
		const paragraphs = blocks.flatMap((block) => ('paragraph' in block ? [block.paragraph] : []));
		expect(paragraphs.find((p) => p.startsWith('In Ihrem Anteil'))).toContain(
			'haushaltsnahe Dienstleistungen 240,00\u00a0€ (§ 35a Abs. 2 EStG) und Handwerkerleistungen 100,00\u00a0€ (§ 35a Abs. 3 EStG)'
		);
	});

	it('leaves the Bescheinigung out when no Beleg has labor cost', async () => {
		const { propertyId, leaseIds } = await seedScenario(db, 'a');
		const id = await draft(db, propertyId);
		await approveStatement(db, contextA, id, { lateApprovalJustified: false, note: null });
		const eg = (await getLeaseResult(db, 'a', id, leaseIds.eg)) as LeaseStatement;
		const tables = statementLetter(eg).blocks!.flatMap((block) =>
			'table' in block ? [block.table] : []
		);
		expect(tables.some((entry) => entry.title?.includes('35a'))).toBe(false);
	});
});

describe('checkRows', () => {
	it('adds the Prüfprotokoll as an Anlage', async () => {
		travelTo('2026-03-01');
		const { propertyId, leaseIds } = await seedScenario(db, 'a');
		const id = await draft(db, propertyId);
		await approveStatement(db, contextA, id, { lateApprovalJustified: false, note: null });
		const ogA = (await getLeaseResult(db, 'a', id, leaseIds.ogA)) as LeaseStatement;
		const appendix = statementLetter(ogA).appendix!;
		expect(appendix.title).toBe('Anlage: Prüfprotokoll');
		const rows = checkRows(ogA);
		expect(rows.map((row) => row[0])).toEqual([
			'Abrechnungszeitraum',
			'Abrechnungsfrist',
			'Mindestangaben',
			'Umlagefähigkeit',
			'Heizkostenverordnung',
			'CO2-Kosten',
			'Nutzungszeitraum',
			'Vorauszahlungen'
		]);
		const result = Object.fromEntries(rows);
		expect(result['Abrechnungsfrist']).toBe(
			'Erstellt am 01.03.2026, die Frist endet am 31.12.2026 (§\u00a0556 Abs.\u00a03 Satz\u00a02 BGB).'
		);
		expect(result['CO2-Kosten']).toContain('(40\u00a0%)');
		// OG A moved out on 30 June.
		expect(result['Nutzungszeitraum']).toBe(
			'Tagesgenau: 181 von 365 Tagen, 01.01.2025 bis 30.06.2025.'
		);
		expect(result['Vorauszahlungen']).toMatch(
			/^Aus dem Mietkonto angerechnet: 6\u00a0Monate, zusammen /
		);

		// A heating line split by floor area after all (§ 9a Abs. 2 HeizKV) is not certified.
		const byArea = {
			...ogA,
			lines: ogA.lines.map((line) => (line.heating ? { ...line, heizkv: false } : line))
		};
		expect(checkRows(byArea).map((row) => row[0])).not.toContain('Heizkostenverordnung');

		// Past the deadline the Frist is not claimed, without heating there is no HeizkostenV row.
		const late = { ...ogA, late: true, lines: ogA.lines.filter((line) => !line.heating) };
		expect(checkRows(late).map((row) => row[0])).toEqual([
			'Abrechnungszeitraum',
			'Mindestangaben',
			'Umlagefähigkeit',
			'Nutzungszeitraum',
			'Vorauszahlungen'
		]);

		// A tenant with an own gas contract learns that the fuel is not part of the statement.
		const own = { ...late, ownHeatingContract: true };
		expect(Object.fromEntries(checkRows(own))['Heizkosten']).toBe(
			'Eigener Liefervertrag des Mieters: Kosten für Gas oder Wärme sind nicht enthalten.'
		);
	});
});

describe('statementLetter variants', () => {
	let base: LeaseStatement;

	beforeEach(async () => {
		const { propertyId, leaseIds } = await seedScenario(db, 'a');
		const id = await draft(db, propertyId);
		await approveStatement(db, contextA, id, { lateApprovalJustified: false, note: null });
		base = (await getLeaseResult(db, 'a', id, leaseIds.ogA)) as LeaseStatement;
	});

	function paragraphsOf(statement: LeaseStatement) {
		return statementLetter(statement).blocks!.flatMap((block) =>
			'paragraph' in block ? [block.paragraph] : []
		);
	}

	it('keeps the billing period and occupancy legible when both labels lack usable text', async () => {
		const filename = await statementFilename({
			...base,
			period: { start: '2024-07-01', end: '2025-06-30', days: 365 },
			property: { ...base.property, name: '../' },
			units: [{ ...base.units[0], name: '***' }],
			version: 12,
			resultId: 'old-result'
		});
		expect(filename).toMatch(
			/^Betriebskostenabrechnung 01\.07\.2024 bis 30\.06\.2025 - Objekt - Einheit - Nutzung 01\.01\.2025 bis 30\.06\.2025 - V12 [a-f0-9]{12}\.pdf$/
		);
	});

	it('says that the gas of a tenant with an own supply contract is not part of the statement', () => {
		const note = (statement: LeaseStatement) =>
			paragraphsOf(statement).filter((paragraph) => paragraph.includes('eigenen Liefervertrag'));
		expect(note(base)).toEqual([]);
		expect(note({ ...base, ownHeatingContract: true })).toEqual([
			'Ihre Heizung betreiben Sie mit einem eigenen Liefervertrag. Die Kosten für Gas oder Wärme rechnet Ihr Versorger direkt mit Ihnen ab; sie sind nicht Teil dieser Abrechnung.'
		]);
	});

	it('greets tenants without Frau or Herr by full name and addresses them at their own street', () => {
		const letter = statementLetter({
			...base,
			tenants: [
				{
					salutation: null,
					firstName: 'Kim',
					lastName: 'Klein',
					street: 'Neue Str. 1',
					postalCode: '20095',
					city: 'Hamburg'
				},
				{ ...base.tenants[0] }
			],
			landlord: { ...base.landlord, city: 'Potsdam' }
		});
		// Kim Klein is the main tenant and the only one the letter names.
		expect(letter.recipient).toEqual(['Kim Klein', 'Neue Str. 1', '20095 Hamburg']);
		expect(letter.date.startsWith('Potsdam, ')).toBe(true);
		expect(letter.blocks![0]).toEqual({ paragraph: 'Guten Tag Kim Klein,' });
	});

	it('names every tenant in a statement frozen before the letter named one', () => {
		const letter = statementLetter({
			...base,
			namesOneTenant: undefined,
			tenants: [
				{ ...base.tenants[0], salutation: null, firstName: 'Kim', lastName: 'Klein' },
				{ ...base.tenants[0] }
			]
		});
		expect(letter.recipient.slice(0, 2)).toEqual(['Kim Klein', 'Frau Anna Alt']);
		expect(letter.blocks![0]).toEqual({ paragraph: 'Guten Tag Kim Klein, Frau Alt,' });
	});

	it('names a company with its contact person, not the contact’s salutation before the company', () => {
		const letter = statementLetter({
			...base,
			namesOneTenant: undefined,
			tenants: [
				{ ...base.tenants[0], firstName: 'Erika', lastName: 'Muster', companyName: 'Muster GmbH' },
				{ ...base.tenants[0] }
			]
		});
		expect(letter.recipient.slice(0, 3)).toEqual([
			'Muster GmbH',
			'z. Hd. Frau Erika Muster',
			'Frau Anna Alt'
		]);
	});

	it('dates a draft today in the property’s city and adds up the area of flat and parking space', () => {
		const letter = statementLetter({
			...base,
			approvedOn: null,
			landlord: { ...base.landlord, city: null },
			units: [...base.units, { ...base.units[0], name: 'Stellplatz', floorArea: null }]
		});
		expect(letter.date).toBe(`${base.property.city}, ${formatDate(today())}`);
		expect(
			paragraphsOf({ ...base, units: [...base.units, { ...base.units[0], floorArea: null }] })[1]
		).toContain(`Fläche ${formatArea(base.units[0].floorArea!)}`);
	});

	it('prints the cost of the WEG with the property’s share below it', () => {
		const line = {
			...base.lines[0],
			itemTotal: 35700,
			allocated: 35700,
			keyName: 'MEA der WEG',
			keyTotal: '1.000',
			share: 'Gesamt 4.200,00 € · MEA 85 von 1.000 · Anteil 357,00 €',
			association: { total: 420000, key: 'MEA', keyTotal: 1000, keyShare: 85 }
		};
		const [table] = statementLetter({ ...base, lines: [line] }).blocks!.flatMap((block) =>
			'table' in block ? [block.table] : []
		);
		expect(table.rows[0][1]).toBe('4.200,00\u00a0€ WEG\nAnteil 357,00\u00a0€');
		expect(table.rows[0][2]).toBe(
			'MEA der WEG: 1.000\nGesamt 4.200,00 € · MEA 85 von 1.000 · Anteil 357,00 €'
		);
	});

	it('prints a lease-agreed key without "der WEG" next to the WEG total', () => {
		const line = {
			...base.lines[0],
			itemTotal: 33740,
			allocated: 33740,
			amount: 33740,
			keyName: 'Wohnfläche',
			keyTotal: '900',
			share: 'Gesamt 4.200,00 € · Wohnfläche 72,3 von 900 · Anteil 337,40 €',
			association: {
				total: 420000,
				key: 'MEA',
				keyTotal: 1000,
				keyShare: 85,
				agreed: { key: 'Wohnfläche', keyTotal: 900, keyShare: 72.3 }
			}
		};
		const [table] = statementLetter({ ...base, lines: [line] }).blocks!.flatMap((block) =>
			'table' in block ? [block.table] : []
		);
		expect(table.rows[0][1]).toBe('4.200,00\u00a0€ WEG\nAnteil 337,40\u00a0€');
		expect(table.rows[0][2]).toBe(
			'Wohnfläche: 900\nGesamt 4.200,00 € · Wohnfläche 72,3 von 900 · Anteil 337,40 €'
		);
		expect(table.rows[0][3]).toBe('337,40\u00a0€');
	});

	it('greets nobody by name when the lease lists no tenant', () => {
		expect(paragraphsOf({ ...base, tenants: [] })[0]).toBe('Guten Tag,');
	});

	it('lists the persons per period when they changed', () => {
		const intro = paragraphsOf({
			...base,
			persons: [
				{ from: '2025-01-01', to: '2025-03-31', persons: 1 },
				{ from: '2025-04-01', to: '2025-06-30', persons: 3 }
			]
		})[1];
		expect(intro).toContain(
			'1\u00a0Person vom 01.01.2025 bis 31.03.2025, 3\u00a0Personen vom 01.04.2025 bis 30.06.2025.'
		);
	});

	it('preserves old frozen transfer requests with or without a printed account', () => {
		expect(paragraphsOf({ ...base, paymentRoute: undefined })).toContain(
			'Bitte überweisen Sie die Nachzahlung von 105,99\u00a0€ innerhalb von 30 Tagen nach Zugang dieser Abrechnung.'
		);
		const paragraphs = paragraphsOf({
			...base,
			paymentRoute: undefined,
			landlord: { ...base.landlord, iban: 'DE02120300000000202051', bankName: 'Testbank' }
		});
		expect(paragraphs).toContain(
			'Bitte überweisen Sie die Nachzahlung von 105,99\u00a0€ innerhalb von 30 Tagen nach Zugang dieser Abrechnung auf das Konto IBAN DE02120300000000202051 bei der Testbank.'
		);
	});

	it('retains the original GiroCode for a historical letter with just the landlord and IBAN', () => {
		const giroCodeOf = (statement: LeaseStatement) =>
			statementLetter(statement).blocks!.flatMap((block) =>
				'giroCode' in block ? [block.giroCode] : []
			);
		const [code] = giroCodeOf({
			...base,
			paymentRoute: undefined,
			landlord: { ...base.landlord, iban: 'DE02 1203 0000 0000 2020 51' }
		});
		const lines = code.payload.split('\n');
		expect(lines.slice(0, 8)).toEqual([
			'BCD',
			'002',
			'1',
			'SCT',
			'',
			base.landlord.name,
			'DE02120300000000202051',
			'EUR105.99'
		]);
		expect(lines[10]).toMatch(/^Nachzahlung Betriebskostenabrechnung 2025, /);
		expect(code.lines).toContain('Betrag: 105,99\u00a0€');

		expect(giroCodeOf({ ...base, landlord: { ...base.landlord, iban: null } })).toEqual([]);
		const withIban = {
			...base,
			paymentRoute: undefined,
			landlord: { ...base.landlord, iban: 'DE02120300000000202051' }
		};
		expect(giroCodeOf({ ...withIban, balance: -500, posted: -500 })).toEqual([]);
		expect(giroCodeOf({ ...withIban, posted: 0 })).toEqual([]);
	});

	it('never invents or shortens the beneficiary of a new payment request', () => {
		const iban = 'DE02120300000000202051';
		for (const holder of ['', '   ', null, undefined, 'Łukasz', '𐎀']) {
			const letter = statementLetter({
				...base,
				paymentRoute: 'transfer',
				landlord: { ...base.landlord, iban, paymentHolder: holder }
			});
			expect(JSON.stringify(letter)).toContain('Zahlungsweg');
			expect(JSON.stringify(letter)).not.toMatch(/IBAN|überweisen|giroCode/);
		}
		const long = 'Erika '.repeat(15).trim();
		const transfer: LeaseStatement = {
			...base,
			paymentRoute: 'transfer',
			landlord: { ...base.landlord, iban, paymentHolder: long }
		};
		expect(JSON.stringify(statementLetter(transfer))).toContain(
			`an ${long} (IBAN DE02 1203 0000 0000 2020 51)`
		);
		expect(JSON.stringify(statementLetter(transfer))).not.toContain('giroCode');
		// A manual choice stays manual even if a later caller were to add complete bank details.
		expect(JSON.stringify(statementLetter({ ...transfer, paymentRoute: 'manual' }))).not.toMatch(
			/IBAN|überweisen|giroCode/
		);
		for (const posted of [0, -1000]) {
			expect(JSON.stringify(statementLetter({ ...transfer, posted }))).not.toMatch(
				/IBAN|überweisen|giroCode|Zahlungsweg/
			);
		}
	});

	it('says that nothing is owed when costs and prepayments match', () => {
		const paragraphs = paragraphsOf({ ...base, balance: 0, posted: 0 });
		expect(paragraphs).toContain(
			'Kosten gesamt 1.185,99\u00a0€, geleistete Vorauszahlungen 1.080,00\u00a0€: Kosten und Vorauszahlungen gleichen sich aus.'
		);
		expect(paragraphs).toContain('Es ist nichts zu zahlen und nichts zu erstatten.');
	});

	it('refunds a Guthaben without a date before approval', () => {
		expect(paragraphsOf({ ...base, balance: -500, posted: null, dueDate: null })).toContain(
			'Das Guthaben von 5,00\u00a0€ erstatten wir Ihnen oder verrechnen es mit der nächsten Miete.'
		);
	});

	it('explains what is left of a late Nachzahlung', () => {
		const late = 'Die Abrechnung erreicht Sie nach Ablauf der Abrechnungsfrist (§ 556 Abs. 3 BGB)';
		expect(paragraphsOf({ ...base, posted: 0 })).toContain(
			`${late}; die Nachzahlung von 105,99\u00a0€ wird nicht verlangt.`
		);

		const unpaid = paragraphsOf({ ...base, unpaidPrepayments: 3000, posted: 3000 });
		expect(unpaid.some((p) => p.includes('haben Sie 30,00\u00a0€ nicht geleistet'))).toBe(true);
		expect(unpaid).toContain(
			`${late}; von der Nachzahlung verlangen wir nur die 30,00\u00a0€ Vorauszahlungen, die Sie nicht geleistet haben. Die Nachzahlung von 30,00\u00a0€ ist innerhalb von 30 Tagen nach Zugang dieser Abrechnung fällig. Bitte stimmen Sie den Zahlungsweg mit uns ab.`
		);

		// A late correction keeps the result claimed in time.
		expect(paragraphsOf({ ...base, posted: 5000 })).toContain(
			'Nach Ablauf der Abrechnungsfrist (§ 556 Abs. 3 BGB) gilt das rechtzeitig abgerechnete Ergebnis. Die Nachzahlung von 50,00\u00a0€ ist innerhalb von 30 Tagen nach Zugang dieser Abrechnung fällig. Bitte stimmen Sie den Zahlungsweg mit uns ab.'
		);
	});

	it('lists the costs left out of the statement', () => {
		const paragraphs = paragraphsOf({
			...base,
			excluded: [
				{
					itemId: 'x',
					description: 'Reparatur',
					categoryName: 'Instandhaltung',
					amount: 12345,
					reason: 'nicht umlagefähig'
				},
				{
					itemId: 'y',
					description: 'Verwaltung',
					categoryName: 'Verwaltungskosten',
					amount: 500,
					reason: 'nicht umlagefähig'
				}
			]
		});
		expect(paragraphs).toContain(
			'Nicht enthalten (nicht umlagefähig): Instandhaltung 123,45\u00a0€, Verwaltungskosten 5,00\u00a0€.'
		);
	});
});
