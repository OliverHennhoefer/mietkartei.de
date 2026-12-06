import { describe, expect, it } from 'vitest';
import { axisLabel, niceStep, valueScale } from './chart';

describe('niceStep', () => {
	it('rounds a quarter of the range up to 1, 2 or 5 times a power of ten', () => {
		expect(niceStep(400_00)).toBe(100_00);
		expect(niceStep(600_00)).toBe(200_00);
		expect(niceStep(1_600_00)).toBe(500_00);
		expect(niceStep(2_400_00)).toBe(1_000_00);
	});
});

describe('valueScale', () => {
	it('puts grid lines from below the smallest to above the largest value, zero included', () => {
		const scale = valueScale([-150_00, 320_00], 10, 100);
		expect(scale.ticks).toEqual([-200_00, 0, 200_00, 400_00]);
		expect(scale.y(400_00)).toBe(10);
		expect(scale.y(-200_00)).toBe(110);
		expect(scale.y(0)).toBeCloseTo(10 + (400 / 600) * 100);
	});

	it('spans at least 100 euros when every value is zero', () => {
		const scale = valueScale([0, 0], 0, 100);
		expect(scale.ticks).toEqual([0, 50_00]);
		expect(scale.y(0)).toBe(100);
	});
});

describe('axisLabel', () => {
	it('shows euros, and thousands from ten thousand on', () => {
		expect(axisLabel(1_234_56)).toBe('1.235 €');
		expect(axisLabel(-500_00)).toBe('-500 €');
		expect(axisLabel(12_000_00)).toBe('12 T€');
		expect(axisLabel(-25_400_00)).toBe('-25 T€');
	});
});
