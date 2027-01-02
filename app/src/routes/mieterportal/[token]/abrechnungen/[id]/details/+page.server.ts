import { error, fail, redirect } from '@sveltejs/kit';
import { portalPath } from '#lib/domain/tenant-portal.ts';
import { parseInquiryFollowUp, parseStatementInquiry } from '#lib/forms/tenant-portal.ts';
import {
	portalStatementDetails,
	submitInquiryFollowUp,
	submitStatementInquiry
} from '#lib/server/portal-statements.ts';
import { openPortal } from '#lib/server/tenant-portal.ts';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ locals, params, setHeaders, url }) => {
	setHeaders({ 'cache-control': 'private, no-store' });
	const access = await openPortal(locals.db, params.token);
	const statement = access && (await portalStatementDetails(locals.db, access, params.id));
	if (!statement) error(404, 'Diese Abrechnung ist nicht verfügbar.');
	const sent = url.searchParams.get('eingang');
	const followUp = url.searchParams.get('nachfrage');
	return {
		statement,
		sent: statement.inquiries.find((entry) => entry.id === sent)?.id,
		sentFollowUp: statement.inquiries.find((entry) => entry.id === followUp)?.id
	};
};

export const actions: Actions = {
	default: async ({ locals, params, request }) => {
		const access = await openPortal(locals.db, params.token);
		if (!access) error(404, 'Dieser Link gilt nicht mehr.');
		const formData = await request.formData();
		if (formData.has('inquiryId')) {
			const parsed = parseInquiryFollowUp(formData);
			if (!parsed.ok) {
				return fail(400, {
					followUp: true as const,
					inquiryId: parsed.values.inquiryId,
					errors: parsed.errors,
					values: parsed.values
				});
			}
			const result = await submitInquiryFollowUp(locals.db, access, params.id, parsed.data);
			if (result === 'missing') error(404, 'Dieses Anliegen ist nicht verfügbar.');
			if (result === 'too-many') {
				return fail(429, {
					followUp: true as const,
					inquiryId: parsed.data.inquiryId,
					errors: {
						message:
							'Es sind bereits viele Anliegen offen. Bitte wenden Sie sich direkt an den Vermieter.'
					},
					values: parsed.data
				});
			}
			if (result === 'thread-full') {
				return fail(429, {
					followUp: true as const,
					inquiryId: parsed.data.inquiryId,
					errors: {
						message:
							'Die maximale Anzahl an Nachrichten in diesem Verlauf ist erreicht. Bitte wenden Sie sich direkt an den Vermieter.'
					},
					values: parsed.data
				});
			}
			redirect(
				303,
				`${portalPath(params.token)}/abrechnungen/${params.id}/details?nachfrage=${parsed.data.inquiryId}#anliegen-${parsed.data.inquiryId}`
			);
		}
		const parsed = parseStatementInquiry(formData);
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
