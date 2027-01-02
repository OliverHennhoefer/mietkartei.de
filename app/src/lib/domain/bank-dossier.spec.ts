import { describe, expect, it } from 'vitest';
import { bankDossierReport, type BankDossier } from './bank-dossier';

const populated: BankDossier = {
	generatedAt: '2027-01-02',
	landlord: 'Anna Vermieter, Hauptstr. 1, 10115 Berlin',
	scopeLabel: 'Gesamtbestand',
	rangeStart: '2026-02-01',
	rangeEnd: '2027-01-02',
	kpis: {
		propertyCount: 1,
		unitCount: 2,
		totalArea: 145,
		monthlyBaseRent: 180000,
		annualBaseRent: 2160000,
		vacancyRate: 0.05,
		occupancyRate: 0.95,
		totalArrears: 25000,
		totalFinancingVolume: 30000000,
		estimatedRemainingDebt: 26000000,
		annualCashflow: 480000,
		acquisitionCounted: 1,
		grossYield: 0.048,
		netYield: 0.036
	},
	properties: [
		{
			id: 'p1',
			name: 'Lindenstraße 12',
			address: 'Lindenstraße 12, 10115 Berlin',
			kind: 'building',
			unitCount: 2,
			floorArea: 145,
			acquisitionCost: 45000000,
			annualBaseRent: 2160000
		}
	],
	rentRoll: [
		{
			leaseId: 'l1',
			propertyName: 'Lindenstraße 12',
			unitName: 'EG links',
			tenants: 'Max Müller',
			startDate: '2024-01-01',
			baseRent: 95000,
			prepayments: 20000,
			warmRent: 115000,
			overdue: 25000,
			instalmentReview: false
		},
		{
			leaseId: 'l2',
			propertyName: 'Lindenstraße 12',
			unitName: 'OG rechts',
			tenants: 'Lisa Weber',
			startDate: '2025-05-01',
			baseRent: 85000,
			prepayments: 18000,
			warmRent: 103000,
			overdue: 0,
			instalmentReview: false
		}
	],
	loans: [
		{
			propertyName: 'Lindenstraße 12',
			bank: 'Sparkasse',
			principal: 30000000,
			annualRate: 3.45,
			payment: 145000,
			fixedUntilDate: '2034-01-01',
			remainingBalance: 26000000,
			status: 'active'
		}
	]
};

describe('bankDossierReport', () => {
	it('builds all four sections with formatted KPIs, portfolio totals, rent roll, and loan schedule', () => {
		const report = bankDossierReport(populated);
		expect(report.title).toContain('Bankmappe');
		expect(report.subtitle[0]).toContain('Anna Vermieter');
		expect(report.subtitle[1]).toContain('02.01.2027');

		const tables = report.blocks.flatMap((block) => ('table' in block ? [block.table] : []));
		expect(tables).toHaveLength(4);
		expect(tables[0].title).toContain('Kennzahlen');
		expect(tables[1].title).toContain('Objektportfolio');
		expect(tables[2].title).toContain('Mieterliste');
		expect(tables[2].rows[0][6]).toContain('Rückstand');
		expect(tables[2].rows[1][6]).toBe('ausgeglichen');
		expect(tables[3].title).toContain('Darlehensspiegel');
		expect(tables[3].footer?.[5]).toContain('260.000,00');
	});

	it('handles empty portfolios and unknown values cleanly', () => {
		const empty: BankDossier = {
			...populated,
			landlord: '',
			kpis: {
				...populated.kpis,
				propertyCount: 0,
				unitCount: 0,
				totalArea: 0,
				vacancyRate: null,
				occupancyRate: null,
				estimatedRemainingDebt: null,
				grossYield: null,
				netYield: null
			},
			properties: [],
			rentRoll: [],
			loans: []
		};
		const report = bankDossierReport(empty);
		expect(report.blocks.length).toBeGreaterThanOrEqual(4);
		const text = JSON.stringify(report.blocks);
		expect(text).toContain('Noch keine Objekte');
		expect(text).toContain('Keine laufenden Mietverträge');
		expect(text).toContain('Keine einzelnen Darlehen');
	});

	it('handles instalment review, missing acquisition/area values, refinanced loan footer, and zero arrears total', () => {
		const report = bankDossierReport({
			...populated,
			kpis: {
				...populated.kpis,
				propertyCount: 2,
				acquisitionCounted: 1,
				totalArea: 0,
				totalArrears: 0,
				estimatedRemainingDebt: 15000000
			},
			properties: [{ ...populated.properties[0], floorArea: 0, acquisitionCost: null }],
			rentRoll: [{ ...populated.rentRoll[0], overdue: 0, instalmentReview: true }],
			loans: [
				{ ...populated.loans[0], payment: 90000, remainingBalance: null, status: 'refinanced' },
				{ ...populated.loans[0], payment: 80000, remainingBalance: 15000000, status: 'active' }
			]
		});
		const tables = report.blocks.flatMap((block) => ('table' in block ? [block.table] : []));
		expect(tables[0].rows.some((r) => r[0].includes('1 von 2 Objekten mit Kaufpreis'))).toBe(true);
		expect(tables[1].rows[0][4]).toBe('–');
		expect(tables[1].footer?.[4]).toBe('–');
		expect(tables[1].footer?.[5]).toBe('–');
		expect(tables[2].rows[0][6]).toContain('vorläufig');
		expect(tables[2].footer?.[6]).toBe('ausgeglichen');
		expect(tables[3].footer?.[0]).toBe('Summe (aktiv)');
		expect(tables[3].footer?.[3]).toContain('800,00');
		expect(tables[3].footer?.[5]).toContain('150.000,00');
	});
});
