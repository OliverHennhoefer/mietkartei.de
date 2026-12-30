import { error, fail, type RequestEvent } from '@sveltejs/kit';
import { formId } from '#lib/forms/fields.ts';
import { parseCoOwner } from '#lib/forms/ownership.ts';
import { deleteCoOwner, saveCoOwner } from '#lib/server/ownership.ts';
import { auditContext, requireOwner } from '#lib/server/session.ts';

export function yearOf(input: string | null) {
	const year = Number(input);
	if (!input || !/^\d{4}$/.test(input) || year < 1900)
		error(400, 'Bitte gib ein vierstelliges Jahr ab 1900 ein.');
	return year;
}

type ProfileRequest = Pick<RequestEvent, 'locals' | 'request'>;

/** The central list and inline editor share the same validation, including a missing edit id. */
export async function saveProfile({ request, locals }: ProfileRequest, mode: 'create' | 'update') {
	requireOwner(locals);
	const form = await request.formData();
	const id = mode === 'create' ? null : formId(form);
	if (mode === 'update' && !id) error(400, 'Bitte wähle ein Profil.');
	const result = parseCoOwner(form);
	if (!result.ok) return fail(400, { id, errors: result.errors, values: result.values });
	const outcome = await saveCoOwner(locals.db, auditContext(locals), id, result.data);
	if (outcome === 'missing') error(404, 'Dieses Profil gibt es nicht.');
	if (outcome === 'duplicate')
		return fail(400, {
			id,
			errors: { name: 'Diesen Namen gibt es schon.' },
			values: result.values
		});
	return { savedProfile: outcome.id };
}

export async function deleteProfile({ request, locals }: ProfileRequest) {
	requireOwner(locals);
	const id = formId(await request.formData());
	if (!id || !(await deleteCoOwner(locals.db, auditContext(locals), id)))
		error(409, 'Nur ungenutzte Profile können gelöscht werden.');
	return { deleted: true };
}
