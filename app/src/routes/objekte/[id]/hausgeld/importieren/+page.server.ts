import { error, fail, redirect } from '@sveltejs/kit';
import { parseAssociationImport } from '#lib/forms/association-import.ts';
import { listAssociationKeys } from '#lib/server/association-keys.ts';
import {
	associationImportOptions,
	associationReview,
	importAssociationStatement
} from '#lib/server/association-import.ts';
import { MAX_DOCUMENT_BYTES } from '#lib/server/documents.ts';
import { ensureDefaults } from '#lib/server/operating-costs.ts';
import { extractionStatus } from '#lib/server/assistant/extract.ts';
import { getProperty } from '#lib/server/properties.ts';
import { auditContext, requireUser } from '#lib/server/session.ts';
import type { Actions, PageServerLoad } from './$types';

const missing = 'Diese Eigentumswohnung gibt es nicht.';
const readOnly = 'Du hast Lesezugriff auf dieses Konto und kannst nichts ändern.';

export const load: PageServerLoad = async ({ locals, parent }) => {
	const user = requireUser(locals);
	if (user.role === 'viewer') error(403, readOnly);
	const { accountId } = user;
	const { property } = await parent();
	if (property.kind !== 'condominium') error(404, missing);
	await ensureDefaults(locals.db, accountId);
	const [options, review, associationKeys, aiExtraction] = await Promise.all([
		associationImportOptions(locals.db, accountId, property.id),
		associationReview(locals.db, accountId, property.id),
		listAssociationKeys(locals.db, accountId, property.id),
		extractionStatus(locals.db, user)
	]);
	return {
		options,
		associationKeys,
		review,
		maxBytes: MAX_DOCUMENT_BYTES,
		aiExtraction
	};
};

export const actions: Actions = {
	default: async ({ request, locals, params }) => {
		const user = requireUser(locals);
		if (user.role === 'viewer') error(403, readOnly);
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
