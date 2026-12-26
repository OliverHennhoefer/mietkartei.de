import { error, redirect } from '@sveltejs/kit';
import { and, eq, gte, isNull, lte } from 'drizzle-orm';
import { expenses } from '#lib/server/db/schema.ts';
import { requireOwner } from '#lib/server/session.ts';
import { reviewTaxPackage } from '#lib/server/tax-package/review.ts';
import { uploadDocument } from '../../../dokumente/helpers.server';
import { packageYear } from './year';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ locals, url }) => {
	const { accountId } = requireOwner(locals);
	const { year, currentYear } = packageYear(url);
	const { summary } = await reviewTaxPackage(locals.db, accountId, year);
	return { summary, currentYear };
};

export const actions: Actions = {
	attach: async ({ locals, url, request }) => {
		const { accountId } = requireOwner(locals);
		const { year } = packageYear(url);
		const [links] = await locals.db
			.select({ expenseId: expenses.id, propertyId: expenses.propertyId, unitId: expenses.unitId })
			.from(expenses)
			.where(
				and(
					eq(expenses.accountId, accountId),
					eq(expenses.id, url.searchParams.get('beleg') ?? ''),
					gte(expenses.date, `${year}-01-01`),
					lte(expenses.date, `${year}-12-31`),
					isNull(expenses.costItemId)
				)
			);
		if (!links)
			error(
				404,
				'Diese Ausgabe gibt es in diesem Jahr nicht oder sie gehört bereits zu einem Beleg.'
			);
		const result = await uploadDocument(locals, request, links);
		if ('uploaded' in result) redirect(303, `/bank/datev/paket?jahr=${year}`);
		return result;
	}
};
