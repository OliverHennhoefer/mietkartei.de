import { auditContext, requireOwner } from '#lib/server/session.ts';
import { packageYear } from '../year';
import { taxPackageDownload } from '#lib/server/report-downloads.ts';
import type { RequestHandler } from './$types';

export const GET: RequestHandler = async ({ locals, url }) => {
	requireOwner(locals);
	const { year } = packageYear(url);
	const includeOriginals = url.searchParams.get('belege') !== '0';
	return taxPackageDownload(locals.db, auditContext(locals), year, includeOriginals);
};
