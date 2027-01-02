import { PDFDocument } from 'pdf-lib';
import { beforeEach, describe, expect, it } from 'vitest';
import { bankDossierDownload, loadBankDossier } from './bank-dossier';
import type { Database } from './db';
import { loans, properties, units } from './db/schema';
import { seedLease, seedTenant, seedUnit, testDatabase } from './testing';
import { eq } from 'drizzle-orm';

let db: Database;
let propertyId: string;
let unitId: string;

beforeEach(async () => {
	db = await testDatabase();
	({ propertyId, unitId } = await seedUnit(db, 'a'));
	await db
		.update(properties)
		.set({ acquisitionCost: 40000000 })
		.where(eq(properties.id, propertyId));
	await db.update(units).set({ floorArea: 80 }).where(eq(units.id, unitId));
	const tenantId = await seedTenant(db, 'a', { firstName: 'Erika', lastName: 'Muster' });
	await seedLease(db, 'a', unitId, {
		tenantIds: [tenantId],
		startDate: '2025-01-01',
		baseRent: 100000,
		operatingCostPrepayment: 20000,
		heatingCostPrepayment: 10000
	});
	await db.insert(loans).values({
		id: crypto.randomUUID(),
		accountId: 'a',
		propertyId,
		bank: 'Volksbank',
		principal: 25000000,
		disbursementDate: '2025-01-01',
		annualRate: 3.5,
		payment: 120000,
		fixedUntilDate: '2035-01-01',
		leadMonths: 6
	});
});

describe('bank dossier', () => {
	it('loads portfolio KPIs, active rent roll, and loan balances scoped to the account', async () => {
		const dossier = await loadBankDossier(db, 'a', { today: '2027-01-02' });
		expect(dossier.kpis.propertyCount).toBe(1);
		expect(dossier.kpis.unitCount).toBe(1);
		expect(dossier.kpis.totalArea).toBe(80);
		expect(dossier.kpis.monthlyBaseRent).toBe(100000);
		expect(dossier.kpis.annualBaseRent).toBe(1200000);
		expect(dossier.kpis.totalFinancingVolume).toBe(25000000);
		expect(dossier.kpis.estimatedRemainingDebt).toBeGreaterThan(0);
		expect(dossier.kpis.estimatedRemainingDebt!).toBeLessThan(25000000);
		expect(dossier.rentRoll).toHaveLength(1);
		expect(dossier.rentRoll[0].warmRent).toBe(130000);
		expect(dossier.loans).toHaveLength(1);
		expect(dossier.loans[0].bank).toBe('Volksbank');

		const other = await loadBankDossier(db, 'b', { today: '2027-01-02' });
		expect(other.kpis.propertyCount).toBe(0);
		expect(other.rentRoll).toEqual([]);
		expect(other.loans).toEqual([]);
	});

	it('renders a valid multi-section PDF response', async () => {
		const response = await bankDossierDownload(db, 'a', { propertyId, today: '2027-01-02' });
		expect(response.headers.get('Content-Type')).toBe('application/pdf');
		expect(response.headers.get('Content-Disposition')).toContain('Bankmappe');
		const bytes = new Uint8Array(await response.arrayBuffer());
		const pdf = await PDFDocument.load(bytes);
		expect(pdf.getPageCount()).toBeGreaterThanOrEqual(1);
	});

	it('falls back to property.loanAmount with unknown remaining debt when no loan rows exist', async () => {
		await db.delete(loans).where(eq(loans.propertyId, propertyId));
		await db.update(properties).set({ loanAmount: 18000000 }).where(eq(properties.id, propertyId));
		const dossier = await loadBankDossier(db, 'a', { propertyId, today: '2027-01-02' });
		expect(dossier.kpis.totalFinancingVolume).toBe(18000000);
		expect(dossier.kpis.estimatedRemainingDebt).toBeNull();
	});

	it('handles default today, null floorArea, unleased properties, tenantless leases, and refinanced loan chains', async () => {
		const extra = await seedUnit(db, 'a');
		await db.update(units).set({ floorArea: null }).where(eq(units.id, extra.unitId));
		const bareLeaseUnit = await seedUnit(db, 'a');
		await db.update(units).set({ floorArea: null }).where(eq(units.id, bareLeaseUnit.unitId));
		await seedLease(db, 'a', bareLeaseUnit.unitId, {
			tenantIds: [],
			startDate: '2026-01-01',
			baseRent: 50000,
			operatingCostPrepayment: 0,
			heatingCostPrepayment: 0
		});
		const oldLoanId = crypto.randomUUID();
		await db.insert(loans).values([
			{
				id: oldLoanId,
				accountId: 'a',
				propertyId: bareLeaseUnit.propertyId,
				bank: 'Alte Bank',
				principal: 10000000,
				disbursementDate: '2020-01-01',
				annualRate: 2.0,
				payment: 50000,
				fixedUntilDate: '2026-01-01',
				leadMonths: 6
			},
			{
				id: crypto.randomUUID(),
				accountId: 'a',
				propertyId: bareLeaseUnit.propertyId,
				bank: 'Neue Bank',
				principal: 9000000,
				disbursementDate: '2026-01-01',
				annualRate: 3.5,
				payment: 60000,
				fixedUntilDate: '2036-01-01',
				leadMonths: 6,
				replacesLoanId: oldLoanId
			}
		]);
		const dossier = await loadBankDossier(db, 'a');
		expect(dossier.properties.find((p) => p.id === extra.propertyId)?.annualBaseRent).toBe(0);
		expect(dossier.rentRoll.some((r) => r.tenants === 'Mieter')).toBe(true);
		expect(
			dossier.loans.some((l) => l.status === 'refinanced' && l.remainingBalance === null)
		).toBe(true);
	});

	it('excludes archived properties from KPIs and tables and returns 404 for unknown or archived propertyId', async () => {
		const archived = await seedUnit(db, 'a');
		await db
			.update(properties)
			.set({ archivedAt: '2026-06-01', acquisitionCost: 90000000 })
			.where(eq(properties.id, archived.propertyId));

		const dossier = await loadBankDossier(db, 'a', { today: '2027-01-02' });
		expect(dossier.kpis.propertyCount).toBe(1);
		expect(dossier.kpis.unitCount).toBe(1);
		expect(dossier.kpis.acquisitionCounted).toBe(1);
		expect(dossier.rangeStart).toBe('2026-02-01');
		expect(dossier.rangeEnd).toBe('2027-01-02');

		await expect(
			loadBankDossier(db, 'a', { propertyId: archived.propertyId, today: '2027-01-02' })
		).rejects.toMatchObject({ status: 404 });
		await expect(
			loadBankDossier(db, 'a', { propertyId: 'missing', today: '2027-01-02' })
		).rejects.toMatchObject({ status: 404 });
	});
});
