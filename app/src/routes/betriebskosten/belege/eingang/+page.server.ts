import { fail } from '@sveltejs/kit';
import { and, desc, eq, isNotNull } from 'drizzle-orm';
import { canonicalAmounts, readFields, type Draft } from '#lib/domain/receipt-draft.ts';
import { documents } from '#lib/server/db/schema.ts';
import { unassigned, unlinked } from '#lib/server/documents.ts';
import {
	ensureDefaults,
	listCategories,
	listCircles,
	listKeys
} from '#lib/server/operating-costs.ts';
import { listProperties } from '#lib/server/properties.ts';
import { extractionStatus } from '#lib/server/assistant/extract.ts';
import { auditContext, requireAccount, requireUser } from '#lib/server/session.ts';
import { accept, revise, type Result } from './accept.server';
import { intake } from './intake.server';
import { review } from './suggest.server';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ locals, url }) => {
	const user = requireUser(locals);
	const accountId = user.accountId;
	const { db } = locals;
	await ensureDefaults(db, accountId);
	const [properties, categories, keys, circles, rows, loose, aiExtraction] = await Promise.all([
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
				and(eq(documents.accountId, accountId), isNotNull(documents.receiptDraft), ...unlinked)
			)
			.orderBy(desc(documents.createdAt)),
		db
			.select({ id: documents.id, name: documents.name, mimeType: documents.mimeType })
			.from(documents)
			.where(and(eq(documents.accountId, accountId), ...unassigned))
			.orderBy(desc(documents.createdAt)),
		extractionStatus(db, user)
	]);
	const queue = rows.map(({ id, name, raw }) => {
		const { fields, facts } = JSON.parse(raw!) as Draft;
		return { id, name, supplier: fields.supplier, total: fields.total, source: facts.source };
	});
	const selected = rows.find((row) => row.id === url.searchParams.get('id')) ?? rows[0];
	const draft = selected ? (JSON.parse(selected.raw!) as Draft) : null;
	const current =
		draft && selected
			? {
					id: selected.id,
					name: selected.name,
					mimeType: selected.mimeType,
					revision: draft.revision,
					fields: draft.fields,
					hints: draft.hints,
					facts: draft.facts,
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
		aiExtraction
	};
};

function json(value: FormDataEntryValue | null): unknown {
	if (typeof value !== 'string' || value.length > 32000) return;
	try {
		return JSON.parse(value);
	} catch {
		return;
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
		const parsed = readFields(json(form.get('fields')));
		if (!parsed) return fail(400, { error: 'Ungültige Eingaben.' });
		const fields = canonicalAmounts(parsed, locals.user?.amountInput ?? 'comma');
		return review(locals.db, accountId, fields, String(form.get('id') ?? ''));
	},
	review: async ({ locals, request }) => {
		const ctx = auditContext(locals);
		const form = await request.formData();
		const id = String(form.get('id') ?? '');
		const revision = String(form.get('revision') ?? '');
		const decision = form.get('decision');
		if (decision === 'dismiss') {
			return result(await revise(locals.db, ctx, id, revision, null));
		}
		const parsed = readFields(json(form.get('fields')));
		if (!parsed) return fail(400, { error: 'Ungültiger Entwurf. Bitte prüfe die Eingaben.' });
		const fields = canonicalAmounts(parsed, locals.user?.amountInput ?? 'comma');
		if (decision === 'save') {
			return result(await revise(locals.db, ctx, id, revision, fields));
		}
		if (decision !== 'accept') return fail(400, { error: 'Bitte wähle eine Aktion.' });
		return result(
			await accept(locals.db, ctx, id, revision, fields, {
				confirmation: String(form.get('confirm') ?? ''),
				payments: form.getAll('payment').map(String)
			})
		);
	}
};
