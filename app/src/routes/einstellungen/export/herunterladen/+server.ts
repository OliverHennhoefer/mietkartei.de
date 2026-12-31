import { accountExportResponse } from '#lib/server/export-response.ts';
import { auditContext, requireOwner } from '#lib/server/session.ts';
import type { RequestHandler } from './$types';

export const GET: RequestHandler = async ({ locals }) => {
	requireOwner(locals);
	return accountExportResponse(locals.db, auditContext(locals));
};
