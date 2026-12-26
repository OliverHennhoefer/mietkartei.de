import { error, fail, redirect } from '@sveltejs/kit';
import { auditContext, requireAccount, requireUser } from '#lib/server/session.ts';
import { heatingDraft, saveHeating, statementExists } from '#lib/server/statements.ts';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ locals, params }) => {
	const draft = await heatingDraft(locals.db, requireAccount(locals), params.id);
	if (!draft) error(404, 'Diesen Entwurf gibt es nicht.');
	return { ...draft, back: `/betriebskosten/abrechnungen/${params.id}` };
};

export const actions: Actions = {
	default: async ({ request, locals, params }) => {
		const user = requireUser(locals);
		if (!(await statementExists(locals.db, user.accountId, params.id)))
			error(404, 'Diese Abrechnung gibt es nicht.');
		const form = await request.formData();
		const result = await saveHeating(
			locals.db,
			auditContext(locals),
			params.id,
			String(form.get('systems') ?? ''),
			String(form.get('previous') ?? '') || null,
			user.amountInput
		);
		if (!result.ok) return fail(400, { message: result.message });
		redirect(303, `/betriebskosten/abrechnungen/${params.id}`);
	}
};
