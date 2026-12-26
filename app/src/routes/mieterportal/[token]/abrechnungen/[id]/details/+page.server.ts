import { error, fail, redirect } from '@sveltejs/kit';
import { portalPath } from '#lib/domain/tenant-portal.ts';
import { parseStatementInquiry } from '#lib/forms/tenant-portal.ts';
import { portalStatementDetails, submitStatementInquiry } from '#lib/server/portal-statements.ts';
import { openPortal } from '#lib/server/tenant-portal.ts';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ locals, params, setHeaders, url }) => {
	setHeaders({ 'cache-control': 'private, no-store' });
	const access = await openPortal(locals.db, params.token);
	const statement = access && (await portalStatementDetails(locals.db, access, params.id));
	if (!statement) error(404, 'Diese Abrechnung ist nicht verfügbar.');
	const sent = url.searchParams.get('eingang');
	return { statement, sent: statement.inquiries.find((entry) => entry.id === sent)?.id };
};

export const actions: Actions = {
	default: async ({ locals, params, request }) => {
		const access = await openPortal(locals.db, params.token);
		if (!access) error(404, 'Dieser Link gilt nicht mehr.');
		const parsed = parseStatementInquiry(await request.formData());
		if (!parsed.ok) return fail(400, { errors: parsed.errors, values: parsed.values });
		const result = await submitStatementInquiry(locals.db, access, params.id, parsed.data);
		if (result === 'missing') error(404, 'Diese Abrechnung ist nicht verfügbar.');
		const values = { ...parsed.data, itemId: parsed.data.itemId ?? '' };
		if (result === 'unknown-line')
			return fail(400, {
				errors: { itemId: 'Bitte wählen Sie eine Position dieser Abrechnung.' },
				values
			});
		if (result === 'too-many')
			return fail(429, {
				errors: {
					message:
						'Es sind bereits viele Anliegen offen. Bitte wenden Sie sich direkt an den Vermieter.'
				},
				values
			});
		// Reloading the confirmation must not submit an objection twice.
		redirect(
			303,
			`${portalPath(params.token)}/abrechnungen/${params.id}/details?eingang=${result.id}#nachrichten`
		);
	}
};
