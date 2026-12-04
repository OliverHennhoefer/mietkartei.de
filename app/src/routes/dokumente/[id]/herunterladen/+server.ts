import { error } from '@sveltejs/kit';
import { documentResponse } from '#lib/server/document-response.ts';
import { openDocument } from '#lib/server/documents.ts';
import { requireAccount } from '#lib/server/session.ts';
import type { RequestHandler } from './$types';

// Streams a document of the signed-in account through the storage adapter (no node:fs here,
// the route runs on Workers too). `?inline=1` asks to show a PDF or image instead of saving it.
export const GET: RequestHandler = async ({ locals, params, url }) => {
	const accountId = requireAccount(locals);
	const opened = await openDocument(locals.db, accountId, params.id);
	if (!opened) error(404, 'Dieses Dokument gibt es nicht.');
	return documentResponse(opened, url.searchParams.get('inline') === '1');
};
