// Pure SSRF-oriented URL checks shared by outbound webhooks and custom AI endpoints.

/** Parses a dotted IPv4 address into its four octets, or undefined for anything else. */
function ipv4Octets(host: string): [number, number, number, number] | undefined {
	const parts = host.split('.');
	if (parts.length !== 4) return undefined;
	const numbers = parts.map((part) => (/^\d{1,3}$/.test(part) ? Number(part) : -1));
	if (numbers.some((octet) => octet < 0 || octet > 255)) return undefined;
	return numbers as [number, number, number, number];
}

/** Whether the IPv4 address is in link-local / cloud-metadata space (169.254.0.0/16). */
function isLinkLocalV4([a, b]: [number, number, number, number]): boolean {
	return a === 169 && b === 254;
}

/** Whether the IPv4 address is loopback, private, CGNAT, unspecified or link-local. */
function isPrivateV4([a, b]: [number, number, number, number]): boolean {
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
function mappedIpv4(ipv6: string): [number, number, number, number] | undefined {
	const hex = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(ipv6);
	if (!hex) return undefined;
	const high = parseInt(hex[1], 16);
	const low = parseInt(hex[2], 16);
	return [high >> 8, high & 0xff, low >> 8, low & 0xff];
}

/**
 * Checks whether a URL host is allowed for outbound requests: cloud-metadata/link-local addresses
 * are refused everywhere; when `allowPrivate` is false (HOSTED), loopback, private IPs and
 * internal hostnames are refused as well.
 */
export function allowedRemoteHost(hostname: string, allowPrivate: boolean): boolean {
	const host = hostname.toLowerCase().replace(/\.$/, '');
	if (host.startsWith('[') && host.endsWith(']')) {
		const ipv6 = host.slice(1, -1);
		const mapped = mappedIpv4(ipv6);
		if (mapped) return allowPrivate ? !isLinkLocalV4(mapped) : !isPrivateV4(mapped);
		// Link-local fe80::/10 (fe80..febf) is refused everywhere.
		if (/^fe[89ab][0-9a-f]:/.test(ipv6)) return false;
		if (allowPrivate) return true;
		// Loopback (::1), unspecified (::), unique local (fc00::/7), multicast (ff00::/8).
		return !(ipv6 === '::' || ipv6 === '::1' || /^(?:fc|fd|ff)[0-9a-f]{2}:/.test(ipv6));
	}
	const ipv4 = ipv4Octets(host);
	if (ipv4) return allowPrivate ? !isLinkLocalV4(ipv4) : !isPrivateV4(ipv4);
	if (allowPrivate) return true;
	if (
		host === 'localhost' ||
		host.endsWith('.localhost') ||
		host.endsWith('.local') ||
		host.endsWith('.internal') ||
		!host.includes('.')
	) {
		return false;
	}
	return true;
}

/**
 * Checks an outbound endpoint URL: https, or http as well where the instance is self-hosted and
 * may talk to services inside its own network.
 */
export function validRemoteUrl(url: string, allowHttp: boolean): boolean {
	if (url.length > 500 || !URL.canParse(url)) return false;
	const parsed = new URL(url);
	if (parsed.protocol !== 'https:' && !(allowHttp && parsed.protocol === 'http:')) return false;
	if (parsed.username || parsed.password) return false;
	return allowedRemoteHost(parsed.hostname, allowHttp);
}
