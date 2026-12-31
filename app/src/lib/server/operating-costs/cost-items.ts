import {
	and,
	asc,
	desc,
	eq,
	exists,
	getTableColumns,
	gte,
	inArray,
	isNull,
	lt,
	lte,
	notExists,
	or,
	sql
} from 'drizzle-orm';
import { auditEntry, type AuditContext } from '../audit';
import type { Database, ListPage } from '../db';
import { chunkIds, insertInChunks, runBatch, selectInChunks } from '../db/batch';
import { deleteWithDependents } from '../db/dependents';
import {
	allocationKeys,
	associationStatementLines,
	associationStatements,
	billingCircles,
	costCategories,
	costItemUnitAmounts,
	costItems,
	documents,
	expenses,
	operatingCostStatements,
	properties,
	units,
	type AllocationKeyKind,
	type Fuel,
	type TaxReliefKind
} from '../db/schema';
import { MAX_YEAR, MIN_YEAR, overlap } from '../../dates';
import { detachSharedReceipts, hasAdditionalLinks, receiptLinks } from '../document-cost-items';
import { auditDocumentDeletion, discardFiles } from '../document-safety';
import { assertQuota } from '../quotas';
import type { Storage } from '../storage';
import { invoiceKey } from '../../domain/receipt-draft';
import { formatCents } from '../../money';
import { leaseTenantName } from '../../domain/addressee';
import { listLeases } from '../leases';
import { listUnits } from '../properties';
import { getCircle } from './circles';
import { paidByCostItem } from './cost-item-payments';

// Belege: an invoice or cost of a property for a period, with the category it belongs to, the
// key it is split by and, optionally, the circle of units it concerns. A direct key carries the
// per-unit amounts in cost_item_unit_amounts; one document may serve as proof of several items.

export type CostItem = typeof costItems.$inferSelect;

// Breaks ties of created_at, which two items saved within one millisecond share.
const insertOrder = sql`"cost_items"."rowid"`;

export type CostItemInput = {
	propertyId: string;
	categoryId: string;
	allocationKeyId: string;
	billingCircleId: string | null;
	description: string;
	supplier: string | null;
	invoiceDate: string | null;
	periodStart: string;
	periodEnd: string;
	amount: number;
	allocable: boolean;
	fuel: Fuel | null;
	fuelKwh: number | null;
	co2Kg: number | null;
	co2Cost: number | null;
	co2AlreadyDeducted?: boolean;
	/** For a cost of a WEG: the figures of the Hausgeldabrechnung, all or none. */
	associationTotal: number | null;
	associationKey: string | null;
	associationKeyTotal: number | null;
	associationKeyShare: number | null;
	/** Optional key agreed with the tenant (§ 556a Abs. 3 BGB), all or none with associationTotal. */
	agreedKey?: string | null;
	agreedKeyTotal?: number | null;
	agreedKeyShare?: number | null;
	/** § 35a EStG: the kind of the service and the labor cost in cents, both or none. */
	taxRelief: TaxReliefKind | null;
	laborCost: number | null;
};

export type Receipt = {
	id: string;
	name: string;
	mimeType: string;
	invoiceNumber?: string | null;
	multipleItems?: boolean;
};

export type CostItemSummary = CostItem & {
	propertyName: string;
	categoryName: string;
	categoryBetrkvItem: number | null;
	keyName: string;
	keyKind: AllocationKeyKind;
	circleName: string | null;
	receipts: Receipt[];
};

export type CostItemFilter = {
	id?: string;
	propertyId?: string;
	/** Items whose period overlaps the calendar year. */
	year?: number;
	page?: ListPage;
};

/** The amount of a unit, or with `leaseId` of one lease in it (the Messdienst's Nutzer). */
export type UnitAmount = { unitId: string; leaseId: string | null; amount: number };

export type CostItemError =
	| 'missing'
	| 'unknown-property'
	| 'unknown-category'
	| 'unknown-key'
	| 'unknown-circle'
	| 'agreed-direct'
	| UnitAmountError;

type UnitAmountError =
	'not-direct' | 'unknown-unit' | 'duplicate-amount' | 'mixed-amounts' | 'mixed-signs';

function query(db: Database, accountId: string, filter: CostItemFilter) {
	const conditions = [eq(costItems.accountId, accountId)];
	if (filter.id) conditions.push(eq(costItems.id, filter.id));
	if (filter.propertyId) conditions.push(eq(costItems.propertyId, filter.propertyId));
	if (filter.year !== undefined) {
		conditions.push(lte(costItems.periodStart, `${filter.year}-12-31`));
		conditions.push(gte(costItems.periodEnd, `${filter.year}-01-01`));
	}
	const items = db
		.select({
			...getTableColumns(costItems),
			propertyName: properties.name,
			categoryName: costCategories.name,
			categoryBetrkvItem: costCategories.betrkvItem,
			keyName: allocationKeys.name,
			keyKind: allocationKeys.kind,
			circleName: billingCircles.name
		})
		.from(costItems)
		.innerJoin(properties, eq(properties.id, costItems.propertyId))
		.innerJoin(costCategories, eq(costCategories.id, costItems.categoryId))
		.innerJoin(allocationKeys, eq(allocationKeys.id, costItems.allocationKeyId))
		.leftJoin(billingCircles, eq(billingCircles.id, costItems.billingCircleId))
		.where(and(...conditions))
		.orderBy(
			desc(costItems.invoiceDate),
			desc(costItems.periodStart),
			desc(costItems.createdAt),
			desc(insertOrder)
		);
	return filter.page ? items.limit(filter.page.limit).offset(filter.page.offset) : items;
}

/** The receipt documents of the given items, oldest first, as a map by item. */
async function receiptsOf(
	db: Database,
	accountId: string,
	items: Pick<CostItem, 'id' | 'supplier'>[]
): Promise<Map<string, Receipt[]>> {
	const links = receiptLinks(db);
	const suppliers = new Map(items.map((item) => [item.id, item.supplier]));
	const rows = await selectInChunks([...suppliers.keys()], (ids) =>
		db
			.select({
				id: documents.id,
				name: documents.name,
				mimeType: documents.mimeType,
				invoiceKey: documents.invoiceKey,
				invoiceNumber: sql<
					string | null
				>`case when ${links.costItemId} = ${documents.costItemId} then ${documents.invoiceNumber} end`,
				multiple: hasAdditionalLinks,
				costItemId: links.costItemId
			})
			.from(documents)
			.innerJoin(
				links,
				and(eq(links.documentId, documents.id), eq(links.accountId, documents.accountId))
			)
			.where(and(eq(documents.accountId, accountId), inArray(links.costItemId, ids)))
			.orderBy(asc(documents.createdAt), asc(documents.name))
	);
	const byItem = new Map<string, Receipt[]>();
	for (const row of rows) {
		if (!row.costItemId) continue;
		// A promoted item may have a different supplier. Editing it must not rewrite
		// the original invoice's duplicate key or require a supplier on that item.
		const ownsNumber =
			row.invoiceNumber &&
			(!row.invoiceKey ||
				row.invoiceKey ===
					invoiceKey({
						supplier: suppliers.get(row.costItemId) ?? '',
						number: row.invoiceNumber
					}));
		byItem.set(row.costItemId, [
			...(byItem.get(row.costItemId) ?? []),
			{
				id: row.id,
				name: row.name,
				mimeType: row.mimeType,
				...(row.multiple ? { multipleItems: true } : {}),
				...(ownsNumber ? { invoiceNumber: row.invoiceNumber } : {})
			}
		]);
	}
	return byItem;
}

async function decorate(
	db: Database,
	accountId: string,
	rows: Omit<CostItemSummary, 'receipts'>[]
): Promise<CostItemSummary[]> {
	if (rows.length === 0) return [];
	const receipts = await receiptsOf(db, accountId, rows);
	return rows.map((row) => ({ ...row, receipts: receipts.get(row.id) ?? [] }));
}

/** The cost items of the account, newest invoice first, narrowed by property and year. */
export async function listCostItems(
	db: Database,
	accountId: string,
	filter: CostItemFilter = {}
): Promise<CostItemSummary[]> {
	return decorate(db, accountId, await query(db, accountId, filter));
}

export async function getCostItem(
	db: Database,
	accountId: string,
	costItemId: string
): Promise<CostItemSummary | undefined> {
	const [item] = await decorate(db, accountId, await query(db, accountId, { id: costItemId }));
	return item;
}

/** How many texts the suggestion lists offer at most. */
const SUGGESTIONS = 200;

/** Distinct texts, most recently used first, for both new and edited receipts. */
export async function costItemSuggestions(db: Database, accountId: string) {
	const rows = await db
		.select({ description: costItems.description, supplier: costItems.supplier })
		.from(costItems)
		.where(eq(costItems.accountId, accountId))
		.orderBy(desc(costItems.periodEnd), desc(costItems.createdAt), desc(insertOrder));
	const descriptions = new Set<string>();
	const suppliers = new Set<string>();
	for (const row of rows) {
		if (descriptions.size < SUGGESTIONS) descriptions.add(row.description);
		if (row.supplier && suppliers.size < SUGGESTIONS) suppliers.add(row.supplier);
	}
	return { descriptions: [...descriptions], suppliers: [...suppliers] };
}

/** Fetch every previous-year receipt for the current selection on demand, falling back to
 * the latest earlier year when the previous year has none (e.g. multi-year inspection cycles). */
export async function costItemHistory(
	db: Database,
	accountId: string,
	{ propertyId, categoryId, year }: { propertyId: string; categoryId: string; year: number }
) {
	const fields = {
		id: costItems.id,
		allocationKeyId: costItems.allocationKeyId,
		billingCircleId: costItems.billingCircleId,
		description: costItems.description,
		supplier: costItems.supplier,
		amount: costItems.amount,
		periodStart: costItems.periodStart,
		periodEnd: costItems.periodEnd,
		taxRelief: costItems.taxRelief,
		associationTotal: costItems.associationTotal,
		associationKey: costItems.associationKey,
		associationKeyShare: costItems.associationKeyShare,
		associationKeyTotal: costItems.associationKeyTotal,
		agreedKey: costItems.agreedKey,
		agreedKeyShare: costItems.agreedKeyShare,
		agreedKeyTotal: costItems.agreedKeyTotal
	};
	const base = and(
		eq(costItems.accountId, accountId),
		eq(costItems.propertyId, propertyId),
		eq(costItems.categoryId, categoryId)
	);
	const forYear = (targetYear: number) =>
		db
			.select(fields)
			.from(costItems)
			.where(
				and(
					base,
					gte(costItems.periodStart, `${targetYear}-01-01`),
					lt(costItems.periodStart, `${targetYear + 1}-01-01`)
				)
			)
			.orderBy(desc(costItems.periodEnd), desc(costItems.createdAt), desc(insertOrder));

	const previous = await forYear(year - 1);
	if (previous.length > 0) return previous;
	const [latest] = await db
		.select({ periodStart: costItems.periodStart })
		.from(costItems)
		.where(and(base, lt(costItems.periodStart, `${year - 1}-01-01`)))
		.orderBy(desc(costItems.periodStart))
		.limit(1);
	if (!latest) return [];
	return forYear(Number(latest.periodStart.slice(0, 4)));
}

export type PreviousCostItem = Awaited<ReturnType<typeof costItemHistory>>[number];

/**
 * Every calendar year a period of the account overlaps, newest first: the years the list filter
 * finds items for. Periods are validated dates, so a range spans at most MIN_YEAR to MAX_YEAR.
 */
export async function listCostItemYears(db: Database, accountId: string): Promise<number[]> {
	const start = sql<string>`substr(${costItems.periodStart}, 1, 4)`;
	const end = sql<string>`substr(${costItems.periodEnd}, 1, 4)`;
	const rows = await db
		.select({ start, end })
		.from(costItems)
		.where(eq(costItems.accountId, accountId))
		.groupBy(start, end);
	const years = new Set<number>();
	for (const row of rows) {
		const from = Math.max(Number(row.start), MIN_YEAR);
		const to = Math.min(Number(row.end), MAX_YEAR);
		for (let year = from; year <= to; year += 1) years.add(year);
	}
	return [...years].sort((a, b) => b - a);
}

/**
 * Whether the property, category, key and circle of the input belong to the account; the key
 * must be usable for the property and the circle must be one of the property's. Returns the
 * kind of the key, which decides whether per-unit amounts apply.
 */
export async function checkCostItemReferences(
	db: Database,
	accountId: string,
	input: CostItemInput
): Promise<{ keyKind: AllocationKeyKind } | { reason: CostItemError }> {
	const [property] = await db
		.select({ id: properties.id })
		.from(properties)
		.where(and(eq(properties.accountId, accountId), eq(properties.id, input.propertyId)));
	if (!property) return { reason: 'unknown-property' };
	const [category] = await db
		.select({ id: costCategories.id })
		.from(costCategories)
		.where(and(eq(costCategories.accountId, accountId), eq(costCategories.id, input.categoryId)));
	if (!category) return { reason: 'unknown-category' };
	const [key] = await db
		.select({ kind: allocationKeys.kind })
		.from(allocationKeys)
		.where(
			and(
				eq(allocationKeys.accountId, accountId),
				eq(allocationKeys.id, input.allocationKeyId),
				or(isNull(allocationKeys.propertyId), eq(allocationKeys.propertyId, input.propertyId))
			)
		);
	if (!key) return { reason: 'unknown-key' };
	// Fixed amounts per unit or lease would bypass the amount calculated from the agreed key.
	if (input.agreedKey && key.kind === 'direct') return { reason: 'agreed-direct' };
	if (input.billingCircleId) {
		const [circle] = await db
			.select({ id: billingCircles.id })
			.from(billingCircles)
			.where(
				and(
					eq(billingCircles.accountId, accountId),
					eq(billingCircles.id, input.billingCircleId),
					eq(billingCircles.propertyId, input.propertyId)
				)
			);
		if (!circle) return { reason: 'unknown-circle' };
	}
	return { keyKind: key.kind };
}

/** What the audit log calls the item: description and amount. */
function itemLabel(item: Pick<CostItemInput, 'description' | 'amount'>): string {
	return `${item.description} (${formatCents(item.amount)})`;
}

export async function createCostItem(
	db: Database,
	context: AuditContext,
	input: CostItemInput,
	id: string = crypto.randomUUID(),
	amounts?: UnitAmount[]
): Promise<{ ok: true; id: string } | { ok: false; reason: CostItemError }> {
	const { accountId } = context;
	await assertQuota(db, accountId, 'costItems');
	const checked = await checkCostItemReferences(db, accountId, input);
	if ('reason' in checked) return { ok: false, reason: checked.reason };
	if (amounts) {
		const reason = await unitAmountError(db, accountId, input, checked.keyKind, amounts);
		if (reason) return { ok: false, reason };
	}
	await runBatch(db, [
		db.insert(costItems).values({ id, accountId, ...input }),
		...amountInserts(db, accountId, id, amounts ?? []),
		auditEntry(
			db,
			context,
			'cost_item',
			id,
			'create',
			`Beleg ${itemLabel(input)}${amounts?.some((row) => row.amount) ? ' mit Beträgen je Einheit' : ''} angelegt`
		)
	]);
	return { ok: true, id };
}

/**
 * Match frozen item ids, even after the bill has moved. Split heating bills can also
 * refer to their original via receiptId. Used inside a write batch so a concurrent
 * approval cannot slip between a separate preflight and the change.
 */
function approvedStatementForItem(db: Database, accountId: string, costItemId: string) {
	const table = operatingCostStatements;
	return db
		.select()
		.from(table)
		.where(
			and(
				eq(table.accountId, accountId),
				eq(table.status, 'approved'),
				sql`exists (
					select 1 from json_each(${table.result}, '$.items') item
					where json_extract(item.value, '$.itemId') = ${costItemId}
						or json_extract(item.value, '$.receiptId') = ${costItemId}
				)`
			)
		)
		.limit(1);
}

/**
 * Updates the item. Per-unit amounts belong to a direct key on one property, so they go when
 * the key is no longer direct or the property changes. Receipts move with the item to its new
 * property, so /dokumente files them where the item now is; the link to an insurance policy and
 * the links of its payments, which belong to the old property, go.
 */
export async function updateCostItem(
	db: Database,
	context: AuditContext,
	costItemId: string,
	input: CostItemInput,
	amounts?: UnitAmount[],
	options?: { protectApproved?: boolean }
): Promise<
	| { ok: true }
	| { ok: false; reason: CostItemError | 'duplicate-invoice' | 'invoice-supplier' | 'approved' }
> {
	const { accountId } = context;
	const existing = await getCostItem(db, accountId, costItemId);
	if (!existing) return { ok: false, reason: 'missing' };
	const checked = await checkCostItemReferences(db, accountId, input);
	if ('reason' in checked) return { ok: false, reason: checked.reason };
	const moved = input.propertyId !== existing.propertyId;
	const numbered = existing.receipts.filter((r) => r.invoiceNumber && !(moved && r.multipleItems));
	if (numbered.length && !input.supplier) return { ok: false, reason: 'invoice-supplier' };
	const amountsStay = amounts === undefined && checked.keyKind === 'direct' && !moved;
	// A patch can change the set of eligible units or leases. Never silently keep amounts
	// outside the new circle or period, or discard them to make the edit go through.
	const splitChanged =
		existing.billingCircleId !== input.billingCircleId ||
		existing.periodStart !== input.periodStart ||
		existing.periodEnd !== input.periodEnd;
	if (amounts || (amountsStay && splitChanged)) {
		const rows = amounts ?? (await listUnitAmounts(db, accountId, costItemId));
		const reason = await unitAmountError(db, accountId, input, checked.keyKind, rows);
		if (reason) return { ok: false, reason };
	}
	// A separate Messdienst invoice without WEG figures was matched for these exact values.
	const matchChanged =
		existing.associationTotal === null &&
		(input.categoryId !== existing.categoryId ||
			input.allocable !== existing.allocable ||
			input.periodStart !== existing.periodStart ||
			input.periodEnd !== existing.periodEnd ||
			input.amount !== existing.amount);
	const approved =
		options?.protectApproved && moved
			? approvedStatementForItem(db, accountId, costItemId)
			: undefined;
	try {
		await runBatch(db, [
			...(approved ? [db.insert(operatingCostStatements).select(approved)] : []),
			...(moved ? detachSharedReceipts(db, accountId, costItemId) : []),
			db
				.update(costItems)
				.set(moved ? { ...input, insurancePolicyId: null } : input)
				.where(and(eq(costItems.accountId, accountId), eq(costItems.id, costItemId))),
			...numbered.map((r) =>
				db
					.update(documents)
					.set({
						invoiceKey: invoiceKey({ supplier: input.supplier!, number: r.invoiceNumber! })
					})
					.where(
						and(
							eq(documents.id, r.id),
							eq(documents.accountId, accountId),
							eq(documents.costItemId, costItemId)
						)
					)
			),
			...(amountsStay ? [] : amountChanges(db, accountId, costItemId, amounts ?? [])),
			...(moved || matchChanged
				? [
						// The WEG statement and its original stay with the old property.
						db
							.update(associationStatementLines)
							.set({ costItemId: null })
							.where(
								and(
									eq(associationStatementLines.accountId, accountId),
									eq(associationStatementLines.costItemId, costItemId)
								)
							)
					]
				: []),
			...(moved
				? [
						// Keep the original PDF of a WEG statement with the old property; only drop the moved item link.
						db
							.update(documents)
							.set({ costItemId: null, invoiceKey: null, invoiceNumber: null })
							.where(
								and(
									eq(documents.accountId, accountId),
									eq(documents.costItemId, costItemId),
									exists(
										db
											.select({ one: sql`1` })
											.from(associationStatements)
											.where(
												and(
													eq(associationStatements.accountId, accountId),
													eq(associationStatements.documentId, documents.id)
												)
											)
									)
								)
							),
						db
							.update(documents)
							.set({ propertyId: input.propertyId })
							.where(and(eq(documents.accountId, accountId), eq(documents.costItemId, costItemId))),
						// Its payments were made for the old property and stay there, without the link.
						db
							.update(expenses)
							.set({ costItemId: null })
							.where(and(eq(expenses.accountId, accountId), eq(expenses.costItemId, costItemId)))
					]
				: []),
			auditEntry(
				db,
				context,
				'cost_item',
				costItemId,
				'update',
				`Beleg ${itemLabel(input)}${amounts ? ' und Beträge je Einheit' : ''} geändert`
			)
		]);
	} catch (error) {
		if (approved && (await approved).length) return { ok: false, reason: 'approved' };
		if (
			/constraint failed: documents\.account_id, documents\.invoice_key/i.test(
				String(error) + ' ' + String((error as Error).cause)
			)
		)
			return { ok: false, reason: 'duplicate-invoice' };
		throw error;
	}
	return { ok: true };
}

/**
 * Deletes the item with its per-unit amounts and exclusive receipts. Shared files only lose
 * the link to this item. The API also protects receipts of approved statements.
 */
export async function deleteCostItem(
	db: Database,
	context: AuditContext,
	costItemId: string,
	options?: { storage?: Storage; protectApproved?: boolean }
): Promise<'deleted' | 'missing' | 'approved'> {
	const { accountId } = context;
	const existing = await getCostItem(db, accountId, costItemId);
	if (!existing) return 'missing';
	const ownReceipt = and(
		eq(documents.accountId, accountId),
		eq(documents.costItemId, costItemId),
		isNull(documents.expenseId),
		sql`not ${hasAdditionalLinks}`,
		notExists(
			db
				.select({ one: sql`1` })
				.from(associationStatements)
				.where(
					and(
						eq(associationStatements.accountId, accountId),
						eq(associationStatements.documentId, documents.id)
					)
				)
		)
	);
	const ownReceipts = await db.select({ id: documents.id }).from(documents).where(ownReceipt);
	const receiptStatements = chunkIds(ownReceipts.map((receipt) => receipt.id)).flatMap((ids) => {
		const where = and(ownReceipt, inArray(documents.id, ids));
		return [
			...ids.map((id) => auditDocumentDeletion(db, context, id, ownReceipt)),
			discardFiles(db, where),
			...deleteWithDependents(db, documents, where)
		];
	});
	const statements = [
		...detachSharedReceipts(db, accountId, costItemId),
		// Clear invoice identifiers on surviving receipts (expense or WEG original) before unlinking costItemId.
		db
			.update(documents)
			.set({ invoiceKey: null, invoiceNumber: null })
			.where(and(eq(documents.accountId, accountId), eq(documents.costItemId, costItemId))),
		...receiptStatements,
		...deleteWithDependents(
			db,
			costItems,
			and(eq(costItems.accountId, accountId), eq(costItems.id, costItemId))
		),
		auditEntry(
			db,
			context,
			'cost_item',
			costItemId,
			'delete',
			`Beleg ${itemLabel(existing)} gelöscht`
		)
	];
	if (!options?.protectApproved) {
		await runBatch(db, statements);
		return 'deleted';
	}

	const approved = approvedStatementForItem(db, accountId, costItemId);
	try {
		// Like guardDraft, inserting a matching row again aborts the whole batch on its primary key.
		await runBatch(db, [db.insert(operatingCostStatements).select(approved), ...statements]);
	} catch (error) {
		if ((await approved).length) return 'approved';
		throw error;
	}
	return 'deleted';
}

/**
 * The units a direct key splits over: those of the item's circle, else all of the property. A
 * unit that changed tenants or stood empty in the item's period lists its leases of the period,
 * for the Messdienst's amounts per Nutzer (§ 9b HeizKV).
 */
export async function splitUnits(
	db: Database,
	accountId: string,
	item: Pick<CostItemInput, 'propertyId' | 'billingCircleId' | 'periodStart' | 'periodEnd'>,
	includeLeases = true
) {
	const [allUnits, allLeases, circle] = await Promise.all([
		listUnits(db, accountId, item.propertyId),
		includeLeases ? listLeases(db, accountId) : [],
		item.billingCircleId ? getCircle(db, accountId, item.billingCircleId) : undefined
	]);
	const inCircle = new Set(circle?.unitIds);
	const units = item.billingCircleId ? allUnits.filter((unit) => inCircle.has(unit.id)) : allUnits;
	const period = { start: item.periodStart, end: item.periodEnd };
	const byUnit = Map.groupBy(
		allLeases.flatMap((lease) => {
			const range = overlap(period, {
				start: lease.startDate,
				end: lease.endDate ?? '9999-12-31'
			});
			if (!range) return [];
			return [lease.unit, ...lease.extraUnits].map((unit) => ({ unitId: unit.id, lease, range }));
		}),
		(row) => row.unitId
	);
	return units.map((unit) => {
		const leases = (byUnit.get(unit.id) ?? []).sort((a, b) =>
			a.range.start.localeCompare(b.range.start)
		);
		const whole =
			leases.length === 1 &&
			leases[0].range.start === period.start &&
			leases[0].range.end === period.end;
		return {
			...unit,
			leases: whole
				? []
				: leases.map(({ lease, range }) => ({
						id: lease.id,
						tenants: leaseTenantName(lease.tenants),
						start: range.start,
						end: range.end
					}))
		};
	});
}

/** One query per group of items, in the order of the units within each item. */
async function amountsByItem(db: Database, accountId: string, ids: string[]) {
	const rows = await selectInChunks(ids, (group) =>
		db
			.select({
				costItemId: costItemUnitAmounts.costItemId,
				unitId: costItemUnitAmounts.unitId,
				leaseId: costItemUnitAmounts.leaseId,
				amount: costItemUnitAmounts.amount
			})
			.from(costItemUnitAmounts)
			.innerJoin(units, eq(units.id, costItemUnitAmounts.unitId))
			.where(
				and(
					eq(costItemUnitAmounts.accountId, accountId),
					inArray(costItemUnitAmounts.costItemId, group)
				)
			)
			.orderBy(asc(units.name), asc(units.id), asc(costItemUnitAmounts.leaseId))
	);
	const result = new Map<string, UnitAmount[]>();
	for (const { costItemId, ...amount } of rows) {
		const amounts = result.get(costItemId) ?? [];
		amounts.push(amount);
		result.set(costItemId, amounts);
	}
	return result;
}

/** The items of the API, including the direct amounts needed to check an invoice. */
export async function listCostItemsWithAmounts(
	db: Database,
	accountId: string,
	filter: CostItemFilter
) {
	const items = await listCostItems(db, accountId, filter);
	const ids = items.filter((item) => item.keyKind === 'direct').map((item) => item.id);
	const [byItem, paidByItem] = await Promise.all([
		amountsByItem(db, accountId, ids),
		paidByCostItem(
			db,
			accountId,
			items.map((item) => item.id)
		)
	]);
	return items.map((item) => {
		const paid = paidByItem.get(item.id) ?? 0;
		return {
			...item,
			paid,
			open: item.amount - paid,
			...(item.keyKind === 'direct' && { unitAmounts: byItem.get(item.id) ?? [] })
		};
	});
}

export async function listUnitAmounts(
	db: Database,
	accountId: string,
	costItemId: string
): Promise<UnitAmount[]> {
	return (await amountsByItem(db, accountId, [costItemId])).get(costItemId) ?? [];
}

/** Check the submitted ids against exactly the fields offered on the item's page. */
async function unitAmountError(
	db: Database,
	accountId: string,
	item: CostItemInput,
	keyKind: AllocationKeyKind,
	amounts: UnitAmount[]
): Promise<UnitAmountError | undefined> {
	if (keyKind !== 'direct') return 'not-direct';
	if (!amounts.length) return;
	const withLeases = amounts.some((row) => row.leaseId !== null);
	const units = await splitUnits(db, accountId, item, withLeases);
	const allowed = new Map(units.map((unit) => [unit.id, new Set(unit.leases.map((l) => l.id))]));
	for (const [unitId, entries] of Map.groupBy(amounts, (row) => row.unitId)) {
		const leases = allowed.get(unitId);
		const ids = entries.map((row) => row.leaseId);
		if (!leases || ids.some((id) => id !== null && !leases.has(id))) return 'unknown-unit';
		if (new Set(ids).size !== ids.length) return 'duplicate-amount';
		const rows = entries.filter((row) => row.amount !== 0);
		if (rows.length > 1 && rows.some((row) => row.leaseId === null)) return 'mixed-amounts';
		if (rows.some((row) => row.amount < 0) && rows.some((row) => row.amount > 0))
			return 'mixed-signs';
	}
	return undefined;
}

function amountInserts(db: Database, accountId: string, costItemId: string, amounts: UnitAmount[]) {
	return insertInChunks(
		db,
		costItemUnitAmounts,
		amounts
			.filter((entry) => entry.amount !== 0)
			.map(({ unitId, leaseId, amount }) => ({ accountId, costItemId, unitId, leaseId, amount }))
	);
}

function amountChanges(db: Database, accountId: string, costItemId: string, amounts: UnitAmount[]) {
	return [
		db
			.delete(costItemUnitAmounts)
			.where(
				and(
					eq(costItemUnitAmounts.accountId, accountId),
					eq(costItemUnitAmounts.costItemId, costItemId)
				)
			),
		...amountInserts(db, accountId, costItemId, amounts)
	];
}

/** Replaces the amounts on the item's page without changing the item itself. */
export async function replaceUnitAmounts(
	db: Database,
	context: AuditContext,
	costItemId: string,
	amounts: UnitAmount[]
): Promise<'updated' | 'missing' | 'unknown-unit'> {
	const { accountId } = context;
	const item = await getCostItem(db, accountId, costItemId);
	if (!item) return 'missing';
	if (await unitAmountError(db, accountId, item, item.keyKind, amounts)) return 'unknown-unit';
	await runBatch(db, [
		...amountChanges(db, accountId, costItemId, amounts),
		auditEntry(
			db,
			context,
			'cost_item',
			costItemId,
			'update',
			`Beträge je Einheit des Belegs ${itemLabel(item)} geändert`
		)
	]);
	return 'updated';
}
