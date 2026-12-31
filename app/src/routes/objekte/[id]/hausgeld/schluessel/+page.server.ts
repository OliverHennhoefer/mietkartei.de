import { error, fail, redirect } from '@sveltejs/kit';
import { parseAssociationKey } from '#lib/forms/association-keys.ts';
import { formId } from '#lib/forms/fields.ts';
import { changeAssociationKey, listAssociationKeys } from '#lib/server/association-keys.ts';
import { auditContext, requireUser } from '#lib/server/session.ts';
import type { Actions, PageServerLoad } from './$types';

const missing = 'Diese Wohnung oder diesen Schlüssel gibt es nicht.';

export const load: PageServerLoad = async ({ locals, parent }) => {
	const { property } = await parent();
	if (property.kind !== 'condominium') error(404, missing);
	return {
		versions: await listAssociationKeys(locals.db, requireUser(locals).accountId, property.id)
	};
};

function editor(locals: App.Locals) {
	if (requireUser(locals).role === 'viewer')
		error(403, 'Du hast nur Lesezugriff auf dieses Konto.');
	return auditContext(locals);
}

export const actions: Actions = {
	save: async ({ request, locals, params }) => {
		const context = editor(locals);
		const form = await request.formData();
		const id = formId(form);
		if (form.has('id') && !id) error(404, missing);
		const parsed = parseAssociationKey(form);
		if (!parsed.ok) return fail(400, { errors: parsed.errors, values: parsed.values });
		const result = await changeAssociationKey(
			locals.db,
			context,
			params.id,
			id ? { action: 'update', id, input: parsed.data } : { action: 'create', input: parsed.data }
		);
		if (result === 'missing') error(404, missing);
		if (result === 'conflict')
			return fail(400, {
				errors: { fromYear: 'Für diesen Namen und dieses Jahr gibt es schon einen Schlüssel.' },
				values: parsed.values
			});
		redirect(303, '/objekte/' + params.id + '/hausgeld/schluessel');
	},
	delete: async ({ request, locals, params }) => {
		const context = editor(locals);
		const id = formId(await request.formData());
		if (
			!id ||
			(await changeAssociationKey(locals.db, context, params.id, { action: 'delete', id })) !==
				'saved'
		)
			error(404, missing);
		redirect(303, '/objekte/' + params.id + '/hausgeld/schluessel');
	}
};
