import { error, fail } from '@sveltejs/kit';
import { FormParser } from '#lib/forms/fields.ts';
import {
	deleteTemplate,
	fileLetters,
	letterAudience,
	letterHistory,
	listTemplates,
	saveTemplate
} from '#lib/server/correspondence.ts';
import { getProperty } from '#lib/server/properties.ts';
import { auditContext, requireAccount } from '#lib/server/session.ts';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ locals, parent }) => {
	const accountId = requireAccount(locals);
	const { property } = await parent();
	const [audience, templates, history] = await Promise.all([
		letterAudience(locals.db, accountId, property.id),
		listTemplates(locals.db, accountId),
		letterHistory(locals.db, accountId, property.id)
	]);
	return { ...audience, templates, history };
};

async function checkProperty(locals: App.Locals, id: string) {
	const context = auditContext(locals);
	if (!(await getProperty(locals.db, context.accountId, id)))
		error(404, 'Dieses Objekt gibt es nicht.');
	return context;
}

function readDraft(form: FormData) {
	const fields = new FormParser(form);
	const subject = fields.raw('subject');
	const body = fields.raw('body').replaceAll('\r', '');
	return { subject, body };
}

export const actions: Actions = {
	save: async ({ request, locals, params }) => {
		const context = await checkProperty(locals, params.id);
		const form = await request.formData();
		const fields = new FormParser(form);
		const result = await saveTemplate(
			locals.db,
			context,
			fields.raw('templateId'),
			fields.raw('name'),
			readDraft(form)
		);
		if (!result.ok) return fail(400, { message: result.message });
		return { saved: result.id };
	},
	delete: async ({ request, locals, params }) => {
		const context = await checkProperty(locals, params.id);
		const id = new FormParser(await request.formData()).raw('templateId');
		if (!(await deleteTemplate(locals.db, context, id))) error(404, 'Diese Vorlage gibt es nicht.');
		return { deleted: true };
	},
	file: async ({ request, locals, params }) => {
		const context = await checkProperty(locals, params.id);
		const form = await request.formData();
		const result = await fileLetters(
			locals.db,
			context,
			params.id,
			readDraft(form),
			form.getAll('recipient').map(String)
		);
		if (!result.ok) return fail(400, { message: result.message });
		return { filed: result.id };
	}
};
