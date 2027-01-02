import { describe, expect, it } from 'vitest';
import { ipv4Octets, isLinkLocalV4, isPrivateV4, mappedIpv4, publicIpAddress } from './ip';

describe('ip helpers', () => {
	it('parses valid dotted IPv4 addresses and rejects invalid ones', () => {
		expect(ipv4Octets('203.0.113.5')).toEqual([203, 0, 113, 5]);
		expect(ipv4Octets('0.0.0.0')).toEqual([0, 0, 0, 0]);
		expect(ipv4Octets('203.0.113')).toBeUndefined();
		expect(ipv4Octets('203.0.113.256')).toBeUndefined();
		expect(ipv4Octets('203.0.113.x')).toBeUndefined();
	});

	it('classifies link-local and private IPv4 ranges', () => {
		expect(isLinkLocalV4([169, 254, 169, 254])).toBe(true);
		expect(isLinkLocalV4([169, 255, 0, 1])).toBe(false);

		for (const octets of [
			[0, 1, 2, 3],
			[10, 0, 0, 1],
			[127, 0, 0, 1],
			[100, 64, 0, 1],
			[100, 127, 255, 254],
			[169, 254, 1, 1],
			[172, 16, 0, 1],
			[172, 31, 255, 254],
			[192, 168, 1, 1],
			[224, 0, 0, 1],
			[255, 255, 255, 255]
		] as [number, number, number, number][]) {
			expect(isPrivateV4(octets)).toBe(true);
		}
		for (const octets of [
			[100, 63, 255, 255],
			[100, 128, 0, 0],
			[172, 15, 255, 255],
			[172, 32, 0, 0],
			[203, 0, 113, 5]
		] as [number, number, number, number][]) {
			expect(isPrivateV4(octets)).toBe(false);
		}
	});

	it('extracts normalized IPv4-mapped IPv6 addresses', () => {
		expect(mappedIpv4('::ffff:cb00:7105')).toEqual([203, 0, 113, 5]);
		expect(mappedIpv4('2001:db8::1')).toBeUndefined();
	});

	it('returns only normalized public IPv4 or IPv6 addresses', () => {
		expect(publicIpAddress(undefined)).toBeUndefined();
		expect(publicIpAddress('   ')).toBeUndefined();
		expect(publicIpAddress(' 203.0.113.5 ')).toBe('203.0.113.5');
		expect(publicIpAddress('::ffff:203.0.113.5')).toBe('203.0.113.5');
		expect(publicIpAddress('2001:0db8::0001')).toBe('2001:db8::1');

		for (const rejected of [
			'127.0.0.1',
			'10.0.0.1',
			'100.64.0.10',
			'169.254.169.254',
			'172.16.5.4',
			'192.168.178.1',
			'0.0.0.0',
			'224.0.0.1',
			'::ffff:127.0.0.1',
			'::ffff:192.168.1.1',
			'::',
			'::1',
			'fe80::1',
			'febf::1',
			'fc00::1',
			'fd12:3456::1',
			'ff02::1',
			'fe80::1%eth0',
			'not-an-ip',
			'2001:db8:::1'
		]) {
			expect(publicIpAddress(rejected), rejected).toBeUndefined();
		}
	});
});
