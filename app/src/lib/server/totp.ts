// Authenticator apps use the RFC 6238 defaults: HMAC-SHA1, 30 seconds, six digits.
// Only the setup URI and the manual key need base32. The stored secret stays binary.
const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

/** RFC 4648 without padding. */
export function base32(bytes: Uint8Array): string {
	let encoded = '';
	let bits = 0,
		buffer = 0;
	for (const byte of bytes) {
		buffer = (buffer << 8) | byte;
		bits += 8;
		while (bits >= 5) {
			bits -= 5;
			encoded += alphabet[(buffer >>> bits) & 31];
		}
	}
	if (bits) encoded += alphabet[(buffer << (5 - bits)) & 31];
	return encoded;
}

/** RFC 4226 dynamic truncation of the HMAC over the big-endian time step. */
async function codeForStep(key: CryptoKey, step: number) {
	const input = new DataView(new ArrayBuffer(8));
	input.setBigUint64(0, BigInt(step));
	const mac = new DataView(await crypto.subtle.sign('HMAC', key, input));
	const offset = mac.getUint8(mac.byteLength - 1) & 15;
	return String((mac.getUint32(offset) & 0x7fffffff) % 1_000_000).padStart(6, '0');
}

/** Allow one step of clock skew in either direction. A caller must consume the matched step once. */
export async function matchingStep(secret: Uint8Array<ArrayBuffer>, code: string, now: number) {
	if (!/^\d{6}$/.test(code)) return null;
	const key = await crypto.subtle.importKey('raw', secret, { name: 'HMAC', hash: 'SHA-1' }, false, [
		'sign'
	]);
	const current = Math.floor(now / 30_000);
	let match: number | null = null;
	for (const step of [current - 1, current, current + 1]) {
		const expected = await codeForStep(key, step);
		let difference = 0;
		for (let i = 0; i < 6; i++) difference |= code.charCodeAt(i) ^ expected.charCodeAt(i);
		if (difference === 0) match = step;
	}
	return match;
}
