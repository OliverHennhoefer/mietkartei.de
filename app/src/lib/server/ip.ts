// Shared IPv4/IPv6 parsing and validation helpers for webhook hosts and PSD2 PSU headers.

/** Parses a dotted IPv4 address into its four octets, or undefined for anything else. */
export function ipv4Octets(host: string): [number, number, number, number] | undefined {
	const parts = host.split('.');
	if (parts.length !== 4) return undefined;
	const numbers = parts.map((part) => (/^\d{1,3}$/.test(part) ? Number(part) : -1));
	if (numbers.some((octet) => octet < 0 || octet > 255)) return undefined;
	return numbers as [number, number, number, number];
}

/** Whether the IPv4 address is in link-local / cloud-metadata space (169.254.0.0/16). */
export function isLinkLocalV4([a, b]: [number, number, number, number]): boolean {
	return a === 169 && b === 254;
}

/** Whether the IPv4 address is loopback, private, CGNAT, unspecified or link-local. */
export function isPrivateV4([a, b]: [number, number, number, number]): boolean {
	return (
		a === 0 ||
		a === 10 ||
		a === 127 ||
		(a === 100 && b >= 64 && b <= 127) ||
		(a === 169 && b === 254) ||
		(a === 172 && b >= 16 && b <= 31) ||
		(a === 192 && b === 168) ||
		a >= 224
	);
}

/** Extracts an IPv4-mapped IPv6 address (WHATWG URL normalizes it to `::ffff:xxxx:yyyy`). */
export function mappedIpv4(ipv6: string): [number, number, number, number] | undefined {
	const hex = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(ipv6);
	if (!hex) return undefined;
	const high = parseInt(hex[1], 16);
	const low = parseInt(hex[2], 16);
	return [high >> 8, high & 0xff, low >> 8, low & 0xff];
}

/**
 * Validates and normalizes a client IP for outbound PSU headers. Strips `::ffff:` IPv4-mapped
 * prefixes and rejects malformed, loopback, private, link-local, CGNAT, multicast, or unspecified
 * addresses.
 */
export function publicIpAddress(raw: string | undefined): string | undefined {
	const value = raw?.trim();
	if (!value) return undefined;
	const v4 = ipv4Octets(value);
	if (v4) return isPrivateV4(v4) ? undefined : v4.join('.');
	if (!value.includes(':') || !/^[0-9a-fA-F:.]+$/.test(value)) return undefined;
	if (!URL.canParse(`http://[${value}]/`)) return undefined;
	const normalized = new URL(`http://[${value}]/`).hostname.slice(1, -1).toLowerCase();
	const mapped = mappedIpv4(normalized);
	if (mapped) return isPrivateV4(mapped) ? undefined : mapped.join('.');
	if (
		normalized === '::' ||
		normalized === '::1' ||
		/^(?:fe[89ab][0-9a-f]|(?:fc|fd|ff)[0-9a-f]{2}):/.test(normalized)
	) {
		return undefined;
	}
	return normalized;
}
