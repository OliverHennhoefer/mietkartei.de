import { and, desc, eq, isNull, isNotNull } from 'drizzle-orm';
import { readRegions, regionsFrom, readPolicy } from '#lib/domain/receipt-rules.ts';
import { assignments } from './assignments.server';
import { invoiceForEdit, correctInvoice, undoAutomatic } from './correction.server';
import { fail, redirect, error } from '@sveltejs/kit';
import { readFields, type Draft } from '#lib/domain/receipt-draft.ts';
import { documents } from '#lib/server/db/schema.ts';
import { readInvoiceXml } from '#lib/domain/invoice.ts';
import { openDocument, unassigned } from '#lib/server/documents.ts';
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
	const [properties, categories, keys, circles, rows, loose, rules, saved, editing] =
		await Promise.all([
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
				.where(
					and(eq(documents.accountId, accountId), isNull(documents.receiptDraft), ...unassigned)
				)
				.orderBy(desc(documents.createdAt)),
			activeRules(db, accountId),
			assignments(db, accountId),
			url.searchParams.get('rechnung')
				? invoiceForEdit(db, accountId, url.searchParams.get('rechnung')!)
				: undefined
		]);
	const queue = rows.map(({ id, name, raw }) => {
		const { fields, facts } = JSON.parse(raw!) as Draft;
		return { id, name, supplier: fields.supplier, total: fields.total, source: facts.source };
	});
	if (url.searchParams.has('rechnung') && !editing)
		error(404, 'Die Rechnung ist nicht mehr verfügbar.');
	const selected =
		editing?.doc ?? rows.find((row) => row.id === url.searchParams.get('id')) ?? rows[0];
	const draft =
		editing?.draft ?? (selected && 'raw' in selected ? (JSON.parse(selected.raw!) as Draft) : null);
	// The accepted document has no draft anymore. Read the original XML for
	// comparison without granting any new automation permission.
	let preview = draft?.facts;
	if (
		selected &&
		preview?.source === 'Manuell' &&
		['text/xml', 'application/xml'].includes(selected.mimeType)
	) {
		try {
			const original = await openDocument(db, accountId, selected.id);
			if (original) preview = readInvoiceXml(await new Response(original.body).text());
		} catch {
			// The user can still correct the stored values if the file is unavailable.
		}
	}
	const current =
		draft && selected && preview
			? {
					id: selected.id,
					name: selected.name,
					mimeType: selected.mimeType,
					revision: draft.revision,
					editing: !!editing,
					automatic: !!editing?.doc.receiptAutomatic,
					hasRule: !!editing?.doc.receiptRule,
					linked: editing?.payments.map((p) => p.item) ?? [],
					regions: draft.regions ?? {},
					fields: draft.fields,
					hints: draft.hints,
					facts: { ...preview, identity: '' },
					eligible: !editing && (await matchesOriginal(db, accountId, draft.facts, draft.fields)),
					checks: await review(db, accountId, draft.fields, selected.id, editing?.ids)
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
		templates: saved
			.filter((r) => !r.paused && r.regions)
			.map((r) => ({
				id: r.id,
				supplier: r.supplier,
				description: r.description,
				propertyId: r.propertyId,
				regions: regionsFrom(r.regions) ?? {}
			})),
		rules: rules
			.filter((r) => !readPolicy(r.policy)?.paused)
			.map((r) => ({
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
		const fields = readFields(json(form.get('fields')));
		if (!fields) return fail(400, { error: 'Ungültige Eingaben.' });
		const id = String(form.get('id'));
		const original = form.has('editing')
			? await invoiceForEdit(locals.db, accountId, id)
			: undefined;
		return review(locals.db, accountId, fields, id, original?.ids);
	},
	review: async ({ locals, request }) => {
		const ctx = auditContext(locals);
		const form = await request.formData();
		const id = String(form.get('id'));
		const revision = String(form.get('revision'));
		const action = form.get('decision');
		if (action === 'undo') {
			const undone = await undoAutomatic(locals.db, ctx, id, revision);
			if ('error' in undone) return result(undone);
			redirect(303, '/betriebskosten/belege/eingang?id=' + encodeURIComponent(id));
		}
		if (action === 'dismiss') return result(await revise(locals.db, ctx, id, revision, null));
		const fields = readFields(json(form.get('fields')));
		if (!fields) return fail(400, { error: 'Ungültiger Entwurf. Bitte prüfe die Eingaben.' });
		const regions = readRegions(json(form.get('regions')));
		if (form.has('regions') && !regions) return fail(400, { error: 'Ungültige Markierungen.' });
		const options = { regions, remember: form.has('remember'), confirm: form.has('confirm') };
		if (action === 'correct')
			return result(
				await correctInvoice(locals.db, ctx, id, revision, fields, {
					...options,
					unlink: form.has('unlink')
				})
			);
		if (action === 'save')
			return result(await revise(locals.db, ctx, id, revision, fields, regions));
		if (action !== 'accept') return fail(400, { error: 'Bitte wähle eine Aktion.' });
		return result(
			await accept(locals.db, ctx, id, revision, fields, {
				...options,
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
