import { error } from '@sveltejs/kit';
import { documentResponse } from '#lib/server/document-response.ts';
import { openStatementReceipt } from '#lib/server/portal-statements.ts';
import { openPortal } from '#lib/server/tenant-portal.ts';
import type { RequestHandler } from './$types';

export const GET: RequestHandler = async ({ locals, params }) => {
	const access = await openPortal(locals.db, params.token);
	const receipt =
		access && (await openStatementReceipt(locals.db, access, params.id, params.documentId));
	if (!receipt) error(404, 'Dieser Beleg ist nicht verfügbar.');
	return documentResponse(receipt, true);
};
