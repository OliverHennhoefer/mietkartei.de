import { fromBase64, toBase64 } from '../encoding';

/** One domain-separated key per purpose. Only the encrypted value is persisted. */
export function secretBox(purpose: string, secret: () => string) {
	let cachedSecret: string | undefined;
	let cryptoKey: Promise<CryptoKey> | undefined;

	/** The AES-GCM key, derived from the secret, which may be any long string. */
	function encryptionKey(): Promise<CryptoKey> {
		const configured = secret();
		if (!configured) throw new Error('Missing encryption secret');
		if (!cryptoKey || cachedSecret !== configured) {
			cachedSecret = configured;
			cryptoKey = (async () => {
				const material = await crypto.subtle.importKey(
					'raw',
					new TextEncoder().encode(configured),
					'HKDF',
					false,
					['deriveKey']
				);
				return crypto.subtle.deriveKey(
					{
						name: 'HKDF',
						hash: 'SHA-256',
						salt: new Uint8Array(),
						info: new TextEncoder().encode(purpose)
					},
					material,
					{ name: 'AES-GCM', length: 256 },
					false,
					['encrypt', 'decrypt']
				);
			})();
		}
		return cryptoKey;
	}

	/** The key encrypted, bound to the owner: "iv.ciphertext" in base64. */
	async function encrypt(owner: string, value: string): Promise<string> {
		const iv = crypto.getRandomValues(new Uint8Array(12));
		const sealed = await crypto.subtle.encrypt(
			{ name: 'AES-GCM', iv, additionalData: new TextEncoder().encode(owner) },
			await encryptionKey(),
			new TextEncoder().encode(value)
		);
		return `${toBase64(iv)}.${toBase64(new Uint8Array(sealed))}`;
	}

	async function decrypt(owner: string, stored: string): Promise<string | undefined> {
		const [iv, sealed] = stored.split('.');
		try {
			const plain = await crypto.subtle.decrypt(
				{
					name: 'AES-GCM',
					iv: fromBase64(iv),
					additionalData: new TextEncoder().encode(owner)
				},
				await encryptionKey(),
				fromBase64(sealed)
			);
			return new TextDecoder().decode(plain);
		} catch {
			// Another secret, or a row copied from another owner.
			return undefined;
		}
	}

	return { encrypt, decrypt };
}
