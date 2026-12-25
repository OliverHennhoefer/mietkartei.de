import { toHex } from '../encoding';
import {
	and,
	asc,
	count,
	desc,
	eq,
	gte,
	inArray,
	isNotNull,
	isNull,
	or,
	lte,
	sql,
	sum
} from 'drizzle-orm';
import type { SQLiteColumn, SQLiteTable } from 'drizzle-orm/sqlite-core';
import { storedMimeType } from '../domain/documents';
import { auditEntry, type AuditContext } from './audit';
import type { Database } from './db';
import { runBatch } from './db/batch';
import { deleteWithDependents } from './db/dependents';
import { discardFiles } from './document-safety';
import {
	costItems,
	documents,
	receiptItems,
	expenses,
	leases,
	properties,
	tasks,
	tenants,
	units
} from './db/schema';
import { getStorage, storageKey, type Storage } from './storage';
import { accountLimits } from './quotas';

// Documents (Dokumente): uploaded files such as the signed lease, a receipt or a letter. The
// bytes live in the storage adapter under `<accountId>/<documentId>`, the row in `documents`
// says what they are and what they belong to. A document is only ever served to a signed-in
// user of the account that uploaded it.

export const MAX_DOCUMENT_BYTES = 10 * 1024 * 1024;
/** The longest document name that is stored. */
export const MAX_DOCUMENT_NAME = 200;
/** What one account may store in all, so a single account cannot fill the storage. */
export const MAX_ACCOUNT_DOCUMENT_BYTES = 1024 * 1024 * 1024;
export const MAX_ACCOUNT_DOCUMENTS = 2000;

export type Document = typeof documents.$inferSelect;

/** What a document belongs to; every link is optional and checked against the account. */
export type DocumentLinks = {
	propertyId?: string | null;
	unitId?: string | null;
	leaseId?: string | null;
	tenantId?: string | null;
	costItemId?: string | null;
	/** The Ausgabe the document is the receipt of. */
	expenseId?: string | null;
	/** The Schadensmeldung a photo came with; set by the Mieterportal only. */
	taskId?: string | null;
};

export type DocumentFilter = {
	propertyId?: string;
	unitId?: string;
	leaseId?: string;
	tenantId?: string;
	costItemId?: string;
	expenseId?: string;
	/** Only the documents linked to nothing yet: the inbox of uploads, e.g. from the API. */
	unassigned?: boolean;
};

export type DocumentError = 'too-large' | 'empty' | 'unknown-link' | 'quota';

/** The storage adapter of the deployment, unless a test passes its own. */
type StorageOptions = { storage?: Storage };

async function resolveStorage(options: StorageOptions | undefined): Promise<Storage> {
	return options?.storage ?? (await getStorage());
}

type LinkedTable = SQLiteTable & { id: SQLiteColumn; accountId: SQLiteColumn };

const linkTables: [keyof DocumentLinks, LinkedTable][] = [
	['propertyId', properties],
	['unitId', units],
	['leaseId', leases],
	['tenantId', tenants],
	['costItemId', costItems],
	['expenseId', expenses],
	['taskId', tasks]
];

/**
 * Whether every given link points at a row of the account, and a unit or cost item given with a
 * property belongs to it, so the document is not filed under two properties; one query per
 * given link kind.
 */
async function linksBelongToAccount(
	db: Database,
	accountId: string,
	links: DocumentLinks
): Promise<boolean> {
	const checks: Promise<boolean>[] = [];
	for (const [key, table] of linkTables) {
		const id = links[key];
		if (!id) continue;
		if (links.propertyId && (table === units || table === costItems)) {
			const owned = table as typeof units | typeof costItems;
			checks.push(
				db
					.select({ propertyId: owned.propertyId })
					.from(owned)
					.where(and(eq(owned.accountId, accountId), eq(owned.id, id)))
					.then(([row]) => row?.propertyId === links.propertyId)
			);
			continue;
		}
		checks.push(
			db
				.select({ id: table.id })
				.from(table)
				.where(and(eq(table.accountId, accountId), eq(table.id, id)))
				.then(([row]) => Boolean(row))
		);
	}
	return (await Promise.all(checks)).every(Boolean);
}

/**
 * Stores the bytes and the row, atomically as far as two systems allow: the object is written
 * first, so a row never points at nothing; if the row cannot be written, the object is removed
 * again, so nothing is left behind that no row reaches.
 */
export async function storeDocument(
	db: Database,
	context: AuditContext,
	input: {
		name: string;
		mimeType: string;
		bytes: Uint8Array;
		links?: DocumentLinks;
		receiptDraft?: string;
		/** The id of the new document, e.g. the requestId of an API call; a new UUID if left out. */
		id?: string;
	},
	options?: StorageOptions
): Promise<{ ok: true; id: string } | { ok: false; reason: DocumentError }> {
	const { accountId } = context;
	const size = input.bytes.byteLength;
	if (size === 0) return { ok: false, reason: 'empty' };
	if (size > MAX_DOCUMENT_BYTES) return { ok: false, reason: 'too-large' };
	const links = input.links ?? {};
	if (!(await linksBelongToAccount(db, accountId, links))) {
		return { ok: false, reason: 'unknown-link' };
	}
	const [stored] = await db
		.select({ documents: count(), bytes: sum(documents.size) })
		.from(documents)
		.where(eq(documents.accountId, accountId));
	if (
		accountLimits() &&
		(stored.documents >= MAX_ACCOUNT_DOCUMENTS ||
			Number(stored.bytes ?? 0) + size > MAX_ACCOUNT_DOCUMENT_BYTES)
	) {
		return { ok: false, reason: 'quota' };
	}

	const name = input.name.trim().slice(0, MAX_DOCUMENT_NAME).trim() || 'Dokument';
	const mimeType = storedMimeType(input.mimeType, input.bytes);
	const id = input.id ?? crypto.randomUUID();
	// A caller's id may arrive twice at once (a retry while the first call still runs); each call
	// then writes a file of its own, so the call that loses the insert cannot overwrite the bytes
	// of the one that won.
	const key = storageKey(accountId, input.id ? crypto.randomUUID() : id);
	const storage = await resolveStorage(options);
	const contentHash = toHex(await crypto.subtle.digest('SHA-256', input.bytes.slice()));

	await storage.put(key, input.bytes, mimeType);
	try {
		await runBatch(db, [
			db.insert(documents).values({
				id,
				accountId,
				name,
				mimeType,
				size,
				storageKey: key,
				contentHash,
				receiptDraft: input.receiptDraft ?? null,
				propertyId: links.propertyId ?? null,
				unitId: links.unitId ?? null,
				leaseId: links.leaseId ?? null,
				tenantId: links.tenantId ?? null,
				costItemId: links.costItemId ?? null,
				expenseId: links.expenseId ?? null,
				taskId: links.taskId ?? null,
				uploadedBy: context.userId
			}),
			auditEntry(db, context, 'document', id, 'upload', `Dokument ${name} hochgeladen`)
		]);
	} catch (error) {
		// The original error is what the caller needs to see, even if the cleanup fails too.
		await storage.delete(key).catch(() => undefined);
		throw error;
	}
	return { ok: true, id };
}

export async function getDocument(
	db: Database,
	accountId: string,
	documentId: string
): Promise<Document | undefined> {
	const [document] = await db
		.select()
		.from(documents)
		.where(and(eq(documents.accountId, accountId), eq(documents.id, documentId)));
	return document;
}

/**
 * The document with its bytes, for the download route, which builds the Response itself.
 * Undefined when the document is not in the account or its object is gone.
 */
export async function openDocument(
	db: Database,
	accountId: string,
	documentId: string,
	options?: StorageOptions
): Promise<
	{ document: Document; body: ReadableStream; contentType: string; size: number } | undefined
> {
	const document = await getDocument(db, accountId, documentId);
	if (!document) return undefined;
	const storage = await resolveStorage(options);
	const object = await storage.get(document.storageKey);
	if (!object) return undefined;
	// The row's type is what was uploaded; the adapter may have lost its copy (fs sidecar file).
	return { document, body: object.body, contentType: document.mimeType, size: object.size };
}

/** The receipts of the expenses of a date range, by expense id, for the list of Ausgaben. */
export async function expenseReceipts(
	db: Database,
	accountId: string,
	range: { from: string; to: string }
): Promise<Record<string, { id: string; name: string; mimeType: string }[]>> {
	const rows = await db
		.select({
			id: documents.id,
			name: documents.name,
			mimeType: documents.mimeType,
			expenseId: documents.expenseId
		})
		.from(documents)
		.innerJoin(expenses, eq(expenses.id, documents.expenseId))
		.where(
			and(
				eq(documents.accountId, accountId),
				gte(expenses.date, range.from),
				lte(expenses.date, range.to)
			)
		)
		.orderBy(asc(documents.createdAt), asc(documents.name));
	const receipts: Record<string, { id: string; name: string; mimeType: string }[]> = {};
	for (const { expenseId, ...receipt } of rows) (receipts[expenseId!] ??= []).push(receipt);
	return receipts;
}

/** A document linked to nothing: no record of the account says what it belongs to. */
export const unassigned = [
	isNull(documents.propertyId),
	isNull(documents.unitId),
	isNull(documents.leaseId),
	isNull(documents.tenantId),
	isNull(documents.costItemId),
	isNull(documents.expenseId),
	isNull(documents.taskId)
];

export async function countReceiptDrafts(db: Database, accountId: string) {
	const [row] = await db
		.select({ value: count() })
		.from(documents)
		.where(
			and(eq(documents.accountId, accountId), isNotNull(documents.receiptDraft), ...unassigned)
		);
	return row.value;
}

/** How many documents wait in the inbox, for the hint on the Dokumente page. */
export async function countUnassignedDocuments(db: Database, accountId: string): Promise<number> {
	const [row] = await db
		.select({ value: count() })
		.from(documents)
		.where(and(eq(documents.accountId, accountId), ...unassigned));
	return row.value;
}

/**
 * Replaces what the document belongs to, e.g. when a document from the inbox is assigned. The
 * Schadensmeldung of a tenant's photo stays. A document shared in the Mieterportal of its lease
 * is no longer shared once it leaves that lease: the tenants of another lease see it only when it
 * is shared with them on purpose.
 */
export async function updateDocumentLinks(
	db: Database,
	context: AuditContext,
	documentId: string,
	links: Omit<DocumentLinks, 'taskId'>
): Promise<{ ok: true } | { ok: false; reason: 'missing' | 'unknown-link' }> {
	const document = await getDocument(db, context.accountId, documentId);
	if (!document) return { ok: false, reason: 'missing' };
	if (
		document.receiptDraft ||
		(
			await db
				.select({ id: receiptItems.id })
				.from(receiptItems)
				.where(
					and(
						eq(receiptItems.accountId, context.accountId),
						eq(receiptItems.documentId, documentId)
					)
				)
				.limit(1)
		).length
	)
		return { ok: false, reason: 'unknown-link' };
	if (!(await linksBelongToAccount(db, context.accountId, links))) {
		return { ok: false, reason: 'unknown-link' };
	}
	await runBatch(db, [
		db
			.update(documents)
			.set({
				...(document.costItemId === (links.costItemId ?? null)
					? {}
					: {
							receiptRule: null,
							receiptPolicy: null,
							receiptAutomatic: false,
							invoiceKey: null,
							invoiceNumber: null
						}),
				propertyId: links.propertyId ?? null,
				unitId: links.unitId ?? null,
				leaseId: links.leaseId ?? null,
				tenantId: links.tenantId ?? null,
				costItemId: links.costItemId ?? null,
				expenseId: links.expenseId ?? null,
				// Decided on the row as it is at the update, so a share in the meantime cannot follow
				// the document to another lease.
				sharedWithTenant: sql`case when ${documents.leaseId} is ${links.leaseId ?? null} then ${documents.sharedWithTenant} else 0 end`
			})
			.where(and(eq(documents.accountId, context.accountId), eq(documents.id, documentId))),
		auditEntry(
			db,
			context,
			'document',
			documentId,
			'update',
			`Zuordnung von Dokument ${document.name} geändert`
		)
	]);
	return { ok: true };
}

/** The documents of the account, newest first, narrowed to what the given links point at. */
export async function listDocuments(
	db: Database,
	accountId: string,
	filter: DocumentFilter = {}
): Promise<Document[]> {
	const conditions = [eq(documents.accountId, accountId)];
	if (filter.propertyId) conditions.push(eq(documents.propertyId, filter.propertyId));
	if (filter.unitId) conditions.push(eq(documents.unitId, filter.unitId));
	if (filter.leaseId) conditions.push(eq(documents.leaseId, filter.leaseId));
	if (filter.tenantId) conditions.push(eq(documents.tenantId, filter.tenantId));
	if (filter.costItemId)
		conditions.push(
			or(
				eq(documents.costItemId, filter.costItemId),
				inArray(
					documents.id,
					db
						.select({ id: receiptItems.documentId })
						.from(receiptItems)
						.where(
							and(
								eq(receiptItems.accountId, accountId),
								eq(receiptItems.costItemId, filter.costItemId)
							)
						)
				)
			)!
		);
	if (filter.expenseId) conditions.push(eq(documents.expenseId, filter.expenseId));
	if (filter.unassigned) conditions.push(...unassigned);
	return db
		.select()
		.from(documents)
		.where(and(...conditions))
		.orderBy(desc(documents.createdAt), asc(documents.name));
}

/**
 * Deletes the row and notes its file as discarded in the same batch (discardFiles): the file stays
 * for TRASH_DAYS, so it can be put back, and a database restore finds it. Returns false when the
 * document is not in the account.
 */
export async function deleteDocument(
	db: Database,
	context: AuditContext,
	documentId: string,
	options?: StorageOptions & {
		/** Deletes the file instead, for taking back what a failed step stored a moment ago. */
		permanently?: boolean;
	}
): Promise<boolean> {
	const document = await getDocument(db, context.accountId, documentId);
	if (!document) return false;
	if (options?.permanently) await (await resolveStorage(options)).delete(document.storageKey);
	const where = and(eq(documents.accountId, context.accountId), eq(documents.id, documentId));
	await runBatch(db, [
		...(options?.permanently ? [] : [discardFiles(db, where)]),
		...deleteWithDependents(db, documents, where),
		auditEntry(db, context, 'document', documentId, 'delete', `Dokument ${document.name} gelöscht`)
	]);
	return true;
}
