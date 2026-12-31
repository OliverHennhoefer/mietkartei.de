import { describe, expect, it } from 'vitest';
import {
	applyCategoryDefaults,
	defaultCostPeriod,
	defaultTaxRelief,
	defaultMeterUnit,
	filterYears,
	repeatDescription,
	sumByCategory,
	unitAmountsSummary
} from './operating-costs';

describe('defaultMeterUnit', () => {
	it('measures water in cubic metres and energy in kilowatt hours', () => {
		expect(defaultMeterUnit('cold_water')).toBe('m³');
		expect(defaultMeterUnit('hot_water')).toBe('m³');
		expect(defaultMeterUnit('heat')).toBe('kWh');
		expect(defaultMeterUnit('gas')).toBe('kWh');
		expect(defaultMeterUnit('electricity')).toBe('kWh');
	});
});

describe('repeatDescription', () => {
	it.each([
		['Wartung 2024/25', 'Wartung 2025/26'],
		['Wartung 2024/2025', 'Wartung 2025/2026'],
		['Wartung (2024 / 25)', 'Wartung (2025 / 26)'],
		['Wartung 2024–2025', 'Wartung 2025–2026'],
		['Wartung 2024-25 und Miete 2024', 'Wartung 2025-26 und Miete 2025']
	])('moves the full period in %s', (title, expected) => {
		expect(repeatDescription(title, '2024-04-01', 2025)).toBe(expected);
	});

	it('keeps the short year at a century boundary', () => {
		expect(repeatDescription('Wartung 1998/99', '1998-04-01', 1999)).toBe('Wartung 1999/00');
	});

	it.each([
		'Nr. 120240',
		'RE-2024-001',
		'RG 2024/25',
		'RE 2024-2025',
		'2024/25000',
		'2024/25/123',
		'2024/2025-45',
		'Rechnungsnr. 2024/25',
		'Rechnungsnummer 2024/2025',
		'Nr. 2024',
		'2024/27',
		'2024-12-01',
		'2023/2024'
	])('leaves identifiers and unrelated dates such as %s intact', (identifier) => {
		expect(repeatDescription(identifier + ' · Wartung 2024', '2024-04-01', 2025)).toBe(
			identifier + ' · Wartung 2025'
		);
	});
});

describe('defaultCostPeriod', () => {
	it('takes the calendar year of the invoice date', () => {
		expect(defaultCostPeriod('2025-03-14', '2026-10-20')).toEqual({
			periodStart: '2025-01-01',
			periodEnd: '2025-12-31'
		});
	});

	it('falls back to the last calendar year without an invoice date', () => {
		expect(defaultCostPeriod(null, '2026-10-20')).toEqual({
			periodStart: '2025-01-01',
			periodEnd: '2025-12-31'
		});
	});
});

describe('filterYears', () => {
	it('adds the current year, drops duplicates and sorts newest first', () => {
		expect(filterYears([2024, 2025, 2024], 2026)).toEqual([2026, 2025, 2024]);
		expect(filterYears([2026, 2023], 2026)).toEqual([2026, 2023]);
		expect(filterYears([], 2026)).toEqual([2026]);
	});
});

describe('unitAmountsSummary', () => {
	it('sums the amounts and shows what is left against the item: 400 + 350 of 900 € → 150 € left', () => {
		expect(unitAmountsSummary([40000, 35000], 90000)).toEqual({ sum: 75000, difference: 15000 });
		expect(unitAmountsSummary([], 90000)).toEqual({ sum: 0, difference: 90000 });
		expect(unitAmountsSummary([50000, 50000], 90000)).toEqual({ sum: 100000, difference: -10000 });
	});
});

describe('applyCategoryDefaults', () => {
	const category = { allocationKeyId: 'key-area', billingCircleId: 'circle-house' };
	const choice = {
		allocationKeyId: null,
		billingCircleId: null,
		circleFromCategory: true,
		fuel: 'gas',
		fuelKwh: 25000,
		co2Kg: null,
		description: 'Gas 2025'
	};

	it('takes the key and circle of the category and the kg from the kWh', () => {
		expect(applyCategoryDefaults(choice, category)).toEqual({
			...choice,
			allocationKeyId: 'key-area',
			billingCircleId: 'circle-house',
			co2Kg: 5025
		});
	});

	it('keeps what the form chose: own key, no circle, printed kg', () => {
		const own = {
			...choice,
			allocationKeyId: 'key-persons',
			circleFromCategory: false,
			co2Kg: 5100
		};
		expect(applyCategoryDefaults(own, category)).toEqual({
			...own,
			billingCircleId: null,
			co2Kg: 5100
		});
	});

	it('has no result when neither the form nor the category names a key', () => {
		expect(applyCategoryDefaults(choice, { allocationKeyId: null, billingCircleId: null })).toBe(
			undefined
		);
	});
});

describe('sumByCategory', () => {
	it('sums per category in the order of first appearance: 1.200 + 300 Grundsteuer, 600 Müll', () => {
		expect(
			sumByCategory([
				{ categoryName: 'Grundsteuer', amount: 120000 },
				{ categoryName: 'Müll', amount: 60000 },
				{ categoryName: 'Grundsteuer', amount: 30000 }
			])
		).toEqual([
			{ categoryName: 'Grundsteuer', total: 150000, count: 2 },
			{ categoryName: 'Müll', total: 60000, count: 1 }
		]);
		expect(sumByCategory([])).toEqual([]);
	});
});

describe('defaultTaxRelief', () => {
	it('suggests the § 35a kind of a Kostenart by its BetrKV item', () => {
		expect([9, 10, 14].map(defaultTaxRelief)).toEqual([
			'household_service',
			'household_service',
			'household_service'
		]);
		expect([7, 12].map(defaultTaxRelief)).toEqual(['craftsman', 'craftsman']);
		expect([1, 4, 13, null].map(defaultTaxRelief)).toEqual([null, null, null, null]);
	});
});
