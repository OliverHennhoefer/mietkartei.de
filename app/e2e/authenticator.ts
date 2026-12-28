import { createHmac } from 'node:crypto';

/** Test authenticator independent of the app. A 160-bit manual key is exactly 32 base32 digits. */
export function authenticatorCode(secret: string, now = Date.now()) {
	const bits = Array.from(secret, (c) =>
		'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'.indexOf(c).toString(2).padStart(5, '0')
	).join('');
	const key = Buffer.from(bits.match(/.{8}/g)!.map((byte) => parseInt(byte, 2)));
	const input = Buffer.alloc(8);
	input.writeBigUInt64BE(BigInt(Math.floor(now / 30000)));
	const mac = createHmac('sha1', key).update(input).digest();
	return String((mac.readUInt32BE(mac[19] & 15) & 0x7fffffff) % 1000000).padStart(6, '0');
}
