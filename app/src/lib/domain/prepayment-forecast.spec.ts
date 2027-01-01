import { describe, expect, it } from 'vitest';
import { daysInclusive } from '../dates';
import {
	prepaymentBasis,
	projectPrepayments,
	type PrepaymentStatement
} from './prepayment-forecast';

const year = { start: '2025-01-01', end: '2025-12-31' };
const winter = { start: year.start, end: '2025-04-30' };
const summer = { start: '2025-06-01', end: '2025-08-31' };
const operating = { heating: false, betrkvItem: 1, amount: 120_00 };
const direct = { heating: true, betrkvItem: 4, amount: 636_00 };
const measured = (consumption: number, base = 0, hotWater = 0) => ({
	heating: true,
	betrkvItem: 6,
	amount: consumption + base + hotWater,
	heatingSplit: { consumption, hotWater }
});

function statement(period = winter, lines: PrepaymentStatement['lines'] = [measured(636_00)]) {
	return {
		period,
		occupancy: { ...period, days: daysInclusive(period.start, period.end) },
		lines
	};
}

describe('heating prepayment forecasts', () => {
	it.each([
		[winter, 636_00, 530],
		[{ start: '2025-05-01', end: '2025-08-31' }, 96_00, 80],
		[year, 1200_00, 1000],
		[{ start: '2024-01-01', end: '2024-12-31' }, 1200_00, 1000],
		[{ start: '2023-07-01', end: '2024-06-30' }, 1200_00, 1000]
	] as const)('scales just the consumption over %o', (range, cost, share) => {
		const basis = prepaymentBasis(statement(range, [measured(cost)]));
		expect(basis.heating?.degreeDays).toBe(share);
		expect(projectPrepayments(basis)).toMatchObject({ heating: 100_00, yearlyCosts: 1200_00 });
	});

	it('uses the occupied days, including partial months, in the statement’s twelve-month year', () => {
		const range = { start: '2024-01-16', end: '2024-02-29' };
		const lease = {
			...statement(range, [measured(240_00, 45_00, 90_00)]),
			period: { ...range, start: '2024-01-01' }
		};
		const basis = prepaymentBasis(lease);
		expect(basis.heating?.degreeDays).toBeCloseTo((170 * 16) / 31 + 150);
		expect(projectPrepayments(basis).breakdown).toMatchObject({
			yearlyConsumption: Math.round((240_00 * 1000) / ((170 * 16) / 31 + 150)),
			yearlyTimed: 1098_00
		});
	});

	it('groups separate water bills and base charges by time, even in summer', () => {
		const basis = prepaymentBasis(
			statement(summer, [{ ...direct, betrkvItem: 5, amount: 92_00 }, measured(0, 92_00, 92_00)])
		);
		expect(basis.heating).toMatchObject({ base: 92_00, hotWater: 184_00, consumption: 0 });
		expect(projectPrepayments(basis)).toMatchObject({ heating: 91_25, yearlyCosts: 1095_00 });
	});

	it('keeps a full year unchanged even when its two February fragments have different lengths', () => {
		const range = { start: '2024-02-15', end: '2025-02-14' };
		const basis = prepaymentBasis(statement(range, [measured(1200_00, 240_00, 120_00)]));
		expect(projectPrepayments(basis)).toMatchObject({
			heating: 130_00,
			breakdown: { yearlyConsumption: 1200_00, yearlyTimed: 360_00 }
		});
	});

	it('counts an unsplit full-year bill once alongside separate hot water', () => {
		const basis = prepaymentBasis(
			statement(year, [
				{ ...direct, amount: 900_00 },
				{ ...direct, betrkvItem: 5, amount: 300_00 }
			])
		);
		expect(basis.heating).toMatchObject({ unsplit: 900_00, hotWater: 300_00 });
		expect(projectPrepayments(basis)).toMatchObject({ heating: 100_00, yearlyCosts: 1200_00 });
	});

	it('rounds a half cent up even for partial months with fractional degree days', () => {
		const range = { start: '2025-03-24', end: '2025-05-28' };
		const basis = prepaymentBasis(statement(range, [measured(148422)]));
		// 148422 × 1000 ÷ ((8 × 130 + 28 × 40) / 31 + 80) = 991612.5 cents.
		const preview = projectPrepayments(basis, { priceChange: 1 });
		expect(preview.breakdown?.yearlyConsumption).toBe(991613);
		expect(preview.heating).toBe(82635);
	});

	it('keeps the operating proposal but withholds a total for low seasonal exposure or a few winter days', () => {
		for (const period of [summer, { start: year.start, end: '2025-01-27' }]) {
			const basis = prepaymentBasis(statement(period, [operating, measured(48_00)]));
			expect(projectPrepayments(basis, { priceChange: 100_00 })).toMatchObject({
				operating: expect.any(Number),
				heating: null,
				yearlyCosts: null,
				warning: expect.any(String)
			});
		}
		expect(
			projectPrepayments(prepaymentBasis(statement({ start: year.start, end: '2025-01-28' })))
				.heating
		).toBeGreaterThan(0);
	});

	it('requires the actual consumption part of a partial direct or old mixed bill', () => {
		const basis = prepaymentBasis(statement(winter, [direct, operating]));
		for (const consumption of [undefined, -1, 636_01, NaN]) {
			expect(projectPrepayments(basis, { consumption })).toMatchObject({
				operating: 30_42,
				heating: null,
				yearlyCosts: null,
				warning: expect.any(String)
			});
		}
		expect(projectPrepayments(basis, { consumption: 636_00 }).heating).toBe(100_00);
		expect(projectPrepayments(basis, { consumption: 516_00 }).breakdown?.yearlyTimed).toBe(365_00);
		expect(projectPrepayments(basis, { consumption: 0 }).breakdown?.seasonal).toBe(0);
		expect(projectPrepayments(prepaymentBasis(statement(year, [direct]))).heating).toBe(53_00);
	});

	it('applies only the confirmed annual change, preserves the source and rejects invalid values', () => {
		const basis = prepaymentBasis(statement());
		expect(projectPrepayments(basis, { priceChange: 120_00 }).heating).toBe(110_00);
		expect(projectPrepayments(basis, { priceChange: -60_00 }).heating).toBe(95_00);
		expect(projectPrepayments(basis, { priceChange: 6 }).heating).toBe(100_01);
		for (const priceChange of [-1200_00, NaN, Number.MAX_SAFE_INTEGER]) {
			expect(projectPrepayments(basis, { priceChange }).heating).toBeNull();
		}
		const limit = 999_999_999_999 * 12 - 1200_00;
		expect(projectPrepayments(basis, { priceChange: limit + 5 }).heating).toBe(999_999_999_999);
		expect(projectPrepayments(basis, { priceChange: limit + 6 }).warning).toContain(
			'überschreitet'
		);
		expect(projectPrepayments(basis).heating).toBe(100_00);
	});

	it('avoids extrapolating missing, invalid or net-negative components', () => {
		for (const lines of [[operating], [measured(0)], [measured(-1, 100_00)]]) {
			expect(projectPrepayments(prepaymentBasis(statement(winter, lines)))).toMatchObject({
				heating: null,
				warning: expect.any(String)
			});
		}
		const invalid = statement();
		invalid.occupancy.days = 0;
		expect(projectPrepayments(prepaymentBasis(invalid)).yearlyCosts).toBeNull();
	});
});
