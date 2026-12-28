import { expect, it } from 'vitest';
import { base32, matchingStep } from './totp';

it('encodes the provisioning key without padding', () => {
	expect(base32(new TextEncoder().encode('foobar'))).toBe('MZXW6YTBOI');
});

it('matches the six rightmost digits of the RFC 6238 SHA-1 test vectors, including a leading zero', async () => {
	const secret = new TextEncoder().encode('12345678901234567890');
	for (const [seconds, code] of [
		[59, '287082'],
		[1111111109, '081804'],
		[1111111111, '050471'],
		[1234567890, '005924'],
		[2000000000, '279037'],
		[20000000000, '353130']
	] as const) {
		expect(await matchingStep(secret, code, seconds * 1000)).toBe(Math.floor(seconds / 30));
	}
	expect(await matchingStep(secret, '287082', 89000)).toBe(1);
	expect(await matchingStep(secret, '287082', 90000)).toBeNull();
	expect(await matchingStep(secret, '12345x', 59000)).toBeNull();
});
