import { splitCash } from '#lib/domain/ownership.ts';
import { ownershipHistory } from '#lib/server/ownership.ts';
import type { PageServerLoad } from './$types';
import { loadFiltered } from './period';

export const load: PageServerLoad = async (event) => {
	const analysis = await loadFiltered(event);
	const { user, db } = event.locals;
	const history =
		user?.role === 'owner'
			? await ownershipHistory(db, user.accountId, analysis.propertyId ?? undefined)
			: [];
	return { ...analysis, ownership: history.length ? splitCash(history, analysis) : null };
};
