import { bankDossierDownload } from '#lib/server/bank-dossier.ts';
import { requireAccount } from '#lib/server/session.ts';
import type { RequestHandler } from './$types';

export const GET: RequestHandler = async ({ locals, url }) => {
	const accountId = requireAccount(locals);
	const propertyId = url.searchParams.get('objekt') || null;
	return bankDossierDownload(locals.db, accountId, { propertyId });
};
