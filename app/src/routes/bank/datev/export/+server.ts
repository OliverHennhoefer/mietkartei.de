import { error } from '@sveltejs/kit';
import { today } from '#lib/dates.ts';
import { datevPeriodOf } from '#lib/forms/bank.ts';
import { requireAccount } from '#lib/server/session.ts';
import { datevDownload } from '#lib/server/report-downloads.ts';
import type { RequestHandler } from './$types';

export const GET: RequestHandler = async ({ locals, url }) => {
	const accountId = requireAccount(locals);
	const period = datevPeriodOf(url.searchParams.get('von'), url.searchParams.get('bis'), today());
	if (period.error) error(400, period.error);
	return datevDownload(locals.db, accountId, period);
};
