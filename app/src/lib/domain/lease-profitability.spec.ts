import { describe, expect, it } from 'vitest';
import { leaseProfitability, type ProfitabilityInput } from './lease-profitability';

const rent = (leaseId: string, period: string, baseRent: number, prepayment = 20000) => ({
	leaseId,
	period,
	kind: 'rent' as const,
	baseRent,
	parkingRent: 0,
	operatingCostPrepayment: prepayment,
	heatingCostPrepayment: 0,
	amount: baseRent + prepayment
});

const months = (from: number, to: number) =>
	Array.from(
		{ length: to - from + 1 },
		(_, index) => `2025-${String(from + index).padStart(2, '0')}`
	);

function input(overrides: Partial<ProfitabilityInput> = {}): ProfitabilityInput {
	return {
		properties: [{ id: 'p', name: 'Haus' }],
		units: [
			{ id: 'u1', propertyId: 'p', name: 'EG', floorArea: 60 },
			{ id: 'u2', propertyId: 'p', name: 'OG', floorArea: 40 },
			{ id: 'g', propertyId: 'p', name: 'Garage', floorArea: null }
		],
		leases: [
			{
				id: 'a',
				label: 'EG · Haus',
				parties: [{ name: 'Anna A', joinedOn: null, leftOn: null }],
				unitId: 'u1',
				extraUnitIds: ['g'],
				startDate: '2020-01-01',
				ledgerStart: null,
				endDate: null
			},
			{
				id: 'b',
				label: 'OG · Haus',
				parties: [
					{ name: 'Bernd B', joinedOn: null, leftOn: '2025-09-30' },
					{ name: 'Clara C', joinedOn: '2025-10-01', leftOn: null },
					{ name: 'Future F', joinedOn: '2026-02-01', leftOn: null }
				],
				unitId: 'u2',
				extraUnitIds: [],
				startDate: '2025-07-01',
				ledgerStart: null,
				endDate: null
			},
			{
				id: 'old',
				label: 'OG · Haus',
				parties: [{ name: 'Olga O', joinedOn: null, leftOn: null }],
				unitId: 'u2',
				extraUnitIds: [],
				startDate: '2010-01-01',
				ledgerStart: null,
				endDate: '2024-12-31'
			}
		],
		charges: [
			...months(1, 12).map((period) => rent('a', period, 60000)),
			...months(7, 12).map((period) => rent('b', period, 50000)),
			{ ...rent('a', '2025-06', 0), kind: 'statement_balance', amount: 15000 },
			rent('a', '2024-12', 60000)
		],
		payments: [
			...months(1, 12).map((period) => ({ leaseId: 'a', date: `${period}-03`, amount: 80000 })),
			{ leaseId: 'a', date: '2025-07-10', amount: 15000 },
			...months(7, 9).map((period) => ({ leaseId: 'b', date: `${period}-03`, amount: 70000 }))
		],
		expenses: [
			// The property's own: 36,500 € over the year, shared by area and days.
			{
				date: '2025-03-01',
				amount: 3650000,
				category: 'association_fee',
				propertyId: 'p',
				unitId: null,
				description: 'Versicherung'
			},
			{
				date: '2025-08-01',
				amount: 200000,
				category: 'maintenance',
				propertyId: 'p',
				unitId: 'u2',
				description: 'Fenster'
			},
			// While the OG was empty: stays with the landlord.
			{
				date: '2025-03-01',
				amount: 90000,
				category: 'maintenance',
				propertyId: 'p',
				unitId: 'u2',
				description: 'Maler'
			},
			{
				date: '2025-05-01',
				amount: 999999,
				category: 'loan_payment',
				propertyId: 'p',
				unitId: null,
				description: 'Rate'
			},
			{
				date: '2025-05-01',
				amount: 5000,
				category: 'management',
				propertyId: null,
				unitId: null,
				description: 'Software'
			},
			{
				date: '2024-05-01',
				amount: 77777,
				category: 'maintenance',
				propertyId: 'p',
				unitId: 'u1',
				description: 'Vorjahr'
			}
		],
		balances: [
			{ leaseId: 'b', overdue: 210000, openSince: '2025-10' },
			{ leaseId: 'a', overdue: 0, openSince: null }
		],
		reminders: [
			{ leaseId: 'b', date: '2025-11-20' },
			{ leaseId: 'b', date: '2024-01-01' }
		],
		...overrides
	};
}

const range = { start: '2025-01-01', end: '2025-12-31' };

describe('leaseProfitability', () => {
	it('sets what each lease paid against its units and its share of the property', () => {
		const result = leaseProfitability(input(), { range, propertyId: null });
		expect(result.leases.map((lease) => lease.leaseId)).toEqual(['b', 'a']);
		const [b, a] = result.leases;
		expect(a).toMatchObject({
			tenants: [{ name: 'Anna A', joinedOn: null, leftOn: null }],
			units: ['EG', 'Garage'],
			floorArea: 60,
			days: 365,
			months: 12,
			baseRent: 720000,
			prepayments: 240000,
			statementResults: 15000,
			charged: 975000,
			received: 975000,
			collectionRate: 1,
			unitExpenses: 0,
			// 60 of 100 m² for the whole year; the garage has no area and carries nothing.
			propertyShare: 2190000,
			contribution: 975000 - 2190000,
			rentPerSqm: 1000,
			overdueToday: 0,
			reminders: 0
		});
		// Both tenants of the period are named with their days, the one joining later is not.
		expect(b.tenants.map((tenant) => tenant.name)).toEqual(['Bernd B', 'Clara C']);
		expect(b).toMatchObject({
			days: 184,
			months: 6,
			charged: 420000,
			received: 210000,
			collectionRate: 0.5,
			unitExpenses: 200000,
			// 40 of 100 m² for 184 of 365 days.
			propertyShare: Math.round((3650000 * 40 * 184) / (100 * 365)),
			overdueToday: 210000,
			overdueSince: '2025-10',
			reminders: 1,
			largestExpenses: [{ date: '2025-08-01', amount: 200000, description: 'Fenster' }]
		});
		expect(b.margin).toBeLessThan(a.margin!);
		expect(b.contribution).toBe(210000 - 200000 - b.propertyShare);
		expect(a.contributionPerSqm).toBe(Math.round(a.contributionPerMonth / 60));
		// The empty half year of the OG, its painter and the loan stay out of every lease.
		expect(result.unassignedPropertyExpenses).toBe(3650000 - a.propertyShare - b.propertyShare);
		expect(result.vacantUnitExpenses).toBe(90000);
		expect(result.financingExpenses).toBe(999999);
		expect(result.portfolioExpenses).toBe(5000);
		expect(result.totals.overdueToday).toBe(210000);
		expect(result.totalLeases).toBe(2);
		expect(result.truncated).toBeUndefined();
	});

	it('counts a lease entered later from its ledger start and leaves other properties out', () => {
		const base = input();
		const later = input({
			leases: base.leases.map((lease) =>
				lease.id === 'a' ? { ...lease, ledgerStart: '2025-07-01' } : lease
			)
		});
		const [, a] = leaseProfitability(later, { range, propertyId: null }).leases;
		expect(a.days).toBe(184);
		expect(leaseProfitability(base, { range, propertyId: 'other' }).leases).toEqual([]);
	});

	it('puts a lease charged nothing last and skips one of a unit not there', () => {
		const base = input();
		const result = leaseProfitability(
			input({
				leases: [
					...base.leases,
					{ ...base.leases[1], id: 'new', startDate: '2025-12-01', label: 'Neu' },
					{ ...base.leases[1], id: 'gone', unitId: 'missing' }
				],
				balances: []
			}),
			{ range, propertyId: 'p' }
		);
		expect(result.leases.map((lease) => lease.leaseId)).toEqual(['b', 'a', 'new']);
		expect(result.leases.at(-1)).toMatchObject({
			margin: null,
			collectionRate: null,
			overdueToday: 0
		});
		// With a property chosen, expenses of the whole portfolio are not counted.
		expect(result.portfolioExpenses).toBe(0);
	});

	it('shares the property equally when no unit has an area', () => {
		const result = leaseProfitability(
			input({
				units: input().units.map((unit) => ({ ...unit, floorArea: null }))
			}),
			{ range, propertyId: null }
		);
		const a = result.leases.find((lease) => lease.leaseId === 'a')!;
		// EG and garage: two of three units for the whole year.
		expect(a.propertyShare).toBe(2 * Math.round(3650000 / 3));
		expect(a.rentPerSqm).toBeNull();
		expect(a.contributionPerSqm).toBeNull();
	});

	it('slices multi-year property expenses by calendar year and supports activeOnly and limit', () => {
		// Property p2 only existed in 2025 with 100% occupancy; over a 2023–2025 range it must carry
		// 100% of its 2025 property expense, and an ended 2024 lease of p must carry 0% of p's 2025 expense.
		const multiRange = { start: '2023-01-01', end: '2025-12-31' };
		const result = leaseProfitability(
			{
				properties: [
					{ id: 'p1', name: 'Alt' },
					{ id: 'p2', name: 'Neu' }
				],
				units: [
					{ id: 'u1', propertyId: 'p1', name: 'W1', floorArea: 50 },
					{ id: 'u2', propertyId: 'p2', name: 'W2', floorArea: 50 }
				],
				leases: [
					{
						id: 'ended',
						label: 'W1 · Alt',
						parties: [{ name: 'Alt Mieter', joinedOn: null, leftOn: null }],
						unitId: 'u1',
						extraUnitIds: [],
						startDate: '2023-01-01',
						ledgerStart: null,
						endDate: '2024-12-31'
					},
					{
						id: 'newProp',
						label: 'W2 · Neu',
						parties: [{ name: 'Neu Mieter', joinedOn: null, leftOn: null }],
						unitId: 'u2',
						extraUnitIds: [],
						startDate: '2025-01-01',
						ledgerStart: null,
						endDate: null
					}
				],
				charges: [rent('ended', '2024-01', 60000), rent('newProp', '2025-01', 60000)],
				payments: [
					{ leaseId: 'ended', date: '2024-01-03', amount: 80000 },
					{ leaseId: 'newProp', date: '2025-01-03', amount: 80000 }
				],
				expenses: [
					{
						date: '2025-06-01',
						amount: 100000,
						category: 'maintenance',
						propertyId: 'p1',
						unitId: null,
						description: 'Dach 2025'
					},
					{
						date: '2025-06-01',
						amount: 50000,
						category: 'maintenance',
						propertyId: 'p2',
						unitId: null,
						description: 'Garten 2025'
					}
				],
				balances: [],
				reminders: []
			},
			{ range: multiRange, propertyId: null }
		);
		expect(result.leases.find((lease) => lease.leaseId === 'ended')?.propertyShare).toBe(0);
		expect(result.leases.find((lease) => lease.leaseId === 'newProp')?.propertyShare).toBe(50000);
		expect(result.unassignedPropertyExpenses).toBe(100000);

		const limited = leaseProfitability(input(), {
			range,
			propertyId: null,
			activeOnly: true,
			today: '2025-12-15',
			limit: 1
		});
		expect(limited.leases).toHaveLength(1);
		expect(limited.totalLeases).toBe(2);
		expect(limited.truncated).toBe(true);
	});
});
