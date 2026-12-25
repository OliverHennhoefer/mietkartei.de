import { and, eq, ne, isNotNull, isNull } from 'drizzle-orm';
import { storedMimeType } from '#lib/domain/documents.ts';
import { readInvoiceXml } from '#lib/domain/invoice.ts';
import { readSuggestion } from '#lib/domain/receipt-draft.ts';
import { sha256Hex, toHex } from '#lib/encoding.ts';
import { documentErrorMessage, documentName } from '#lib/forms/documents.ts';
import { auditEntry, type AuditContext } from '#lib/server/audit.ts';
import type { Database } from '#lib/server/db/index.ts';
import { runBatch } from '#lib/server/db/batch.ts';
import { documents } from '#lib/server/db/schema.ts';
import {
	MAX_DOCUMENT_BYTES,
	openDocument,
	storeDocument,
	unassigned
} from '#lib/server/documents.ts';
import type { Storage } from '#lib/server/storage/index.ts';
import { accept, stale, type Result } from './accept.server';
import { suggest } from './suggest.server';

export async function intake(
	db: Database,
	ctx: AuditContext,
	input: { file?: File; documentId?: string; suggestion?: unknown },
	storage?: Storage
): Promise<Result> {
	const { accountId } = ctx;
	const { file, documentId } = input;
	if (file && file.size > MAX_DOCUMENT_BYTES) return { error: documentErrorMessage('too-large') };
	const existing = documentId
		? await openDocument(db, accountId, documentId, { storage })
		: undefined;
	if (documentId && (!existing || existing.document.receiptDraft)) return { error: stale };
	if (!file && !existing) return { error: 'Bitte wähle eine Datei aus.' };
	const bytes = new Uint8Array(
		existing ? await new Response(existing.body).arrayBuffer() : await file!.arrayBuffer()
	);
	if (!bytes.length) return { error: documentErrorMessage('empty') };
	if (bytes.length > MAX_DOCUMENT_BYTES) return { error: documentErrorMessage('too-large') };
	const name = existing?.document.name ?? documentName(null, file!.name);
	const hash = toHex(await crypto.subtle.digest('SHA-256', bytes));
	async function duplicate() {
		const [same] = await db
			.select({ id: documents.id, name: documents.name, item: documents.costItemId })
			.from(documents)
			.where(
				and(
					eq(documents.accountId, accountId),
					eq(documents.contentHash, hash),
					documentId ? ne(documents.id, documentId) : undefined
				)
			)
			.limit(1);
		if (!same) return;
		return {
			error: `Diese Datei liegt bereits unter „${same.name}“ vor.`,
			existing: same.item ?? undefined
		};
	}
	const conflict = await duplicate();
	if (conflict) return conflict;
	const mimeType = existing?.contentType ?? file?.type ?? '';
	const xml = /\.xml$/i.test(name) || ['text/xml', 'application/xml'].includes(mimeType);
	let facts = readSuggestion(input.suggestion);
	if (xml) {
		try {
			facts = readInvoiceXml(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
			// Retain a comparison key, never the clear-text bank and tax details of a rule.
			if (facts.identity) facts.identity = await sha256Hex(facts.identity);
		} catch {
			return { error: 'Die XML-Datei lässt sich nicht als UBL- oder CII-Rechnung lesen.' };
		}
	} else if (
		!['application/pdf', 'image/jpeg', 'image/webp', 'image/png'].includes(
			storedMimeType(mimeType, bytes)
		)
	) {
		return { error: 'Bitte verwende PDF, JPG, PNG, WebP oder Rechnungs-XML.' };
	}
	const { draft, rule } = await suggest(db, accountId, facts);
	const receiptDraft = JSON.stringify(draft);
	let id: string;
	try {
		if (documentId) {
			const rows = await db
				.update(documents)
				.set({ contentHash: hash, receiptDraft })
				.where(
					and(
						eq(documents.accountId, accountId),
						eq(documents.id, documentId),
						...unassigned,
						eq(documents.sharedWithTenant, false),
						isNull(documents.receiptDraft)
					)
				)
				.returning({ id: documents.id });
			if (!rows.length) return { error: stale };
			id = documentId;
		} else {
			const stored = await storeDocument(
				db,
				ctx,
				{ name, bytes, mimeType: xml ? 'application/xml' : mimeType, receiptDraft },
				{ storage }
			);
			if (!stored.ok) return { error: documentErrorMessage(stored.reason) };
			id = stored.id;
		}
	} catch (error) {
		const concurrent = await duplicate();
		if (concurrent) return concurrent;
		throw error;
	}
	if (xml && rule) {
		const result = await accept(db, ctx, id, draft.revision, draft.fields, {
			automaticFrom: rule.id,
			automaticPolicy: rule.policy
		});
		if ('items' in result) return result;
	}
	return { id, notice: 'Zur Prüfung gespeichert.' };
}

export async function disableRule(db: Database, ctx: AuditContext, id: string): Promise<Result> {
	const where = and(
		eq(documents.accountId, ctx.accountId),
		eq(documents.id, id),
		isNotNull(documents.receiptRule)
	);
	const [document] = await db.select({ name: documents.name }).from(documents).where(where);
	if (!document) return { error: 'Die Regel ist nicht mehr aktiv.' };
	await runBatch(db, [
		db.update(documents).set({ receiptRule: null, receiptPolicy: null }).where(where),
		auditEntry(db, ctx, 'document', id, 'update', `Folgeregel für ${document.name} deaktiviert`)
	]);
	return { id, notice: 'Regel deaktiviert.' };
}
