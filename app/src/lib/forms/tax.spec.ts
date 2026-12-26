import { describe, expect, it } from 'vitest';
import { formDataOf } from './fields';
import {
	parseDepreciation,
	parseLoanInterest,
	parseRentalShare,
	parseSelfUse,
	parseTreatment
} from './tax';

describe('allocation forms', () => {
	it('accepts a single day or open-ended use and rejects invalid intervals', () => {
		const period = { unitId: 'u', startDate: '2024-02-29' };
		expect(parseSelfUse(formDataOf(period))).toMatchObject({
			ok: true,
			data: { ...period, id: null, endDate: null }
		});
		expect(parseSelfUse(formDataOf({ ...period, endDate: period.startDate })).ok).toBe(true);
		expect(parseSelfUse(formDataOf({ ...period, endDate: '2024-02-28' }))).toMatchObject({
			errors: { endDate: expect.any(String) }
		});
		expect(parseSelfUse(formDataOf({ startDate: '2025-02-29' })).ok).toBe(false);
	});

	it('distinguishes automatic, private and manual shares and prevents accidental rounding', () => {
		const parse = (rentalShare: string) =>
			parseRentalShare(formDataOf({ year: '2025', rentalShare }));
		expect(parse('')).toMatchObject({ data: { rentalShare: null } });
		expect(parse('0')).toMatchObject({ data: { rentalShare: 0 } });
		expect(parse('75,25')).toMatchObject({ data: { rentalShare: 75.25 } });
		for (const share of ['-1', '101', '0,001', '3e1', '1.2,3']) expect(parse(share).ok).toBe(false);
	});

	it('requires two to five full years and an early end strictly before the last instalment', () => {
		const form = { kind: 'expense', id: 'e', year: '2025' };
		const parse = (years: string, end = '', share = '') =>
			parseTreatment(
				formDataOf({
					...form,
					maintenanceYears: years,
					maintenanceEndYear: end,
					rentalShare: share
				})
			);
		expect(parse('')).toMatchObject({ data: { maintenanceYears: null, maintenanceEndYear: null } });
		expect(parse('5', '2028', '66,67')).toMatchObject({
			data: { maintenanceYears: 5, maintenanceEndYear: 2028, rentalShare: 66.67 }
		});
		for (const years of ['1', '2.5', '6']) expect(parse(years).ok).toBe(false);
		for (const end of ['2024', '2027', '2028']) expect(parse('3', end).ok).toBe(false);
		expect(parse('', '2025').ok).toBe(false);
		expect(parse('2', '', '0').ok).toBe(false);
	});
});

describe('parseDepreciation', () => {
	it('reads the four figures with German decimals', () => {
		const result = parseDepreciation(
			formDataOf({
				acquisitionDate: '2020-04-15',
				acquisitionCost: '412.500,00',
				buildingShare: '72,5',
				depreciationRate: '2'
			})
		);
		expect(result).toEqual({
			ok: true,
			data: {
				acquisitionDate: '2020-04-15',
				acquisitionCost: 412_500_00,
				buildingShare: 72.5,
				depreciationRate: 2
			}
		});
	});

	it('takes four empty fields as no AfA, but refuses some of them', () => {
		expect(parseDepreciation(formDataOf({}))).toMatchObject({
			ok: true,
			data: { acquisitionDate: null, acquisitionCost: null }
		});
		const partial = parseDepreciation(
			formDataOf({ acquisitionCost: '100.000,00', buildingShare: '120' })
		);
		expect(partial.ok).toBe(false);
		if (partial.ok) return;
		expect(Object.keys(partial.errors).sort()).toEqual([
			'acquisitionDate',
			'buildingShare',
			'depreciationRate'
		]);
	});

	it('takes the Kaufdatum alone, for the vacancy, but not the AfA figures without it', () => {
		expect(parseDepreciation(formDataOf({ acquisitionDate: '2026-01-01' }))).toEqual({
			ok: true,
			data: {
				acquisitionDate: '2026-01-01',
				acquisitionCost: null,
				buildingShare: null,
				depreciationRate: null
			}
		});
		const withoutDate = parseDepreciation(
			formDataOf({ acquisitionCost: '100.000,00', buildingShare: '80', depreciationRate: '2' })
		);
		expect(withoutDate.ok).toBe(false);
		if (withoutDate.ok) return;
		expect(Object.keys(withoutDate.errors)).toEqual(['acquisitionDate']);
	});

	it('keeps the Anschaffungskosten of the Rendite with the Kaufdatum alone', () => {
		expect(
			parseDepreciation(
				formDataOf({ acquisitionDate: '2026-01-01', acquisitionCost: '250.000,00' })
			)
		).toMatchObject({ ok: true, data: { acquisitionCost: 250_000_00, buildingShare: null } });
		expect(parseDepreciation(formDataOf({ acquisitionCost: '250.000,00' })).ok).toBe(true);
		expect(
			parseDepreciation(formDataOf({ acquisitionDate: '2026-01-01', depreciationRate: '2' })).ok
		).toBe(false);
	});
});

describe('parseLoanInterest', () => {
	it('reads the year and an optional amount', () => {
		expect(parseLoanInterest(formDataOf({ year: '2025', loanInterest: '1.234,56' }))).toEqual({
			ok: true,
			data: { year: 2025, loanInterest: 1_234_56 }
		});
		expect(parseLoanInterest(formDataOf({ year: '2025', loanInterest: '' }))).toMatchObject({
			data: { loanInterest: null }
		});
		expect(parseLoanInterest(formDataOf({ year: 'x' })).ok).toBe(false);
	});
});
