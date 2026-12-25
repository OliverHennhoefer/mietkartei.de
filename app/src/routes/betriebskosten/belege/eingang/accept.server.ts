import type { Regions } from '#lib/domain/receipt-rules.ts';
import { rememberAssignment } from './assignments.server';
import { and, eq, inArray, isNull, sql } from 'drizzle-orm';
import { difference, invoiceKey, type Draft, type Fields } from '#lib/domain/receipt-draft.ts';
import { costItemMessages } from '#lib/forms/operating-costs.ts';
import { formatCents, parseCents } from '#lib/money.ts';
import { auditEntry, type AuditContext } from '#lib/server/audit.ts';
import type { Database } from '#lib/server/db/index.ts';
import { runBatch } from '#lib/server/db/batch.ts';
import { costItems, documents, expenses, receiptItems } from '#lib/server/db/schema.ts';
import { getDocument, unassigned } from '#lib/server/documents.ts';
import {
	checkCostItemReferences,
	getCategoryForProperty,
	ofProperty,
	type CostItemInput
} from '#lib/server/operating-costs.ts';
import { assertQuota } from '#lib/server/quotas.ts';
import { parseCostItemForm } from '../save.server';
import { matchesOriginal, review } from './suggest.server';

export const stale =
	'Der Entwurf wurde inzwischen geändert oder übernommen. Bitte lade den Eingang neu.';
export type Result =
	{ error: string; existing?: string } | { id: string; items?: string[]; notice?: string };

export async function revise(
	db: Database,
	ctx: AuditContext,
	id: string,
	revision: string,
	fields: Fields | null,
	regions?: Regions
): Promise<Result> {
	const doc = await getDocument(db, ctx.accountId, id);
	if (!doc?.receiptDraft) return { error: stale };
	const draft = JSON.parse(doc.receiptDraft) as Draft;
	if (draft.revision !== revision) return { error: stale };
	const next = fields
		? JSON.stringify({
				...draft,
				fields,
				regions: regions ?? draft.regions,
				revision: crypto.randomUUID()
			})
		: null;
	const updated = await db
		.update(documents)
		.set({ receiptDraft: next })
		.where(
			and(
				eq(documents.id, id),
				eq(documents.accountId, ctx.accountId),
				eq(documents.receiptDraft, doc.receiptDraft),
				...unassigned
			)
		)
		.returning({ id: documents.id });
	if (!updated.length) return { error: stale };
	return { id, notice: fields ? 'Entwurf gespeichert.' : 'Original unter Dokumente abgelegt.' };
}

export async function validatePositions(
	db: Database,
	accountId: string,
	fields: Fields,
	rule = false
): Promise<{ error: string } | { parsedItems: { id: string; input: CostItemInput }[] }> {
	const total = parseCents(fields.total);
	if (total === undefined || !total)
		return { error: 'Bitte gib einen Bruttobetrag ungleich null ein.' };
	if (difference(fields) !== 0)
		return { error: 'Die Positionen müssen zusammen genau den Bruttobetrag ergeben.' };
	if (!fields.propertyId || !fields.invoiceDate || !fields.periodStart || !fields.periodEnd)
		return { error: 'Bitte ergänze Objekt, Rechnungsdatum und Leistungszeitraum.' };
	if (fields.number && !fields.supplier)
		return { error: 'Zur Rechnungsnummer fehlt der Lieferant.' };
	const parsedItems: { id: string; input: CostItemInput }[] = [];
	for (const [index, pos] of fields.positions.entries()) {
		const form = new FormData();
		for (const [key, val] of Object.entries({
			...pos,
			propertyId: fields.propertyId,
			supplier: fields.supplier,
			invoiceDate: fields.invoiceDate,
			periodStart: fields.periodStart,
			periodEnd: fields.periodEnd
		}))
			form.set(key, String(val));
		const parsed = await parseCostItemForm(db, accountId, form);
		const prefix = `Position ${index + 1} · `;
		if (!parsed.ok) return { error: prefix + Object.values(parsed.failure.errors).join(' ') };
		const input = parsed.parsed.input;
		if (!input.amount) return { error: prefix + 'Bitte gib einen Betrag ungleich null ein.' };
		const checked = await checkCostItemReferences(db, accountId, input);
		if ('reason' in checked) return { error: prefix + costItemMessages[checked.reason] };
		const category = await getCategoryForProperty(
			db,
			accountId,
			input.categoryId,
			input.propertyId
		);
		if (!category || (input.allocable && !category.allocable))
			return { error: prefix + 'Diese Kostenart ist nicht umlagefähig.' };
		if (rule && (category.consumptionBased || checked.keyKind === 'direct'))
			return { error: 'Verbrauchsabhängige Kosten und direkte Zuordnungen bitte einzeln prüfen.' };
		parsedItems.push({ id: crypto.randomUUID(), input });
	}

	return { parsedItems };
}
type Options = {
	confirm?: boolean;
	rule?: boolean;
	payments?: string[];
	// The id comes only from the server's match on the raw XML during upload.
	automaticFrom?: string;
	automaticPolicy?: string | null;
	remember?: boolean;
	regions?: Regions;
};
export async function accept(
	db: Database,
	ctx: AuditContext,
	id: string,
	revision: string,
	fields: Fields,
	options: Options
): Promise<Result> {
	const { accountId } = ctx;
	const doc = await getDocument(db, accountId, id);
	if (!doc?.receiptDraft) return { error: stale };
	const draft = JSON.parse(doc.receiptDraft) as Draft;
	if (draft.revision !== revision) return { error: stale };
	const rule = options.rule || !!options.automaticFrom;
	if (rule && !(await matchesOriginal(db, accountId, draft.facts, fields)))
		return {
			error:
				'Die Regel braucht eine unveränderte E-Rechnung mit eindeutigem Leistungsort und vollständigem Monat, Quartal oder Jahr.'
		};

	const validated = await validatePositions(db, accountId, fields, rule);
	if ('error' in validated) return validated;
	const { parsedItems } = validated;
	await assertQuota(db, accountId, 'costItems', parsedItems.length);
	const checks = await review(db, accountId, fields, id);
	if (checks.duplicate)
		return {
			error: 'Diese Rechnungsnummer wurde für den Lieferanten bereits übernommen.',
			existing: checks.duplicate.item ?? undefined
		};
	if (checks.warnings.length && (rule || !options.confirm))
		return { error: checks.warnings.join(' ') + ' Bitte prüfe die Hinweise und bestätige sie.' };
	const payments = [...new Set(options.payments ?? [])];
	if (
		payments.length > 20 ||
		payments.some((p) => !checks.payments.some((candidate) => candidate.id === p))
	)
		return { error: 'Eine Zahlung ist nicht mehr verfügbar. Bitte aktualisiere die Vorschläge.' };
	const first = parsedItems[0];
	const split = parsedItems.length > 1;
	const remember = options.remember
		? rememberAssignment(
				db,
				ctx,
				fields,
				options.regions ?? draft.regions,
				['PDF', 'Scan'].includes(draft.facts.source) ? draft.facts : undefined
			)
		: [];
	if ('error' in remember) return remember;
	const where = and(
		eq(documents.accountId, accountId),
		eq(documents.id, id),
		eq(documents.receiptDraft, doc.receiptDraft),
		...unassigned
	);
	// D1 and SQLite run the entire batch atomically. An obsolete revision, revoked rule or
	// concurrently claimed payment must fail the first NOT NULL insert and roll everything back.
	const conditions = [sql`exists (select 1 from ${documents} where ${where})`];
	const prior = options.automaticFrom
		? and(
				eq(documents.accountId, accountId),
				eq(documents.id, options.automaticFrom),
				eq(documents.receiptRule, draft.facts.identity),
				options.automaticPolicy
					? eq(documents.receiptPolicy, options.automaticPolicy)
					: isNull(documents.receiptPolicy)
			)
		: undefined;
	if (prior) conditions.push(sql`exists (select 1 from ${documents} where ${prior})`);
	const available = and(
		eq(expenses.accountId, accountId),
		inArray(expenses.id, payments),
		isNull(expenses.costItemId),
		ofProperty(fields.propertyId)
	);
	if (payments.length)
		conditions.push(sql`(select count(*) from ${expenses} where ${available})=${payments.length}`);
	const guardedId = sql<string>`case when ${and(...conditions)} then ${first.id} end`;
	const mode = prior
		? 'automatisch übernommen'
		: rule
			? 'übernommen und Folgeregel aktiviert'
			: 'übernommen';
	try {
		await runBatch(db, [
			...remember,
			...parsedItems.flatMap(({ id: itemId, input }, i) => [
				db.insert(costItems).values({ ...input, accountId, id: i === 0 ? guardedId : itemId }),
				auditEntry(
					db,
					ctx,
					'cost_item',
					itemId,
					'create',
					`Beleg ${input.description} (${formatCents(input.amount)}) ${mode}`
				),
				...(split
					? [db.insert(receiptItems).values({ accountId, documentId: id, costItemId: itemId })]
					: [])
			]),
			...(prior
				? [db.update(documents).set({ receiptRule: null, receiptPolicy: null }).where(prior)]
				: []),
			db
				.update(documents)
				.set({
					propertyId: fields.propertyId,
					costItemId: split ? null : first.id,
					receiptDraft: null,
					invoiceNumber: fields.number || null,
					invoiceKey: invoiceKey(fields),
					receiptAutomatic: !!prior,
					receiptPolicy: null,
					receiptRule: rule ? draft.facts.identity : null
				})
				.where(where),
			auditEntry(db, ctx, 'document', id, 'update', `Rechnung ${doc.name} ${mode}`),
			...(payments.length
				? [
						db.update(expenses).set({ costItemId: first.id }).where(available),
						...payments.map((payment) =>
							auditEntry(
								db,
								ctx,
								'expense',
								payment,
								'update',
								`Zahlung dem Beleg ${first.input.description} zugeordnet`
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
		)
			return { error: stale };
		throw error;
	}
	return {
		id,
		items: parsedItems.map((item) => item.id),
		notice: prior
			? 'Automatisch übernommen.'
			: split
				? 'Positionen übernommen.'
				: 'Beleg übernommen.'
	};
}
