import {
	and,
	asc,
	eq,
	gte,
	inArray,
	isNull,
	lt,
	ne,
	notExists,
	notInArray,
	or,
	sql,
	type SQL
} from 'drizzle-orm';
import { actorName, type AuditContext } from './audit';
import type { Database } from './db';
import { chunk, chunkIds, rowsPerStatement, runBatch } from './db/batch';
import { hasAdditionalLinks } from './document-cost-items';
import {
	associationStatements,
	auditLog,
	discardedFiles,
	documentBackups,
	documents
} from './db/schema';
import { BACKUP_REFRESH_DAYS, getStorage, TRASH_DAYS, type Storage } from './storage';

// The hourly upkeep of the documents (routes/api/jobs). Both jobs read what to do from the
// database instead of listing the buckets, so a run costs the same few statements and at most a
// batch of storage calls however many files there are: the files of documents deleted more than
// TRASH_DAYS ago go (discarded_files), and documents without a current copy go to the backup
// bucket of app.mietkartei.de a batch at a time (document_backups).

/**
 * How many documents one run copies at most: each takes two subrequests of the Worker, and an
 * hourly run catches up with a large backlog within a day.
 */
export const BACKUP_BATCH = 200;

/** How many discarded files one run deletes at most: one bulk delete on R2. */
export const PURGE_BATCH = 1000;

const day = 86_400_000;

// A receipt normally belongs to its property and cost item. Any other attachment keeps the file.
export const noOtherLinks = [
	isNull(documents.unitId),
	isNull(documents.leaseId),
	isNull(documents.tenantId),
	isNull(documents.expenseId),
	isNull(documents.handoverId),
	isNull(documents.equipmentId),
	isNull(documents.taskId)
];

/** Recheck ownership in the batch that discards the file and deletes its links. */
export function exclusiveReceipt(db: Database, costItemId: string) {
	return and(
		eq(documents.costItemId, costItemId),
		...noOtherLinks,
		sql`not ${hasAdditionalLinks}`,
		notExists(
			db
				.select({ one: sql`1` })
				.from(associationStatements)
				.where(
					and(
						eq(associationStatements.accountId, documents.accountId),
						eq(associationStatements.documentId, documents.id)
					)
				)
		)
	);
}

/** Read the name and check ownership in the delete batch. A receipt that gained
 * another link after the initial read must not get a deletion entry. */
export function auditDocumentDeletion(
	db: Database,
	context: AuditContext,
	documentId: string,
	where: SQL | undefined,
	auditId: string = crypto.randomUUID()
) {
	return db.insert(auditLog).select(
		db
			.select({
				id: sql<string>`${auditId}`.as('id'),
				accountId: documents.accountId,
				userId: sql<string | null>`${context.userId}`.as('user_id'),
				actorName: (actorName(context.userId) ?? sql<null>`null`).as('actor_name'),
				at: sql<Date>`(unixepoch('subsec') * 1000)`.as('created_at'),
				entity: sql<string>`'document'`.as('entity'),
				entityId: documents.id,
				action: sql<string>`'delete'`.as('action'),
				summary: sql<string>`'Dokument ' || ${documents.name} || ' gelöscht'`.as('summary')
			})
			.from(documents)
			.where(and(eq(documents.id, documentId), where))
	);
}

/**
 * The statement that notes the files of the documents `where` selects as discarded, for the same
 * batch that deletes their rows: the files stay for TRASH_DAYS and then purgeDiscarded deletes
 * them, unless a document uses the key again by then. A key discarded again starts over.
 */
export function discardFiles(db: Database, where: SQL | undefined) {
	return db
		.insert(discardedFiles)
		.select(
			db
				.select({
					storageKey: documents.storageKey,
					discardedAt: sql<Date>`(unixepoch('subsec') * 1000)`.as('discarded_at')
				})
				.from(documents)
				.where(where)
		)
		.onConflictDoUpdate({
			target: discardedFiles.storageKey,
			set: { discardedAt: sql`excluded.discarded_at` }
		});
}

/**
 * Deletes the files of documents discarded more than TRASH_DAYS ago, and what version 0.4.0 moved
 * to the trash before then; returns how many files. A key a document uses again (a database
 * restore brought it back) keeps its file and only leaves discarded_files.
 */
export async function purgeDiscarded(
	db: Database,
	options?: { storage?: Storage; now?: Date }
): Promise<number> {
	const storage = options?.storage ?? (await getStorage());
	const now = options?.now ?? new Date();
	const before = new Date(now.getTime() - TRASH_DAYS * day);
	const due = await db
		.select({
			key: discardedFiles.storageKey,
			// Spelled out: inside one table's select, drizzle leaves the column names unqualified.
			used: sql<number>`exists (select 1 from "documents" where "documents"."storage_key" = "discarded_files"."storage_key")`
		})
		.from(discardedFiles)
		.where(lt(discardedFiles.discardedAt, before))
		.orderBy(asc(discardedFiles.discardedAt))
		.limit(PURGE_BATCH);
	const unused = due.filter((row) => !row.used).map((row) => row.key);
	// The files first: a failure leaves the rows, and the next run tries again.
	if (unused.length > 0) await storage.deleteMany(unused);
	await runBatch(
		db,
		chunkIds(due.map((row) => row.key)).map((keys) =>
			db
				.delete(discardedFiles)
				.where(
					and(inArray(discardedFiles.storageKey, keys), lt(discardedFiles.discardedAt, before))
				)
		)
	);
	return unused.length + (await storage.purgeTrash(before));
}

/**
 * Copies the next batch of documents into the backup bucket: those without a copy first, then
 * those whose copy is older than BACKUP_REFRESH_DAYS or has another size. A document whose file
 * is missing is noted with a null size and tried again a day later, so such documents cannot fill
 * every batch. Returns how many were copied; 0 where there is no backup bucket. Rows of keys no
 * document uses any more go.
 */
export async function backUpDocuments(
	db: Database,
	options?: { storage?: Storage; now?: Date }
): Promise<number> {
	const storage = options?.storage ?? (await getStorage());
	const backUp = storage.backUp;
	if (!backUp) return 0;
	const now = options?.now ?? new Date();
	const refresh = new Date(now.getTime() - BACKUP_REFRESH_DAYS * day);
	const retry = new Date(now.getTime() - day);
	const due = await db
		.select({ key: documents.storageKey })
		.from(documents)
		.leftJoin(documentBackups, eq(documentBackups.storageKey, documents.storageKey))
		.where(
			or(
				isNull(documentBackups.storageKey),
				lt(documentBackups.copiedAt, refresh),
				ne(documentBackups.size, documents.size),
				and(isNull(documentBackups.size), lt(documentBackups.copiedAt, retry))
			)
		)
		.orderBy(sql`${documentBackups.copiedAt} is not null`, asc(documentBackups.copiedAt))
		.limit(BACKUP_BATCH);
	let copied = 0;
	const recorded: { storageKey: string; size: number | null; copiedAt: Date }[] = [];
	try {
		for (const { key } of due) {
			// undefined: the file is missing (the download says so); noted to try again a day later.
			const size = (await backUp(key)) ?? null;
			recorded.push({ storageKey: key, size, copiedAt: now });
			if (size !== null) copied++;
		}
	} finally {
		// Record what already copied in one batch (cutting 200 D1 roundtrips down to a few
		// statements), even if a later file fails.
		if (recorded.length > 0) {
			await runBatch(
				db,
				chunk(recorded, rowsPerStatement(documentBackups)).map((rows) =>
					db
						.insert(documentBackups)
						.values(rows)
						.onConflictDoUpdate({
							target: documentBackups.storageKey,
							set: { size: sql`excluded.size`, copiedAt: sql`excluded.copied_at` }
						})
				)
			);
		}
	}
	await db
		.delete(documentBackups)
		.where(
			notInArray(
				documentBackups.storageKey,
				db.select({ key: documents.storageKey }).from(documents)
			)
		);
	return copied;
}

/** The discarded files and backup rows of an account, for deleting it. */
export function storageRowsOf(db: Database, prefix: string) {
	if (!prefix.endsWith('/')) throw new Error(`Invalid storage prefix: ${prefix}`);
	// '0' (0x30) follows '/' (0x2F) in ASCII, so >= prefix AND < end is an exact, wildcard-free
	// range scan over the PRIMARY KEY index.
	const end = `${prefix.slice(0, -1)}0`;
	return [
		db
			.delete(discardedFiles)
			.where(and(gte(discardedFiles.storageKey, prefix), lt(discardedFiles.storageKey, end))),
		db
			.delete(documentBackups)
			.where(and(gte(documentBackups.storageKey, prefix), lt(documentBackups.storageKey, end)))
	];
}
