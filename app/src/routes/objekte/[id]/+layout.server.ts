import { error } from '@sveltejs/kit';
import { propertyContext } from '#lib/server/tab-context.ts';
import { requireAccount } from '#lib/server/session.ts';
import type { LayoutServerLoad } from './$types';

// Loads the property once for every page under /objekte/[id]; child pages read it from the layout
// data (data.property) or load it again when they need it in an action.
export const load: LayoutServerLoad = async ({ locals, params }) => {
	const accountId = requireAccount(locals);
	const context = await propertyContext(locals.db, accountId, params.id);
	if (!context) error(404, 'Dieses Objekt gibt es nicht.');
	return context;
};
