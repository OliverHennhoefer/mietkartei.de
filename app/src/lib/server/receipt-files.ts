import { and, eq, inArray, sql } from 'drizzle-orm';
import type { Database } from './db';
import { selectInChunks } from './db/batch';
import { documents, receiptItems } from './db/schema';

// Regular receipts have one direct link. Split invoices share a file through receipt_items.
// Keep both paths together for the item, payments and statement package.
export async function receiptFiles(db: Database, accountId: string, itemIds: string[]) {
	const columns = {
		id: documents.id,
		name: documents.name,
		mimeType: documents.mimeType,
		storageKey: documents.storageKey,
		invoiceNumber: documents.invoiceNumber,
		automatic: documents.receiptAutomatic,
		hasRule: sql<number>`${documents.receiptRule} is not null`,
		createdAt: documents.createdAt
	};
	const rows = await selectInChunks(itemIds, async (ids) => {
		const [single, split] = await Promise.all([
			db
				.select({ ...columns, costItemId: documents.costItemId })
				.from(documents)
				.where(and(eq(documents.accountId, accountId), inArray(documents.costItemId, ids))),
			db
				.select({ ...columns, costItemId: receiptItems.costItemId })
				.from(receiptItems)
				.innerJoin(documents, eq(documents.id, receiptItems.documentId))
				.where(
					and(
						eq(documents.accountId, accountId),
						eq(receiptItems.accountId, accountId),
						inArray(receiptItems.costItemId, ids)
					)
				)
		]);
		return [
			...single.map((r) => ({ ...r, shared: false })),
			...split.map((r) => ({ ...r, shared: true }))
		];
	});
	return rows.sort(
		(a, b) => a.createdAt.getTime() - b.createdAt.getTime() || a.name.localeCompare(b.name)
	);
}
