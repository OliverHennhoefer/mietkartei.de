import { describe, expect, it } from 'vitest';
import {
	CAPPING_LIMIT_DISCLAIMER,
	loweredCappingLimits,
	lookupCappingLimit
} from './capping-limits';

describe('lookupCappingLimit', () => {
	it('returns 15 % with ordinance details for city-states and major tightened cities', () => {
		for (const key of [
			'11000000',
			'02000000',
			'04011000',
			'09162000',
			'08111000',
			'05315000',
			'06412000',
			'03241001',
			'01002000',
			'12054000',
			'14612000',
			'16051000',
			'13003000',
			'07315000'
		]) {
			const result = lookupCappingLimit(key, null, '2027-01-02');
			expect(result.percent).toBe(15);
			expect(result.expired).toBe(false);
			expect(result.ordinance.length).toBeGreaterThan(5);
			expect(result.validUntil).toMatch(/^\d{4}-\d{2}-\d{2}$/);
			expect(result.disclaimer).toBe(CAPPING_LIMIT_DISCLAIMER);
		}
	});

	it('falls back to 20 % once an ordinance validity date has passed', () => {
		const active = lookupCappingLimit('14612000', 'SN', '2027-06-30');
		expect(active.percent).toBe(15);
		expect(active.expired).toBe(false);

		const expired = lookupCappingLimit('14612000', 'SN', '2027-07-01');
		expect(expired.percent).toBe(20);
		expect(expired.expired).toBe(true);
		expect(expired.ordinance).toContain('abgelaufen');
		expect(expired.note).toContain('30.06.2027');
	});

	it('returns 20 % with specific notes for Bremerhaven, SL, ST, and unlisted municipalities', () => {
		const bremerhaven = lookupCappingLimit('04012000', 'HB', '2027-01-02');
		expect(bremerhaven.percent).toBe(20);
		expect(bremerhaven.note).toContain('Bremerhaven');

		const saarland = lookupCappingLimit('10041100', 'SL', '2027-01-02');
		expect(saarland.percent).toBe(20);
		expect(saarland.note).toContain('landesweit');

		const saxonyAnhalt = lookupCappingLimit('15003000', 'ST', '2027-01-02');
		expect(saxonyAnhalt.percent).toBe(20);
		expect(saxonyAnhalt.note).toContain('landesweit');

		const unknownPartial = lookupCappingLimit('99999999', 'BY', '2027-01-02');
		expect(unknownPartial.percent).toBeNull();
		expect(unknownPartial.coverage).toBe('partial');
		expect(unknownPartial.expired).toBe(false);
		expect(unknownPartial.note).toContain('Landesverordnung');

		const unknownComplete = lookupCappingLimit('99999999', 'SN', '2027-01-02');
		expect(unknownComplete.percent).toBe(20);
		expect(unknownComplete.coverage).toBe('complete');

		expect(lookupCappingLimit(null).percent).toBeNull();
		expect(lookupCappingLimit('   ').percent).toBeNull();
		expect(loweredCappingLimits['09162000'].note).toContain('284');
	});

	it('stores valid 8-digit keys and ISO dates in the dataset', () => {
		for (const [key, entry] of Object.entries(loweredCappingLimits)) {
			expect(key).toMatch(/^\d{8}$/);
			expect(entry.percent).toBe(15);
			expect(entry.ordinance).toBeTruthy();
			expect(entry.note).toBeTruthy();
			if (entry.validUntil !== null) {
				expect(entry.validUntil).toMatch(/^\d{4}-\d{2}-\d{2}$/);
			}
		}
	});
});
