import { and, eq, inArray, ne, sql, isNull } from 'drizzle-orm';
import { emptyFacts } from '#lib/domain/invoice.ts';
import { invoiceKey, type Draft, type Fields } from '#lib/domain/receipt-draft.ts';
import { allocationOf, type Regions } from '#lib/domain/receipt-rules.ts';
import { sha256Hex } from '#lib/encoding.ts';
import { formatCentsPlain } from '#lib/money.ts';
import { auditEntry, type AuditContext } from '#lib/server/audit.ts';
import type { Database } from '#lib/server/db/index.ts';
import {
	documents,
	costItems,
	receiptItems,
	expenses,
	costItemUnitAmounts
} from '#lib/server/db/schema.ts';
import { getDocument } from '#lib/server/documents.ts';
import { assertQuota } from '#lib/server/quotas.ts';
import { validatePositions, type Result } from './accept.server';
import {
	commitChanges,
	clearRule,
	guard,
	liveItem,
	noUnitAmounts,
	outdated,
	rememberAssignment,
	type ChangeSet,
	type Item
} from './assignments.server';
import { review } from './suggest.server';

export async function invoiceForEdit(db: Database, accountId: string, id: string) {
	const doc = await getDocument(db, accountId, id);
	if (!doc || doc.receiptDraft) return;
	const links = await db
		.select({ id: receiptItems.costItemId })
		.from(receiptItems)
		.where(and(eq(receiptItems.accountId, accountId), eq(receiptItems.documentId, id)))
		.orderBy(sql`rowid`);
	const ids = doc.costItemId ? [doc.costItemId] : links.map((l) => l.id);
	if (!ids.length || ids.length > 10 || (links.length && doc.costItemId)) return;
	const owns = and(eq(costItems.accountId, accountId), inArray(costItems.id, ids));
	const [rows, payments, extra, units] = await Promise.all([
		db.select().from(costItems).where(owns),
		db
			.select({ id: expenses.id, item: expenses.costItemId })
			.from(expenses)
			.where(and(eq(expenses.accountId, accountId), inArray(expenses.costItemId, ids)))
			.orderBy(expenses.id),
		db
			.select({ id: documents.id, item: documents.costItemId })
			.from(documents)
			.where(
				and(
					eq(documents.accountId, accountId),
					ne(documents.id, id),
					inArray(documents.costItemId, ids)
				)
			),
		db
			.select({ item: costItemUnitAmounts.costItemId })
			.from(costItemUnitAmounts)
			.where(inArray(costItemUnitAmounts.costItemId, ids))
	]);
	if (rows.length !== ids.length) return;
	const items = ids.map((itemId) => rows.find((r) => r.id === itemId)!);
	const first = items[0];
	const fields: Fields = {
		supplier: first.supplier ?? '',
		number: doc.invoiceNumber ?? '',
		propertyId: first.propertyId,
		invoiceDate: first.invoiceDate ?? '',
		periodStart: first.periodStart,
		periodEnd: first.periodEnd,
		total: formatCentsPlain(items.reduce((s, i) => s + i.amount, 0)),
		positions: items.map((i) => ({
			...allocationOf(i),
			itemId: i.id,
			amount: formatCentsPlain(i.amount),
			description: i.description,
			billingCircleId: i.billingCircleId ?? ''
		}))
	};
	const revision = await sha256Hex(
		JSON.stringify([
			doc.id,
			doc.invoiceNumber,
			doc.receiptRule,
			doc.receiptPolicy,
			doc.receiptAutomatic,
			items,
			payments,
			extra,
			units
		])
	);
	const facts = {
		...emptyFacts(),
		supplier: fields.supplier,
		number: fields.number,
		date: fields.invoiceDate,
		start: fields.periodStart,
		end: fields.periodEnd,
		total: fields.total,
		description: first.description
	};
	const draft: Draft = { revision, fields, facts, hints: [] };
	return { doc, items, ids, extra, units, payments, draft };
}
type Invoice = NonNullable<Awaited<ReturnType<typeof invoiceForEdit>>>;
function special(i: Item) {
	return (
		i.fuel ||
		i.fuelKwh !== null ||
		i.co2Cost !== null ||
		i.co2Kg !== null ||
		i.insurancePolicyId ||
		i.laborCost !== null ||
		i.associationTotal !== null
	);
}
function invoiceGuard(db: Database, ctx: AuditContext, invoice: Invoice, message: string) {
	const { doc, ids } = invoice;
	const where = and(
		eq(documents.accountId, ctx.accountId),
		eq(documents.id, doc.id),
		isNull(documents.receiptDraft),
		sql`${documents.invoiceNumber} is ${doc.invoiceNumber} and ${documents.receiptRule} is ${doc.receiptRule} and ${documents.receiptPolicy} is ${doc.receiptPolicy} and ${documents.costItemId} is ${doc.costItemId} and ${documents.propertyId} is ${doc.propertyId}`,
		eq(documents.receiptAutomatic, doc.receiptAutomatic)
	);
	const live = and(
		sql`exists(select 1 from ${documents} where ${where})`,
		sql`(select count(*) from ${receiptItems} where ${receiptItems.documentId}=${doc.id})=${doc.costItemId ? 0 : ids.length}`,
		!doc.costItemId
			? sql`(select count(*) from ${receiptItems} where ${receiptItems.documentId}=${doc.id} and ${inArray(receiptItems.costItemId, ids)})=${ids.length}`
			: undefined
	)!;
	return auditEntry(db, ctx, 'document', guard(doc.id, live), 'update', message);
}
const protectedPosition =
	'Bitte löse zuerst die zusätzlichen Verknüpfungen oder Einzelbeträge und prüfe die Sonderangaben am Beleg. Das Original bleibt erhalten.';
function noOtherFiles(i: Item, id: string) {
	return sql`not exists(select 1 from ${documents} where ${documents.costItemId}=${i.id} and ${documents.id}<>${id})`;
}
export async function correctInvoice(
	db: Database,
	ctx: AuditContext,
	id: string,
	revision: string,
	fields: Fields,
	options: { confirm?: boolean; remember?: boolean; regions?: Regions; unlink?: boolean }
): Promise<Result> {
	const { accountId } = ctx;
	const original = await invoiceForEdit(db, accountId, id);
	if (!original || original.draft.revision !== revision) return { error: outdated };
	const { items, doc, extra, payments, units } = original;
	const kept = fields.positions.flatMap((p) => (p.itemId ? [p.itemId] : []));
	if (new Set(kept).size !== kept.length || kept.some((key) => !original.ids.includes(key)))
		return { error: outdated };
	const parsed = await validatePositions(db, accountId, fields);
	if ('error' in parsed) return parsed;
	const { parsedItems } = parsed;
	const checks = await review(db, accountId, fields, id, original.ids);
	if (checks.duplicate)
		return { error: 'Diese Rechnungsnummer gibt es bei diesem Lieferanten bereits.' };
	if (checks.warnings.length && !options.confirm) return { error: checks.warnings.join(' ') };
	const moved = fields.propertyId !== original.draft.fields.propertyId;
	if (moved && (doc.expenseId || doc.leaseId || doc.unitId || doc.taskId || doc.tenantId))
		return { error: protectedPosition };
	if (parsedItems.length > items.length)
		await assertQuota(db, accountId, 'costItems', parsedItems.length - items.length);
	const changes: ChangeSet = [
		invoiceGuard(
			db,
			ctx,
			original,
			`Rechnung ${doc.name} korrigiert${doc.receiptRule ? ' und Folgeregel beendet' : ''}`
		)
	];
	if (options.remember) {
		const remembered = rememberAssignment(
			db,
			ctx,
			fields,
			options.regions,
			doc.mimeType === 'application/pdf' || doc.mimeType.startsWith('image/')
				? {
						supplier: original.draft.fields.supplier,
						description: original.draft.fields.positions[0].description
					}
				: undefined
		);
		if ('error' in remembered) return remembered;
		changes.push(...remembered);
	}
	for (const i of items) {
		const index = fields.positions.findIndex((p) => p.itemId === i.id);
		const next = parsedItems[index]?.input;
		const detached = moved || !next;
		const keyChanged = next?.allocationKeyId !== i.allocationKeyId;
		const linked = payments.filter((p) => p.item === i.id);
		if (detached && linked.length && !options.unlink)
			return { error: 'Bitte bestätige das Lösen der Zahlungen.' };
		if (
			(detached && (special(i) || extra.some((e) => e.item === i.id))) ||
			((detached || keyChanged || next.amount !== i.amount) && units.some((u) => u.item === i.id))
		)
			return { error: protectedPosition };
		if (
			next &&
			special(i) &&
			(i.amount !== next.amount || next.categoryId !== i.categoryId || keyChanged)
		)
			return { error: 'Bitte passe Betrag oder Verteilung bei Sonderangaben direkt am Beleg an.' };
		const fresh = and(
			liveItem(i),
			detached ? noOtherFiles(i, id) : undefined,
			detached || keyChanged || next.amount !== i.amount ? noUnitAmounts(i) : undefined,
			detached
				? sql`(select count(*) from ${expenses} where ${expenses.costItemId}=${i.id})=${linked.length}`
				: undefined
		)!;
		changes.push(
			auditEntry(
				db,
				ctx,
				'cost_item',
				guard(i.id, fresh),
				next ? 'update' : 'delete',
				next
					? `Position ${next.description} korrigiert`
					: `Position ${i.description} aus Rechnung entfernt`
			)
		);
		if (detached && linked.length) {
			changes.push(
				db
					.update(expenses)
					.set({ costItemId: null })
					.where(and(eq(expenses.accountId, accountId), eq(expenses.costItemId, i.id)))
			);
			for (const p of linked)
				changes.push(
					auditEntry(db, ctx, 'expense', p.id, 'update', 'Bei Rechnungskorrektur vom Beleg gelöst')
				);
		}
	}
	const ids = parsedItems.map((row, index) => fields.positions[index].itemId ?? row.id);
	const split = ids.length > 1;
	changes.push(
		db
			.delete(receiptItems)
			.where(and(eq(receiptItems.accountId, accountId), eq(receiptItems.documentId, id)))
	);
	for (const [index, { input }] of parsedItems.entries()) {
		const itemId = ids[index];
		if (kept.includes(itemId)) {
			// Preserve CO2, WEG, labour and other supplemental fields from the individual item.
			const { description, amount, supplier, invoiceDate, periodStart, periodEnd, propertyId } =
				input;
			changes.push(
				db
					.update(costItems)
					.set({
						...allocationOf(input),
						description,
						amount,
						supplier,
						invoiceDate,
						periodStart,
						periodEnd,
						propertyId
					})
					.where(and(eq(costItems.accountId, accountId), eq(costItems.id, itemId)))
			);
		} else
			changes.push(
				db.insert(costItems).values({ ...input, id: itemId, accountId }),
				auditEntry(db, ctx, 'cost_item', itemId, 'create', `Neue Position ${input.description}`)
			);
		if (split)
			changes.push(
				db.insert(receiptItems).values({ accountId, documentId: id, costItemId: itemId })
			);
	}
	changes.push(
		db
			.update(documents)
			.set({
				...clearRule,
				propertyId: fields.propertyId,
				costItemId: split ? null : ids[0],
				invoiceKey: invoiceKey(fields),
				invoiceNumber: fields.number || null
			})
			.where(and(eq(documents.accountId, accountId), eq(documents.id, id)))
	);
	for (const item of items)
		if (!kept.includes(item.id))
			changes.push(
				db
					.delete(costItems)
					.where(and(eq(costItems.id, item.id), eq(costItems.accountId, accountId)))
			);
	const problem = await commitChanges(db, changes);
	return problem ? { error: problem } : { id, items: ids, notice: 'Rechnung aktualisiert.' };
}

export async function undoAutomatic(
	db: Database,
	ctx: AuditContext,
	id: string,
	revision: string
): Promise<Result> {
	const original = await invoiceForEdit(db, ctx.accountId, id);
	if (!original || original.draft.revision !== revision || !original.doc.receiptAutomatic)
		return { error: outdated };
	const { doc, items, draft, extra, units } = original;
	if (
		extra.length ||
		units.length ||
		items.some(special) ||
		doc.expenseId ||
		doc.leaseId ||
		doc.unitId ||
		doc.taskId ||
		doc.tenantId
	)
		return { error: protectedPosition };
	// A reversed invoice is always reviewed manually. No prior rule is reactivated.
	for (const p of draft.fields.positions) delete p.itemId;
	draft.hints = ['Automatische Übernahme rückgängig gemacht. Bitte prüfe die Angaben erneut.'];
	draft.revision = crypto.randomUUID();
	const changes: ChangeSet = [
		invoiceGuard(db, ctx, original, `Automatische Übernahme von ${doc.name} rückgängig gemacht`)
	];
	for (const i of items) {
		const live = and(liveItem(i), noOtherFiles(i, id), noUnitAmounts(i))!;
		changes.push(
			auditEntry(
				db,
				ctx,
				'cost_item',
				guard(i.id, live),
				'delete',
				`${i.description} zurück im Belegeingang`
			)
		);
	}
	changes.push(
		db
			.update(documents)
			.set({
				...clearRule,
				receiptAutomatic: false,
				costItemId: null,
				propertyId: null,
				invoiceNumber: null,
				invoiceKey: null,
				receiptDraft: JSON.stringify(draft)
			})
			.where(and(eq(documents.accountId, ctx.accountId), eq(documents.id, id))),
		db
			.delete(receiptItems)
			.where(and(eq(receiptItems.accountId, ctx.accountId), eq(receiptItems.documentId, id))),
		db
			.update(expenses)
			.set({ costItemId: null })
			.where(
				and(eq(expenses.accountId, ctx.accountId), inArray(expenses.costItemId, original.ids))
			),
		db
			.delete(costItems)
			.where(and(eq(costItems.accountId, ctx.accountId), inArray(costItems.id, original.ids)))
	);
	for (const p of original.payments)
		changes.push(
			auditEntry(
				db,
				ctx,
				'expense',
				p.id,
				'update',
				'Automatische Übernahme rückgängig gemacht, Zahlung gelöst'
			)
		);
	const error = await commitChanges(db, changes);
	return error ? { error } : { id, notice: 'Zurück im Belegeingang.' };
}
