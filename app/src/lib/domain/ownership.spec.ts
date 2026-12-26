import { describe, expect, it } from 'vitest';
import { analyse, type AnalysisInput } from './analysis';
import { parseShare, percentOf, sharesInYear, splitCash, splitTax } from './ownership';
import { taxLines, type TaxLineKey } from './tax';

const anna = {
	propertyId: 'haus',
	fromYear: 2024,
	name: 'Anna',
	coOwnerId: 'a',
	basisPoints: 6000
};
const jan = { ...anna, name: 'Jan', coOwnerId: 'j', basisPoints: 4000 };
const changed = { ...jan, fromYear: 2026, basisPoints: 10000 };
const history = [changed, anna, jan];

describe('ownership', () => {
	it('parses percentages without rounding or depending on the money setting', () => {
		expect(parseShare(' 33,33 ')).toBe(3333);
		expect(parseShare('0.01')).toBe(1);
		expect(parseShare('100')).toBe(10000);
		expect(percentOf(6050)).toBe('60,5');
		for (const text of ['0', '-1', '1e2', '100,01', '99.999', '', '.5', '2,'])
			expect(parseShare(text)).toBeNull();
	});

	it('applies each change from its first year until the next one', () => {
		expect(sharesInYear(history, 2023)).toEqual([]);
		expect(sharesInYear(history, 2024)).toEqual([anna, jan]);
		expect(sharesInYear(history, 2025)).toEqual([anna, jan]);
		expect(sharesInYear(history, 2026)).toEqual([changed]);
	});

	it('conserves each tax line, including credits and an odd cent, and adds up to the loss', () => {
		const line = (key: TaxLineKey, amount: number) => ({
			...taxLines[key],
			key,
			amount,
			entries: []
		});
		const rows = splitTax([anna, jan], {
			income: [line('apartments', 10001), line('settlements', -101)],
			costs: [line('interest', 3), line('depreciation', 12000)]
		});
		expect(rows[0]).toMatchObject({ incomeTotal: 5940, costsTotal: 7202, result: -1262 });
		expect(rows[1]).toMatchObject({ incomeTotal: 3960, costsTotal: 4801, result: -841 });
		expect(rows.map((row) => row.income[1].amount)).toEqual([-61, -40]);
		expect(rows.map((row) => row.costs[0].amount)).toEqual([2, 1]);
	});

	it('breaks exact ties in the saved order for both signs', () => {
		const rows = splitTax(
			[
				{ ...anna, basisPoints: 5700 },
				{ ...jan, basisPoints: 4300 }
			],
			{
				income: [{ ...taxLines.settlements, key: 'settlements', amount: -50, entries: [] }],
				costs: [{ ...taxLines.maintenance, key: 'maintenance', amount: 50, entries: [] }]
			}
		);
		expect(rows.map((row) => row.incomeTotal)).toEqual([-29, -21]);
		expect(rows.map((row) => row.costsTotal)).toEqual([29, 21]);
	});

	it('uses the year of each cash flow, reuses profiles and leaves unrelated money unassigned', () => {
		const expense = (propertyId: string | null, date: string, amount: number) => ({
			id: date,
			propertyId,
			unitId: null,
			amount,
			category: 'management' as const,
			date,
			description: 'Test'
		});
		const input: AnalysisInput = {
			properties: ['haus', 'hof', 'garten'].map((id) => ({ id, name: id, acquisitionDate: null })),
			units: [],
			leases: [],
			deposits: [],
			charges: [],
			payments: [],
			expenses: [
				expense('haus', '2025-01-03', 10001),
				expense('haus', '2026-02-05', -100),
				expense('hof', '2026-01-03', 500),
				expense(null, '2026-02-06', 30),
				expense('garten', '2026-02-09', 50)
			]
		};
		const analysis = analyse(input, {
			range: { start: '2025-01-01', end: '2026-12-31' },
			propertyId: null,
			granularity: 'year',
			today: '2026-11-30'
		});
		const result = splitCash(
			[...history, { ...anna, propertyId: 'hof', basisPoints: 10000 }],
			analysis
		);
		expect(result).toEqual({
			owners: [
				{ name: 'Anna', received: 0, expenses: 6501 },
				{ name: 'Jan', received: 0, expenses: 3900 }
			],
			unassignedIncome: 0,
			unassignedExpenses: 80
		});
		expect(splitCash([changed], analysis).unassignedExpenses).toBe(10581);
	});
});
