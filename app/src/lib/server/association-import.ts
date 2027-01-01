import { and, asc, eq, gte, isNull, lte, ne, or, sql } from 'drizzle-orm';
import { associationTolerance } from '../domain/association';
import {
	duplicateCost,
	matchesHeating,
	reviewAssociation,
	type Candidate
} from '../domain/association-review';
import { storedMimeType } from '../domain/documents';
import { documentErrorMessage, documentName } from '../forms/documents';
import type { AssociationImport } from '../forms/association-import';
import { associationStatementMessages } from '../forms/association-statements';
import { costItemMessages } from '../forms/operating-costs';
import { formatDate } from '../dates';
import { formatCents } from '../money';
import { associationFeeFilter } from './association-statements';
import { auditEntry, type AuditContext } from './audit';
import type { Database } from './db';
import { insertInChunks } from './db/batch';
import { isConflictError } from './db/errors';
import {
	allocationKeys,
	associationStatementLines,
	associationStatements,
	billingCircles,
	costCategories,
	expenses,
	costItems
} from './db/schema';
import { storeDocument } from './documents';
import { assertQuota } from './quotas';
import type { Storage } from './storage';

/** The same restricted choices for preview and POST, read once for all Belege. */
export async function associationImportOptions(
	db: Database,
	accountId: string,
	propertyId: string
) {
	const [categories, keys, circles] = await Promise.all([
		db
			.select({
				id: costCategories.id,
				name: costCategories.name,
				betrkvItem: costCategories.betrkvItem,
				allocationKeyId: costCategories.allocationKeyId,
				billingCircleId: costCategories.billingCircleId
			})
			.from(costCategories)
			.where(and(eq(costCategories.accountId, accountId), eq(costCategories.allocable, true)))
			.orderBy(asc(costCategories.sortOrder), asc(costCategories.name)),
		db
			.select({ id: allocationKeys.id, name: allocationKeys.name })
			.from(allocationKeys)
			.where(
				and(
					eq(allocationKeys.accountId, accountId),
					ne(allocationKeys.kind, 'direct'),
					or(isNull(allocationKeys.propertyId), eq(allocationKeys.propertyId, propertyId))
				)
			)
			.orderBy(asc(allocationKeys.name)),
		db
			.select({ id: billingCircles.id, name: billingCircles.name })
			.from(billingCircles)
			.where(
				and(eq(billingCircles.accountId, accountId), eq(billingCircles.propertyId, propertyId))
			)
			.orderBy(asc(billingCircles.name))
	]);
	return { categories, keys, circles };
}

// Small projection shared by the preview and the final duplicate and link checks.
function existingCosts(
	db: Database,
	accountId: string,
	propertyId: string,
	period?: { periodStart: string; periodEnd: string }
) {
	return db
		.select({
			id: costItems.id,
			propertyId: costItems.propertyId,
			supplier: costItems.supplier,
			billingCircleId: costItems.billingCircleId,
			periodStart: costItems.periodStart,
			periodEnd: costItems.periodEnd,
			amount: costItems.amount,
			allocable: costItems.allocable,
			description: costItems.description,
			associationTotal: costItems.associationTotal,
			agreedKey: costItems.agreedKey,
			agreedKeyShare: costItems.agreedKeyShare,
			agreedKeyTotal: costItems.agreedKeyTotal,
			categoryId: costItems.categoryId,
			betrkvItem: costCategories.betrkvItem
		})
		.from(costItems)
		.innerJoin(costCategories, eq(costItems.categoryId, costCategories.id))
		.where(
			and(
				eq(costItems.accountId, accountId),
				eq(costItems.propertyId, propertyId),
				period
					? and(
							lte(costItems.periodStart, period.periodEnd),
							gte(costItems.periodEnd, period.periodStart)
						)
					: undefined
			)
		);
}

export async function associationReview(db: Database, accountId: string, propertyId: string) {
	const [existing, payments, previous] = await Promise.all([
		existingCosts(db, accountId, propertyId),
		db
			.select({ date: expenses.date, amount: sql<number>`sum(${expenses.amount})` })
			.from(expenses)
			.where(associationFeeFilter(db, accountId, propertyId))
			.groupBy(expenses.date),
		db
			.select({
				id: associationStatements.id,
				periodStart: associationStatements.periodStart,
				periodEnd: associationStatements.periodEnd,
				allocableCosts: associationStatements.allocableCosts,
				nonAllocableCosts: associationStatements.nonAllocableCosts,
				associationIncome: associationStatements.associationIncome,
				reserveContribution: associationStatements.reserveContribution,
				reserveWithdrawal: associationStatements.reserveWithdrawal,
				feesDue: associationStatements.feesDue
			})
			.from(associationStatements)
			.where(
				and(
					eq(associationStatements.accountId, accountId),
					eq(associationStatements.propertyId, propertyId)
				)
			)
	]);
	return { existing, payments, previous };
}

export function importedLines(db: Database, accountId: string, statementId: string) {
	return db
		.select()
		.from(associationStatementLines)
		.where(
			and(
				eq(associationStatementLines.accountId, accountId),
				eq(associationStatementLines.statementId, statementId)
			)
		)
		.orderBy(asc(associationStatementLines.position));
}

/** Source of an imported item, while both the statement and the item belong to this property. */
export async function itemSource(
	db: Database,
	accountId: string,
	propertyId: string,
	itemId: string
) {
	const [source] = await db
		.select({
			page: associationStatementLines.page,
			statementId: associationStatements.id,
			documentId: associationStatements.documentId
		})
		.from(associationStatementLines)
		.innerJoin(
			associationStatements,
			eq(associationStatementLines.statementId, associationStatements.id)
		)
		.where(
			and(
				eq(associationStatementLines.accountId, accountId),
				eq(associationStatements.accountId, accountId),
				eq(associationStatements.propertyId, propertyId),
				eq(associationStatementLines.costItemId, itemId)
			)
		);
	return source;
}

/** The route has checked that the property is an Eigentumswohnung of this account. */
export async function importAssociationStatement(
	db: Database,
	context: AuditContext,
	propertyId: string,
	{ file, statement, lines }: AssociationImport,
	storage?: Storage
): Promise<{ id: string } | { message: string }> {
	const { accountId } = context;
	const { periodStart, periodEnd } = statement;
	const [overlap] = await db
		.select({ id: associationStatements.id })
		.from(associationStatements)
		.where(
			and(
				eq(associationStatements.accountId, accountId),
				eq(associationStatements.propertyId, propertyId),
				lte(associationStatements.periodStart, periodEnd),
				gte(associationStatements.periodEnd, periodStart)
			)
		)
		.limit(1);
	if (overlap) return { message: associationStatementMessages['duplicate-period'] };

	const statementId = crypto.randomUUID();
	const entries = lines.map(({ item, existingId, ...line }, position) => ({
		line: {
			...line,
			accountId,
			statementId,
			position,
			costItemId: item ? crypto.randomUUID() : (existingId ?? null)
		},
		item
	}));
	const items = entries.flatMap(({ line, item }) =>
		item ? [{ ...item, propertyId, accountId, id: line.costItemId! }] : []
	);
	const existing = await existingCosts(db, accountId, propertyId, statement);
	const linkedIds: string[] = [];
	for (const { existingId, amount } of lines) {
		if (!existingId) continue;
		if (
			linkedIds.includes(existingId) ||
			!existing.some((item) => item.id === existingId && matchesHeating(item, statement, amount))
		)
			return {
				message:
					'Prüfe den Heizkostenbeleg. Wohnung, Zeitraum und Betrag müssen übereinstimmen und jeder Beleg darf nur einmal zählen.'
			};
		linkedIds.push(existingId);
	}
	if (items.length) {
		const { categories, keys, circles } = await associationImportOptions(db, accountId, propertyId);
		const seen: Candidate[] = [...existing];
		for (const item of items) {
			if (!categories.some((c) => c.id === item.categoryId))
				return { message: costItemMessages['unknown-category'] };
			if (!keys.some((k) => k.id === item.allocationKeyId))
				return { message: costItemMessages['unknown-key'] };
			if (item.billingCircleId && !circles.some((c) => c.id === item.billingCircleId))
				return { message: costItemMessages['unknown-circle'] };
			if (duplicateCost(item, seen)) {
				return {
					message:
						'Für „' +
						item.description +
						'“ gibt es diesen Beleg bereits. Entferne den Haken bei „Beleg anlegen“.'
				};
			}
			seen.push(item);
		}
		await assertQuota(db, accountId, 'costItems', items.length);
	}
	if (
		(items.length || linkedIds.length) &&
		reviewAssociation(statement, existing, items, linkedIds, 0).allocableMissing <
			-associationTolerance
	)
		return {
			message:
				'Die berücksichtigten Belege übersteigen die umlagefähigen Kosten. Prüfe mögliche Dubletten.'
		};
	await assertQuota(db, accountId, 'associationStatements');
	await assertQuota(db, accountId, 'associationStatementLines', lines.length);
	const bytes = new Uint8Array(await file.arrayBuffer());
	const mimeType = 'application/pdf';
	if (storedMimeType(mimeType, bytes) !== mimeType)
		return { message: 'Bitte wähle eine PDF-Datei aus.' };

	// No rent charge, expense or tenant-visible document is created. The account's normal
	// reconciliation and tax queries will pick up the statement and the selected Belege.
	try {
		const stored = await storeDocument(
			db,
			context,
			{
				name: documentName(null, file.name),
				mimeType,
				bytes,
				links: { propertyId }
			},
			{
				storage,
				withDocument: (documentId) => [
					db
						.insert(associationStatements)
						.values({ ...statement, id: statementId, accountId, propertyId, documentId }),
					auditEntry(
						db,
						context,
						'association_statement',
						statementId,
						'create',
						'Hausgeldabrechnung ' +
							formatDate(periodStart) +
							' – ' +
							formatDate(periodEnd) +
							' aus PDF importiert'
					),
					...insertInChunks(db, costItems, items),
					...items.map((item) =>
						auditEntry(
							db,
							context,
							'cost_item',
							item.id,
							'create',
							'Beleg ' +
								item.description +
								' (' +
								formatCents(item.amount) +
								') aus Hausgeldabrechnung angelegt'
						)
					),
					...insertInChunks(
						db,
						associationStatementLines,
						entries.map((entry) => entry.line)
					)
				]
			}
		);
		return stored.ok ? { id: statementId } : { message: documentErrorMessage(stored.reason) };
	} catch (error) {
		if (isConflictError(error))
			return {
				message:
					'Die Abrechnung oder ihre Zuordnungen haben sich geändert. Prüfe den Zeitraum und die Belege.'
			};
		throw error;
	}
}
