import { describe, expect, it } from 'vitest';
import {
	associationStatements,
	expenses,
	instalmentAgreements,
	taxSelfUse,
	taxYears
} from './db/schema';
import { integrityProblems } from './integrity';
import { seedLease, seedUnit, testDatabase } from './testing';

describe('integrityProblems tax allocation checks', () => {
	it('accepts valid private-use, § 82b spread, and rental-share rows', async () => {
		const db = await testDatabase();
		const { propertyId, unitId } = await seedUnit(db, 'a');
		const leaseId = await seedLease(db, 'a', unitId, { startDate: '2025-01-01' });
		await db.insert(taxSelfUse).values({
			accountId: 'a',
			unitId,
			startDate: '2025-01-01',
			endDate: '2025-06-30'
		});
		await db.insert(expenses).values({
			accountId: 'a',
			propertyId,
			date: '2025-03-01',
			amount: 500000,
			category: 'maintenance',
			description: 'Dach',
			taxRentalShare: 80,
			maintenanceYears: 4,
			maintenanceEndYear: 2027
		});
		await db.insert(associationStatements).values({
			accountId: 'a',
			propertyId,
			periodStart: '2025-01-01',
			periodEnd: '2025-12-31',
			allocableCosts: 0,
			nonAllocableCosts: 0,
			reserveContribution: 0,
			reserveWithdrawal: 200000,
			feesDue: 0,
			taxRentalShare: 100,
			maintenanceYears: 3,
			maintenanceEndYear: 2026
		});
		await db.insert(taxYears).values({
			accountId: 'a',
			propertyId,
			year: 2025,
			rentalShare: 75
		});
		await db.insert(instalmentAgreements).values([
			{
				accountId: 'a',
				leaseId,
				chargeId: 'c1',
				rentMonth: '2025-01',
				chargeDueDate: '2025-01-03',
				chargeAmount: 80000,
				designatedAtStart: 0,
				amount: 80000,
				startDate: '2025-01-10',
				endDate: '2025-02-10',
				terms: [
					{ dueDate: '2025-01-20', amount: 40000 },
					{ dueDate: '2025-02-05', amount: 40000 }
				]
			},
			{
				accountId: 'a',
				leaseId,
				chargeId: 'c2',
				rentMonth: '2025-02',
				chargeDueDate: '2025-02-03',
				chargeAmount: 80000,
				designatedAtStart: 10000,
				amount: 70000,
				startDate: '2025-02-10',
				endDate: null,
				terms: [
					{ dueDate: '2025-02-20', amount: 35000 },
					{ dueDate: '2025-03-05', amount: 35000 }
				]
			}
		]);
		expect(await integrityProblems(db)).toEqual([]);
	});

	it('flags invalid private-use date ranges, § 82b invariants, rental_share bounds, and instalment agreements', async () => {
		const db = await testDatabase();
		const { propertyId, unitId } = await seedUnit(db, 'a');
		const leaseId = await seedLease(db, 'a', unitId, { startDate: '2025-01-01' });
		await db.insert(taxSelfUse).values({
			accountId: 'a',
			unitId,
			startDate: '2025-08-01',
			endDate: '2025-07-01'
		});
		await db.insert(expenses).values([
			{
				accountId: 'a',
				propertyId,
				date: '2025-03-01',
				amount: 50000,
				category: 'operating_costs',
				description: 'Wrong category',
				taxRentalShare: 0,
				maintenanceYears: 3,
				maintenanceEndYear: 2027
			},
			{
				accountId: 'a',
				propertyId,
				date: '2025-03-02',
				amount: 10000,
				category: 'other',
				description: 'Share out of range',
				taxRentalShare: 120
			}
		]);
		await db.insert(associationStatements).values({
			accountId: 'a',
			propertyId,
			periodStart: '2025-01-01',
			periodEnd: '2025-12-31',
			allocableCosts: 0,
			nonAllocableCosts: 0,
			reserveContribution: 0,
			reserveWithdrawal: 0,
			feesDue: 0,
			taxRentalShare: -5,
			maintenanceYears: 2,
			maintenanceEndYear: 2024
		});
		await db.insert(taxYears).values({
			accountId: 'a',
			propertyId,
			year: 2025,
			rentalShare: 101
		});
		await db.insert(instalmentAgreements).values([
			{
				accountId: 'a',
				leaseId,
				chargeId: 'c1',
				rentMonth: '2025-01',
				chargeDueDate: '2025-01-15',
				chargeAmount: 80000,
				designatedAtStart: 0,
				amount: 80000,
				startDate: '2025-01-10',
				endDate: '2025-02-20',
				terms: [{ dueDate: '2025-01-20', amount: 80000 }]
			},
			{
				accountId: 'a',
				leaseId,
				chargeId: 'c2',
				rentMonth: '2025-02',
				chargeDueDate: '2025-02-03',
				chargeAmount: 80000,
				designatedAtStart: 0,
				amount: 80000,
				startDate: '2025-02-10',
				endDate: '2025-02-25',
				terms: [
					{ dueDate: '2025-02-20', amount: 40000 },
					{ dueDate: '2025-03-05', amount: 40000 }
				]
			}
		]);
		const problems = await integrityProblems(db);
		expect(problems).toEqual(
			expect.arrayContaining([
				expect.stringContaining('private-use periods end before they start'),
				expect.stringContaining('expenses have an invalid § 82b end year'),
				expect.stringContaining('expenses spread a non-spreadable or zero-share cost'),
				expect.stringContaining('expenses have a rental share outside 0..100'),
				expect.stringContaining('association statements have an invalid § 82b end year'),
				expect.stringContaining(
					'association statements spread a non-positive or zero-share withdrawal'
				),
				expect.stringContaining('association statements have a rental share outside 0..100'),
				expect.stringContaining('tax years have a rental share outside 0..100'),
				expect.stringContaining('instalment agreements have invalid dates, amounts or terms'),
				expect.stringContaining('instalment agreements overlap on one lease')
			])
		);
	});
});
