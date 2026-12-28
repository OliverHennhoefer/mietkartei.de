import { and, eq, inArray, isNull, sql } from 'drizzle-orm';
import { invoiceKey, type Draft, type Fields } from '#lib/domain/receipt-draft.ts';
import { costItemMessages } from '#lib/forms/operating-costs.ts';
import { formatCents, parseCents } from '#lib/money.ts';
import { auditEntry, type AuditContext } from '#lib/server/audit.ts';
import { runBatch } from '#lib/server/db/batch.ts';
import type { Database } from '#lib/server/db/index.ts';
import { costItems, documents, expenses } from '#lib/server/db/schema.ts';
import { getDocument, unlinked } from '#lib/server/documents.ts';
import {
	checkCostItemReferences,
	getCategoryForProperty,
	ofProperty,
	type CostItemInput
} from '#lib/server/operating-costs.ts';
import { assertQuota } from '#lib/server/quotas.ts';
import { parseCostItemForm } from '../save.server';
import { review } from './suggest.server';

export const stale = 'Dieser Entwurf wurde inzwischen geändert. Bitte lade die Seite neu.';

export type Result =
	{ id: string; notice: string; itemId?: string } | { error: string; existing?: string };

export async function revise(
	db: Database,
	ctx: AuditContext,
	id: string,
	revision: string,
	fields: Fields | null
): Promise<Result> {
	const doc = await getDocument(db, ctx.accountId, id);
	if (!doc?.receiptDraft) return { error: stale };
	const draft = JSON.parse(doc.receiptDraft) as Draft;
	if (draft.revision !== revision) return { error: stale };
	const next = fields ? JSON.stringify({ ...draft, fields, revision: crypto.randomUUID() }) : null;
	const updated = await db
		.update(documents)
		.set({ receiptDraft: next })
		.where(
			and(
				eq(documents.id, id),
				eq(documents.accountId, ctx.accountId),
				eq(documents.receiptDraft, doc.receiptDraft),
				...unlinked
			)
		)
		.returning({ id: documents.id });
	if (!updated.length) return { error: stale };
	return { id, notice: fields ? 'Entwurf gespeichert.' : 'Original unter Dokumente abgelegt.' };
}

async function validateSingleItem(
	db: Database,
	accountId: string,
	fields: Fields
): Promise<{ error: string } | { input: CostItemInput }> {
	const total = parseCents(fields.total);
	if (total === undefined || !total) {
		return { error: 'Bitte gib einen Bruttobetrag ungleich null ein.' };
	}
	if (!fields.propertyId || !fields.invoiceDate || !fields.periodStart || !fields.periodEnd) {
		return { error: 'Bitte ergänze Objekt, Rechnungsdatum und Leistungszeitraum.' };
	}
	if (fields.number && !fields.supplier) {
		return { error: 'Zur Rechnungsnummer fehlt der Lieferant.' };
	}
	const form = new FormData();
	for (const [key, val] of Object.entries({
		propertyId: fields.propertyId,
		supplier: fields.supplier,
		invoiceDate: fields.invoiceDate,
		periodStart: fields.periodStart,
		periodEnd: fields.periodEnd,
		description: fields.description,
		amount: fields.total,
		categoryId: fields.categoryId,
		allocationKeyId: fields.allocationKeyId,
		billingCircleId: fields.billingCircleId
	})) {
		form.set(key, val);
	}
	if (fields.allocable) form.set('allocable', 'on');
	const parsed = await parseCostItemForm(db, accountId, form);
	if (!parsed.ok) return { error: Object.values(parsed.failure.errors).join(' ') };
	const input = parsed.parsed.input;
	if (!input.amount) return { error: 'Bitte gib einen Betrag ungleich null ein.' };
	const checked = await checkCostItemReferences(db, accountId, input);
	if ('reason' in checked) return { error: costItemMessages[checked.reason] };
	const category = await getCategoryForProperty(db, accountId, input.categoryId, input.propertyId);
	if (!category || (input.allocable && !category.allocable)) {
		return { error: 'Diese Kostenart ist nicht umlagefähig.' };
	}
	return { input };
}

export async function accept(
	db: Database,
	ctx: AuditContext,
	id: string,
	revision: string,
	fields: Fields,
	options: { confirmation?: string; payments?: string[] } = {}
): Promise<Result> {
	const { accountId } = ctx;
	const doc = await getDocument(db, accountId, id);
	if (!doc?.receiptDraft) return { error: stale };
	const draft = JSON.parse(doc.receiptDraft) as Draft;
	if (draft.revision !== revision) return { error: stale };

	const validated = await validateSingleItem(db, accountId, fields);
	if ('error' in validated) return validated;
	const { input } = validated;
	await assertQuota(db, accountId, 'costItems', 1);

	const checks = await review(db, accountId, fields, id);
	if (checks.duplicate) {
		return {
			error: 'Diese Rechnungsnummer wurde für den Lieferanten bereits übernommen.',
			existing: checks.duplicate.item ?? undefined
		};
	}
	if (checks.warnings.length && options.confirmation !== checks.confirmation) {
		return { error: checks.warnings.join(' ') + ' Bitte prüfe die Hinweise und bestätige sie.' };
	}
	const payments = [...new Set(options.payments ?? [])];
	if (
		payments.length > 20 ||
		payments.some((p) => !checks.payments.some((candidate) => candidate.id === p))
	) {
		return { error: 'Eine Zahlung ist nicht mehr verfügbar. Bitte aktualisiere die Vorschläge.' };
	}

	const itemId = crypto.randomUUID();
	const where = and(
		eq(documents.accountId, accountId),
		eq(documents.id, id),
		eq(documents.receiptDraft, doc.receiptDraft),
		...unlinked
	);
	const conditions = [sql`exists (select 1 from ${documents} where ${where})`];
	const available = and(
		eq(expenses.accountId, accountId),
		inArray(expenses.id, payments),
		isNull(expenses.costItemId),
		ofProperty(fields.propertyId)
	);
	if (payments.length) {
		conditions.push(sql`(select count(*) from ${expenses} where ${available})=${payments.length}`);
	}
	const guardedId = sql<string>`case when ${and(...conditions)} then ${itemId} end`;

	try {
		await runBatch(db, [
			db.insert(costItems).values({ ...input, accountId, id: guardedId }),
			auditEntry(
				db,
				ctx,
				'cost_item',
				itemId,
				'create',
				`Beleg ${input.description} (${formatCents(input.amount)}) übernommen`
			),
			db
				.update(documents)
				.set({
					propertyId: fields.propertyId,
					costItemId: itemId,
					receiptDraft: null,
					invoiceNumber: fields.number || null,
					invoiceKey: invoiceKey(fields)
				})
				.where(where),
			auditEntry(db, ctx, 'document', id, 'update', `Rechnung ${doc.name} übernommen`),
			...(payments.length
				? [
						db.update(expenses).set({ costItemId: itemId }).where(available),
						...payments.map((payment) =>
							auditEntry(
								db,
								ctx,
								'expense',
								payment,
								'update',
								`Zahlung dem Beleg ${input.description} zugeordnet`
							)
						)
					]
				: [])
		]);
	} catch (error) {
		if (
			/constraint failed: (cost_items\.id|documents\.account_id, documents\.invoice_key)/i.test(
				String(error) + ' ' + String((error as Error).cause)
			)
		) {
			return { error: stale };
		}
		throw error;
	}
	return { id, itemId, notice: 'Beleg übernommen.' };
}
