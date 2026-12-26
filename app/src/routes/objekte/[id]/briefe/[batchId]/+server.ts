import { error } from '@sveltejs/kit';
import { letterZip } from '#lib/server/correspondence.ts';
import { requireAccount } from '#lib/server/session.ts';
import type { RequestHandler } from './$types';

export const GET: RequestHandler = async ({ locals, params }) => {
	const body = await letterZip(locals.db, requireAccount(locals), params.id, params.batchId);
	if (!body) error(404, 'Diese Briefserie gibt es nicht.');
	return new Response(body, {
		headers: {
			'Content-Type': 'application/zip',
			'Content-Disposition': 'attachment; filename="Serienbrief.zip"',
			'Cache-Control': 'private, no-store',
			'X-Content-Type-Options': 'nosniff'
		}
	});
};
