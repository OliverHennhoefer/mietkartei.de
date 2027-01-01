import { describe, expect, it } from 'vitest';
import { formatCents } from '../money';
import {
	depreciationFor,
	taxOverview,
	type TaxCharge,
	type TaxExpense,
	type TaxInput,
	type TaxProperty
} from './tax';

const property: TaxProperty = {
	kind: 'building',
	acquisitionDate: '2020-04-15',
	acquisitionCost: 400_000_00,
	buildingShare: 75,
	depreciationRate: 2
};

/** Twelve months of 600 € Kaltmiete and 200 € prepayments for the lease. */
function rents(leaseId: string, year = 2025): TaxCharge[] {
	return Array.from({ length: 12 }, (_, index) => ({
		leaseId,
		period: `${year}-${String(index + 1).padStart(2, '0')}`,
		dueDate: `${year}-${String(index + 1).padStart(2, '0')}-03`,
		kind: 'rent' as const,
		baseRent: 600_00,
		parkingRent: 0,
		operatingCostPrepayment: 150_00,
		heatingCostPrepayment: 50_00,
		amount: 800_00
	}));
}

let expenseId = 0;
function expense(date: string, amount: number, category: TaxExpense['category']): TaxExpense {
	expenseId += 1;
	return { id: `e${expenseId}`, date, amount, category, description: category };
}

function input(overrides: Partial<TaxInput> = {}): TaxInput {
	return {
		year: 2025,
		property,
		units: [
			{ id: 'flat', kind: 'apartment' },
			{ id: 'shop', kind: 'commercial' },
			{ id: 'garage', kind: 'parking' }
		],
		leases: [{ id: 'l1', unitId: 'flat' }],
		charges: rents('l1'),
		payments: Array.from({ length: 12 }, (_, index) => ({
			leaseId: 'l1',
			date: `2025-${String(index + 1).padStart(2, '0')}-03`,
			amount: 800_00
		})),
		expenses: [],
		associationStatements: [],
		portfolioExpenses: [],
		loanInterest: null,
		...overrides
	};
}

const line = (overview: ReturnType<typeof taxOverview>, key: string) =>
	[...overview.income, ...overview.costs].find((row) => row.key === key);

describe('rental shares and § 82b EStDV', () => {
	const units: TaxInput['units'] = [
		{ id: 'flat', kind: 'apartment', floorArea: 60 },
		{ id: 'private', kind: 'apartment', floorArea: 40 },
		{ id: 'garage', kind: 'parking', floorArea: 20 }
	];
	const selfUse = [{ unitId: 'private', startDate: '2024-06-01', endDate: null }];
	const repair = { ...expense('2025-03-15', 10_000_01, 'maintenance'), maintenanceYears: 3 };

	it('keeps rent and directly assigned costs separate from common costs and private use', () => {
		const overview = taxOverview(
			input({
				units,
				selfUse,
				loanInterest: 500_00,
				expenses: [
					{ ...expense('2025-03-01', 120_00, 'maintenance'), unitId: 'flat' },
					{ ...expense('2025-03-01', 500_00, 'maintenance'), unitId: 'private' },
					{ ...expense('2025-03-01', 10_00, 'operating_costs'), unitId: 'garage' },
					expense('2025-03-01', 800_00, 'management'),
					expense('2025-02-01', 1_000_00, 'loan_payment'),
					expense('2025-01-01', 100_00, 'loan_interest'),
					{ ...expense('2025-02-01', 30_00, 'other'), taxRentalShare: 100 },
					{ ...expense('2025-02-01', 80_00, 'other'), taxRentalShare: 0 }
				]
			})
		);
		expect(overview.usage.rentalShare).toBe(60);
		expect(overview.incomeTotal).toBe(9_600_00);
		expect(overview.depreciation?.amount).toBe(6_000_00);
		expect(line(overview, 'depreciation')?.entries).toEqual([
			{
				label: `2 % von ${formatCents(300_000_00)} · davon 60 % für die Vermietung`,
				amount: 3_600_00
			}
		]);
		expect(Object.fromEntries(overview.costs.map((row) => [row.key, row.amount]))).toEqual({
			depreciation: 3_600_00,
			interest: 360_00,
			maintenance: 120_00,
			allocatedCosts: 10_00,
			unallocatedCosts: 480_00,
			otherCosts: 30_00
		});
		expect(overview.nonDeductible).toMatchObject([
			{ label: 'Tilgung in den Darlehensraten', amount: 500_00 },
			{ label: 'Privatanteil', amount: 3_540_00 }
		]);
		expect(overview.result).toBe(5_000_00);
	});

	it('counts inclusive use days once, even over New Year, leap day and the purchase date', () => {
		const periods = [
			{ unitId: 'flat', startDate: '2023-12-01', endDate: '2024-02-28' },
			{ unitId: 'flat', startDate: '2024-02-10', endDate: '2024-02-11' },
			{ unitId: 'flat', startDate: '2024-02-28', endDate: '2024-02-29' }
		];
		const mixed = input({
			units: units.slice(0, 1),
			year: 2024,
			selfUse: periods,
			expenses: [{ ...expense('2024-04-01', 366_00, 'maintenance'), unitId: 'flat' }]
		});
		const full = taxOverview(mixed);
		expect(full.usage.units[0].privateDays).toBe(60);
		expect(line(full, 'maintenance')?.amount).toBe(306_00);
		const partial = taxOverview({
			...mixed,
			property: { ...property, acquisitionDate: '2024-02-29' }
		});
		expect(partial.usage).toMatchObject({ days: 307, units: [{ privateDays: 1 }] });
		expect(taxOverview({ ...mixed, year: 2025 }).usage.rentalShare).toBe(100);
	});

	it('withholds unknown common shares, preserves direct costs and accepts a manual annual share', () => {
		const mixed = input({
			units: [...units, { id: 'empty', kind: 'commercial' }],
			selfUse,
			expenses: [repair, { ...expense('2025-04-01', 100_00, 'other'), unitId: 'empty' }]
		});
		const missing = taxOverview(mixed);
		expect(missing.usage.rentalShare).toBeNull();
		expect(missing.costsTotal).toBe(100_00);
		expect(missing.findings).toContainEqual(
			expect.objectContaining({ code: 'rental-share-missing', blocking: true })
		);
		const fixed = taxOverview({ ...mixed, rentalShares: new Map([[2025, 75.5]]) });
		expect(fixed.maintenancePlans[0].base).toBe(7_550_01);
		expect(fixed.findings).toEqual([]);
		// In the next year a manual share cannot fill in the missing basis of a previous year.
		const next = taxOverview({ ...mixed, year: 2026, rentalShares: new Map([[2026, 100]]) });
		expect(next.findings[0].message).toContain('2025');
		expect(next.maintenancePlans).toEqual([]);
	});

	it('needs no floor areas when every cost is directly assigned', () => {
		const overview = taxOverview(
			input({
				units: [units[0], { id: 'private', kind: 'apartment' }],
				selfUse,
				property: { ...property, acquisitionCost: null },
				expenses: [{ ...expense('2025-03-01', 120_00, 'maintenance'), unitId: 'flat' }]
			})
		);
		expect(overview.usage.rentalShare).toBeNull();
		expect(overview.costsTotal).toBe(120_00);
		expect(overview.findings.map((row) => row.code)).not.toContain('rental-share-missing');
	});

	it('distributes the original rental share exactly once with the extra cent in the first year', () => {
		const forYear = (year: number) =>
			taxOverview(
				input({
					year,
					units,
					selfUse,
					expenses: [repair],
					rentalShares: new Map([
						[2026, 20],
						[2027, 0]
					])
				})
			);
		const first = forYear(2025);
		expect(line(first, 'maintenance')).toBeUndefined();
		expect(line(first, 'distributedMaintenance')?.amount).toBe(2_000_01);
		expect(first.maintenancePlans).toMatchObject([
			{ base: 6_000_01, current: 2_000_01, remaining: 4_000_00 }
		]);
		expect(forYear(2026).maintenancePlans[0]).toMatchObject({
			current: 2_000_00,
			remaining: 2_000_00
		});
		expect(forYear(2027).maintenancePlans[0]).toMatchObject({ current: 2_000_00, remaining: 0 });
		expect(forYear(2024).maintenancePlans).toEqual([]);
		expect(forYear(2028).maintenancePlans).toEqual([]);
	});

	it('takes only the outstanding balance on early termination and flags the end of letting for review', () => {
		const paid = { ...repair, maintenanceYears: 5, taxRentalShare: 50 };
		const mixed = input({ year: 2026, expenses: [paid], rentalShares: new Map([[2026, 0]]) });
		expect(taxOverview(mixed).findings[0].code).toBe('maintenance-review');
		const ended = { ...mixed, expenses: [{ ...paid, maintenanceEndYear: 2026 }] };
		expect(taxOverview(ended).maintenancePlans[0]).toMatchObject({
			current: 4_000_00,
			remaining: 0
		});
		expect(taxOverview({ ...ended, year: 2027 }).maintenancePlans).toEqual([]);
	});

	it('splits WEG costs after taking out the reserve and keeps withdrawals distinct from special levies', () => {
		const mixed = input({
			year: 2025,
			units,
			selfUse,
			associationStatements: [
				{
					periodStart: '2025-01-01',
					allocableCosts: 600_00,
					nonAllocableCosts: 200_00,
					associationIncome: 0,
					reserveContribution: 200_00,
					reserveWithdrawal: 1_000_00,
					maintenanceYears: 2
				}
			],
			expenses: [
				expense('2025-01-01', 1_000_00, 'association_fee'),
				{ ...expense('2025-01-01', 400_00, 'special_levy'), maintenanceYears: 4 },
				{ ...expense('2025-01-01', -1_01, 'maintenance'), maintenanceYears: 2, taxRentalShare: 50 },
				{ ...expense('2025-01-01', 1_01, 'maintenance'), taxRentalShare: 50 }
			]
		});
		const first = taxOverview(mixed);
		expect(line(first, 'maintenance')).toBeUndefined();
		expect(line(first, 'allocatedCosts')?.amount).toBe(360_00);
		expect(line(first, 'unallocatedCosts')?.amount).toBe(120_00);
		expect(first.maintenancePlans).toHaveLength(2);
		expect(line(first, 'distributedMaintenance')?.amount).toBe(360_00);
		expect(line(taxOverview({ ...mixed, year: 2027 }), 'distributedMaintenance')?.amount).toBe(
			60_00
		);
	});
});

describe('depreciationFor', () => {
	it('starts with the month of acquisition and stops at the building value', () => {
		// 300.000 € building, 6.000 € a year; 2020 from April = 9 months.
		expect(depreciationFor(property, 2020)).toEqual({
			base: 300_000_00,
			yearly: 6_000_00,
			months: 9,
			amount: 4_500_00,
			remaining: 295_500_00
		});
		expect(depreciationFor(property, 2025)).toMatchObject({ months: 12, amount: 6_000_00 });
		expect(depreciationFor(property, 2019)).toMatchObject({ amount: 0, remaining: 300_000_00 });
		const fast = { ...property, depreciationRate: 50 };
		expect(depreciationFor(fast, 2021)).toMatchObject({ amount: 150_000_00 });
		expect(depreciationFor(fast, 2022)).toMatchObject({ amount: 37_500_00, remaining: 0 });
		expect(depreciationFor(fast, 2023)).toMatchObject({ amount: 0, remaining: 0 });
	});

	it('needs all four figures', () => {
		expect(depreciationFor({ ...property, buildingShare: null }, 2025)).toBeNull();
	});
});

describe('taxOverview', () => {
	it('splits the rent received into Kaltmiete and Umlagen by the kind of unit', () => {
		const overview = taxOverview(
			input({
				leases: [
					{ id: 'l1', unitId: 'flat' },
					{ id: 'l2', unitId: 'shop' },
					{ id: 'l3', unitId: 'garage' }
				],
				charges: [
					...rents('l1'),
					{ ...rents('l2')[0], period: '2025-03' },
					{ ...rents('l3')[0], baseRent: 50_00, parkingRent: 0, amount: 50_00, period: '2025-05' },
					{ ...rents('l1')[0], period: '2024-12' }
				],
				payments: [
					...input().payments,
					{ leaseId: 'l2', date: '2025-03-02', amount: 800_00 },
					{ leaseId: 'l3', date: '2025-05-02', amount: 50_00 },
					{ leaseId: 'l3', date: '2024-12-30', amount: 50_00 }
				]
			})
		);
		expect(line(overview, 'apartments')).toMatchObject({ line: 15, amount: 7_200_00 });
		expect(line(overview, 'otherRooms')).toMatchObject({ line: 18, amount: 600_00 });
		expect(line(overview, 'parking')).toMatchObject({ line: 26, amount: 50_00 });
		expect(line(overview, 'prepayments')).toMatchObject({ line: 20, amount: 2_600_00 });
		expect(overview.incomeTotal).toBe(10_450_00);
		expect(overview.leases.every((lease) => !lease.prorated)).toBe(true);
	});

	it('puts the share of a garage rented with the flat on the line for parking', () => {
		const overview = taxOverview(
			input({ charges: rents('l1').map((charge) => ({ ...charge, parkingRent: 50_00 })) })
		);
		expect(line(overview, 'apartments')).toMatchObject({ line: 15, amount: 6_600_00 });
		expect(line(overview, 'parking')).toMatchObject({ line: 26, amount: 600_00 });
		expect(overview.incomeTotal).toBe(9_600_00);
		// The lease still shows its whole Kaltmiete.
		expect(overview.leases[0]).toMatchObject({ baseRent: 7_200_00, parkingRent: 600_00 });
	});

	it('counts statement results as Umlagen and manual charges as other income', () => {
		const overview = taxOverview(
			input({
				charges: [
					...rents('l1'),
					{
						...rents('l1')[0],
						kind: 'statement_balance',
						baseRent: 0,
						parkingRent: 0,
						amount: 120_00
					},
					{
						...rents('l1')[0],
						kind: 'co2_reimbursement',
						baseRent: 0,
						parkingRent: 0,
						amount: -20_00
					},
					{ ...rents('l1')[0], kind: 'adjustment', baseRent: 0, parkingRent: 0, amount: 5_00 }
				],
				payments: [...input().payments, { leaseId: 'l1', date: '2025-07-01', amount: 105_00 }]
			})
		);
		expect(line(overview, 'settlements')).toMatchObject({ line: 21, amount: 100_00 });
		expect(line(overview, 'otherIncome')).toMatchObject({ line: 29, amount: 5_00 });
	});

	it('counts a statement result in the year it falls due, not in its period', () => {
		const lastYear = {
			...rents('l1')[0],
			period: '2024-12',
			kind: 'statement_balance' as const,
			baseRent: 0,
			amount: 300_00
		};
		const charges = [
			...rents('l1'),
			{ ...lastYear, dueDate: '2025-02-15' },
			{ ...lastYear, dueDate: null, amount: 999_00 }
		];
		const payments = [...input().payments, { leaseId: 'l1', date: '2025-02-10', amount: 300_00 }];
		const overview = taxOverview(input({ charges, payments }));
		expect(line(overview, 'settlements')?.amount).toBe(300_00);
		expect(line(overview, 'apartments')?.amount).toBe(7_200_00);
		expect(overview.leases[0].prorated).toBe(false);
	});

	it('splits payments that differ from the charges proportionally and says so', () => {
		const short = taxOverview(input({ payments: input().payments.slice(0, 9) }));
		// 9 of 12 months paid: 7.200 € × 3/4 Kaltmiete, 2.400 € × 3/4 Umlagen.
		expect(line(short, 'apartments')?.amount).toBe(5_400_00);
		expect(line(short, 'prepayments')?.amount).toBe(1_800_00);
		expect(short.leases[0]).toMatchObject({
			received: 7_200_00,
			charged: 9_600_00,
			prorated: true
		});
		expect(short.findings.map((finding) => finding.code)).toContain('prorated');

		const backRent = taxOverview(
			input({ charges: [], payments: [{ leaseId: 'l1', date: '2025-01-05', amount: 800_00 }] })
		);
		expect(line(backRent, 'apartments')?.amount).toBe(800_00);
		const refund = taxOverview(
			input({ charges: [], payments: [{ leaseId: 'l1', date: '2025-01-05', amount: -90_00 }] })
		);
		expect(line(refund, 'settlements')?.amount).toBe(-90_00);
		expect(taxOverview(input({ charges: [], payments: [] })).leases).toEqual([]);
	});

	it('does not invert or amplify prorated income when Guthaben credits offset rent charges', () => {
		const janRent = { ...rents('l1')[0], parkingRent: 60_00 };
		const bigCredit = {
			...rents('l1')[0],
			kind: 'statement_balance' as const,
			baseRent: 0,
			parkingRent: 0,
			amount: -900_00
		};
		// Charged is -100 € (+600 rent +200 prepayments -900 credit), tenant paid January rent (+800 €).
		const paidRentOnly = taxOverview(
			input({
				charges: [janRent, bigCredit],
				payments: [{ leaseId: 'l1', date: '2025-01-03', amount: 800_00 }]
			})
		);
		expect(paidRentOnly.leases[0]).toMatchObject({
			baseRent: 600_00,
			parkingRent: 60_00,
			prepayments: 200_00,
			settlements: 0,
			other: 0,
			prorated: true
		});
		// Near-zero net charged (+50 €) with +800 € paid does not amplify by 16x.
		const nearZero = taxOverview(
			input({
				charges: [janRent, { ...bigCredit, amount: -750_00 }],
				payments: [{ leaseId: 'l1', date: '2025-01-03', amount: 800_00 }]
			})
		);
		expect(nearZero.leases[0]).toMatchObject({
			baseRent: 600_00,
			prepayments: 200_00,
			settlements: 0,
			other: 0
		});
		// Negative payout when rent was unpaid allocates to settlements, not negative Kaltmiete.
		const paidCreditOnly = taxOverview(
			input({
				charges: [janRent, bigCredit],
				payments: [{ leaseId: 'l1', date: '2025-02-01', amount: -900_00 }]
			})
		);
		expect(paidCreditOnly.leases[0]).toMatchObject({
			baseRent: 0,
			parkingRent: 0,
			prepayments: 0,
			settlements: -900_00,
			other: 0
		});
		// Opposite sign with no matching-sign charges falls back cleanly, and zero payment yields zeros.
		const opposite = taxOverview(
			input({
				charges: [janRent],
				payments: [{ leaseId: 'l1', date: '2025-02-01', amount: -50_00 }]
			})
		);
		expect(opposite.leases[0]).toMatchObject({ baseRent: 0, settlements: -50_00, other: 0 });
		const oppositePositive = taxOverview(
			input({
				charges: [bigCredit],
				payments: [{ leaseId: 'l1', date: '2025-02-01', amount: 50_00 }]
			})
		);
		expect(oppositePositive.leases[0]).toMatchObject({
			baseRent: 50_00,
			settlements: 0,
			other: 0
		});
		const unpaid = taxOverview(input({ charges: [janRent], payments: [] }));
		expect(unpaid.leases[0]).toMatchObject({
			baseRent: 0,
			prepayments: 0,
			settlements: 0,
			other: 0,
			prorated: true
		});
		// Cent rounding residuals stay out of `other` when there are no `other` charges.
		const rounding = taxOverview(
			input({
				charges: [
					{
						...rents('l1')[0],
						baseRent: 100_00,
						operatingCostPrepayment: 100_00,
						heatingCostPrepayment: 0,
						amount: 200_00
					},
					{ ...bigCredit, amount: 100_00 }
				],
				payments: [{ leaseId: 'l1', date: '2025-01-03', amount: 100_00 }]
			})
		);
		expect(rounding.leases[0].other).toBe(0);
		expect(
			rounding.leases[0].baseRent + rounding.leases[0].prepayments + rounding.leases[0].settlements
		).toBe(100_00);
	});

	it('sorts the expenses into the lines and keeps what is not deductible apart', () => {
		const overview = taxOverview(
			input({
				expenses: [
					expense('2025-02-01', 1_000_00, 'operating_costs'),
					expense('2025-03-01', 2_000_00, 'maintenance'),
					expense('2025-03-02', 500_00, 'special_levy'),
					expense('2025-03-03', 300_00, 'special_levy_reserve'),
					expense('2025-04-01', 400_00, 'management'),
					expense('2025-05-01', 100_00, 'other'),
					expense('2025-06-01', 9_000_00, 'modernization'),
					expense('2025-06-02', 700_00, 'loan_interest'),
					expense('2025-06-03', 1_300_00, 'loan_repayment'),
					expense('2024-06-01', 5_000_00, 'maintenance')
				]
			})
		);
		expect(line(overview, 'depreciation')).toMatchObject({
			line: 33,
			amount: 6_000_00,
			entries: [{ label: `2 % von ${formatCents(300_000_00)}` }]
		});
		expect(line(overview, 'interest')?.amount).toBe(700_00);
		expect(line(overview, 'maintenance')?.amount).toBe(2_500_00);
		expect(line(overview, 'allocatedCosts')?.amount).toBe(1_000_00);
		expect(line(overview, 'unallocatedCosts')?.amount).toBe(400_00);
		expect(line(overview, 'otherCosts')?.amount).toBe(100_00);
		expect(overview.costsTotal).toBe(10_700_00);
		expect(overview.result).toBe(9_600_00 - 10_700_00);
		expect(overview.nonDeductible.map((item) => [item.label, item.amount])).toEqual([
			['Tilgung', 1_300_00],
			['Sonderumlagen in die Rücklage', 300_00],
			['Modernisierung und Anschaffungen', 9_000_00]
		]);
		expect(overview.findings).toEqual([]);
	});

	it('takes the interest of loan payments from the Zinsbescheinigung', () => {
		const payments = [expense('2025-01-15', 6_000_00, 'loan_payment')];
		const without = taxOverview(input({ expenses: payments }));
		expect(line(without, 'interest')).toBeUndefined();
		expect(without.nonDeductible).toMatchObject([{ label: 'Darlehensraten', amount: 6_000_00 }]);
		expect(without.findings.map((finding) => finding.code)).toEqual(['interest-missing']);

		const withInterest = taxOverview(input({ expenses: payments, loanInterest: 2_400_00 }));
		expect(line(withInterest, 'interest')?.amount).toBe(2_400_00);
		expect(withInterest.nonDeductible).toMatchObject([
			{ label: 'Tilgung in den Darlehensraten', amount: 3_600_00 }
		]);
		expect(withInterest.findings).toEqual([]);
		expect(line(taxOverview(input({ loanInterest: 100_00 })), 'interest')?.amount).toBe(100_00);
	});

	it('deducts Hausgeld without the Zuführung and adds the Entnahme from the reserve', () => {
		const condominium = { ...property, kind: 'condominium' as const };
		const fees = Array.from({ length: 12 }, (_, index) =>
			expense(`2025-${String(index + 1).padStart(2, '0')}-01`, 250_00, 'association_fee')
		);
		const overview = taxOverview(
			input({
				property: condominium,
				expenses: fees,
				associationStatements: [
					{
						periodStart: '2025-01-01',
						allocableCosts: 1_800_00,
						nonAllocableCosts: 600_00,
						associationIncome: 0,
						reserveContribution: 400_00,
						reserveWithdrawal: 150_00
					},
					{
						periodStart: '2024-01-01',
						allocableCosts: 0,
						nonAllocableCosts: 0,
						associationIncome: 123_00,
						reserveContribution: 9_999_00,
						reserveWithdrawal: 0
					}
				]
			})
		);
		// 3.000 € paid less 400 € Zuführung = 2.600 €, 3/4 allocable.
		expect(line(overview, 'allocatedCosts')?.amount).toBe(1_950_00);
		expect(line(overview, 'unallocatedCosts')?.amount).toBe(650_00);
		expect(line(overview, 'maintenance')?.entries).toEqual([
			{ label: 'Entnahme aus der Erhaltungsrücklage', amount: 150_00 }
		]);
		expect(overview.nonDeductible).toMatchObject([
			{ label: 'Zuführung zur Erhaltungsrücklage', amount: 400_00 }
		]);

		expect(overview.findings.map((row) => row.code)).not.toContain('association-income');

		// Two short Wirtschaftsjahre add up; without payments no Zuführung is excluded.
		const half = {
			allocableCosts: 900_00,
			nonAllocableCosts: 300_00,
			associationIncome: 12_34,
			reserveContribution: 200_00,
			reserveWithdrawal: 50_00
		};
		const split = taxOverview(
			input({
				property: condominium,
				expenses: fees,
				associationStatements: [
					{ ...half, periodStart: '2025-01-01' },
					{ ...half, periodStart: '2025-07-01' }
				]
			})
		);
		expect(split.findings).toContainEqual({
			code: 'association-income',
			message: expect.stringContaining('24,68')
		});
		expect(split.incomeTotal).toBe(overview.incomeTotal);
		expect(line(split, 'allocatedCosts')?.amount).toBe(1_950_00);
		expect(line(split, 'maintenance')?.amount).toBe(100_00);
		const unpaid = taxOverview(
			input({
				property: condominium,
				associationStatements: [{ ...half, periodStart: '2025-01-01' }]
			})
		);
		expect(line(unpaid, 'allocatedCosts')).toBeUndefined();
		expect(line(unpaid, 'unallocatedCosts')).toBeUndefined();
		expect(unpaid.nonDeductible).toEqual([]);

		const missing = taxOverview(input({ property: condominium, expenses: fees }));
		expect(line(missing, 'unallocatedCosts')?.amount).toBe(3_000_00);
		expect(missing.findings.map((finding) => finding.code)).toEqual(['association-missing']);
	});

	it('points out expenses of the whole portfolio of the year, which no Anlage V holds', () => {
		const overview = taxOverview(
			input({
				portfolioExpenses: [
					{ date: '2025-02-15', amount: 195_00 },
					{ date: '2025-11-30', amount: 450_00 },
					{ date: '2024-02-15', amount: 190_00 }
				]
			})
		);
		expect(overview.findings).toEqual([
			{
				code: 'portfolio-expenses',
				message: expect.stringContaining('2025 sind 2 Ausgaben über 645,00')
			}
		]);
		expect(overview.costsTotal).toBe(taxOverview(input()).costsTotal);
		expect(taxOverview(input({ year: 2023 })).findings).toEqual([]);
	});

	it('warns about a missing AfA basis and about anschaffungsnahe Herstellungskosten', () => {
		const noBasis = taxOverview(input({ property: { ...property, acquisitionCost: null } }));
		expect(line(noBasis, 'depreciation')).toBeUndefined();
		expect(noBasis.depreciation).toBeNull();
		expect(noBasis.findings.map((finding) => finding.code)).toEqual(['depreciation-missing']);

		// 15 % of the 300.000 € building is 45.000 €; within three years of 15 April 2020.
		const works = [
			expense('2021-05-01', 30_000_00, 'maintenance'),
			expense('2022-05-01', 16_000_00, 'modernization'),
			expense('2023-04-15', 50_000_00, 'maintenance')
		];
		expect(
			taxOverview(input({ year: 2022, expenses: works })).findings.map((finding) => finding.code)
		).toContain('acquisition-related');
		expect(
			taxOverview(input({ year: 2024, expenses: works })).findings.map((finding) => finding.code)
		).not.toContain('acquisition-related');
		expect(
			taxOverview(input({ year: 2022, expenses: works.slice(0, 1) })).findings
		).not.toContainEqual(expect.objectContaining({ code: 'acquisition-related' }));
	});

	it('shows the months of a partial first year with the AfA', () => {
		const overview = taxOverview(input({ year: 2020, charges: [], payments: [] }));
		expect(line(overview, 'depreciation')?.entries[0].label).toBe(
			`2 % von ${formatCents(300_000_00)}, 9 Monate`
		);
	});

	it('averages parking units equally on a parking-only property without demanding floor areas', () => {
		const garage = { id: 'p1', name: 'Garage 1', kind: 'parking' as const, floorArea: null };
		const garage2 = { id: 'p2', name: 'Garage 2', kind: 'parking' as const, floorArea: null };
		const halfYear = { unitId: 'p1', startDate: '2025-07-02', endDate: '2025-12-31' };
		const singleHalf = taxOverview(input({ units: [garage], selfUse: [halfYear] }));
		expect(singleHalf.usage.calculatedShare).toBeCloseTo((182 * 100) / 365, 6);
		expect(singleHalf.usage.rentalShare).not.toBeNull();

		const singleFull = taxOverview(
			input({
				units: [garage],
				selfUse: [{ unitId: 'p1', startDate: '2025-01-01', endDate: '2025-12-31' }]
			})
		);
		expect(singleFull.usage.calculatedShare).toBe(0);

		const twoParking = taxOverview(
			input({
				units: [garage, garage2],
				selfUse: [{ unitId: 'p1', startDate: '2025-01-01', endDate: '2025-12-31' }]
			})
		);
		expect(twoParking.usage.calculatedShare).toBe(50);
		expect(twoParking.usage.rentalShare).toBe(50);
		expect(twoParking.findings.map((finding) => finding.code)).not.toContain('area-missing');
	});
});
