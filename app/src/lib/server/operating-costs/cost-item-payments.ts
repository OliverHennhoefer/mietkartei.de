import { and, asc, eq, inArray, isNull, ne, or, sql } from 'drizzle-orm';
import { addMonths } from '../../dates';
import { formatCents } from '../../money';
import { actorName, auditEntry, type AuditContext } from '../audit';
import type { Database } from '../db';
import { chunkIds, runBatch, selectInChunks } from '../db/batch';
import {
	auditLog,
	bankTransactions,
	contraAccounts,
	costItems,
	documents,
	expenses,
	properties,
	units
} from '../db/schema';
import { receiptLinks } from '../document-cost-items';
import { expenseSummary } from '../expenses';
import { assertQuota } from '../quotas';

// Zahlungen eines Belegs: the expenses that paid it, e.g. the twelve Abschläge and the
// Nachzahlung of a gas bill, or the four instalments of the Grundsteuer. The Beleg holds what was
// billed for the period (Nebenkostenabrechnung), the expenses hold when the money left
// (Anlage V); the link lets each side show the other and the Beleg say what is still unpaid.
// Only expenses of the Beleg's property can pay it.

export type CostItemPayment = {
	id: string;
	date: string;
	amount: number;
	description: string;
	/** Booked from a bank transaction, so changed under Bank rather than under Ausgaben. */
	fromBank: boolean;
};

export type CostItemPayments = {
	payments: CostItemPayment[];
	/** What the linked expenses add up to. */
	paid: number;
	/** amount less paid: positive = still open, negative = paid more than billed. */
	open: number;
};

type ItemRef = { id: string; propertyId: string; amount: number };

const paymentColumns = {
	id: expenses.id,
	date: expenses.date,
	amount: expenses.amount,
	description: expenses.description,
	bankTransactionId: expenses.bankTransactionId
};

function toPayment(row: {
	id: string;
	date: string;
	amount: number;
	description: string;
	bankTransactionId: string | null;
}): CostItemPayment {
	return {
		id: row.id,
		date: row.date,
		amount: row.amount,
		description: row.description,
		fromBank: row.bankTransactionId !== null
	};
}

/** The payments of the item, oldest first, with their sum and what is left open. */
export async function costItemPayments(
	db: Database,
	accountId: string,
	item: Pick<ItemRef, 'id' | 'amount'>
): Promise<CostItemPayments> {
	const rows = await db
		.select(paymentColumns)
		.from(expenses)
		.where(and(eq(expenses.accountId, accountId), eq(expenses.costItemId, item.id)))
		.orderBy(asc(expenses.date), asc(expenses.createdAt));
	const payments = rows.map(toPayment);
	const paid = payments.reduce((sum, payment) => sum + payment.amount, 0);
	return { payments, paid, open: item.amount - paid };
}

/** Expenses of the property itself or one of its units. */
export function ofProperty(propertyId: string) {
	return or(
		eq(expenses.propertyId, propertyId),
		inArray(
			expenses.unitId,
			sql`(select ${units.id} from ${units} where ${units.propertyId} = ${propertyId})`
		)
	);
}

/** The words of a text that may name the same thing: letters and digits, four or more, no years. */
export function matchWords(text: string): string[] {
	return text
		.toLowerCase()
		.split(/[^\p{L}\p{N}]+/u)
		.filter((word) => word.length >= 4 && !/^\d+$/.test(word));
}

/** Categories a Beleg is paid with; Hausgeld, loans, repairs and the like pay none. */
const payingCategories = ['operating_costs', 'other'] as const;

export type PaymentCandidate = CostItemPayment & {
	/**
	 * Its description or bank counterpart shares a word with the item's description or supplier,
	 * and it falls in the period or soon after it or the bill: not the next year's Abschläge.
	 */
	likely: boolean;
};

/**
 * The expenses that could have paid the item: Betriebskosten (or other) of its property, paid out,
 * linked to no Beleg yet, and dated from six months before its period to eighteen months after
 * it, which takes in Abschläge paid ahead and a Nachzahlung after the bill. Those that name the
 * item (Abschlag Erdgas for Erdgas 2025, GASAG) and fall from a month before the period to a month
 * after it, or two months after the bill, come first and are marked likely.
 */
export async function paymentCandidates(
	db: Database,
	accountId: string,
	item: {
		id: string;
		propertyId: string;
		periodStart: string;
		periodEnd: string;
		description: string;
		supplier?: string | null;
		invoiceDate?: string | null;
	}
): Promise<PaymentCandidate[]> {
	const rows = await db
		.select({ ...paymentColumns, counterpart: bankTransactions.counterpartName })
		.from(expenses)
		.leftJoin(bankTransactions, eq(bankTransactions.id, expenses.bankTransactionId))
		.where(
			and(
				eq(expenses.accountId, accountId),
				ofProperty(item.propertyId),
				isNull(expenses.costItemId),
				inArray(expenses.category, payingCategories),
				sql`${expenses.amount} > 0`,
				sql`${expenses.date} >= ${addMonths(item.periodStart, -6)}`,
				sql`${expenses.date} <= ${addMonths(item.periodEnd, 18)}`
			)
		)
		.orderBy(asc(expenses.date), asc(expenses.createdAt));
	const named = new Set(matchWords(`${item.description} ${item.supplier ?? ''}`));
	const from = addMonths(item.periodStart, -1);
	const afterPeriod = addMonths(item.periodEnd, 1);
	const afterBill = item.invoiceDate ? addMonths(item.invoiceDate, 2) : afterPeriod;
	const to = afterBill > afterPeriod ? afterBill : afterPeriod;
	const candidates = rows.map((row) => ({
		...toPayment(row),
		likely:
			from <= row.date &&
			row.date <= to &&
			matchWords(`${row.description} ${row.counterpart ?? ''}`).some((word) => named.has(word))
	}));
	return [
		...candidates.filter((candidate) => candidate.likely),
		...candidates.filter((candidate) => !candidate.likely)
	];
}

async function itemOf(
	db: Database,
	accountId: string,
	costItemId: string
): Promise<(ItemRef & { description: string }) | undefined> {
	const [item] = await db
		.select({
			id: costItems.id,
			propertyId: costItems.propertyId,
			amount: costItems.amount,
			description: costItems.description
		})
		.from(costItems)
		.where(and(eq(costItems.accountId, accountId), eq(costItems.id, costItemId)));
	return item;
}

/**
 * Links the expenses to the item. Refused as a whole when one of them is unknown, of another
 * property or already paying a Beleg.
 */
export async function linkPayments(
	db: Database,
	context: AuditContext,
	costItemId: string,
	expenseIds: readonly string[]
): Promise<'linked' | 'missing' | 'unknown-expense'> {
	const { accountId } = context;
	const item = await itemOf(db, accountId, costItemId);
	if (!item) return 'missing';
	const ids = [...new Set(expenseIds)];
	if (ids.length === 0) return 'unknown-expense';
	const rows = await selectInChunks(ids, (group) =>
		db
			.select({
				id: expenses.id,
				amount: expenses.amount,
				date: expenses.date,
				category: expenses.category
			})
			.from(expenses)
			.where(
				and(
					eq(expenses.accountId, accountId),
					inArray(expenses.id, group),
					ofProperty(item.propertyId),
					isNull(expenses.costItemId)
				)
			)
	);
	if (rows.length !== ids.length) return 'unknown-expense';
	await runBatch(db, [
		...chunkIds(ids).map((group) =>
			db
				.update(expenses)
				.set({ costItemId })
				.where(and(eq(expenses.accountId, accountId), inArray(expenses.id, group)))
		),
		...rows.map((row) =>
			auditEntry(
				db,
				context,
				'expense',
				row.id,
				'update',
				`${expenseSummary(row)} dem Beleg ${item.description} zugeordnet`
			)
		)
	]);
	return 'linked';
}

/** Takes the expense off the item; the expense itself stays. */
export async function unlinkPayment(
	db: Database,
	context: AuditContext,
	costItemId: string,
	expenseId: string
): Promise<'unlinked' | 'missing'> {
	const { accountId } = context;
	const where = and(
		eq(expenses.accountId, accountId),
		eq(expenses.id, expenseId),
		eq(expenses.costItemId, costItemId)
	);
	const [row] = await db
		.select({ amount: expenses.amount, date: expenses.date, category: expenses.category })
		.from(expenses)
		.where(where);
	if (!row) return 'missing';
	const auditId = crypto.randomUUID();
	const summary = `${expenseSummary(row)} vom Beleg gelöst`;
	await runBatch(db, [
		// Record the audit row only if the link still exists when the batch runs.
		db.insert(auditLog).select(
			db
				.select({
					id: sql<string>`${auditId}`.as('id'),
					accountId: expenses.accountId,
					userId: sql<string | null>`${context.userId}`.as('user_id'),
					actorName: (actorName(context.userId) ?? sql<null>`null`).as('actor_name'),
					at: sql<Date>`(unixepoch('subsec') * 1000)`.as('created_at'),
					entity: sql<string>`'expense'`.as('entity'),
					entityId: expenses.id,
					action: sql<string>`'update'`.as('action'),
					summary: sql<string>`${summary}`.as('summary')
				})
				.from(expenses)
				.where(where)
		),
		db.update(expenses).set({ costItemId: null }).where(where)
	]);
	const [unlinked] = await db
		.select({ id: auditLog.id })
		.from(auditLog)
		.where(eq(auditLog.id, auditId));
	return unlinked ? 'unlinked' : 'missing';
}

/**
 * Records a payment of the item paid outside the imported bank accounts: an expense of its
 * property, of category Betriebskosten, named like the item and linked to it, so the Anlage V
 * and the Auswertung count it. Its receipts are the item's, shown with it, not copied.
 */
export async function recordPayment(
	db: Database,
	context: AuditContext,
	costItemId: string,
	payment: { date: string; amount: number; rejectDuplicate?: boolean },
	/** API retries use their request UUID as the expense primary key. */
	id: string = crypto.randomUUID()
): Promise<{ ok: true; id: string } | { ok: false; reason: 'missing' }> {
	const { accountId } = context;
	const item = await itemOf(db, accountId, costItemId);
	if (!item) return { ok: false, reason: 'missing' };
	await assertQuota(db, accountId, 'expenses');
	const row = {
		id,
		accountId,
		propertyId: item.propertyId,
		unitId: null,
		date: payment.date,
		amount: payment.amount,
		category: 'operating_costs' as const,
		description: item.description,
		costItemId: item.id
	};
	// Abort the batch if a concurrent edit moved the cost item to another property.
	const moved = db.insert(costItems).select(
		db
			.select()
			.from(costItems)
			.where(
				and(
					eq(costItems.accountId, accountId),
					eq(costItems.id, item.id),
					ne(costItems.propertyId, item.propertyId)
				)
			)
			.limit(1)
	);
	// Two agents can pass the preview check together. As in the bank status guard,
	// copying a matching row onto its own key aborts the whole batch with a conflict.
	const duplicate = db.insert(expenses).select(
		db
			.select()
			.from(expenses)
			.where(
				and(
					eq(expenses.accountId, accountId),
					eq(expenses.costItemId, item.id),
					eq(expenses.date, payment.date),
					eq(expenses.amount, payment.amount)
				)
			)
			.limit(1)
	);
	await runBatch(db, [
		moved,
		...(payment.rejectDuplicate ? [duplicate] : []),
		db.insert(expenses).values(row),
		auditEntry(
			db,
			context,
			'expense',
			id,
			'create',
			`${expenseSummary(row)} für den Beleg ${item.description} (${formatCents(item.amount)}) erfasst`
		)
	]);
	return { ok: true, id };
}

export type LinkedCostItem = { id: string; description: string };

/**
 * The Beleg each of the expenses pays, by expense id, and the receipt files of those Belege, so
 * the list of expenses shows the invoice without the file being stored twice.
 */
export async function costItemsOfExpenses(
	db: Database,
	accountId: string,
	expenseIds: readonly string[]
): Promise<{
	items: Map<string, LinkedCostItem>;
	receipts: Map<string, { id: string; name: string; mimeType: string }[]>;
}> {
	const items = new Map<string, LinkedCostItem>();
	const receipts = new Map<string, { id: string; name: string; mimeType: string }[]>();
	if (expenseIds.length === 0) return { items, receipts };
	const linked = await selectInChunks(expenseIds, (ids) =>
		db
			.select({
				expenseId: expenses.id,
				id: costItems.id,
				description: costItems.description
			})
			.from(expenses)
			.innerJoin(costItems, eq(costItems.id, expenses.costItemId))
			.where(and(eq(expenses.accountId, accountId), inArray(expenses.id, ids)))
	);
	const costItemIds = new Set<string>();
	for (const row of linked) {
		items.set(row.expenseId, { id: row.id, description: row.description });
		costItemIds.add(row.id);
	}
	if (costItemIds.size === 0) return { items, receipts };
	const links = receiptLinks(db);
	const files = await selectInChunks([...costItemIds], (ids) =>
		db
			.select({
				id: documents.id,
				name: documents.name,
				mimeType: documents.mimeType,
				costItemId: links.costItemId
			})
			.from(documents)
			.innerJoin(
				links,
				and(eq(links.documentId, documents.id), eq(links.accountId, documents.accountId))
			)
			.where(and(eq(documents.accountId, accountId), inArray(links.costItemId, ids)))
			.orderBy(asc(documents.name))
	);
	const byItem = new Map<string, { id: string; name: string; mimeType: string }[]>();
	for (const file of files) {
		const list = byItem.get(file.costItemId!) ?? [];
		list.push({ id: file.id, name: file.name, mimeType: file.mimeType });
		byItem.set(file.costItemId!, list);
	}
	for (const [expenseId, item] of items) {
		const list = byItem.get(item.id);
		if (list) receipts.set(expenseId, list);
	}
	return { items, receipts };
}

/** Paid so far by Beleg id, for the given Belege; one query per 90. */
export async function paidByCostItem(
	db: Database,
	accountId: string,
	costItemIds: readonly string[]
): Promise<Map<string, number>> {
	const rows = await selectInChunks(costItemIds, (ids) =>
		db
			.select({ costItemId: expenses.costItemId, paid: sql<number>`sum(${expenses.amount})` })
			.from(expenses)
			.where(and(eq(expenses.accountId, accountId), inArray(expenses.costItemId, ids)))
			.groupBy(expenses.costItemId)
	);
	return new Map(rows.map((row) => [row.costItemId!, Number(row.paid)]));
}

export type UnbilledPayments = {
	propertyId: string;
	propertyName: string;
	/** The Gegenkonto, else the description of the first payment. */
	label: string;
	count: number;
	total: number;
};

/** A description without its dates and numbers: „Hausordnung 03/2025 Schmidt“ → „hausordnung schmidt“. */
function descriptionKey(description: string): string {
	return description
		.toLowerCase()
		.replace(/[\d./–-]+/g, ' ')
		.replace(/\s+/g, ' ')
		.trim();
}

/**
 * Recurring Betriebskosten of a period that pay no Beleg: two or more payments of category
 * operating_costs of one property, alike by Gegenkonto or else by description, none linked to a
 * Beleg. Twelve Abschläge to the gas supplier without the Jahresrechnung, for example, which the
 * Nebenkostenabrechnung would then miss. The parts of one split bank transaction are one payment.
 * The largest first.
 */
export async function unbilledPayments(
	db: Database,
	accountId: string,
	filter: { from: string; to: string; propertyId?: string }
): Promise<UnbilledPayments[]> {
	const rows = await db
		.select({
			id: expenses.id,
			bankTransactionId: expenses.bankTransactionId,
			description: expenses.description,
			amount: expenses.amount,
			propertyId: expenses.propertyId,
			propertyName: properties.name,
			contraAccountId: expenses.contraAccountId,
			contraName: contraAccounts.name
		})
		.from(expenses)
		.innerJoin(properties, eq(properties.id, expenses.propertyId))
		.leftJoin(contraAccounts, eq(contraAccounts.id, expenses.contraAccountId))
		.where(
			and(
				eq(expenses.accountId, accountId),
				eq(expenses.category, 'operating_costs'),
				isNull(expenses.costItemId),
				sql`${expenses.amount} > 0`,
				sql`${expenses.date} >= ${filter.from}`,
				sql`${expenses.date} <= ${filter.to}`,
				filter.propertyId ? eq(expenses.propertyId, filter.propertyId) : undefined
			)
		)
		.orderBy(asc(expenses.date));
	const groups = new Map<string, UnbilledPayments & { payments: Set<string> }>();
	for (const row of rows) {
		const key = `${row.propertyId}|${row.contraAccountId ?? descriptionKey(row.description)}`;
		const payment = row.bankTransactionId ?? row.id;
		const group = groups.get(key);
		if (group) {
			group.payments.add(payment);
			group.total += row.amount;
		} else {
			groups.set(key, {
				propertyId: row.propertyId!,
				propertyName: row.propertyName,
				label: row.contraName ?? row.description,
				count: 0,
				total: row.amount,
				payments: new Set([payment])
			});
		}
	}
	return [...groups.values()]
		.map(({ payments, ...group }) => ({ ...group, count: payments.size }))
		.filter((group) => group.count >= 2)
		.sort((a, b) => b.total - a.total);
}
