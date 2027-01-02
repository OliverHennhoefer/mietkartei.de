import {
	and,
	asc,
	count,
	desc,
	eq,
	exists,
	gt,
	inArray,
	isNotNull,
	isNull,
	notExists,
	sql
} from 'drizzle-orm';
import { alias } from 'drizzle-orm/sqlite-core';
import type { IsoDate } from '../dates';
import { periodLabel, type LeaseStatement } from '../domain/statement';
import {
	inquiryLabels,
	MAX_INQUIRY_MESSAGES,
	MAX_OPEN_INQUIRIES,
	portalLinkStatus
} from '../domain/tenant-portal';
import type { InquiryFollowUpInput, StatementInquiryInput } from '../forms/tenant-portal';
import { actorName, auditEntry, type AuditContext } from './audit';
import type { Database } from './db';
import { runBatch, selectInChunks } from './db/batch';
import {
	auditLog,
	documents,
	leases,
	operatingCostStatements as statements,
	statementInquiries as inquiries,
	statementInquiryMessages as inquiryMessages,
	statementReceiptShares as shares,
	statementResults as results,
	tenantPortals,
	users,
	type InquiryMessageSender
} from './db/schema';
import { documentItemIds, linkedToItem, receiptLinks } from './document-cost-items';
import { openDocument } from './documents';
import { statementClaim } from './statements';
import { assertQuota } from './quotas';
import type { PortalAccess } from './tenant-portal';

/** A single reply or follow-up message in a statement inquiry conversation thread. */
export type InquiryMessage = {
	id: string;
	sender: InquiryMessageSender;
	authorName: string;
	body: string;
	createdAt: Date;
};

export const inquiryMessageInsertOrder = sql`"statement_inquiry_messages"."rowid"`;

function delivered(accountId: string) {
	return and(
		eq(results.accountId, accountId),
		eq(statements.accountId, accountId),
		eq(statements.status, 'approved'),
		isNotNull(results.deliveredOn)
	);
}

/** The same boundary for the list, PDF, details, messages and receipt downloads. */
export function deliveredToLease(accountId: string, leaseId: string, resultId?: string) {
	return and(
		delivered(accountId),
		eq(results.leaseId, leaseId),
		resultId === undefined ? undefined : eq(results.id, resultId)
	);
}

/**
 * Same claim as in the tenant dossier, including unpaid prepayments. Only a reversal of this
 * version's own charge reduces it on late delivery. A correction reverses an earlier version.
 * The old result stays accessible, but only a correction delivered to this lease supersedes it.
 */
export function portalSettlement(db: Database) {
	const correction = alias(statements, 'correction');
	const newer = alias(results, 'newer');
	const replacement = db
		.select({ id: newer.id })
		.from(newer)
		.innerJoin(correction, eq(correction.id, newer.statementId))
		.where(
			and(
				eq(newer.accountId, results.accountId),
				eq(newer.leaseId, results.leaseId),
				isNotNull(newer.deliveredOn),
				eq(correction.accountId, results.accountId),
				eq(correction.status, 'approved'),
				eq(correction.propertyId, statements.propertyId),
				eq(correction.periodStart, statements.periodStart),
				eq(correction.periodEnd, statements.periodEnd),
				gt(correction.version, statements.version)
			)
		);
	return {
		claim: statementClaim(db),
		superseded: exists(replacement).mapWith(Boolean)
	};
}

/** One query for the statement page. Leave credentials, files and messages in the portal. */
export async function statementPortals(
	db: Database,
	accountId: string,
	statementId: string,
	day: IsoDate
) {
	const rows = await db
		.select({
			leaseId: leases.id,
			endDate: leases.endDate,
			link: tenantPortals.id,
			pending: count(inquiries.id),
			superseded: portalSettlement(db).superseded
		})
		.from(results)
		.innerJoin(statements, eq(statements.id, results.statementId))
		.innerJoin(leases, and(eq(leases.id, results.leaseId), eq(leases.accountId, accountId)))
		.leftJoin(
			tenantPortals,
			and(eq(tenantPortals.leaseId, leases.id), eq(tenantPortals.accountId, accountId))
		)
		.leftJoin(
			inquiries,
			and(
				eq(inquiries.resultId, results.id),
				eq(inquiries.accountId, accountId),
				isNull(inquiries.repliedAt)
			)
		)
		.where(and(delivered(accountId), eq(results.statementId, statementId)))
		.groupBy(results.id);
	return Object.fromEntries(
		rows.map(
			({ leaseId, endDate, link, pending, superseded }) =>
				[
					leaseId,
					{ status: portalLinkStatus(endDate, link !== null, day), pending, superseded }
				] as const
		)
	);
}

/** Only the lines and totals printed for this lease. Keep internal warnings and excluded items private. */
async function deliveredResults(
	db: Database,
	accountId: string,
	leaseId: string,
	resultId?: string
) {
	const rows = await db
		.select({
			id: results.id,
			statementId: results.statementId,
			result: results.result,
			...portalSettlement(db),
			deliveredOn: results.deliveredOn,
			version: statements.version,
			propertyId: statements.propertyId,
			periodStart: statements.periodStart,
			periodEnd: statements.periodEnd
		})
		.from(results)
		.innerJoin(statements, eq(results.statementId, statements.id))
		.where(deliveredToLease(accountId, leaseId, resultId))
		.orderBy(desc(statements.periodEnd), desc(statements.version));
	return rows.map((row) => {
		const result = JSON.parse(row.result) as LeaseStatement;
		const correction = row.version > 1 ? ` (Korrektur ${row.version - 1})` : '';
		return {
			id: row.id,
			statementId: row.statementId,
			propertyId: row.propertyId,
			deliveredOn: row.deliveredOn!,
			label: periodLabel(row.periodStart, row.periodEnd) + correction,
			costsTotal: result.costsTotal,
			prepaymentsTotal: result.prepaymentsTotal,
			balance: result.balance,
			claim: row.claim,
			superseded: row.superseded,
			lines: result.lines.map((line, index) => ({
				itemId: line.itemId,
				receiptId: line.receiptId ?? line.itemId,
				label:
					`${index + 1}. ${line.categoryName}` +
					(line.description === line.categoryName ? '' : ` · ${line.description}`),
				itemTotal: line.itemTotal,
				associationTotal: line.association?.total,
				allocated: line.allocated,
				amount: line.amount,
				keyName: line.keyName,
				keyTotal: line.keyTotal,
				share: line.share
			}))
		};
	});
}

type DeliveredResult = Awaited<ReturnType<typeof deliveredResults>>[number];

/** A receipt is attached to a cost item. Files assigned to people, units or tasks stay private. */
function receiptWhere(accountId: string) {
	return and(
		eq(documents.accountId, accountId),
		isNull(documents.leaseId),
		isNull(documents.tenantId),
		isNull(documents.unitId),
		isNull(documents.taskId)
	);
}

const receiptFields = {
	id: documents.id,
	name: documents.name,
	costItemIds: documentItemIds,
	propertyId: documents.propertyId
};

/** A shared electricity bill can have one or both lines on this lease. */
function receiptLines(
	result: DeliveredResult,
	file: { propertyId: string | null; costItemIds: string[] }
) {
	if (file.propertyId !== null && file.propertyId !== result.propertyId) return [];
	return result.lines.filter((line) => file.costItemIds.includes(line.receiptId));
}

/** Read the live grant and the document assignment together. A correction starts without grants. */
function sharedReceipts(db: Database, accountId: string, resultIds: string[], documentId?: string) {
	return db
		.select({ ...receiptFields, resultId: shares.resultId })
		.from(shares)
		.innerJoin(
			documents,
			and(eq(documents.id, shares.documentId), linkedToItem(db, shares.costItemId))
		)
		.where(
			and(
				eq(shares.accountId, accountId),
				inArray(shares.resultId, resultIds),
				receiptWhere(accountId),
				documentId === undefined ? undefined : eq(documents.id, documentId)
			)
		)
		.orderBy(asc(documents.name));
}

async function messages(db: Database, accountId: string, resultIds: string[]) {
	const rows = await selectInChunks(resultIds, (ids) =>
		db
			.select({
				id: inquiries.id,
				resultId: inquiries.resultId,
				itemId: inquiries.itemId,
				kind: inquiries.kind,
				reporter: inquiries.reporter,
				message: inquiries.message,
				createdAt: inquiries.createdAt,
				reply: inquiries.reply,
				repliedAt: inquiries.repliedAt
			})
			.from(inquiries)
			.where(and(eq(inquiries.accountId, accountId), inArray(inquiries.resultId, ids)))
			.orderBy(desc(inquiries.createdAt), asc(inquiries.id))
	);
	const inquiryIds = rows.map((row) => row.id);
	const threadRows = await selectInChunks(inquiryIds, (ids) =>
		db
			.select({
				id: inquiryMessages.id,
				inquiryId: inquiryMessages.inquiryId,
				sender: inquiryMessages.sender,
				authorName: inquiryMessages.authorName,
				body: inquiryMessages.body,
				createdAt: inquiryMessages.createdAt
			})
			.from(inquiryMessages)
			.where(and(eq(inquiryMessages.accountId, accountId), inArray(inquiryMessages.inquiryId, ids)))
			.orderBy(asc(inquiryMessages.createdAt), asc(inquiryMessageInsertOrder))
	);
	const byInquiry = new Map<string, InquiryMessage[]>();
	for (const { inquiryId, ...message } of threadRows) {
		const list = byInquiry.get(inquiryId);
		if (list) list.push(message);
		else byInquiry.set(inquiryId, [message]);
	}
	return rows.map((entry) => {
		const persisted = byInquiry.get(entry.id) ?? [];
		// Legacy single-reply rows created before 0117 have no message rows yet.
		const thread: InquiryMessage[] =
			persisted.length > 0
				? persisted
				: entry.reply !== null && entry.repliedAt !== null
					? [
							{
								id: `${entry.id}:legacy-reply`,
								sender: 'landlord',
								authorName: 'Vermieter',
								body: entry.reply,
								createdAt: entry.repliedAt
							}
						]
					: [];
		return {
			...entry,
			messages: thread,
			canFollowUp: 1 + thread.length < MAX_INQUIRY_MESSAGES - 1
		};
	});
}

/** Tenant view. No file names or ids of documents awaiting release leave the server. */
export async function portalStatementDetails(
	db: Database,
	{ accountId, lease }: PortalAccess,
	resultId: string
) {
	const [result] = await deliveredResults(db, accountId, lease.id, resultId);
	if (!result) return undefined;
	const [files, history] = await Promise.all([
		sharedReceipts(db, accountId, [result.id]),
		messages(db, accountId, [result.id])
	]);
	return {
		label: result.label,
		deliveredOn: result.deliveredOn,
		costsTotal: result.costsTotal,
		prepaymentsTotal: result.prepaymentsTotal,
		balance: result.balance,
		claim: result.claim,
		superseded: result.superseded,
		lines: result.lines.map(({ receiptId, ...line }) => ({
			...line,
			receipts: files
				.filter(
					(file) =>
						file.costItemIds.includes(receiptId) &&
						(!file.propertyId || file.propertyId === result.propertyId)
				)
				.map(({ id, name }) => ({ id, name }))
		})),
		inquiries: history
	};
}

export async function openStatementReceipt(
	db: Database,
	{ accountId, lease }: PortalAccess,
	resultId: string,
	documentId: string
) {
	const [result] = await deliveredResults(db, accountId, lease.id, resultId);
	if (!result) return undefined;
	const [file] = await sharedReceipts(db, accountId, [result.id], documentId);
	if (!file || !receiptLines(result, file).length) return undefined;
	return openDocument(db, accountId, file.id);
}

/** Landlord view. Load all versions for the lease in batches, including unshared candidates. */
export async function listPortalStatements(db: Database, accountId: string, leaseId: string) {
	const versions = await deliveredResults(db, accountId, leaseId);
	const resultIds = versions.map((row) => row.id);
	const itemIds = [...new Set(versions.flatMap((row) => row.lines.map((line) => line.receiptId)))];
	const links = receiptLinks(db);
	const [candidates, grants, history] = await Promise.all([
		selectInChunks(itemIds, (ids) =>
			db
				.select(receiptFields)
				.from(documents)
				.where(
					and(
						receiptWhere(accountId),
						inArray(
							documents.id,
							db
								.select({ id: links.documentId })
								.from(links)
								.where(and(eq(links.accountId, accountId), inArray(links.costItemId, ids)))
						)
					)
				)
				.orderBy(asc(documents.name))
		),
		selectInChunks(resultIds, (ids) => sharedReceipts(db, accountId, ids)),
		messages(db, accountId, resultIds)
	]);
	const files = [...new Map(candidates.map((file) => [file.id, file])).values()];
	return versions.map((result) => {
		const released = new Set(
			grants.filter((file) => file.resultId === result.id).map((file) => file.id)
		);
		const lines = new Map(result.lines.map((line) => [line.itemId, line]));
		return {
			id: result.id,
			statementId: result.statementId,
			label: result.label,
			deliveredOn: result.deliveredOn,
			superseded: result.superseded,
			receipts: files.flatMap((file) => {
				const positions = receiptLines(result, file);
				if (!positions.length) return [];
				return [
					{
						id: file.id,
						name: file.name,
						line: positions.map((line) => line.label).join(' / '),
						shared: released.has(file.id)
					}
				];
			}),
			inquiries: history
				.filter((entry) => entry.resultId === result.id)
				.map((entry) => ({
					...entry,
					line: entry.itemId ? lines.get(entry.itemId) : undefined
				}))
		};
	});
}

export async function setReceiptShared(
	db: Database,
	context: AuditContext,
	leaseId: string,
	resultId: string,
	documentId: string,
	shared: boolean
): Promise<'changed' | 'unchanged' | 'missing'> {
	const { accountId } = context;
	const [result] = await deliveredResults(db, accountId, leaseId, resultId);
	if (!result) return 'missing';
	const [file] = await db
		.select(receiptFields)
		.from(documents)
		.where(and(receiptWhere(accountId), eq(documents.id, documentId)));
	const costItemId = file && receiptLines(result, file)[0]?.receiptId;
	if (!costItemId) return 'missing';
	const where = and(
		eq(shares.accountId, accountId),
		eq(shares.resultId, resultId),
		eq(shares.documentId, documentId)
	);
	const [existing] = await db.select({ id: shares.id }).from(shares).where(where);
	if (Boolean(existing) === shared) return 'unchanged';
	if (shared) await assertQuota(db, accountId, 'statementReceiptShares');
	await runBatch(db, [
		shared
			? db.insert(shares).values({ accountId, resultId, documentId, costItemId })
			: db.delete(shares).where(where),
		auditEntry(
			db,
			context,
			'document',
			documentId,
			'update',
			`Beleg „${file.name}“ zur Abrechnung ${result.label} im Mieterportal ${shared ? 'freigegeben' : 'gesperrt'}`
		)
	]);
	return 'changed';
}

export async function submitStatementInquiry(
	db: Database,
	{ accountId, lease }: PortalAccess,
	resultId: string,
	input: StatementInquiryInput
) {
	const [result] = await deliveredResults(db, accountId, lease.id, resultId);
	if (!result) return 'missing';
	if (input.itemId !== null && !result.lines.some((line) => line.itemId === input.itemId))
		return 'unknown-line';
	const [open] = await db
		.select({ value: count() })
		.from(inquiries)
		.where(
			and(
				eq(inquiries.accountId, accountId),
				eq(inquiries.resultId, resultId),
				isNull(inquiries.repliedAt)
			)
		);
	if (open.value >= MAX_OPEN_INQUIRIES) return 'too-many';
	await assertQuota(db, accountId, 'statementInquiries');
	const id = crypto.randomUUID();
	await runBatch(db, [
		db.insert(inquiries).values({ ...input, id, accountId, resultId }),
		auditEntry(
			db,
			{ accountId, userId: null },
			'statement_inquiry',
			id,
			'create',
			`${inquiryLabels[input.kind]} zur Abrechnung ${result.label} über das Mieterportal eingegangen`
		)
	]);
	return { id };
}

/** Display name for a landlord reply without ever exposing a user's login email to tenants. */
async function landlordAuthorName(db: Database, userId: string | null): Promise<string> {
	if (!userId) return 'Vermieter';
	const [user] = await db.select({ name: users.name }).from(users).where(eq(users.id, userId));
	return user?.name?.trim() || 'Vermieter';
}

/** Appends a tenant follow-up message to an existing inquiry and reopens it for the landlord. */
export async function submitInquiryFollowUp(
	db: Database,
	{ accountId, lease }: PortalAccess,
	resultId: string,
	input: InquiryFollowUpInput
): Promise<{ id: string } | 'missing' | 'thread-full' | 'too-many'> {
	const [result] = await deliveredResults(db, accountId, lease.id, resultId);
	if (!result) return 'missing';
	const [entry] = await db
		.select({
			id: inquiries.id,
			kind: inquiries.kind,
			reply: inquiries.reply,
			repliedAt: inquiries.repliedAt
		})
		.from(inquiries)
		.where(
			and(
				eq(inquiries.accountId, accountId),
				eq(inquiries.resultId, resultId),
				eq(inquiries.id, input.inquiryId)
			)
		);
	if (!entry) return 'missing';
	if (entry.repliedAt !== null) {
		const [open] = await db
			.select({ value: count() })
			.from(inquiries)
			.where(
				and(
					eq(inquiries.accountId, accountId),
					eq(inquiries.resultId, resultId),
					isNull(inquiries.repliedAt)
				)
			);
		if (open.value >= MAX_OPEN_INQUIRIES) return 'too-many';
	}
	const [existingCount] = await db
		.select({ value: count() })
		.from(inquiryMessages)
		.where(and(eq(inquiryMessages.accountId, accountId), eq(inquiryMessages.inquiryId, entry.id)));
	const needsLegacyBackfill =
		existingCount.value === 0 && entry.reply !== null && entry.repliedAt !== null;
	const currentThreadLength = existingCount.value + (needsLegacyBackfill ? 1 : 0);
	// Reserve the final slot so the landlord can always post a closing reply.
	if (1 + currentThreadLength >= MAX_INQUIRY_MESSAGES - 1) return 'thread-full';
	await assertQuota(db, accountId, 'statementInquiryMessages', needsLegacyBackfill ? 2 : 1);
	const now = new Date();
	const id = crypto.randomUUID();
	const legacyMessageId = crypto.randomUUID();
	await runBatch(db, [
		...(needsLegacyBackfill
			? [
					// Guard backfill with NOT EXISTS so concurrent follow-ups never duplicate the legacy reply.
					db.insert(inquiryMessages).select(
						db
							.select({
								id: sql<string>`${legacyMessageId}`.as('id'),
								accountId: inquiries.accountId,
								inquiryId: inquiries.id,
								sender: sql<InquiryMessageSender>`'landlord'`.as('sender'),
								authorName: sql<string>`'Vermieter'`.as('author_name'),
								body: sql<string>`${entry.reply!}`.as('body'),
								createdAt: sql<Date>`${entry.repliedAt!.getTime()}`.as('created_at')
							})
							.from(inquiries)
							.where(
								and(
									eq(inquiries.accountId, accountId),
									eq(inquiries.id, entry.id),
									isNotNull(inquiries.reply),
									isNotNull(inquiries.repliedAt),
									notExists(
										db
											.select({ one: sql`1` })
											.from(inquiryMessages)
											.where(eq(inquiryMessages.inquiryId, entry.id))
									)
								)
							)
					)
				]
			: []),
		db.insert(inquiryMessages).values({
			id,
			accountId,
			inquiryId: entry.id,
			sender: 'tenant',
			authorName: input.reporter,
			body: input.message,
			createdAt: now
		}),
		// Keep `reply` intact for backwards compatibility; clear `repliedAt` so it reopens under Aufgaben.
		db
			.update(inquiries)
			.set({ repliedAt: null })
			.where(and(eq(inquiries.accountId, accountId), eq(inquiries.id, entry.id))),
		auditEntry(
			db,
			{ accountId, userId: null },
			'statement_inquiry',
			entry.id,
			'update',
			`Nachfrage zu ${inquiryLabels[entry.kind]} zur Abrechnung ${result.label} über das Mieterportal eingegangen`
		)
	]);
	return { id };
}

/** Only the first reply per open turn wins, even with two managers answering in parallel. */
export async function replyToInquiry(
	db: Database,
	context: AuditContext,
	leaseId: string,
	inquiryId: string,
	reply: string
) {
	const { accountId } = context;
	const allowed = db
		.select({ id: results.id })
		.from(results)
		.innerJoin(statements, eq(statements.id, results.statementId))
		.where(deliveredToLease(accountId, leaseId));
	const canReply = and(
		eq(inquiries.accountId, accountId),
		eq(inquiries.id, inquiryId),
		inArray(inquiries.resultId, allowed),
		isNull(inquiries.repliedAt)
	);
	await assertQuota(db, accountId, 'statementInquiryMessages');
	const authorName = await landlordAuthorName(db, context.userId);
	const now = new Date();
	const nowMs = now.getTime();
	const messageId = crypto.randomUUID();
	const auditId = crypto.randomUUID();
	const summary = 'Anliegen zur Abrechnung im Mieterportal beantwortet';
	await runBatch(db, [
		db.insert(inquiryMessages).select(
			db
				.select({
					id: sql<string>`${messageId}`.as('id'),
					accountId: inquiries.accountId,
					inquiryId: inquiries.id,
					sender: sql<InquiryMessageSender>`'landlord'`.as('sender'),
					authorName: sql<string>`${authorName}`.as('author_name'),
					body: sql<string>`${reply}`.as('body'),
					createdAt: sql<Date>`${nowMs}`.as('created_at')
				})
				.from(inquiries)
				.where(canReply)
		),
		db.insert(auditLog).select(
			db
				.select({
					id: sql<string>`${auditId}`.as('id'),
					accountId: inquiries.accountId,
					userId: sql<string | null>`${context.userId}`.as('user_id'),
					actorName: (actorName(context.userId) ?? sql<null>`null`).as('actor_name'),
					at: sql<Date>`${nowMs}`.as('created_at'),
					entity: sql<string>`'statement_inquiry'`.as('entity'),
					entityId: inquiries.id,
					action: sql<string>`'update'`.as('action'),
					summary: sql<string>`${summary}`.as('summary')
				})
				.from(inquiries)
				.where(canReply)
		),
		db.update(inquiries).set({ reply, repliedAt: now }).where(canReply)
	]);
	const [inserted] = await db
		.select({ id: inquiryMessages.id })
		.from(inquiryMessages)
		.where(eq(inquiryMessages.id, messageId));
	return Boolean(inserted);
}

/** Reminders on the Aufgaben page disappear as soon as the last open inquiry is answered. */
export async function countOpenInquiries(db: Database, accountId: string) {
	return db
		.select({ leaseId: results.leaseId, kind: inquiries.kind, count: count() })
		.from(inquiries)
		.innerJoin(results, eq(results.id, inquiries.resultId))
		.where(
			and(
				eq(inquiries.accountId, accountId),
				eq(results.accountId, accountId),
				isNull(inquiries.repliedAt)
			)
		)
		.groupBy(results.leaseId, inquiries.kind);
}
