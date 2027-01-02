import { and, eq, inArray, sql } from 'drizzle-orm';
import { DEMO, INBOUND_EMAIL_DOMAIN, INBOUND_EMAIL_SECRET } from '$app/env/private';
import { validDocumentCategory } from '../domain/documents';
import {
	extractInboundTokens,
	formatInboundAddress,
	type ParsedInboundEmail
} from '../domain/inbound-email';
import { constantTimeEqual, sha256Hex, toHex } from '../encoding';
import { auditEntry, type AuditContext } from './audit';
import { hashToken } from './auth';
import { apiReadOnly } from './billing';
import type { Database } from './db';
import { runBatch } from './db/batch';
import { documents, inboundEmailInboxes, properties } from './db/schema';
import { storeDocument } from './documents';
import type { Storage } from './storage';

// Inbound email receipt inbox (E-Mail-Belegeingang): one rotatable secret address per account.
// Only the SHA-256 hash of the token is stored, never the plaintext address. Email body text is
// never stored or logged; only validated document attachments are saved via storeDocument.

export type InboundInboxSummary = {
	id: string;
	defaultPropertyId: string | null;
	defaultCategory: string | null;
	lastReceivedAt: Date | null;
	receivedCount: number;
	createdAt: Date;
};

export function inboundEmailEnabled(): boolean {
	return !DEMO && INBOUND_EMAIL_SECRET.trim().length >= 32;
}

export function inboundEmailDomain(): string {
	return INBOUND_EMAIL_DOMAIN;
}

/** 160-bit lowercase hex token: case-insensitive for SMTP relays and within RFC 5321 local-part limits. */
export function generateInboundToken(): string {
	return toHex(crypto.getRandomValues(new Uint8Array(20)));
}

/** Verifies `Authorization: Bearer <INBOUND_EMAIL_SECRET>` without leaking secret length or bytes. */
export async function verifyInboundSecret(
	request: Request,
	secret = INBOUND_EMAIL_SECRET
): Promise<boolean> {
	const expected = secret.trim();
	if (expected.length < 32) return false;
	const header = request.headers.get('authorization');
	const match = header?.match(/^Bearer\s+(\S+)\s*$/i);
	const provided = match?.[1];
	if (!provided) return false;
	const [actualDigest, expectedDigest] = await Promise.all([
		sha256Hex(provided),
		sha256Hex(expected)
	]);
	return constantTimeEqual(actualDigest, expectedDigest);
}

/** Reads a request body up to `maxBytes`; returns `null` when the stream exceeds the limit. */
export async function readBodyWithLimit(
	request: Request,
	maxBytes: number
): Promise<Uint8Array | null> {
	const declaredLength = request.headers.get('content-length');
	if (declaredLength !== null) {
		const parsed = Number(declaredLength);
		if (Number.isFinite(parsed) && parsed > maxBytes) return null;
	}
	if (!request.body) return new Uint8Array(0);
	const reader = request.body.getReader();
	const chunks: Uint8Array[] = [];
	let total = 0;
	try {
		for (;;) {
			const { done, value } = await reader.read();
			if (done) break;
			total += value.byteLength;
			if (total > maxBytes) {
				await reader.cancel().catch(() => undefined);
				return null;
			}
			chunks.push(value);
		}
	} finally {
		reader.releaseLock();
	}
	const combined = new Uint8Array(total);
	let offset = 0;
	for (const chunk of chunks) {
		combined.set(chunk, offset);
		offset += chunk.byteLength;
	}
	return combined;
}

async function propertyBelongsToAccount(
	db: Database,
	accountId: string,
	propertyId: string
): Promise<boolean> {
	const [row] = await db
		.select({ id: properties.id })
		.from(properties)
		.where(and(eq(properties.accountId, accountId), eq(properties.id, propertyId)));
	return Boolean(row);
}

/** Returns metadata of the account's active inbound email inbox, or null when unconfigured. */
export async function getInboundInbox(
	db: Database,
	accountId: string
): Promise<InboundInboxSummary | null> {
	const [row] = await db
		.select({
			id: inboundEmailInboxes.id,
			defaultPropertyId: inboundEmailInboxes.defaultPropertyId,
			defaultCategory: inboundEmailInboxes.defaultCategory,
			lastReceivedAt: inboundEmailInboxes.lastReceivedAt,
			receivedCount: inboundEmailInboxes.receivedCount,
			createdAt: inboundEmailInboxes.createdAt
		})
		.from(inboundEmailInboxes)
		.where(eq(inboundEmailInboxes.accountId, accountId));
	return row ?? null;
}

/**
 * Creates a new inbound email inbox or rotates the secret token of the existing one while keeping
 * its defaults and delivery statistics. The plaintext token is returned only once.
 */
export async function createOrRotateInboundInbox(
	db: Database,
	context: AuditContext,
	options?: {
		defaultPropertyId?: string | null;
		defaultCategory?: string | null;
		domain?: string;
	}
): Promise<
	| { ok: true; id: string; token: string; address: string | null }
	| { ok: false; reason: 'unknown-property' | 'invalid-category' }
> {
	const existing = await getInboundInbox(db, context.accountId);
	const defaultPropertyId =
		options?.defaultPropertyId !== undefined
			? options.defaultPropertyId
			: (existing?.defaultPropertyId ?? null);
	const defaultCategory =
		options?.defaultCategory !== undefined
			? options.defaultCategory
			: (existing?.defaultCategory ?? null);

	if (
		defaultPropertyId &&
		!(await propertyBelongsToAccount(db, context.accountId, defaultPropertyId))
	) {
		return { ok: false, reason: 'unknown-property' };
	}
	if (defaultCategory && !validDocumentCategory(defaultCategory)) {
		return { ok: false, reason: 'invalid-category' };
	}

	const token = generateInboundToken();
	const tokenHash = await hashToken(token);
	const id = existing?.id ?? crypto.randomUUID();
	const now = new Date();

	if (existing) {
		await runBatch(db, [
			db
				.update(inboundEmailInboxes)
				.set({ tokenHash, defaultPropertyId, defaultCategory, createdAt: now })
				.where(
					and(
						eq(inboundEmailInboxes.id, existing.id),
						eq(inboundEmailInboxes.accountId, context.accountId)
					)
				),
			auditEntry(
				db,
				context,
				'inbound_email_inbox',
				existing.id,
				'update',
				'Neue E-Mail-Eingangsadresse erzeugt'
			)
		]);
	} else {
		await runBatch(db, [
			db.insert(inboundEmailInboxes).values({
				id,
				accountId: context.accountId,
				tokenHash,
				defaultPropertyId,
				defaultCategory,
				createdAt: now
			}),
			auditEntry(
				db,
				context,
				'inbound_email_inbox',
				id,
				'create',
				'E-Mail-Eingangsadresse eingerichtet'
			)
		]);
	}

	const domain = options?.domain ?? inboundEmailDomain();
	return { ok: true, id, token, address: formatInboundAddress(token, domain) };
}

/** Updates default property and category assigned to future inbound email attachments. */
export async function updateInboundInboxDefaults(
	db: Database,
	context: AuditContext,
	input: { defaultPropertyId: string | null; defaultCategory: string | null }
): Promise<
	{ ok: true } | { ok: false; reason: 'missing' | 'unknown-property' | 'invalid-category' }
> {
	const existing = await getInboundInbox(db, context.accountId);
	if (!existing) return { ok: false, reason: 'missing' };
	if (
		input.defaultPropertyId &&
		!(await propertyBelongsToAccount(db, context.accountId, input.defaultPropertyId))
	) {
		return { ok: false, reason: 'unknown-property' };
	}
	if (input.defaultCategory && !validDocumentCategory(input.defaultCategory)) {
		return { ok: false, reason: 'invalid-category' };
	}
	await runBatch(db, [
		db
			.update(inboundEmailInboxes)
			.set({
				defaultPropertyId: input.defaultPropertyId,
				defaultCategory: input.defaultCategory
			})
			.where(
				and(
					eq(inboundEmailInboxes.id, existing.id),
					eq(inboundEmailInboxes.accountId, context.accountId)
				)
			),
		auditEntry(
			db,
			context,
			'inbound_email_inbox',
			existing.id,
			'update',
			'Standardwerte für den E-Mail-Eingang geändert'
		)
	]);
	return { ok: true };
}

/** Revokes the account's inbound email address immediately. Returns false when none exists. */
export async function revokeInboundInbox(db: Database, context: AuditContext): Promise<boolean> {
	const existing = await getInboundInbox(db, context.accountId);
	if (!existing) return false;
	await runBatch(db, [
		db
			.delete(inboundEmailInboxes)
			.where(
				and(
					eq(inboundEmailInboxes.id, existing.id),
					eq(inboundEmailInboxes.accountId, context.accountId)
				)
			),
		auditEntry(
			db,
			context,
			'inbound_email_inbox',
			existing.id,
			'delete',
			'E-Mail-Eingangsadresse widerrufen'
		)
	]);
	return true;
}

export type IngestResult =
	| { ok: true; stored: number; skipped: number }
	| { ok: false; status: 403 | 404 | 507; reason: 'unknown-inbox' | 'read-only' | 'quota' };

async function digestBytesHex(bytes: Uint8Array): Promise<string> {
	return toHex(await crypto.subtle.digest('SHA-256', bytes as Uint8Array<ArrayBuffer>));
}

async function findMatchingInbox(db: Database, tokens: string[]) {
	if (tokens.length === 0) return undefined;
	// Cap lookups so crafted recipient lists cannot exceed D1's 100-parameter limit.
	const hashes = await Promise.all(tokens.slice(0, 50).map((token) => hashToken(token)));
	const rows = await db
		.select({
			id: inboundEmailInboxes.id,
			accountId: inboundEmailInboxes.accountId,
			tokenHash: inboundEmailInboxes.tokenHash,
			defaultPropertyId: inboundEmailInboxes.defaultPropertyId,
			defaultCategory: inboundEmailInboxes.defaultCategory
		})
		.from(inboundEmailInboxes)
		.where(inArray(inboundEmailInboxes.tokenHash, hashes));
	return hashes.map((hash) => rows.find((row) => row.tokenHash === hash)).find(Boolean);
}

/**
 * Matches an incoming parsed email to an account inbox and stores every validated, non-duplicate
 * attachment via storeDocument. Unlinked attachments automatically appear in Dokumente → Posteingang
 * and Belegeingang. Never stores or logs email body content.
 */
export async function ingestInboundEmail(
	db: Database,
	payload: ParsedInboundEmail,
	options?: { storage?: Storage; now?: Date }
): Promise<IngestResult> {
	const inbox = await findMatchingInbox(db, extractInboundTokens(payload.to));
	if (!inbox) return { ok: false, status: 404, reason: 'unknown-inbox' };
	if (await apiReadOnly(db, inbox.accountId)) {
		return { ok: false, status: 403, reason: 'read-only' };
	}

	const context: AuditContext = { accountId: inbox.accountId, userId: null };
	let stored = 0;
	let skipped = payload.skipped;
	let quotaExceeded = false;

	const attachmentHashes = await Promise.all(
		payload.attachments.map((attachment) => digestBytesHex(attachment.bytes))
	);
	const existingHashes = new Set<string>();
	if (attachmentHashes.length > 0) {
		const duplicates = await db
			.select({ contentHash: documents.contentHash })
			.from(documents)
			.where(
				and(
					eq(documents.accountId, inbox.accountId),
					inArray(documents.contentHash, [...new Set(attachmentHashes)])
				)
			);
		for (const row of duplicates) {
			if (row.contentHash) existingHashes.add(row.contentHash);
		}
	}

	try {
		for (let i = 0; i < payload.attachments.length; i += 1) {
			const attachment = payload.attachments[i];
			const contentHash = attachmentHashes[i];
			if (existingHashes.has(contentHash)) {
				skipped += 1;
				continue;
			}
			const baseInput = {
				name: attachment.filename,
				category: inbox.defaultCategory,
				mimeType: attachment.contentType,
				bytes: attachment.bytes,
				contentHash
			};
			let result = await storeDocument(
				db,
				context,
				{
					...baseInput,
					...(inbox.defaultPropertyId ? { links: { propertyId: inbox.defaultPropertyId } } : {})
				},
				{ storage: options?.storage }
			);
			// If the default property was deleted concurrently, keep the receipt in the inbox.
			if (!result.ok && result.reason === 'unknown-link' && inbox.defaultPropertyId) {
				result = await storeDocument(db, context, baseInput, { storage: options?.storage });
			}
			if (result.ok) {
				stored += 1;
				existingHashes.add(contentHash);
			} else {
				if (result.reason === 'quota') quotaExceeded = true;
				skipped += 1;
			}
		}
	} finally {
		if (stored > 0) {
			const now = options?.now ?? new Date();
			await runBatch(db, [
				db
					.update(inboundEmailInboxes)
					.set({
						lastReceivedAt: now,
						receivedCount: sql`${inboundEmailInboxes.receivedCount} + ${stored}`
					})
					.where(
						and(
							eq(inboundEmailInboxes.id, inbox.id),
							eq(inboundEmailInboxes.accountId, inbox.accountId)
						)
					),
				auditEntry(
					db,
					context,
					'inbound_email_inbox',
					inbox.id,
					'update',
					stored === 1
						? '1 Dokument per E-Mail empfangen'
						: `${stored} Dokumente per E-Mail empfangen`
				)
			]);
		}
	}

	if (quotaExceeded && stored === 0) {
		return { ok: false, status: 507, reason: 'quota' };
	}
	return { ok: true, stored, skipped };
}
