import { and, eq, exists, inArray, or, sql } from 'drizzle-orm';
import type { SQLiteColumn } from 'drizzle-orm/sqlite-core';
import type { Database } from './db';
import { insertInChunks } from './db/batch';
import { documentCostItems as links, documents, statementReceiptShares } from './db/schema';

// Read the first and all additional links in the same snapshot. Keep the primary first for
// costItemId clients and the rest in a stable order for the optimistic write check.
export const documentItemIds = sql<string[]>`(
 select json_group_array(item) from (
  select documents.cost_item_id as item, 0 as position where documents.cost_item_id is not null
  union all
  select l.cost_item_id, 1 from document_cost_items l
  where l.document_id = documents.id and l.account_id = documents.account_id
  order by position, item
 )
)`.mapWith((value: string) => JSON.parse(value) as string[]);

export function linkedToItem(db: Database, item: string | SQLiteColumn) {
	return or(
		eq(documents.costItemId, item),
		exists(
			db
				.select({ id: links.documentId })
				.from(links)
				.where(
					and(
						eq(links.documentId, documents.id),
						eq(links.accountId, documents.accountId),
						eq(links.costItemId, item)
					)
				)
		)
	);
}

/** One row per assignment. Filter the union once so even 90 item IDs fit in a D1 query. */
export function receiptLinks(db: Database) {
	return db
		.select({
			documentId: sql<string>`${documents.id}`.as('document_id'),
			costItemId: documents.costItemId,
			accountId: documents.accountId
		})
		.from(documents)
		.where(sql`${documents.costItemId} is not null`)
		.unionAll(
			db
				.select({
					documentId: links.documentId,
					costItemId: links.costItemId,
					accountId: links.accountId
				})
				.from(links)
		)
		.as('receipt_links');
}

export function additionalLinks(
	db: Database,
	accountId: string,
	documentId: string,
	ids: string[]
) {
	if (ids.length < 2) return [];
	// A cost item can move between validation and the end of a large upload. Recheck
	// in the write batch. Inserting a conflicting row again aborts the whole batch.
	const invalid = db
		.select()
		.from(links)
		.where(
			and(
				eq(links.accountId, accountId),
				eq(links.documentId, documentId),
				sql`not exists (
   select 1 from documents d
   join cost_items p on p.id = d.cost_item_id and p.account_id = d.account_id
   join cost_items i on i.id = document_cost_items.cost_item_id and i.account_id = d.account_id
   where d.id = document_cost_items.document_id and d.account_id = document_cost_items.account_id
   and p.property_id = i.property_id and (d.property_id is null or d.property_id = p.property_id)
  )`
			)
		);
	return [
		...insertInChunks(
			db,
			links,
			ids.slice(1).map((costItemId) => ({ accountId, documentId, costItemId }))
		),
		db.insert(links).select(invalid)
	];
}

export const hasAdditionalLinks = sql<boolean>`exists (
 select 1 from document_cost_items l where l.document_id = documents.id
)`;

/** Before a move or deletion, detach just this item. If the primary leaves a shared document,
 * promote one of its other links without changing the identity of the invoice. */
export function detachSharedReceipts(db: Database, accountId: string, itemId: string) {
	// A grant names only one statement line, but approves the whole file. Revoke it
	// before removing any links, even when another line was used for the grant.
	const affected = db
		.select({ id: documents.id })
		.from(documents)
		.where(and(eq(documents.accountId, accountId), linkedToItem(db, itemId)));
	return [
		db
			.delete(statementReceiptShares)
			.where(
				and(
					eq(statementReceiptShares.accountId, accountId),
					inArray(statementReceiptShares.documentId, affected)
				)
			),
		db.delete(links).where(and(eq(links.accountId, accountId), eq(links.costItemId, itemId))),
		db
			.update(documents)
			.set({
				costItemId: sql`(select min(cost_item_id) from document_cost_items where document_id = documents.id)`
			})
			.where(
				and(
					eq(documents.accountId, accountId),
					eq(documents.costItemId, itemId),
					hasAdditionalLinks
				)
			),
		db.delete(links).where(
			and(
				eq(links.accountId, accountId),
				sql`exists (
   select 1 from documents d where d.id = document_cost_items.document_id
   and d.cost_item_id = document_cost_items.cost_item_id
  )`
			)
		)
	];
}
