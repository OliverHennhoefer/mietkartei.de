import { and, asc, desc, eq, gte, isNotNull, lt } from 'drizzle-orm';
import {
	keyName,
	type AssociationKeyVersion,
	type AssociationProperty
} from '../domain/association-keys';
import {
	compareKeys,
	type AssociationReceipt,
	type KeyChange
} from '../domain/association-key-review';
import { yearOf } from '../domain/operating-costs';
import { auditEntry, type AuditContext } from './audit';
import type { Database } from './db';
import { runBatch } from './db/batch';
import { isConflictError } from './db/errors';
import { associationKeys as keys, costItems } from './db/schema';
import { getProperty } from './properties';
import { assertQuota } from './quotas';

/** The receipt form can switch properties. Other callers only need one property's versions. */
export function listAssociationKeys(db: Database, accountId: string, propertyId?: string) {
	return db
		.select({
			id: keys.id,
			propertyId: keys.propertyId,
			name: keys.name,
			fromYear: keys.fromYear,
			share: keys.share,
			total: keys.total
		})
		.from(keys)
		.where(
			and(
				eq(keys.accountId, accountId),
				propertyId === undefined ? undefined : eq(keys.propertyId, propertyId)
			)
		)
		.orderBy(asc(keys.nameKey), desc(keys.fromYear));
}

/** A new effective year is a new row. Editing or deleting a row only affects suggestions and
 * the comparisons in drafts. Even imported items carry a snapshot of the actual figures. */
export async function changeAssociationKey(
	db: Database,
	context: AuditContext,
	propertyId: string,
	change:
		| { action: 'create'; input: AssociationKeyVersion }
		| { action: 'update'; id: string; input: AssociationKeyVersion }
		| { action: 'delete'; id: string }
) {
	const { accountId } = context;
	if ((await getProperty(db, accountId, propertyId))?.kind !== 'condominium') return 'missing';
	const id = change.action === 'create' ? crypto.randomUUID() : change.id;
	const where = and(
		eq(keys.accountId, accountId),
		eq(keys.propertyId, propertyId),
		eq(keys.id, id)
	);
	const [existing] = change.action === 'create' ? [] : await db.select().from(keys).where(where);
	if (change.action !== 'create' && !existing) return 'missing';

	const { name, share, total, fromYear } = change.action === 'delete' ? existing! : change.input;
	const values = { name, share, total, fromYear, nameKey: keyName(name) };
	const label = `WEG-Schlüssel „${name}“ ab ${fromYear}`;
	const verb = { create: 'angelegt', update: 'geändert', delete: 'gelöscht' }[change.action];
	if (change.action === 'create') await assertQuota(db, accountId, 'associationKeys');
	try {
		await runBatch(db, [
			change.action === 'create'
				? db.insert(keys).values({ ...values, id, accountId, propertyId })
				: change.action === 'update'
					? db.update(keys).set(values).where(where)
					: db.delete(keys).where(where),
			auditEntry(db, context, 'association_key', id, change.action, label + ' ' + verb)
		]);
	} catch (error) {
		if (isConflictError(error)) return 'conflict';
		throw error;
	}
	return 'saved';
}

/** No extra queries on ordinary statements. For WEG receipts only load possible prior years
 * in this property, independently of whether that year's statement has been approved. */
export async function associationKeyChanges(
	db: Database,
	accountId: string,
	property: AssociationProperty,
	items: AssociationReceipt[]
): Promise<Map<string, KeyChange[]>> {
	const receipts = items.filter((item) => item.associationTotal !== null);
	if (!receipts.length) return new Map();
	// loadStatementInput orders by start date. Long receipts may start before the statement.
	const firstYear = yearOf(receipts[0].periodStart);
	const lastYear = yearOf(receipts[receipts.length - 1].periodStart);
	const [versions, previous] = await Promise.all([
		listAssociationKeys(db, accountId, property.id),
		db
			.select()
			.from(costItems)
			.where(
				and(
					eq(costItems.accountId, accountId),
					eq(costItems.propertyId, property.id),
					isNotNull(costItems.associationTotal),
					gte(costItems.periodStart, `${firstYear - 1}-01-01`),
					lt(costItems.periodStart, `${lastYear}-01-01`)
				)
			)
	]);
	return compareKeys(property, versions, receipts, previous);
}
