import { loadSepaContext } from '#lib/server/bank/sepa.ts';
import { requireUser } from '#lib/server/session.ts';
import type { PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ locals, url }) => {
	const user = requireUser(locals);
	const mode = url.searchParams.get('art') === 'lastschrift' ? 'debit' : 'credit';
	if (user.role !== 'owner') {
		return {
			ownerOnly: true as const,
			mode,
			context: null
		};
	}
	const statementId = url.searchParams.get('abrechnung') || null;
	const context = await loadSepaContext(locals.db, user.accountId, { statementId });
	return {
		ownerOnly: false as const,
		mode,
		context
	};
};
