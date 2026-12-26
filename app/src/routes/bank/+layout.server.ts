import { requireAccount } from '#lib/server/session.ts';
import { usesBookkeeping } from '#lib/server/tab-context.ts';
import type { LayoutServerLoad } from './$types';

export const load: LayoutServerLoad = async ({ locals }) => ({
	bookkeeping: await usesBookkeeping(locals.db, requireAccount(locals))
});
