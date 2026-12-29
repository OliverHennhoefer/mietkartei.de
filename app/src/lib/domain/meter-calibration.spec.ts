import { describe, expect, it } from 'vitest';
import { calibrationDeadline } from './meter-calibration';

const today = '2026-10-20';
const meter = {
	kind: 'hot_water',
	unit: 'm³',
	calibrationYear: 2022,
	calibrationDueDate: null,
	installedAt: '2024-06-05',
	removedAt: null
};

describe('regular Eichfrist under § 34 MessEV and Anlage 7 from 3 November 2021', () => {
	it.each([
		['cold_water', 'm³', 2022, '2028-12-31'],
		['cold_water', 'm3', 2023, '2029-12-31'],
		['hot_water', 'm³', 2024, '2030-12-31'],
		['heat', 'kWh', 2022, '2028-12-31'],
		['heat', 'MWh', 2026, '2032-12-31']
	] as const)(
		'uses the confirmed start for %s in %s from %i',
		(kind, unit, calibrationYear, date) => {
			expect(calibrationDeadline({ ...meter, kind, unit, calibrationYear }, today)).toEqual({
				date,
				suggested: true,
				active: true
			});
		}
	);

	it('never derives a start from installation or applies the current rule to an ambiguous year', () => {
		for (const calibrationYear of [null, 2019, 2021, 2022.5, 2027]) {
			expect(calibrationDeadline({ ...meter, calibrationYear }, today)).toBeNull();
		}
	});

	it.each([
		['heat', 'Einheiten'],
		['heat', 'HKV'],
		['heat', ''],
		['heat', 'kW'],
		['cold_water', 'kWh'],
		['hot_water', 'm²'],
		['gas', 'm³'],
		['electricity', 'kWh'],
		['other', 'm³']
	])('makes no suggestion for %s in %s', (kind, unit) => {
		expect(calibrationDeadline({ ...meter, kind, unit }, today)).toBeNull();
	});

	it('uses an individual date verbatim, including an early end or a documented extension', () => {
		for (const date of ['2025-03-16', '2032-02-29']) {
			expect(calibrationDeadline({ ...meter, calibrationDueDate: date }, today)).toEqual({
				date,
				suggested: false,
				active: true
			});
		}
		expect(calibrationDeadline({ ...meter, calibrationDueDate: '2031-02-29' }, today)).toBeNull();
	});

	it('keeps the end on file but drops the reminder outside service or on timely replacement', () => {
		for (const changes of [
			{ installedAt: '2026-10-21' },
			{ removedAt: '2026-10-20', calibrationDueDate: '2026-10-19' },
			{ removedAt: '2027-01-03' },
			{ removedAt: '2028-12-31' }
		]) {
			expect(calibrationDeadline({ ...meter, ...changes }, today)?.active).toBe(false);
		}
		expect(calibrationDeadline({ ...meter, removedAt: '2029-01-01' }, today)?.active).toBe(true);
	});
});
