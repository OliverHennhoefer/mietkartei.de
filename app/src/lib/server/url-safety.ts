// Pure SSRF-oriented URL checks shared by outbound webhooks and custom AI endpoints.

/** Parses a dotted IPv4 address into its four octets, or undefined for anything else. */
function ipv4Octets(host: string): [number, number, number, number] | undefined {
	const parts = host.split('.');
	if (parts.length !== 4) return undefined;
	const numbers = parts.map((part) => (/^\d{1,3}$/.test(part) ? Number(part) : -1));
	if (numbers.some((octet) => octet < 0 || octet > 255)) return undefined;
	return numbers as [number, number, number, number];
}

/** Whether the IPv4 address is in link-local or cloud-metadata space. */
function isCloudMetadataV4([a, b, c, d]: [number, number, number, number]): boolean {
	return (a === 169 && b === 254) || (a === 100 && b === 100 && c === 100 && d === 200);
}

/** Whether the IPv4 address is RFC 1918, loopback or CGNAT (excluding link-local/metadata/reserved). */
function isLocalOrPrivateV4([a, b]: [number, number, number, number]): boolean {
	return (
		a === 10 ||
		a === 127 ||
		(a === 100 && b >= 64 && b <= 127) ||
		(a === 172 && b >= 16 && b <= 31) ||
		(a === 192 && b === 168)
	);
}

/** Whether the IPv4 address is loopback, private, CGNAT, unspecified or link-local. */
function isPrivateV4(octets: [number, number, number, number]): boolean {
	const [a] = octets;
	return a === 0 || isCloudMetadataV4(octets) || isLocalOrPrivateV4(octets) || a >= 224;
}

/** Parses a canonical or compressed IPv6 literal into its eight 16-bit groups. */
function parseIpv6Groups(ipv6: string): number[] | undefined {
	if (ipv6.includes('.')) {
		const lastColon = ipv6.lastIndexOf(':');
		if (lastColon < 0) return undefined;
		const octets = ipv4Octets(ipv6.slice(lastColon + 1));
		if (!octets) return undefined;
		const high = ((octets[0] << 8) | octets[1]).toString(16);
		const low = ((octets[2] << 8) | octets[3]).toString(16);
		return parseIpv6Groups(`${ipv6.slice(0, lastColon + 1)}${high}:${low}`);
	}
	const halves = ipv6.split('::');
	if (halves.length > 2) return undefined;
	const parseSide = (side: string): number[] | undefined => {
		if (!side) return [];
		const parts = side.split(':');
		const groups: number[] = [];
		for (const part of parts) {
			if (!/^[0-9a-f]{1,4}$/.test(part)) return undefined;
			groups.push(parseInt(part, 16));
		}
		return groups;
	};
	const left = parseSide(halves[0]);
	if (!left) return undefined;
	if (halves.length === 1) return left.length === 8 ? left : undefined;
	const right = parseSide(halves[1]);
	if (!right || left.length + right.length >= 8) return undefined;
	return [...left, ...Array<number>(8 - left.length - right.length).fill(0), ...right];
}

/** Whether an IPv6 address belongs to a cloud-metadata, link-local, site-local, or IPv4-embedding range. */
function isAlwaysBlockedV6(g: number[]): boolean {
	// AWS EC2 IPv6 metadata (fd00:ec2::254).
	if (
		g[0] === 0xfd00 &&
		g[1] === 0x0ec2 &&
		g[2] === 0 &&
		g[3] === 0 &&
		g[4] === 0 &&
		g[5] === 0 &&
		g[6] === 0 &&
		g[7] === 0x0254
	) {
		return true;
	}
	// NAT64 well-known (64:ff9b::/96) and local-use (64:ff9b:1::/48) prefixes.
	if (g[0] === 0x0064 && g[1] === 0xff9b) {
		if (g[2] === 0x0001) return true;
		if (g[2] === 0 && g[3] === 0 && g[4] === 0 && g[5] === 0) return true;
	}
	// IPv4-mapped (::ffff:0:0/96).
	if (g[0] === 0 && g[1] === 0 && g[2] === 0 && g[3] === 0 && g[4] === 0 && g[5] === 0xffff) {
		return true;
	}
	// Deprecated IPv4-compatible (::/96), keeping unspecified (::) and loopback (::1) for separate checks.
	if (
		g[0] === 0 &&
		g[1] === 0 &&
		g[2] === 0 &&
		g[3] === 0 &&
		g[4] === 0 &&
		g[5] === 0 &&
		!(g[6] === 0 && (g[7] === 0 || g[7] === 1))
	) {
		return true;
	}
	// 6to4 (2002::/16), link-local (fe80::/10), deprecated site-local (fec0::/10).
	if (g[0] === 0x2002) return true;
	if ((g[0] & 0xffc0) === 0xfe80) return true;
	if ((g[0] & 0xffc0) === 0xfec0) return true;
	return false;
}

function isMetadataHostname(host: string): boolean {
	return (
		host === 'metadata.google.internal' ||
		host.endsWith('.metadata.google.internal') ||
		host === 'metadata.goog' ||
		host.endsWith('.metadata.goog')
	);
}

function isLocalHostname(host: string): boolean {
	return (
		host === 'localhost' ||
		host.endsWith('.localhost') ||
		host.endsWith('.local') ||
		host.endsWith('.internal') ||
		!host.includes('.')
	);
}

function isLocalOrPrivateHost(hostname: string): boolean {
	const host = hostname.toLowerCase().replace(/\.$/, '');
	if (isMetadataHostname(host)) return false;
	if (host.startsWith('[') && host.endsWith(']')) {
		const groups = parseIpv6Groups(host.slice(1, -1));
		if (!groups || isAlwaysBlockedV6(groups)) return false;
		const isLoopback = groups.slice(0, 7).every((v) => v === 0) && groups[7] === 1;
		const isUla = (groups[0] & 0xfe00) === 0xfc00;
		return isLoopback || isUla;
	}
	const ipv4 = ipv4Octets(host);
	if (ipv4) return !isCloudMetadataV4(ipv4) && isLocalOrPrivateV4(ipv4);
	return isLocalHostname(host);
}

/**
 * Checks whether a URL host is allowed for outbound requests: cloud-metadata, link-local,
 * site-local and IPv4-embedding IPv6 ranges are refused everywhere; when `allowPrivate` is false
 * (HOSTED), loopback, private IPs and internal hostnames are refused as well.
 */
export function allowedRemoteHost(hostname: string, allowPrivate: boolean): boolean {
	const host = hostname.toLowerCase().replace(/\.$/, '');
	if (isMetadataHostname(host)) return false;
	if (host.startsWith('[') && host.endsWith(']')) {
		const groups = parseIpv6Groups(host.slice(1, -1));
		if (!groups || isAlwaysBlockedV6(groups)) return false;
		if (allowPrivate) return true;
		const isUnspecified = groups.every((v) => v === 0);
		const isLoopback = groups.slice(0, 7).every((v) => v === 0) && groups[7] === 1;
		const isUla = (groups[0] & 0xfe00) === 0xfc00;
		const isMulticast = (groups[0] & 0xff00) === 0xff00;
		return !(isUnspecified || isLoopback || isUla || isMulticast);
	}
	const ipv4 = ipv4Octets(host);
	if (ipv4) return allowPrivate ? !isCloudMetadataV4(ipv4) : !isPrivateV4(ipv4);
	if (allowPrivate) return true;
	return !isLocalHostname(host);
}

/**
 * Checks an outbound endpoint URL: https for public or private hosts, and plaintext http only
 * for local/private hosts where the instance is self-hosted (`allowHttp = true`).
 */
export function validRemoteUrl(url: string, allowHttp: boolean): boolean {
	if (url.length > 500 || !URL.canParse(url)) return false;
	const parsed = new URL(url);
	if (parsed.username || parsed.password) return false;
	if (!allowedRemoteHost(parsed.hostname, allowHttp)) return false;
	if (parsed.protocol === 'https:') return true;
	if (allowHttp && parsed.protocol === 'http:') return isLocalOrPrivateHost(parsed.hostname);
	return false;
}
