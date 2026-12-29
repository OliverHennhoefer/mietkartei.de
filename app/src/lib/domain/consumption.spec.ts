import { describe, expect, it } from 'vitest';
import {
	estimatedReadings,
	interimReadings,
	meterConsumption,
	readingNear,
	readingsDecrease,
	unitConsumption,
	valueAt,
	type Meter,
	type Reading
} from './consumption';

const reading = (readAt: string, value: number, estimated = false): Reading => ({
	readAt,
	value,
	estimated
});

const meter = (overrides: Partial<Meter> = {}): Meter => ({
	id: 'm1',
	unitId: 'u1',
	kind: 'heat',
	unit: 'kWh',
	installedAt: null,
	removedAt: null,
	readings: [reading('2024-12-31', 1000), reading('2025-06-30', 1600), reading('2025-12-31', 2000)],
	...overrides
});

describe('readingNear', () => {
	it('uses a reading within three days of the date, the nearest first', () => {
		const readings = [reading('2025-06-28', 10), reading('2025-07-02', 20)];
		expect(readingNear(readings, '2025-06-30')?.value).toBe(10);
		expect(readingNear(readings, '2025-07-01')?.value).toBe(20);
		expect(readingNear(readings, '2025-07-05')?.value).toBe(20);
		expect(readingNear(readings, '2025-07-06')).toBeUndefined();
	});

	it('prefers the earlier reading on a tie', () => {
		const readings = [reading('2025-06-29', 10), reading('2025-07-01', 20)];
		expect(readingNear(readings, '2025-06-30')?.value).toBe(10);
	});
});

describe('valueAt', () => {
	const readings = [reading('2025-01-01', 100), reading('2025-12-31', 464)];

	it('interpolates linearly between the readings around the date', () => {
		// 364 units over 364 days: one per day; 2025-07-01 is day 181.
		expect(valueAt(readings, '2025-07-01')).toEqual({
			value: 281,
			estimated: false,
			exact: false
		});
	});

	it('returns the exact reading near the date', () => {
		expect(valueAt(readings, '2025-01-03')).toEqual({
			value: 100,
			estimated: false,
			exact: true,
			readAt: '2025-01-01'
		});
	});

	it('is undefined outside the readings', () => {
		expect(valueAt(readings, '2024-12-01')).toBeUndefined();
		expect(valueAt(readings, '2026-02-01')).toBeUndefined();
		expect(valueAt([], '2025-01-01')).toBeUndefined();
	});

	it('marks an interpolation from an estimated reading', () => {
		const estimated = [reading('2025-01-01', 0), reading('2025-12-31', 365, true)];
		expect(valueAt(estimated, '2025-07-01')?.estimated).toBe(true);
	});
});

describe('estimatedReadings', () => {
	it('keeps only estimates used to interpolate or read the period bounds, in time order', () => {
		const period = { start: '2025-01-01', end: '2025-12-31' };
		const earlier = reading('2024-12-20', 900, true);
		const later = reading('2025-12-30', 1900, true);
		const m = meter({
			readings: [later, reading('2025-06-30', 1600, true), reading('2025-01-05', 980), earlier]
		});
		expect(estimatedReadings(m, period)).toEqual([earlier, later]);
		expect(estimatedReadings({ ...m, removedAt: '2024-12-31' }, period)).toEqual([]);
	});
});

describe('meterConsumption', () => {
	it('shares the interpolated closing value with the new year after a Monday reading', () => {
		const continuous = meter({
			readings: [
				reading('2026-01-01', 1000),
				reading('2027-01-04', 8360),
				reading('2027-12-31', 15660)
			]
		});
		const before = meterConsumption(continuous, '2026-01-01', '2026-12-31');
		const after = meterConsumption(continuous, '2027-01-01', '2027-12-31');
		expect(before).toMatchObject({ value: 7280, exact: false });
		expect(after).toMatchObject({ value: 7380, exact: false });
		expect(before.value + after.value).toBe(15660 - 1000);
		expect(
			meterConsumption({ ...continuous, installedAt: '2027-01-01' }, '2027-01-01', '2027-12-31')
				.value
		).toBe(7300);
	});

	it('reads the difference between the values on the two dates, with the three-day rule', () => {
		// The reading of 31 December 2024 stands in for 1 January: 2000 − 1000.
		expect(meterConsumption(meter(), '2025-01-01', '2025-12-31')).toEqual({
			value: 1000,
			estimated: false,
			exact: true,
			missing: false
		});
		// The Zwischenablesung of 30 June also serves 1 July: 1600 − 1000 and 2000 − 1600.
		expect(meterConsumption(meter(), '2025-01-01', '2025-07-01').value).toBe(600);
		expect(meterConsumption(meter(), '2025-07-01', '2025-12-31').value).toBe(400);
	});

	it('clips to the meter lifetime', () => {
		// Removed on 30 June with a final reading: only the first half counts.
		const old = meter({ removedAt: '2025-06-30' });
		expect(meterConsumption(old, '2025-01-01', '2025-12-31')).toMatchObject({
			value: 600,
			exact: true
		});
		// Installed on 30 June: only the second half.
		const replacement = meter({
			installedAt: '2025-06-30',
			readings: [reading('2025-06-30', 0), reading('2025-12-31', 400)]
		});
		expect(meterConsumption(replacement, '2025-01-01', '2025-12-31').value).toBe(400);
		// Not in service in the range at all.
		expect(meterConsumption(old, '2025-08-01', '2025-12-31')).toMatchObject({
			value: 0,
			missing: false
		});
	});

	it('reports a missing value when a bound has no readings around it', () => {
		const partial = meter({ readings: [reading('2025-01-01', 0)] });
		expect(meterConsumption(partial, '2025-01-01', '2025-12-31')).toEqual({
			value: 0,
			estimated: false,
			exact: false,
			missing: true
		});
	});

	it('propagates the estimated flag', () => {
		const estimated = meter({
			readings: [reading('2025-01-01', 0), reading('2025-12-31', 500, true)]
		});
		expect(meterConsumption(estimated, '2025-01-01', '2025-12-31')).toMatchObject({
			value: 500,
			estimated: true
		});
	});
});

describe('unitConsumption', () => {
	it('sums the meters of a unit and lists the ones without a value', () => {
		const second = meter({
			id: 'm2',
			readings: [reading('2025-01-01', 0), reading('2025-12-31', 50, true)]
		});
		const broken = meter({ id: 'm3', readings: [] });
		expect(unitConsumption([meter(), second, broken], '2025-01-01', '2025-12-31')).toEqual({
			value: 1050,
			estimatedMeterIds: ['m2'],
			missingMeterIds: ['m3'],
			decreasingMeterIds: [],
			unit: 'kWh'
		});
		expect(unitConsumption([], '2025-01-01', '2025-12-31')).toEqual({
			value: 0,
			estimatedMeterIds: [],
			missingMeterIds: [],
			decreasingMeterIds: [],
			unit: ''
		});
	});
});

describe('readingsDecrease', () => {
	it('finds a reading lower than the one before it within the period or around its bounds', () => {
		const typo = meter({ readings: [reading('2025-01-01', 1000), reading('2025-12-31', 100)] });
		expect(readingsDecrease(typo, '2025-01-01', '2025-12-31')).toBe(true);
		expect(meterConsumption(typo, '2025-01-01', '2025-12-31').value).toBe(-900);
		// A dip in the middle of the period counts even when the end is higher again.
		const dip = meter({
			readings: [
				reading('2025-01-01', 1000),
				reading('2025-06-30', 900),
				reading('2025-12-31', 2000)
			]
		});
		expect(readingsDecrease(dip, '2025-01-01', '2025-12-31')).toBe(true);
		expect(readingsDecrease(meter(), '2025-01-01', '2025-12-31')).toBe(false);
		// A decrease after the reading closing the period does not touch it.
		const later = meter({
			readings: [reading('2025-01-01', 100), reading('2025-12-31', 200), reading('2026-10-01', 150)]
		});
		expect(readingsDecrease(later, '2025-01-01', '2025-12-31')).toBe(false);
		// Interpolated bounds rest on the readings around them.
		const around = meter({
			readings: [reading('2024-12-01', 100), reading('2025-06-30', 50), reading('2026-01-31', 300)]
		});
		expect(readingsDecrease(around, '2025-01-01', '2025-12-31')).toBe(true);
	});

	it('ignores readings far outside the period and outside the meter lifetime', () => {
		const earlier = meter({
			readings: [
				reading('2023-01-01', 5000),
				reading('2023-12-31', 10),
				reading('2025-01-01', 20),
				reading('2025-12-31', 30)
			]
		});
		expect(readingsDecrease(earlier, '2025-01-01', '2025-12-31')).toBe(false);
		expect(readingsDecrease(earlier, '2023-01-01', '2023-12-31')).toBe(true);
		const removed = meter({
			removedAt: '2024-06-30',
			readings: [reading('2024-01-01', 0), reading('2024-06-30', 50), reading('2025-12-31', 0)]
		});
		expect(readingsDecrease(removed, '2025-01-01', '2025-12-31')).toBe(false);
	});
});

describe('interimReadings', () => {
	it('needs a reading near the date on every meter in service', () => {
		const change = ['2025-07-01'];
		expect(interimReadings([meter()], change)).toEqual({ complete: true, missing: [] });
		const withoutInterim = meter({
			id: 'm2',
			readings: [reading('2025-01-01', 0), reading('2025-12-31', 1)]
		});
		expect(interimReadings([meter(), withoutInterim], change)).toEqual({
			complete: false,
			missing: [withoutInterim]
		});
		expect(interimReadings([withoutInterim], ['2025-07-01', '2025-08-01']).missing).toEqual([
			withoutInterim
		]);
		// A meter removed before the date does not need one.
		const removed = meter({ ...withoutInterim, removedAt: '2025-03-31' });
		expect(interimReadings([meter(), removed], change)).toEqual({ complete: true, missing: [] });
		expect(interimReadings([removed], change)).toEqual({ complete: false, missing: [] });
	});
});
