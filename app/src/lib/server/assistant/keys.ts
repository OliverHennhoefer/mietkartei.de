import { ASSISTANT_KEY_SECRET, DEMO } from '$app/env/private';
import { eq } from 'drizzle-orm';
import { fromBase64, toBase64 } from '../../encoding';
import { auditEntry, type AuditContext } from '../audit';
import type { Database } from '../db';
import { runBatch } from '../db/batch';
import { assistantKeys } from '../db/schema';
import { isProvider, providerInfo, type Provider } from './providers';

// An account's own API key for the chat assistant: the owner stores it under Zugänge, the app
// encrypts it with ASSISTANT_KEY_SECRET and never shows it again. With it, the assistant asks the
// account's provider without the instance's limits, as the account pays the provider itself.

/** Whether accounts may store a key of their own: with a secret, and never in the demo. */
export function ownKeysEnabled(): boolean {
	return !DEMO && !!ASSISTANT_KEY_SECRET;
}

let cachedSecret: string | undefined;
let cryptoKey: Promise<CryptoKey> | undefined;

/** The AES-GCM key, derived from the secret, which may be any long string. */
function encryptionKey(): Promise<CryptoKey> {
	if (!cryptoKey || cachedSecret !== ASSISTANT_KEY_SECRET) {
		cachedSecret = ASSISTANT_KEY_SECRET;
		cryptoKey = (async () => {
			const material = await crypto.subtle.importKey(
				'raw',
				new TextEncoder().encode(ASSISTANT_KEY_SECRET),
				'HKDF',
				false,
				['deriveKey']
			);
			return crypto.subtle.deriveKey(
				{
					name: 'HKDF',
					hash: 'SHA-256',
					salt: new Uint8Array(),
					info: new TextEncoder().encode('mietkartei assistant keys')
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

/** The key encrypted, bound to its account: "iv.ciphertext" in base64. */
async function encrypt(accountId: string, apiKey: string): Promise<string> {
	const iv = crypto.getRandomValues(new Uint8Array(12));
	const sealed = await crypto.subtle.encrypt(
		{ name: 'AES-GCM', iv, additionalData: new TextEncoder().encode(accountId) },
		await encryptionKey(),
		new TextEncoder().encode(apiKey)
	);
	return `${toBase64(iv)}.${toBase64(new Uint8Array(sealed))}`;
}

async function decrypt(accountId: string, stored: string): Promise<string | undefined> {
	const [iv, sealed] = stored.split('.');
	try {
		const plain = await crypto.subtle.decrypt(
			{
				name: 'AES-GCM',
				iv: fromBase64(iv),
				additionalData: new TextEncoder().encode(accountId)
			},
			await encryptionKey(),
			fromBase64(sealed)
		);
		return new TextDecoder().decode(plain);
	} catch {
		// Another secret, or a row copied from another account.
		return undefined;
	}
}

export type OwnKeySummary = { provider: Provider; hint: string; createdAt: Date };

/** What the owner sees of the stored key: the provider and its last four characters. */
export async function ownKeySummary(
	db: Database,
	accountId: string
): Promise<OwnKeySummary | undefined> {
	if (!ownKeysEnabled()) return undefined;
	const [row] = await db
		.select({
			provider: assistantKeys.provider,
			hint: assistantKeys.hint,
			createdAt: assistantKeys.createdAt
		})
		.from(assistantKeys)
		.where(eq(assistantKeys.accountId, accountId));
	if (!row || !isProvider(row.provider)) return undefined;
	return { provider: row.provider, hint: row.hint, createdAt: row.createdAt };
}

export type OwnKeyState =
	| { state: 'none' }
	| { state: 'ok'; provider: Provider; apiKey: string }
	| { state: 'unreadable'; provider: Provider };

/** Whether the account has a stored own key, and whether it decrypts under the current secret. */
export async function ownKeyState(db: Database, accountId: string): Promise<OwnKeyState> {
	if (!ownKeysEnabled()) return { state: 'none' };
	const [row] = await db
		.select({ provider: assistantKeys.provider, ciphertext: assistantKeys.ciphertext })
		.from(assistantKeys)
		.where(eq(assistantKeys.accountId, accountId));
	if (!row || !isProvider(row.provider)) return { state: 'none' };
	const apiKey = await decrypt(accountId, row.ciphertext);
	return apiKey
		? { state: 'ok', provider: row.provider, apiKey }
		: { state: 'unreadable', provider: row.provider };
}

/** The stored key in plain text, for a request to the provider; undefined without a usable one. */
export async function ownKey(
	db: Database,
	accountId: string
): Promise<{ provider: Provider; apiKey: string } | undefined> {
	const result = await ownKeyState(db, accountId);
	return result.state === 'ok' ? { provider: result.provider, apiKey: result.apiKey } : undefined;
}

export type OwnKeyInput = { provider: string; apiKey: string };

/** Checks the form: a known provider and a key of plausible length without spaces. */
export function parseOwnKey(
	input: OwnKeyInput
): { ok: true; provider: Provider; apiKey: string } | { ok: false; error: string } {
	const apiKey = input.apiKey.trim();
	if (!isProvider(input.provider)) return { ok: false, error: 'Bitte wähle einen Anbieter.' };
	if (apiKey.length < 20 || apiKey.length > 500 || /\s/.test(apiKey))
		return { ok: false, error: 'Das sieht nicht nach einem API-Schlüssel aus.' };
	return { ok: true, provider: input.provider, apiKey };
}

/** Stores or replaces the account's key; the audit log names the provider, never the key. */
export async function saveOwnKey(
	db: Database,
	context: AuditContext,
	provider: Provider,
	apiKey: string
): Promise<void> {
	const ciphertext = await encrypt(context.accountId, apiKey);
	const hint = apiKey.slice(-4);
	await runBatch(db, [
		db
			.insert(assistantKeys)
			.values({ accountId: context.accountId, provider, ciphertext, hint })
			.onConflictDoUpdate({
				target: assistantKeys.accountId,
				set: { provider, ciphertext, hint, createdAt: new Date() }
			}),
		auditEntry(
			db,
			context,
			'account',
			context.accountId,
			'update',
			`Eigenen API-Schlüssel von ${providerInfo[provider].company} für den Hilfe-Assistenten hinterlegt`
		)
	]);
}

/** Deletes the account's key; the assistant falls back to the instance's provider, if any. */
export async function deleteOwnKey(db: Database, context: AuditContext): Promise<boolean> {
	const existing = await ownKeySummary(db, context.accountId);
	if (!existing) return false;
	await runBatch(db, [
		db.delete(assistantKeys).where(eq(assistantKeys.accountId, context.accountId)),
		auditEntry(
			db,
			context,
			'account',
			context.accountId,
			'delete',
			'Eigenen API-Schlüssel für den Hilfe-Assistenten gelöscht'
		)
	]);
	return true;
}
