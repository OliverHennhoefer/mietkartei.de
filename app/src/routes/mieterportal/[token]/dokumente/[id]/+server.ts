import { error } from '@sveltejs/kit';
import { documentResponse } from '#lib/server/document-response.ts';
import { openPortal, openPortalDocument } from '#lib/server/tenant-portal.ts';
import type { RequestHandler } from './$types';

// A document the landlord shared in the Mieterportal, for whoever has the link. Served like the
// download of /dokumente: inline only for checked PDFs and images, everything else sandboxed.
export const GET: RequestHandler = async ({ locals, params, url }) => {
	const access = await openPortal(locals.db, params.token);
	if (!access) error(404, 'Dieser Link gilt nicht mehr.');
	const opened = await openPortalDocument(locals.db, access, params.id);
	if (!opened) error(404, 'Dieses Dokument gibt es nicht.');
	return documentResponse(opened, url.searchParams.get('inline') === '1');
};
