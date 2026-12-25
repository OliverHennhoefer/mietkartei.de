import { and, desc, eq, isNull, isNotNull } from 'drizzle-orm';
import { fail } from '@sveltejs/kit';
import { readFields, type Draft } from '#lib/domain/receipt-draft.ts';
import { documents } from '#lib/server/db/schema.ts';
import { unassigned } from '#lib/server/documents.ts';
import {
	ensureDefaults,
	listCategories,
	listCircles,
	listKeys
} from '#lib/server/operating-costs.ts';
import { listProperties } from '#lib/server/properties.ts';
import { auditContext, requireAccount } from '#lib/server/session.ts';
import { accept, revise, type Result } from './accept.server';
import { activeRules, matchesOriginal, review } from './suggest.server';
import { disableRule, intake } from './intake.server';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ locals, url }) => {
	const accountId = requireAccount(locals);
	const { db } = locals;
	await ensureDefaults(db, accountId);
	const [properties, categories, keys, circles, rows, loose, rules] = await Promise.all([
		listProperties(db, accountId),
		listCategories(db, accountId),
		listKeys(db, accountId),
		listCircles(db, accountId),
		db
			.select({
				id: documents.id,
				name: documents.name,
				mimeType: documents.mimeType,
				raw: documents.receiptDraft
			})
			.from(documents)
			.where(
				and(eq(documents.accountId, accountId), isNotNull(documents.receiptDraft), ...unassigned)
			)
			.orderBy(desc(documents.createdAt)),
		db
			.select({ id: documents.id, name: documents.name, mimeType: documents.mimeType })
			.from(documents)
			.where(and(eq(documents.accountId, accountId), isNull(documents.receiptDraft), ...unassigned))
			.orderBy(desc(documents.createdAt)),
		activeRules(db, accountId)
	]);
	const queue = rows.map(({ id, name, raw }) => {
		const { fields, facts } = JSON.parse(raw!) as Draft;
		return { id, name, supplier: fields.supplier, total: fields.total, source: facts.source };
	});
	const selected = rows.find((row) => row.id === url.searchParams.get('id')) ?? rows[0];
	const draft = selected ? (JSON.parse(selected.raw!) as Draft) : null;
	const current = draft
		? {
				id: selected.id,
				name: selected.name,
				mimeType: selected.mimeType,
				revision: draft.revision,
				fields: draft.fields,
				hints: draft.hints,
				facts: { ...draft.facts, identity: '' },
				eligible: await matchesOriginal(db, accountId, draft.facts, draft.fields),
				checks: await review(db, accountId, draft.fields, selected.id)
			}
		: null;
	return {
		properties,
		categories,
		keys,
		circles,
		queue,
		current,
		loose: loose.filter((r) => /\.(xml|pdf|jpe?g|png|webp)$/i.test(r.name)),
		rules: rules.map((r) => ({
			id: r.id,
			property: r.propertyName,
			supplier: r.item.supplier,
			description: r.item.description,
			amount: r.item.amount,
			itemId: r.item.id
		}))
	};
};

function json(value: FormDataEntryValue | null): unknown {
	if (typeof value === 'string' && value.length <= 32000) {
		try {
			return JSON.parse(value);
		} catch {
			return;
		}
	}
}
function result(r: Result) {
	return 'error' in r ? fail(400, r) : r;
}
export const actions: Actions = {
	upload: async ({ locals, request }) => {
		const ctx = auditContext(locals);
		const form = await request.formData();
		const file = form.get('file');
		await ensureDefaults(locals.db, ctx.accountId);
		return result(
			await intake(locals.db, ctx, {
				file: file instanceof File ? file : undefined,
				documentId: String(form.get('documentId') ?? ''),
				suggestion: json(form.get('suggestion'))
			})
		);
	},
	check: async ({ locals, request }) => {
		const accountId = requireAccount(locals);
		const form = await request.formData();
		const fields = readFields(json(form.get('fields')));
		if (!fields) return fail(400, { error: 'Ungültige Eingaben.' });
		return review(locals.db, accountId, fields, String(form.get('id')));
	},
	review: async ({ locals, request }) => {
		const ctx = auditContext(locals);
		const form = await request.formData();
		const id = String(form.get('id'));
		const revision = String(form.get('revision'));
		const action = form.get('decision');
		if (action === 'dismiss') return result(await revise(locals.db, ctx, id, revision, null));
		const fields = readFields(json(form.get('fields')));
		if (!fields) return fail(400, { error: 'Ungültiger Entwurf. Bitte prüfe die Eingaben.' });
		if (action === 'save') return result(await revise(locals.db, ctx, id, revision, fields));
		if (action !== 'accept') return fail(400, { error: 'Bitte wähle eine Aktion.' });
		return result(
			await accept(locals.db, ctx, id, revision, fields, {
				confirm: form.has('confirm'),
				rule: form.has('rule'),
				payments: form.getAll('payment').map(String)
			})
		);
	},
	disable: async ({ locals, request }) =>
		result(
			await disableRule(
				locals.db,
				auditContext(locals),
				String((await request.formData()).get('id'))
			)
		)
};
