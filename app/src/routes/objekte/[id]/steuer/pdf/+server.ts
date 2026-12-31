import { today } from '#lib/dates.ts';
import { propertyTaxDownload } from '#lib/server/report-downloads.ts';
import { requireAccount } from '#lib/server/session.ts';
import { taxYearOf } from '../year';
import type { RequestHandler } from './$types';

export const GET: RequestHandler = async ({ locals, params, url }) => {
	const accountId = requireAccount(locals);
	const year = taxYearOf(url.searchParams.get('jahr'), today());
	return propertyTaxDownload(
		locals.db,
		accountId,
		params.id,
		year,
		locals.user?.role === 'owner',
		'pdf',
		url.searchParams.get('anteil')
	);
};
