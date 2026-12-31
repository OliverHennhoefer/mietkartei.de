import { error, fail, redirect } from '@sveltejs/kit';
import { parseLoan } from '#lib/forms/loans.ts';
import { formId } from '#lib/forms/fields.ts';
import { loanOverview, createLoan, changeLoan } from '#lib/server/loans.ts';
import { auditContext, requireAccount } from '#lib/server/session.ts';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ locals, params }) => {
	return loanOverview(locals.db, requireAccount(locals), params.id);
};

export const actions: Actions = {
	save: async ({ locals, params, request }) => {
		const form = await request.formData();
		const result = parseLoan(form);
		if (!result.ok) return fail(400, { errors: result.errors, values: result.values });
		const context = auditContext(locals);
		const outcome = form.has('id')
			? await changeLoan(locals.db, context, params.id, formId(form) ?? '', result.data)
			: await createLoan(locals.db, context, params.id, result.data);
		if (!outcome.ok) {
			if (outcome.reason === 'missing') error(404, 'Objekt oder Darlehen nicht gefunden.');
			return fail(400, {
				errors: { [outcome.field]: outcome.message },
				values: result.values
			});
		}
		redirect(303, `/objekte/${params.id}/finanzierung`);
	},
	delete: async ({ locals, params, request }) => {
		const id = formId(await request.formData());
		const outcome = id
			? await changeLoan(locals.db, auditContext(locals), params.id, id, null)
			: ({ ok: false, reason: 'missing' } as const);
		if (!outcome.ok) error(404, 'Darlehen nicht gefunden.');
		redirect(303, `/objekte/${params.id}/finanzierung`);
	}
};
