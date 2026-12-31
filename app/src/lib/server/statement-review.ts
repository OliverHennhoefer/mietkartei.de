import { and, asc, count, desc, eq, gt, isNull, or } from 'drizzle-orm';
import { alias } from 'drizzle-orm/sqlite-core';
import { today } from '../dates';
import { leaseLabel, periodLabel } from '../domain/statement';
import { paymentGroups } from '../domain/statement-payment';
import type { DraftChecks } from '../statement-checklist';
import type { SessionUser } from './auth';
import type { Database } from './db';
import {
	operatingCostStatements as statements,
	properties,
	statementResults as results
} from './db/schema';
import { statementHintScope, withDismissals } from './hints';
import { unbilledPayments } from './operating-costs';
import { receiptCoverage } from './statement-receipts';
import { getStatement, type StatementView } from './statements';

/** The draft and Aufgaben use the same review. Only the owner sees links to bank settings. */
export async function reviewStatement(db: Database, user: SessionUser, id: string) {
	const view = await getStatement(db, user.accountId, id, { bankLinks: user.role === 'owner' });
	if (!view) return;
	return { view, ...(await statementReviewDetails(db, user, view)) };
}

/** Reuse the calculation already loaded by the caller, including the API's bank-link redaction. */
export async function statementReviewDetails(db: Database, user: SessionUser, view: StatementView) {
	const { accountId } = user;
	const { statement, result, property } = view;
	const { periodStart, periodEnd } = statement;
	const draft = statement.status === 'draft';
	const [files, hints, unbilled] = await Promise.all([
		receiptCoverage(db, accountId, result.property.items),
		withDismissals(
			db,
			user.id,
			statementHintScope(property.id, periodStart),
			result.property.warnings
		),
		draft
			? unbilledPayments(db, accountId, {
					from: periodStart,
					to: periodEnd,
					propertyId: property.id
				})
			: []
	]);
	const date = today();
	const payments = (justified: boolean) =>
		paymentGroups(result.leases, view.paymentPreviews, justified).filter(
			({ destination }) => destination.kind === 'manual'
		).length;
	const checks: DraftChecks | null = draft
		? {
				periodEnd: periodEnd >= date ? periodEnd : null,
				hints: hints.map(({ key, code, blocking, dismissed }) => ({
					key,
					code,
					blocking,
					dismissed
				})),
				addresses: result.leases
					.filter(({ leaseId }) => view.recipients[leaseId].reviewReason)
					.map(({ leaseId, units, tenants }) => ({ leaseId, label: leaseLabel(units, tenants) })),
				previous: view.reviewPreviousDelivery ? view.corrects : null,
				emptyCredit:
					result.property.items.length === 0 &&
					(result.property.guthaben > 0 ||
						result.leases.some((lease) => lease.unpaidPrepayments > 0)),
				unbilled: unbilled.length,
				missing: files.missing,
				payments: payments(false),
				justifiedPayments: payments(true)
			}
		: null;
	return { receipts: files.count, hints, unbilled, today: date, checks };
}

/** A correction takes over the delivery list only on approval. Count frozen results for that
 * exact version, including non-residential leases. Deadlines have different rules. */
export async function statementTasks(
	db: Database,
	user: SessionUser | undefined,
	id: string | null
) {
	if (!user || user.role === 'viewer') return null;
	const { accountId } = user;
	const next = alias(statements, 'next');
	const pending = count(results.id);
	const rows = await db
		.select({
			id: statements.id,
			name: properties.name,
			start: statements.periodStart,
			end: statements.periodEnd,
			version: statements.version,
			status: statements.status,
			pending
		})
		.from(statements)
		.innerJoin(
			properties,
			and(eq(properties.id, statements.propertyId), eq(properties.accountId, accountId))
		)
		.leftJoin(
			next,
			and(
				eq(next.accountId, accountId),
				eq(next.correctsId, statements.id),
				eq(next.status, 'approved')
			)
		)
		.leftJoin(
			results,
			and(
				eq(results.accountId, accountId),
				eq(results.statementId, statements.id),
				isNull(results.deliveredOn)
			)
		)
		.where(and(eq(statements.accountId, accountId), isNull(next.id)))
		.groupBy(statements.id)
		.having(or(eq(statements.status, 'draft'), gt(pending, 0)))
		.orderBy(asc(properties.name), desc(statements.periodStart), desc(statements.version));
	if (!rows.length) return null;
	const entries = rows.map(({ start, end, ...entry }) => ({
		...entry,
		period: periodLabel(start, end)
	}));
	const drafts = entries.filter((entry) => entry.status === 'draft');
	const deliveries = entries.filter((entry) => entry.status === 'approved');
	// Never call listStatements here: it computes every draft, even when none was selected.
	const selected = drafts.find((entry) => entry.id === id);
	const checks = selected ? (await reviewStatement(db, user, selected.id))?.checks : null;
	return { drafts, deliveries, selected: selected && checks ? { ...selected, checks } : null };
}
