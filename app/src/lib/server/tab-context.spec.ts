import { eq } from 'drizzle-orm';
import { expect, it } from 'vitest';
import { load as loadBank } from '../../routes/bank/+layout.server';
import { load as loadLease } from '../../routes/vertraege/[id]/+layout.server';
import { load as loadProperty } from '../../routes/objekte/[id]/+layout.server';
import {
	accounts,
	associationStatements,
	bankAccounts,
	billingCircles,
	co2CostSplits,
	coOwners,
	contraAccounts,
	depositSettlements,
	depositTransactions,
	documents,
	equipment,
	insurancePolicies,
	loans,
	letterTemplates,
	meters,
	propertyShares,
	units
} from './db/schema';
import { usesBookkeeping } from './tab-context';
import { routeEvent, seedCostItem, seedLease, seedUnit, testDatabase } from './testing';

it('keeps the context of each property separate, including historical records', async () => {
	const db = await testDatabase();
	const { propertyId } = await seedUnit(db, 'a');
	const { propertyId: other } = await seedUnit(db, 'a');
	const load = (id: string) => loadProperty(routeEvent(db, { params: { id } }));
	const scope = { accountId: 'a', propertyId };
	const empty = {
		hasCorrespondence: false,
		hasMeters: false,
		hasEquipment: false,
		hasPolicies: false,
		hasLoans: false,
		multipleUnits: false,
		hasCircles: false,
		hasCostItems: false,
		hasAssociationStatements: false,
		hasShares: false
	};
	expect(await load(propertyId)).toMatchObject(empty);
	await db.insert(documents).values({
		...scope,
		name: 'Brief.pdf',
		mimeType: 'application/pdf',
		storageKey: 'a/brief',
		size: 12,
		letterBatchId: 'batch-1'
	});
	expect(await load(propertyId)).toMatchObject({ hasCorrespondence: true });
	expect(await load(other)).toMatchObject({ hasCorrespondence: false });
	await db.insert(meters).values({ ...scope, kind: 'heat', unit: 'kWh', removedAt: '2025-01-01' });
	await db.insert(equipment).values({ ...scope, kind: 'heating', name: 'Therme' });
	await db.insert(billingCircles).values({ ...scope, name: 'Haus A' });
	await db.insert(loans).values({
		...scope,
		bank: 'Hausbank',
		principal: 10000000,
		disbursementDate: '2025-01-01',
		annualRate: 3,
		payment: 60000,
		fixedUntilDate: '2035-01-01',
		leadMonths: 6
	});
	await db.insert(insurancePolicies).values({
		...scope,
		kind: 'building',
		insurer: 'Test',
		annualPremium: 50000,
		renewalDate: '2025-03-01'
	});
	await db.insert(associationStatements).values({
		...scope,
		periodStart: '2025-01-01',
		periodEnd: '2025-12-31',
		allocableCosts: 50000,
		nonAllocableCosts: 4000,
		reserveContribution: 3000,
		feesDue: 54000
	});
	await seedCostItem(db, 'a', propertyId);
	const [owner] = await db.insert(coOwners).values({ accountId: 'a', name: 'Anna' }).returning();
	await db.insert(propertyShares).values({
		...scope,
		coOwnerId: owner.id,
		fromYear: 2025,
		basisPoints: 10_000,
		position: 0
	});
	expect(await load(propertyId)).toMatchObject({
		property: { id: propertyId },
		hasCorrespondence: true,
		hasMeters: true,
		hasEquipment: true,
		hasPolicies: true,
		hasLoans: true,
		multipleUnits: false,
		hasCircles: true,
		hasCostItems: true,
		hasAssociationStatements: true,
		hasShares: true
	});
	await db.insert(units).values({ ...scope, name: 'DG', kind: 'apartment' });
	expect(await load(propertyId)).toMatchObject({ multipleUnits: true });
	expect(await load(other)).toMatchObject(empty);
	await db
		.insert(letterTemplates)
		.values({ accountId: 'a', name: 'Vorlage', subject: 'Hallo', body: 'Text' });
	expect(await load(other)).toMatchObject({ hasCorrespondence: true });
});

it('shows deposit and CO₂ tabs for agreed terms and existing entries', async () => {
	const db = await testDatabase();
	const create = async (tenantContract = false) =>
		seedLease(
			db,
			'a',
			(await seedUnit(db, 'a')).unitId,
			tenantContract
				? { heatingCostModel: 'tenant_contract', heatingCostPrepayment: 0 }
				: { securityDeposit: 0 }
		);
	const load = (id: string) => loadLease(routeEvent(db, { params: { id } }));
	expect(await load(await create(true))).toMatchObject({ showDeposit: true, showCo2: true });
	const leaseId = await create();
	expect(await load(leaseId)).toMatchObject({ showDeposit: false, showCo2: false });
	const scope = { accountId: 'a', leaseId };
	await db
		.insert(depositTransactions)
		.values({ ...scope, date: '2025-01-01', kind: 'received', amount: 80000 });
	await db.insert(co2CostSplits).values({
		...scope,
		year: 2025,
		fuel: 'gas',
		co2Kg: 123,
		co2Cost: 5000,
		area: 60,
		landlordPercent: 10,
		amount: 500,
		claimedOn: '2026-03-01'
	});
	expect(await load(leaseId)).toMatchObject({ showDeposit: true, showCo2: true });
	const settled = await create();
	await db.insert(depositSettlements).values({
		...scope,
		leaseId: settled,
		date: '2025-01-01',
		payout: 0,
		remaining: 0,
		items: [],
		letterText: 'Abrechnung'
	});
	expect(await load(settled)).toMatchObject({ showDeposit: true, showCo2: false });
});

it('offers the chart of accounts and DATEV together only for an account using bookkeeping', async () => {
	const db = await testDatabase();
	const load = () => loadBank(routeEvent(db, {}));
	await db.insert(contraAccounts).values({ accountId: 'b', name: 'Privat', kind: 'private' });
	const [bank] = await db
		.insert(bankAccounts)
		.values({ accountId: 'a', name: 'Giro', iban: 'DE00', holder: 'Vermieter' })
		.returning();
	expect(await load()).toEqual({ bookkeeping: false });
	await db
		.update(accounts)
		.set({ datevAdvisorNumber: '123', datevClientNumber: '456' })
		.where(eq(accounts.id, 'a'));
	expect(await load()).toEqual({ bookkeeping: true });
	await db
		.update(accounts)
		.set({ datevAdvisorNumber: null, datevClientNumber: null })
		.where(eq(accounts.id, 'a'));
	await db.update(bankAccounts).set({ ledgerNumber: '1200' }).where(eq(bankAccounts.id, bank.id));
	expect(await load()).toEqual({ bookkeeping: true });
	await db.update(bankAccounts).set({ ledgerNumber: null }).where(eq(bankAccounts.id, bank.id));
	await db.insert(contraAccounts).values({ accountId: 'a', name: 'Privat', kind: 'private' });
	expect(await load()).toEqual({ bookkeeping: true });
	expect(await usesBookkeeping(db, 'missing')).toBe(false);
});
