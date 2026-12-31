import { describe, expect, it } from 'vitest';
import {
	addDays,
	addMonths,
	addMonthsToMonth,
	dayOf,
	daysBetween,
	daysInclusive,
	dueIn,
	formatDate,
	formatDateTime,
	formatMonth,
	isIsoDate,
	isIsoMonth,
	lastOfMonth,
	monthsInRange,
	overlap,
	overlapDays,
	parseGermanDate,
	today
} from './dates';

describe('validation', () => {
	it('accepts real dates only', () => {
		expect(isIsoDate('2026-02-28')).toBe(true);
		expect(isIsoDate('2024-02-29')).toBe(true);
		expect(isIsoDate('2026-02-29')).toBe(false);
		expect(isIsoDate('2026-13-01')).toBe(false);
		expect(isIsoDate('26-01-01')).toBe(false);
		expect(isIsoMonth('2026-12')).toBe(true);
		expect(isIsoMonth('2026-00')).toBe(false);
	});

	it('refuses years outside 1900 to 2100', () => {
		expect(isIsoDate('1900-01-01')).toBe(true);
		expect(isIsoDate('2100-12-31')).toBe(true);
		expect(isIsoDate('0001-01-01')).toBe(false);
		expect(isIsoDate('9999-12-31')).toBe(false);
		expect(isIsoMonth('1899-12')).toBe(false);
		expect(isIsoMonth('2101-01')).toBe(false);
	});
});

describe('arithmetic', () => {
	it('adds days and months across boundaries', () => {
		expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
		expect(addDays('2026-03-01', -1)).toBe('2026-02-28');
		expect(addMonths('2026-01-31', 1)).toBe('2026-02-28');
		expect(addMonths('2026-11-15', 2)).toBe('2027-01-15');
		expect(addMonths('2026-01-15', -1)).toBe('2025-12-15');
		expect(addMonthsToMonth('2026-11', 3)).toBe('2027-02');
		expect(addMonthsToMonth('2026-01', -1)).toBe('2025-12');
	});

	it('finds the last day of a month', () => {
		expect(lastOfMonth('2026-02')).toBe('2026-02-28');
		expect(lastOfMonth('2024-02')).toBe('2024-02-29');
		expect(lastOfMonth('2026-12')).toBe('2026-12-31');
	});

	it('counts days', () => {
		expect(daysBetween('2026-01-01', '2026-01-01')).toBe(0);
		expect(daysBetween('2026-01-01', '2026-12-31')).toBe(364);
		expect(daysInclusive('2026-01-01', '2026-12-31')).toBe(365);
		expect(daysInclusive('2024-01-01', '2024-12-31')).toBe(366);
		expect(daysInclusive('2026-02-02', '2026-02-01')).toBe(0);
	});

	it('computes overlaps of closed ranges', () => {
		const year = { start: '2026-01-01', end: '2026-12-31' };
		expect(overlap(year, { start: '2025-10-01', end: '2026-03-15' })).toEqual({
			start: '2026-01-01',
			end: '2026-03-15'
		});
		expect(overlap(year, { start: '2027-01-01', end: '2027-01-02' })).toBeUndefined();
		expect(overlapDays(year, { start: '2026-07-01', end: '2027-06-30' })).toBe(184);
		expect(overlapDays(year, { start: '2025-01-01', end: '2025-12-31' })).toBe(0);
	});

	it('lists months', () => {
		expect(monthsInRange('2026-11', '2027-02')).toEqual([
			'2026-11',
			'2026-12',
			'2027-01',
			'2027-02'
		]);
		expect(monthsInRange('2026-03', '2026-02')).toEqual([]);
	});
});

describe('formatting', () => {
	it('uses German formats', () => {
		expect(formatDate('2026-03-05')).toBe('05.03.2026');
		expect(() => formatDate('05.03.2026')).toThrow();
		expect(formatMonth('2026-03')).toBe('März 2026');
		// Summer time: UTC+2; winter time: UTC+1.
		expect(formatDateTime(new Date('2026-10-20T10:00:00Z'))).toBe('20.10.2026, 12:00');
		expect(formatDateTime(new Date('2026-12-31T23:30:00Z'))).toBe('01.01.2027, 00:30');
	});
});

describe('German dates', () => {
	it('parses German dates and leaves ISO dates alone', () => {
		expect(parseGermanDate('31.12.2026')).toBe('2026-12-31');
		expect(parseGermanDate('1.2.26')).toBe('2026-02-01');
		expect(parseGermanDate(' 05.03.2026 ')).toBe('2026-03-05');
		expect(parseGermanDate('2026-03-05')).toBe('2026-03-05');
		expect(parseGermanDate('31.02.2026')).toBeUndefined();
		expect(parseGermanDate('Buchungstag')).toBeUndefined();
	});
});

describe('today', () => {
	it('returns today as an ISO date', () => {
		expect(today()).toMatch(/^\d{4}-\d{2}-\d{2}$/);
	});

	it('takes the calendar day of a timestamp in Berlin, not in UTC', () => {
		// 00:30 on 15 March in Berlin (CET, UTC+1) is 23:30 on 14 March in UTC.
		expect(dayOf(new Date('2026-03-14T23:30:00Z'))).toBe('2026-03-15');
		// 00:30 on 1 July in Berlin (CEST, UTC+2) is 22:30 on 30 June in UTC.
		expect(dayOf(new Date('2026-06-30T22:30:00Z'))).toBe('2026-07-01');
		expect(dayOf(new Date('2026-06-30T21:59:00Z'))).toBe('2026-06-30');
	});
});

describe('dueIn', () => {
	it('says how far off a date is, counted from today', () => {
		const today = '2026-03-10';
		expect(dueIn(today, '2026-03-08')).toBe('überfällig seit 2\u00a0Tagen');
		expect(dueIn(today, '2026-03-08', false)).toBe('jetzt möglich');
		expect(dueIn(today, '2026-03-09')).toBe('überfällig seit 1\u00a0Tag');
		expect(dueIn(today, '2026-03-10')).toBe('heute');
		expect(dueIn(today, '2026-03-11')).toBe('morgen');
		expect(dueIn(today, '2026-03-17')).toBe('in 7\u00a0Tagen');
		expect(dueIn(today, '2026-05-08')).toBe('in 59\u00a0Tagen');
		expect(dueIn(today, '2026-05-09')).toBe('in 2\u00a0Monaten');
		expect(dueIn(today, '2026-09-10')).toBe('in 6\u00a0Monaten');
	});
});
