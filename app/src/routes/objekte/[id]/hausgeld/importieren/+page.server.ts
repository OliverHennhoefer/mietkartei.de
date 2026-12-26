import { error, fail, redirect } from '@sveltejs/kit';
import { parseAssociationImport } from '#lib/forms/association-import.ts';
import {
	associationImportOptions,
	associationReview,
	importAssociationStatement
} from '#lib/server/association-import.ts';
import { MAX_DOCUMENT_BYTES } from '#lib/server/documents.ts';
import { ensureDefaults } from '#lib/server/operating-costs.ts';
import { getProperty } from '#lib/server/properties.ts';
import { auditContext, requireAccount } from '#lib/server/session.ts';
import type { Actions, PageServerLoad } from './$types';

const missing = 'Diese Eigentumswohnung gibt es nicht.';

export const load: PageServerLoad = async ({ locals, parent }) => {
	const accountId = requireAccount(locals);
	const { property } = await parent();
	if (property.kind !== 'condominium') error(404, missing);
	await ensureDefaults(locals.db, accountId);
	const [options, review] = await Promise.all([
		associationImportOptions(locals.db, accountId, property.id),
		associationReview(locals.db, accountId, property.id)
	]);
	return {
		options,
		review,
		maxBytes: MAX_DOCUMENT_BYTES
	};
};

export const actions: Actions = {
	default: async ({ request, locals, params }) => {
		const context = auditContext(locals);
		const property = await getProperty(locals.db, context.accountId, params.id);
		if (property?.kind !== 'condominium') error(404, missing);
		const parsed = parseAssociationImport(
			await request.formData(),
			property.id,
			property.associationManager
		);
		if ('message' in parsed) return fail(400, parsed);
		const result = await importAssociationStatement(locals.db, context, property.id, parsed);
		if ('message' in result) return fail(400, result);
		redirect(303, '/objekte/' + property.id + '/hausgeld/' + result.id);
	}
};
