import { requireAccount } from '#lib/server/session.ts';
import { statementReceiptsDownload } from '#lib/server/report-downloads.ts';
import type { RequestHandler } from './$types';

export const GET: RequestHandler = async ({ locals, params }) => {
	const accountId = requireAccount(locals);
	return statementReceiptsDownload(locals.db, accountId, params.id);
};
