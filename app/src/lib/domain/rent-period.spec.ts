import { describe, expect, it } from 'vitest';
import { designatedRent, namedRentPeriod } from './rent-period';

describe('designated rent', () => {
	it('recognises a single nearby month and ignores ambiguous or stale purposes', () => {
		for (const purpose of ['Miete Januar 2027', 'Warmmiete für 01/2027', 'MIETE 2027-01'])
			expect(namedRentPeriod(purpose, '2026-12-30')).toBe('2027-01');
		for (const purpose of [
			'Miete',
			'Miete Januar 2026',
			'Miete 01/2027 und 12/2026',
			'Miete 13/2026',
			'Kaution 01/2027'
		])
			expect(namedRentPeriod(purpose, '2026-12-30')).toBeNull();
	});
	it('reserves split parts up to the monthly rent and keeps the excess available', () => {
		const payment = { date: '2026-12-30', amount: 60000, rentPeriod: '2027-01' };
		const rows = [payment, { ...payment, amount: 30000 }];
		expect(designatedRent([], rows, '2026-12-29').total).toBe(0);
		expect(designatedRent([], rows, '2026-12-31').total).toBe(90000);
		const charge = { kind: 'rent', period: '2027-01', amount: 80000 };
		expect(designatedRent([charge], rows, '2027-01-10')).toEqual({
			reserved: new Map([['2027-01', 80000]]),
			total: 80000
		});
	});
});
