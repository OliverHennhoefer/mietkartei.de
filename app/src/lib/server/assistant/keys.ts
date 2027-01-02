import { ASSISTANT_KEY_SECRET, DEMO, HOSTED } from '$app/env/private';
import { and, eq } from 'drizzle-orm';
import { secretBox } from '../secret-box';
import { auditEntry, type AuditContext } from '../audit';
import type { Database } from '../db';
import { runBatch } from '../db/batch';
import { assistantConsents, assistantKeys } from '../db/schema';
import { isProvider, providerInfo, validAssistantApiBase, type Provider } from './providers';

// An account's own API key (or OpenAI-compatible endpoint config) for the chat assistant and
// hybrid document extraction: the owner stores it under Zugänge, the app encrypts it with
// ASSISTANT_KEY_SECRET and never shows the key again. Plain string ciphertexts remain readable as
// `{ apiKey }` for backwards compatibility without a schema migration.

/** Whether accounts may store a key of their own: with a secret, and never in the demo. */
export function ownKeysEnabled(): boolean {
	return !DEMO && !!ASSISTANT_KEY_SECRET;
}

const { encrypt, decrypt } = secretBox('mietkartei assistant keys', () => ASSISTANT_KEY_SECRET);

type StoredPayload = {
	v: 1;
	apiKey: string;
	apiBase?: string;
	model?: string;
};

function decodeStoredPayload(
	plaintext: string,
	provider: Provider
): { apiKey: string; apiBase?: string; model?: string } | undefined {
	const trimmed = plaintext.trim();
	if (trimmed.startsWith('{')) {
		try {
			const parsed: unknown = JSON.parse(trimmed);
			if (
				parsed &&
				typeof parsed === 'object' &&
				(parsed as Partial<StoredPayload>).v === 1 &&
				typeof (parsed as Partial<StoredPayload>).apiKey === 'string'
			) {
				const payload = parsed as StoredPayload;
				const apiBase =
					typeof payload.apiBase === 'string' && payload.apiBase.trim()
						? payload.apiBase.trim()
						: undefined;
				const model =
					typeof payload.model === 'string' && payload.model.trim()
						? payload.model.trim()
						: undefined;
				return { apiKey: payload.apiKey, apiBase, model };
			}
		} catch {
			/* Fall through for non-custom legacy keys that may start with '{'. */
		}
		if (provider === 'openai_compatible') return undefined;
	}
	return plaintext ? { apiKey: plaintext } : undefined;
}

function buildHint(provider: Provider, apiKey: string, apiBase?: string, model?: string): string {
	if (provider !== 'openai_compatible') return apiKey.slice(-4);
	let host = '';
	if (apiBase && URL.canParse(apiBase)) host = new URL(apiBase).host;
	const parts = [host, model, apiKey.length >= 4 ? `…${apiKey.slice(-4)}` : ''].filter(Boolean);
	return parts.join(' · ').slice(0, 80) || 'eigener Endpunkt';
}

export type OwnKeySummary = { provider: Provider; hint: string; createdAt: Date };

/** What the owner sees of the stored key: the provider and a non-secret hint. */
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
	| { state: 'ok'; provider: Provider; apiKey: string; apiBase?: string; model?: string }
	| { state: 'unreadable'; provider: Provider };

/** Whether the account has a stored own key, and whether it decrypts under the current secret. */
export async function ownKeyState(db: Database, accountId: string): Promise<OwnKeyState> {
	if (!ownKeysEnabled()) return { state: 'none' };
	const [row] = await db
		.select({ provider: assistantKeys.provider, ciphertext: assistantKeys.ciphertext })
		.from(assistantKeys)
		.where(eq(assistantKeys.accountId, accountId));
	if (!row || !isProvider(row.provider)) return { state: 'none' };
	const plaintext = await decrypt(accountId, row.ciphertext);
	if (plaintext === undefined) return { state: 'unreadable', provider: row.provider };
	const decoded = decodeStoredPayload(plaintext, row.provider);
	if (!decoded) return { state: 'unreadable', provider: row.provider };
	if (
		row.provider === 'openai_compatible' &&
		(!decoded.apiBase || !decoded.model || !validAssistantApiBase(decoded.apiBase, !HOSTED))
	) {
		return { state: 'unreadable', provider: row.provider };
	}
	return {
		state: 'ok',
		provider: row.provider,
		apiKey: decoded.apiKey,
		...(decoded.apiBase ? { apiBase: decoded.apiBase } : {}),
		...(decoded.model ? { model: decoded.model } : {})
	};
}

/** The stored key in plain text, for a request to the provider; undefined without a usable one. */
export async function ownKey(
	db: Database,
	accountId: string
): Promise<{ provider: Provider; apiKey: string; apiBase?: string; model?: string } | undefined> {
	const result = await ownKeyState(db, accountId);
	if (result.state !== 'ok') return undefined;
	return {
		provider: result.provider,
		apiKey: result.apiKey,
		...(result.apiBase ? { apiBase: result.apiBase } : {}),
		...(result.model ? { model: result.model } : {})
	};
}

export type OwnKeyInput = {
	provider: string;
	apiKey: string;
	apiBase?: string;
	model?: string;
};

export type ParsedOwnKey =
	| { ok: true; provider: Provider; apiKey: string; apiBase?: string; model?: string }
	| { ok: false; error: string };

/** Checks the form: a known provider, key shape, and (for custom endpoints) safe URL and model. */
export function parseOwnKey(input: OwnKeyInput): ParsedOwnKey {
	const apiKey = input.apiKey.trim();
	const model = input.model?.trim() ?? '';
	if (!isProvider(input.provider)) return { ok: false, error: 'Bitte wähle einen Anbieter.' };
	if (model.length > 200 || /\s/.test(model)) {
		return { ok: false, error: 'Das sieht nicht nach einem gültigen Modellnamen aus.' };
	}
	if (input.provider === 'openai_compatible') {
		const apiBase = input.apiBase?.trim() ?? '';
		if (!validAssistantApiBase(apiBase, !HOSTED)) {
			return {
				ok: false,
				error: HOSTED
					? 'Bitte gib eine öffentliche HTTPS-Basis-URL ohne Zugangsdaten oder Parameter an.'
					: 'Bitte gib eine gültige Basis-URL (https:// oder lokal http://) ohne Zugangsdaten oder Parameter an.'
			};
		}
		if (!model) return { ok: false, error: 'Bitte gib einen Modellnamen an.' };
		if (apiKey && (apiKey.length > 500 || /\s/.test(apiKey))) {
			return { ok: false, error: 'Das sieht nicht nach einem API-Schlüssel aus.' };
		}
		return { ok: true, provider: input.provider, apiKey, apiBase, model };
	}
	if (apiKey.length < 20 || apiKey.length > 500 || /\s/.test(apiKey))
		return { ok: false, error: 'Das sieht nicht nach einem API-Schlüssel aus.' };
	return {
		ok: true,
		provider: input.provider,
		apiKey,
		...(model ? { model } : {})
	};
}

/**
 * Stores or replaces the account's key as a versioned encrypted JSON envelope; when an
 * `openai_compatible` endpoint origin changes, clears stored consents for that provider in the
 * same batch so both data and user consents are requested again.
 */
export async function saveOwnKey(
	db: Database,
	context: AuditContext,
	provider: Provider,
	apiKey: string,
	options: { apiBase?: string; model?: string } = {}
): Promise<void> {
	const apiBase = options.apiBase?.trim() || undefined;
	const model = options.model?.trim() || undefined;
	let clearCustomConsents = false;
	if (provider === 'openai_compatible') {
		const nextOrigin = apiBase && URL.canParse(apiBase) ? new URL(apiBase).origin : undefined;
		const [existing] = await db
			.select({ provider: assistantKeys.provider, ciphertext: assistantKeys.ciphertext })
			.from(assistantKeys)
			.where(eq(assistantKeys.accountId, context.accountId));
		if (existing?.provider === 'openai_compatible') {
			const previousText = await decrypt(context.accountId, existing.ciphertext);
			const previousDecoded =
				previousText !== undefined
					? decodeStoredPayload(previousText, 'openai_compatible')
					: undefined;
			const previousOrigin =
				previousDecoded?.apiBase && URL.canParse(previousDecoded.apiBase)
					? new URL(previousDecoded.apiBase).origin
					: undefined;
			clearCustomConsents = !previousOrigin || previousOrigin !== nextOrigin;
		}
	}
	const plaintext = JSON.stringify({
		v: 1,
		apiKey,
		...(apiBase ? { apiBase } : {}),
		...(model ? { model } : {})
	} satisfies StoredPayload);
	const ciphertext = await encrypt(context.accountId, plaintext);
	const hint = buildHint(provider, apiKey, apiBase, model);
	const summary =
		provider === 'openai_compatible'
			? 'Eigenen OpenAI-kompatiblen Endpunkt für den Hilfe-Assistenten hinterlegt'
			: `Eigenen API-Schlüssel von ${providerInfo[provider].company} für den Hilfe-Assistenten hinterlegt`;
	await runBatch(db, [
		db
			.insert(assistantKeys)
			.values({ accountId: context.accountId, provider, ciphertext, hint })
			.onConflictDoUpdate({
				target: assistantKeys.accountId,
				set: { provider, ciphertext, hint, createdAt: new Date() }
			}),
		...(clearCustomConsents
			? [
					db
						.delete(assistantConsents)
						.where(
							and(
								eq(assistantConsents.accountId, context.accountId),
								eq(assistantConsents.provider, 'openai_compatible')
							)
						)
				]
			: []),
		auditEntry(db, context, 'account', context.accountId, 'update', summary)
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
