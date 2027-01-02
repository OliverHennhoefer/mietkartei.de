import { and, asc, desc, eq, notInArray, sql } from 'drizzle-orm';
import type { Database } from './db';
import { auditLog, users, type AuditAction } from './db/schema';

/** Entries written in the same millisecond keep the order they were inserted in. */
const insertOrder = sql`"audit_log"."rowid"`;

// Every change a landlord would want to look up later gets one line: who, when, what.
// The summary is a German sentence, e.g. "Objekt Lindenstraße 4 angelegt".

export type AuditContext = { accountId: string; userId: string | null };

/**
 * The user's name as the log keeps it, read in the insert itself (every insert into audit_log
 * sets actorName with it): it outlives the user, whose
 * user_id the log loses when they are removed. The email address stands in for a missing name.
 */
export function actorName(userId: string | null) {
	if (userId === null) return null;
	return sql<
		string | null
	>`(select coalesce(nullif(trim(${users.name}), ''), ${users.email}) from ${users} where ${users.id} = ${userId})`;
}

/** Builds the insert statement, to run in the same runBatch as the change it records. */
export function auditEntry(
	db: Database,
	context: AuditContext,
	entity: string,
	entityId: string,
	action: AuditAction,
	summary: string
) {
	return db.insert(auditLog).values({
		accountId: context.accountId,
		userId: context.userId,
		actorName: actorName(context.userId),
		entity,
		entityId,
		action,
		summary
	});
}

/** Entities that reveal owner-only banking, access credentials or co-owner management. */
const OWNER_ONLY_ENTITIES: string[] = [
	'bankAccount',
	'bankImport',
	'api_key',
	'invitation',
	'co_owner',
	'inbound_email_inbox'
];

/**
 * The newest entries of the account's log. Use the last id as a cursor so new entries
 * between reads do not shift the next page, even within the same millisecond.
 */
export async function listAuditLog(
	db: Database,
	accountId: string,
	{
		entity,
		entityId,
		beforeId,
		hideOwnerEntries = false,
		hideBankAccounts = false,
		limit = 200
	}: {
		entity?: string;
		entityId?: string;
		beforeId?: string;
		hideOwnerEntries?: boolean;
		hideBankAccounts?: boolean;
		limit?: number;
	} = {}
) {
	const scope = and(
		eq(auditLog.accountId, accountId),
		// Apply before the cursor and limit. Owner-only summaries can contain bank IBANs,
		// import filenames, API key names, invitations or co-owner profile changes.
		hideOwnerEntries || hideBankAccounts
			? notInArray(auditLog.entity, OWNER_ONLY_ENTITIES)
			: undefined,
		entity ? eq(auditLog.entity, entity) : undefined,
		entityId ? eq(auditLog.entityId, entityId) : undefined
	);
	// A cursor outside this filtered log matches nothing.
	const cursor = beforeId
		? db
				.select({ at: auditLog.at, order: insertOrder })
				.from(auditLog)
				.where(and(scope, eq(auditLog.id, beforeId)))
		: undefined;
	return db
		.select({
			id: auditLog.id,
			at: auditLog.at,
			entity: auditLog.entity,
			entityId: auditLog.entityId,
			action: auditLog.action,
			summary: auditLog.summary,
			userEmail: users.email,
			// A removed user is still named, as they were named then.
			userName: sql<string | null>`coalesce(nullif(trim(${users.name}), ''), ${auditLog.actorName})`
		})
		.from(auditLog)
		.leftJoin(users, eq(auditLog.userId, users.id))
		.where(and(scope, cursor && sql`(${auditLog.at}, ${insertOrder}) < ${cursor}`))
		.orderBy(desc(auditLog.at), desc(insertOrder))
		.limit(limit);
}

/** The distinct entities the account's log holds, for the filter. */
export async function listAuditEntities(
	db: Database,
	accountId: string,
	{ hideOwnerEntries = false }: { hideOwnerEntries?: boolean } = {}
): Promise<string[]> {
	const rows = await db
		.selectDistinct({ entity: auditLog.entity })
		.from(auditLog)
		.where(
			and(
				eq(auditLog.accountId, accountId),
				hideOwnerEntries ? notInArray(auditLog.entity, OWNER_ONLY_ENTITIES) : undefined
			)
		)
		.orderBy(asc(auditLog.entity));
	return rows.map((row) => row.entity);
}
