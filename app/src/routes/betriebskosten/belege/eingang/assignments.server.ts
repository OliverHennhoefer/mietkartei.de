import { and, desc, eq, sql, type SQL } from 'drizzle-orm';
import {
	assignmentKey,
	allocationOf,
	normalize,
	regionsFrom,
	type Allocation,
	type Regions
} from '#lib/domain/receipt-rules.ts';
import type { Fields } from '#lib/domain/receipt-draft.ts';
import { sha256Hex } from '#lib/encoding.ts';
import { auditEntry, type AuditContext } from '#lib/server/audit.ts';
import type { Database } from '#lib/server/db/index.ts';
import { runBatch } from '#lib/server/db/batch.ts';
import {
	costItems,
	documents,
	receiptAssignments as rules,
	operatingCostStatements as statements,
	costItemUnitAmounts
} from '#lib/server/db/schema.ts';
import { checkCostItemReferences, getCategoryForProperty } from '#lib/server/operating-costs.ts';

export const outdated = 'Die Daten haben sich geändert. Bitte neu laden und noch einmal prüfen.';
export const clearRule = { receiptRule: null, receiptPolicy: null };
export const assignments = (db: Database, accountId: string) =>
	db
		.select()
		.from(rules)
		.where(eq(rules.accountId, accountId))
		.orderBy(rules.supplier, rules.description);
export type Assignment = typeof rules.$inferSelect;
export type Item = typeof costItems.$inferSelect;
export type ChangeSet = Parameters<typeof runBatch>[1];

// A conditional NOT NULL audit id makes stale writes fail the entire D1/SQLite batch.
export function guard(id: string, condition: SQL) {
	return sql<string>`case when ${condition} then ${id} end`;
}
export function liveItem(i: Item) {
	return sql`exists(select 1 from ${costItems} where ${and(
		eq(costItems.accountId, i.accountId),
		eq(costItems.id, i.id),
		eq(costItems.propertyId, i.propertyId),
		eq(costItems.categoryId, i.categoryId),
		eq(costItems.allocationKeyId, i.allocationKeyId),
		eq(costItems.description, i.description),
		eq(costItems.periodStart, i.periodStart),
		eq(costItems.periodEnd, i.periodEnd),
		eq(costItems.amount, i.amount),
		eq(costItems.allocable, i.allocable),
		sql`${costItems.billingCircleId} is ${i.billingCircleId} and ${costItems.invoiceDate} is ${i.invoiceDate} and ${costItems.supplier} is ${i.supplier}
 and ${costItems.laborCost} is ${i.laborCost} and ${costItems.associationTotal} is ${i.associationTotal} and ${costItems.fuel} is ${i.fuel} and ${costItems.insurancePolicyId} is ${i.insurancePolicyId}`
	)})`;
}
export async function commitChanges(db: Database, changes: ChangeSet) {
	try {
		await runBatch(db, changes);
	} catch (err) {
		const message = String(err) + ' ' + String((err as Error).cause);
		if (/constraint failed: audit_log.entity_id/i.test(message)) return outdated;
		if (/constraint failed: documents.account_id, documents.invoice_key/i.test(message))
			return 'Diese Rechnungsnummer gibt es bei diesem Lieferanten bereits.';
		if (/constraint failed: receipt_assignments.account_id/i.test(message))
			return 'Für diese Auswahl gibt es schon eine Regel.';
		throw err;
	}
	return;
}

// Only call after validating the submitted position in the same account and property.
export function rememberAssignment(
	db: Database,
	ctx: AuditContext,
	fields: Fields,
	regions?: Regions,
	original?: Pick<Fields, 'supplier'> & { description: string }
): ChangeSet | { error: string } {
	const p = fields.positions[0];
	if (fields.positions.length !== 1 || !normalize(fields.supplier) || !p.allocationKeyId)
		return { error: 'Zum Merken bitte Lieferant und Umlageschlüssel für eine Position auswählen.' };
	const match = assignmentKey(fields.supplier, p.description);
	const key = { accountId: ctx.accountId, propertyId: fields.propertyId, match };
	const corrected =
		original &&
		normalize(original.supplier) &&
		assignmentKey(original.supplier, original.description) !== match;
	const data = {
		...(corrected
			? { recognizedSupplier: original.supplier, recognizedDescription: original.description }
			: {}),
		...allocationOf(p),
		supplier: fields.supplier,
		description: p.description,
		revision: crypto.randomUUID(),
		...(regions && Object.keys(regions).length ? { regions: JSON.stringify(regions) } : {})
	};
	return [
		db
			.insert(rules)
			.values({ ...key, ...data })
			.onConflictDoUpdate({ target: [rules.accountId, rules.propertyId, rules.match], set: data }),
		auditEntry(
			db,
			ctx,
			'property',
			fields.propertyId,
			'update',
			`Zuordnung für ${fields.supplier} · ${p.description} gemerkt`
		)
	];
}
export async function allocationError(
	db: Database,
	accountId: string,
	propertyId: string,
	a: Allocation,
	automatic: boolean
) {
	const checked = await checkCostItemReferences(db, accountId, { ...a, propertyId });
	if ('reason' in checked)
		return 'Bitte prüfe Objekt, Kostenart, Umlageschlüssel und Abrechnungskreis.';
	const category = await getCategoryForProperty(db, accountId, a.categoryId, propertyId);
	if (!category || (a.allocable && !category.allocable))
		return 'Diese Kostenart ist nicht umlagefähig.';
	if (automatic && (category.consumptionBased || checked.keyKind === 'direct'))
		return 'Verbrauchsabhängige Kosten und direkte Zuordnungen bitte einzeln prüfen.';
	return;
}
export function allocationFrom(form: FormData): Allocation {
	return {
		categoryId: String(form.get('categoryId') ?? ''),
		allocationKeyId: String(form.get('allocationKeyId') ?? ''),
		billingCircleId: String(form.get('billingCircleId') ?? '') || null,
		allocable: form.has('allocable')
	};
}
export function assignmentWhere(r: Assignment) {
	return and(eq(rules.id, r.id), eq(rules.accountId, r.accountId), eq(rules.revision, r.revision))!;
}
export async function changeAssignment(
	db: Database,
	ctx: AuditContext,
	r: Assignment,
	form: FormData
) {
	const action = form.get('decision');
	const where = assignmentWhere(r);
	const changes: ChangeSet = [];
	if (action === 'delete') changes.push(db.delete(rules).where(where));
	else if (action === 'pause' || action === 'resume')
		changes.push(
			db
				.update(rules)
				.set({ paused: action === 'pause', revision: crypto.randomUUID() })
				.where(where)
		);
	else if (action === 'save') {
		const a = allocationFrom(form);
		const supplier = String(form.get('supplier') ?? '').trim();
		const description = String(form.get('description') ?? '').trim();
		const propertyId = String(form.get('propertyId') ?? '');
		if (!normalize(supplier) || supplier.length > 200 || description.length > 200)
			return 'Bitte prüfe Lieferant und Beschreibung.';
		const problem = await allocationError(db, ctx.accountId, propertyId, a, false);
		if (problem) return problem;
		const regions = regionsFrom(r.regions);
		for (const key of form.getAll('removeRegion'))
			if (regions && typeof key === 'string') delete regions[key as keyof Regions];
		changes.push(
			db
				.update(rules)
				.set({
					...a,
					propertyId,
					supplier,
					description,
					match: assignmentKey(supplier, description),
					...(form.has('forget') || propertyId !== r.propertyId || !description
						? { recognizedSupplier: null, recognizedDescription: null }
						: {}),
					regions: regions && Object.keys(regions).length ? JSON.stringify(regions) : null,
					revision: crypto.randomUUID()
				})
				.where(where)
		);
	} else return outdated;
	return commitChanges(db, [
		auditEntry(
			db,
			ctx,
			'property',
			guard(r.propertyId, sql`exists(select 1 from ${rules} where ${where})`),
			'update',
			guardSummary(r, action)
		),
		...changes
	]);
}
function guardSummary(r: Assignment, action: string) {
	const verb =
		action === 'delete'
			? 'gelöscht'
			: action === 'pause'
				? 'pausiert'
				: action === 'resume'
					? 'aktiviert'
					: 'geändert';
	return `Zuordnungsregel für ${r.supplier} ${verb}`;
}

function openPeriod(i: Item) {
	return sql`not exists(select 1 from ${statements} where ${statements.accountId}=${i.accountId} and ${statements.propertyId}=${i.propertyId}
 and ${statements.status}='approved' and ${statements.periodStart}<=${i.periodEnd} and ${statements.periodEnd}>=${i.periodStart})`;
}
export function noUnitAmounts(i: Item) {
	return sql`not exists(select 1 from ${costItemUnitAmounts} where ${costItemUnitAmounts.costItemId}=${i.id})`;
}
export async function preview(
	db: Database,
	r: Pick<Assignment, 'accountId' | 'propertyId' | 'supplier' | 'description'>
) {
	const rows = await db
		.select({
			item: costItems,
			// Drizzle unqualifies column references in a single-table select. Keep the
			// correlation to the outer cost item explicit inside each subquery.
			approved: sql<number>`exists(select 1 from ${statements} s where s.account_id=cost_items.account_id and s.property_id=cost_items.property_id and s.status='approved' and s.period_start<=cost_items.period_end and s.period_end>=cost_items.period_start)`,
			amounts: sql<number>`exists(select 1 from ${costItemUnitAmounts} units where units.cost_item_id=cost_items.id)`,
			active: sql<number>`exists(select 1 from ${documents} d where d.cost_item_id=cost_items.id and d.receipt_rule is not null)`
		})
		.from(costItems)
		.where(and(eq(costItems.accountId, r.accountId), eq(costItems.propertyId, r.propertyId)))
		.orderBy(desc(costItems.periodEnd));
	return Promise.all(
		rows
			.filter(
				({ item: i }) =>
					normalize(i.supplier ?? '') === normalize(r.supplier) &&
					(!r.description || normalize(i.description) === normalize(r.description))
			)
			.map(async ({ item, approved, amounts, active }) => ({
				item,
				token: await sha256Hex(JSON.stringify(item)),
				blocked: approved
					? 'Abrechnung freigegeben'
					: amounts
						? 'Einzelbeträge vorhanden'
						: active
							? 'Aktive XML-Regel'
							: item.fuel || item.associationTotal !== null || item.insurancePolicyId
								? 'Sonderangaben vorhanden'
								: ''
			}))
	);
}
export async function applySelected(
	db: Database,
	ctx: AuditContext,
	r: Assignment,
	selected: string[]
) {
	if (ctx.accountId !== r.accountId || !selected.length || selected.length > 30 || r.paused)
		return 'Bitte wähle 1 bis 30 Belege einer aktiven Regel aus.';
	const rows = (await preview(db, r)).filter((row) => selected.includes(row.token) && !row.blocked);
	if (rows.length !== selected.length) return outdated;
	const allocation = allocationOf(r);
	const error = await allocationError(db, ctx.accountId, r.propertyId, allocation, true);
	if (error) return error;
	const changes: ChangeSet = [];
	for (const { item: i } of rows) {
		const fresh = and(
			liveItem(i),
			openPeriod(i),
			noUnitAmounts(i),
			sql`not exists(select 1 from ${documents} where ${documents.costItemId}=${i.id} and ${documents.receiptRule} is not null)`,
			sql`exists(select 1 from ${rules} where ${assignmentWhere(r)})`
		)!;
		changes.push(
			auditEntry(
				db,
				ctx,
				'cost_item',
				guard(i.id, fresh),
				'update',
				`Zuordnung von ${i.description} über Regel für ${r.supplier} aktualisiert`
			),
			db
				.update(costItems)
				.set(allocation)
				.where(and(eq(costItems.id, i.id), eq(costItems.accountId, ctx.accountId)))
		);
	}
	return commitChanges(db, changes);
}
