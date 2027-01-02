import {
	and,
	asc,
	count,
	desc,
	eq,
	getTableColumns,
	gte,
	inArray,
	isNotNull,
	isNull,
	lte,
	notInArray,
	or,
	sql,
	sum
} from 'drizzle-orm';
import type { SQLiteColumn, SQLiteTable } from 'drizzle-orm/sqlite-core';
import {
	documentLinkKeys,
	documentLinkVersion,
	linkedItemIds,
	MAX_DOCUMENT_ITEMS,
	storedMimeType,
	type ExtractedDocumentPage
} from '../domain/documents';
import { handoverSignatureCategoryValues, isHandoverSignatureCategory } from '../domain/handover';
import { auditEntry, type AuditContext } from './audit';
import type { Database, ListPage } from './db';
import { additionalLinks, documentItemIds, linkedToItem } from './document-cost-items';
import { indexDocumentBytes } from './document-text';
import { runBatch, selectInChunks } from './db/batch';
import { deleteWithDependents } from './db/dependents';
import { isConflictError } from './db/errors';
import {
	auditDocumentDeletion,
	discardFiles,
	exclusiveReceipt,
	noOtherLinks
} from './document-safety';
import {
	associationStatements,
	auditLog,
	costItems,
	documentCostItems,
	documents,
	equipment,
	expenses,
	handoverProtocols,
	leases,
	properties,
	statementReceiptShares,
	tasks,
	tenants,
	units
} from './db/schema';
import { getStorage, storageKey, type Storage } from './storage';
import { accountLimits } from './quotas';

// Documents (Dokumente): uploaded files such as the signed lease, a receipt or a letter. The
// bytes live in the storage adapter under `<accountId>/<documentId>`, the row in `documents`
// says what they are and what they belong to. Portal routes check the lease and sharing first.

export const MAX_DOCUMENT_BYTES = 10 * 1024 * 1024;
/** The longest document name that is stored. */
export const MAX_DOCUMENT_NAME = 200;
/** What one account may store in all, so a single account cannot fill the storage. */
export const MAX_ACCOUNT_DOCUMENT_BYTES = 1024 * 1024 * 1024;
export const MAX_ACCOUNT_DOCUMENTS = 2000;

export type Document = typeof documents.$inferSelect & { costItemIds: string[] };
const documentFields = { ...getTableColumns(documents), costItemIds: documentItemIds };

/** What a document belongs to; every link is optional and checked against the account. */
export type DocumentLinks = {
	propertyId?: string | null;
	unitId?: string | null;
	leaseId?: string | null;
	tenantId?: string | null;
	costItemId?: string | null;
	costItemIds?: string[];
	/** The Ausgabe the document is the receipt of. */
	expenseId?: string | null;
	/** A damage photo or an inspection record. */
	taskId?: string | null;
	/** A maintenance contract for a device. */
	equipmentId?: string | null;
};

export type DocumentFilter = {
	page?: ListPage;
	propertyId?: string;
	unitId?: string;
	leaseId?: string;
	tenantId?: string;
	costItemId?: string;
	expenseId?: string;
	/** Only the documents linked to nothing yet: the inbox of uploads, e.g. from the API. */
	unassigned?: boolean;
	/** Include internal handover signature PNGs (used by account export). */
	includeSignatures?: boolean;
};

export type DocumentError = 'too-large' | 'empty' | 'unknown-link' | 'quota';

/** The storage adapter of the deployment, unless a test passes its own. */
type StorageOptions = { storage?: Storage };

async function resolveStorage(options: StorageOptions | undefined): Promise<Storage> {
	return options?.storage ?? (await getStorage());
}

type LinkedTable = SQLiteTable & { id: SQLiteColumn; accountId: SQLiteColumn };

const linkTables: [Exclude<keyof DocumentLinks, 'costItemIds'>, LinkedTable][] = [
	['propertyId', properties],
	['unitId', units],
	['leaseId', leases],
	['tenantId', tenants],
	['expenseId', expenses],
	['equipmentId', equipment],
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
	if (links.equipmentId && !links.propertyId) return false;
	const ids = linkedItemIds(links);
	if (
		ids.length > MAX_DOCUMENT_ITEMS ||
		new Set(ids).size !== ids.length ||
		(links.costItemIds && links.costItemId)
	)
		return false;
	const checks: Promise<boolean>[] = [];
	if (ids.length) {
		checks.push(
			selectInChunks(ids, (group) =>
				db
					.select({ propertyId: costItems.propertyId })
					.from(costItems)
					.where(and(eq(costItems.accountId, accountId), inArray(costItems.id, group)))
			).then(
				(rows) =>
					rows.length === ids.length &&
					rows.every((row) => row.propertyId === (links.propertyId ?? rows[0].propertyId))
			)
		);
	}
	for (const [key, table] of linkTables) {
		const id = links[key];
		if (!id) continue;
		if (links.propertyId && (table === units || table === equipment)) {
			const owned = table as typeof units | typeof equipment;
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

/** Check a single upload or an entire series of generated PDFs before writing any file. */
export async function fitsDocumentQuota(
	db: Database,
	accountId: string,
	files: number,
	bytes: number
) {
	if (!accountLimits()) return true;
	const [stored] = await db
		.select({ documents: count(), bytes: sum(documents.size) })
		.from(documents)
		.where(eq(documents.accountId, accountId));
	return (
		stored.documents + files <= MAX_ACCOUNT_DOCUMENTS &&
		Number(stored.bytes ?? 0) + bytes <= MAX_ACCOUNT_DOCUMENT_BYTES
	);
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
		category?: string | null;
		mimeType: string;
		bytes: Uint8Array;
		links?: DocumentLinks;
		/** Set for handover photos uploaded on the Übergabe tab or via the API. */
		handoverId?: string;
		/** Optional SHA-256 hex digest and JSON draft when stored via the receipt inbox. */
		contentHash?: string | null;
		receiptDraft?: string | null;
		/** Optional client-extracted pages (e.g. from pdf-reader.ts) for higher PDF fidelity. */
		extractedPages?: readonly ExtractedDocumentPage[];
		/** The id of the new document, e.g. the requestId of an API call; a new UUID if left out. */
		id?: string;
	},
	options?: StorageOptions & {
		/** Save records referring to this document in the same batch, including file cleanup on failure. */
		withDocument?: (id: string) => Parameters<typeof runBatch>[1];
	}
): Promise<{ ok: true; id: string } | { ok: false; reason: DocumentError }> {
	const { accountId } = context;
	const size = input.bytes.byteLength;
	if (size === 0) return { ok: false, reason: 'empty' };
	if (size > MAX_DOCUMENT_BYTES) return { ok: false, reason: 'too-large' };
	const links = input.links ?? {};
	const itemIds = linkedItemIds(links);
	if (!(await linksBelongToAccount(db, accountId, links))) {
		return { ok: false, reason: 'unknown-link' };
	}
	if (input.handoverId !== undefined) {
		const [protocol] = await db
			.select({ leaseId: handoverProtocols.leaseId })
			.from(handoverProtocols)
			.where(
				and(eq(handoverProtocols.accountId, accountId), eq(handoverProtocols.id, input.handoverId))
			);
		if (!protocol || protocol.leaseId !== links.leaseId)
			return { ok: false, reason: 'unknown-link' };
	}
	if (!(await fitsDocumentQuota(db, accountId, 1, size))) {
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

	await storage.put(key, input.bytes, mimeType);
	try {
		await runBatch(db, [
			db.insert(documents).values({
				id,
				accountId,
				name,
				category: input.category,
				mimeType,
				size,
				storageKey: key,
				propertyId: links.propertyId ?? null,
				unitId: links.unitId ?? null,
				leaseId: links.leaseId ?? null,
				tenantId: links.tenantId ?? null,
				costItemId: itemIds[0] ?? null,
				expenseId: links.expenseId ?? null,
				taskId: links.taskId ?? null,
				handoverId: input.handoverId ?? null,
				equipmentId: links.equipmentId ?? null,
				contentHash: input.contentHash ?? null,
				receiptDraft: input.receiptDraft ?? null,
				uploadedBy: context.userId
			}),
			...additionalLinks(db, accountId, id, itemIds),
			auditEntry(db, context, 'document', id, 'upload', `Dokument ${name} hochgeladen`),
			...(options?.withDocument?.(id) ?? [])
		]);
	} catch (error) {
		// The original error is what the caller needs to see, even if the cleanup fails too.
		await storage.delete(key).catch(() => undefined);
		if (
			itemIds.length > 1 &&
			isConflictError(error) &&
			!(await linksBelongToAccount(db, accountId, links))
		)
			return { ok: false, reason: 'unknown-link' };
		throw error;
	}
	await indexDocumentBytes(db, accountId, id, input.bytes, mimeType, input.extractedPages);
	return { ok: true, id };
}

export async function getDocument(
	db: Database,
	accountId: string,
	documentId: string
): Promise<Document | undefined> {
	const [document] = await db
		.select(documentFields)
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
export const unlinked = [
	isNull(documents.propertyId),
	isNull(documents.costItemId),
	...noOtherLinks
];

/** An unassigned document outside the receipt inbox. */
export const unassigned = [...unlinked, isNull(documents.receiptDraft)];

/** How many documents wait in the receipt inbox for review. */
export async function countReceiptDrafts(db: Database, accountId: string): Promise<number> {
	const [row] = await db
		.select({ value: count() })
		.from(documents)
		.where(and(eq(documents.accountId, accountId), isNotNull(documents.receiptDraft), ...unlinked));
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
	links: Omit<DocumentLinks, 'taskId' | 'equipmentId'>,
	category?: string | null,
	original?: { links: string; category: string | null }
): Promise<
	| { ok: true }
	| {
			ok: false;
			reason:
				| 'missing'
				| 'unknown-link'
				| 'property-locked'
				| 'draft-locked'
				| 'signature-locked'
				| 'stale';
	  }
> {
	const document = await getDocument(db, context.accountId, documentId);
	if (!document) return { ok: false, reason: 'missing' };
	if (document.receiptDraft !== null) return { ok: false, reason: 'draft-locked' };
	if (
		isHandoverSignatureCategory(document.category) ||
		(category !== undefined && isHandoverSignatureCategory(category))
	) {
		return { ok: false, reason: 'signature-locked' };
	}
	// Compare with what the user saw, not just with today's row. A label and the links
	// can be edited independently. A combined edit needs both original values.
	const currentLinks = documentLinkVersion(document);
	const previous = original ?? { links: currentLinks, category: document.category };
	const relink = documentLinkVersion(links) !== previous.links;
	const relabel = category !== undefined && category !== previous.category;
	if (!relink && !relabel) return { ok: true };
	if (
		(!original && relink && relabel) ||
		(relink && previous.links !== currentLinks) ||
		(relabel && previous.category !== document.category)
	)
		return { ok: false, reason: 'stale' };
	const propertyChanged = relink && document.propertyId !== (links.propertyId ?? null);
	// A maintenance record belongs with its property even when edited from the inbox.
	if (propertyChanged) {
		if (document.equipmentId) return { ok: false, reason: 'property-locked' };
		if (document.taskId) {
			const [task] = await db
				.select({ equipmentId: tasks.equipmentId })
				.from(tasks)
				.where(and(eq(tasks.id, document.taskId), eq(tasks.accountId, context.accountId)));
			if (task?.equipmentId) return { ok: false, reason: 'property-locked' };
		}
	}
	if (relink && !(await linksBelongToAccount(db, context.accountId, links))) {
		return { ok: false, reason: 'unknown-link' };
	}
	// Keep the primary stable regardless of checkbox order. The invoice still counts as
	// booked as long as at least one of its previous assignments remains.
	const requested = linkedItemIds(links);
	const itemIds =
		document.costItemId && requested.includes(document.costItemId)
			? [document.costItemId, ...requested.filter((id) => id !== document.costItemId)]
			: requested;
	const keepsInvoice = requested.some((id) => document.costItemIds.includes(id));
	const statements = [
		// Check the fields being written again in the batch, before revoking any grants.
		// A conflicting row hits its own primary key and rolls back the entire assignment.
		db.insert(documents).select(
			db
				.select()
				.from(documents)
				.where(
					and(
						eq(documents.accountId, context.accountId),
						eq(documents.id, documentId),
						or(
							isNotNull(documents.receiptDraft),
							relink
								? sql`${documentItemIds} <> ${JSON.stringify(document.costItemIds)}`
								: undefined,
							relabel ? sql`${documents.category} is not ${document.category}` : undefined,
							...(relink
								? documentLinkKeys.map((key) => sql`${documents[key]} is not ${document[key]}`)
								: [])
						)
					)
				)
		),
		// A receipt approved for a particular statement line must never follow a reassignment.
		...(!relink
			? []
			: [
					db
						.delete(documentCostItems)
						.where(
							and(
								eq(documentCostItems.accountId, context.accountId),
								eq(documentCostItems.documentId, documentId)
							)
						),
					db
						.delete(statementReceiptShares)
						.where(
							and(
								eq(statementReceiptShares.accountId, context.accountId),
								eq(statementReceiptShares.documentId, documentId)
							)
						)
				]),
		...(propertyChanged
			? [
					db
						.update(associationStatements)
						.set({ documentId: null })
						.where(
							and(
								eq(associationStatements.accountId, context.accountId),
								eq(associationStatements.documentId, documentId)
							)
						)
				]
			: []),
		db
			.update(documents)
			.set(
				!relink
					? { category }
					: {
							...(relabel ? { category } : {}),
							propertyId: links.propertyId ?? null,
							unitId: links.unitId ?? null,
							leaseId: links.leaseId ?? null,
							tenantId: links.tenantId ?? null,
							costItemId: itemIds[0] ?? null,
							expenseId: links.expenseId ?? null,
							...(keepsInvoice ? {} : { invoiceKey: null, invoiceNumber: null }),
							// Decided on the row as it is at the update, so a share in the meantime cannot follow
							// the document to another lease.
							sharedWithTenant: sql`case when ${documents.leaseId} is ${links.leaseId ?? null} then ${documents.sharedWithTenant} else 0 end`,
							handoverId: sql`case when ${documents.leaseId} is ${links.leaseId ?? null} then ${documents.handoverId} end`,
							...(propertyChanged ? { letterBatchId: null } : {})
						}
			)
			.where(and(eq(documents.accountId, context.accountId), eq(documents.id, documentId))),
		...(relink ? additionalLinks(db, context.accountId, documentId, itemIds) : []),
		auditEntry(
			db,
			context,
			'document',
			documentId,
			'update',
			!relink
				? `Dokumentart von ${document.name} geändert`
				: `Zuordnung von Dokument ${document.name} geändert`
		)
	];
	try {
		await runBatch(db, statements);
	} catch (error) {
		if (!isConflictError(error)) throw error;
		const latest = await getDocument(db, context.accountId, documentId);
		if (!latest) return { ok: false, reason: 'missing' };
		return { ok: false, reason: latest.receiptDraft !== null ? 'draft-locked' : 'stale' };
	}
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
	if (filter.costItemId) conditions.push(linkedToItem(db, filter.costItemId)!);
	if (filter.expenseId) conditions.push(eq(documents.expenseId, filter.expenseId));
	if (filter.unassigned) conditions.push(...unassigned);
	if (!filter.includeSignatures) {
		conditions.push(
			or(
				isNull(documents.category),
				notInArray(documents.category, handoverSignatureCategoryValues)
			)!
		);
	}
	const rows = db
		.select(documentFields)
		.from(documents)
		.where(and(...conditions))
		.orderBy(desc(documents.createdAt), asc(documents.name), asc(documents.id));
	return filter.page ? rows.limit(filter.page.limit).offset(filter.page.offset) : rows;
}

/**
 * Deletes the row and notes its file as discarded in the same batch (discardFiles): the file stays
 * for TRASH_DAYS, so it can be put back, and a database restore finds it. Returns false when the
 * document is not in the account or no longer belongs exclusively to onlyItem.
 */
export async function deleteDocument(
	db: Database,
	context: AuditContext,
	documentId: string,
	options?: StorageOptions &
		({ onlyItem?: string; permanently?: false } | { permanently: true; onlyItem?: never })
): Promise<boolean> {
	if (options?.permanently) {
		// Only for taking back a file that a failed step stored a moment ago.
		const document = await getDocument(db, context.accountId, documentId);
		if (!document) return false;
		await (await resolveStorage(options)).delete(document.storageKey);
	}
	const where = and(
		eq(documents.accountId, context.accountId),
		eq(documents.id, documentId),
		options?.onlyItem !== undefined ? exclusiveReceipt(db, options.onlyItem) : undefined
	);
	const auditId = crypto.randomUUID();
	await runBatch(db, [
		auditDocumentDeletion(db, context, documentId, where, auditId),
		...(options?.permanently ? [] : [discardFiles(db, where)]),
		...deleteWithDependents(db, documents, where)
	]);
	// Check this batch's result, even if another request has since deleted the file.
	const [deleted] = await db
		.select({ id: auditLog.id })
		.from(auditLog)
		.where(eq(auditLog.id, auditId));
	return !!deleted;
}
