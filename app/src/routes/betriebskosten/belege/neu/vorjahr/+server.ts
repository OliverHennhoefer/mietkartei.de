import { error, json } from '@sveltejs/kit';
import { MAX_YEAR, MIN_YEAR } from '#lib/dates.ts';
import { costItemHistory } from '#lib/server/operating-costs.ts';
import { requireAccount } from '#lib/server/session.ts';
import type { RequestHandler } from './$types';

export const GET: RequestHandler = async ({ locals, url }) => {
	const accountId = requireAccount(locals);
	const propertyId = url.searchParams.get('property');
	const categoryId = url.searchParams.get('category');
	const year = Number(url.searchParams.get('year'));
	if (!propertyId || !categoryId || !Number.isInteger(year) || year < MIN_YEAR || year > MAX_YEAR)
		error(400, 'Bitte wähle Objekt, Kostenart und Jahr.');
	return json(await costItemHistory(locals.db, accountId, { propertyId, categoryId, year }), {
		headers: { 'cache-control': 'private, no-store' }
	});
};
