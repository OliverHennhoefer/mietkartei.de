import { listAuditEntities, listAuditLog } from '#lib/server/audit.ts';
import { requireUser } from '#lib/server/session.ts';
import type { PageServerLoad } from './$types';

const LIMIT = 200;

/** The newest 200 entries of the account's log, optionally narrowed to one entity (?entity=). */
export const load: PageServerLoad = async ({ locals, url }) => {
	const user = requireUser(locals);
	const hideOwnerEntries = user.role !== 'owner';
	// Entity names are short; a longer value is ignored instead of being queried.
	const requested = url.searchParams.get('entity')?.trim() || '';
	const entity = requested.length <= 50 ? requested : '';
	const [entries, entities] = await Promise.all([
		listAuditLog(locals.db, user.accountId, { entity, hideOwnerEntries, limit: LIMIT }),
		listAuditEntities(locals.db, user.accountId, { hideOwnerEntries })
	]);
	return { entries, entities, entity, limit: LIMIT };
};
