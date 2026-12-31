import { listServiceProviders } from '#lib/server/service-providers.ts';
import { requireAccount } from '#lib/server/session.ts';
import { providers } from '#lib/server/commands/records.ts';
import { recordActions } from '#lib/server/commands/web.ts';
import type { Actions, PageServerLoad } from './$types';

// Dienstleister: the list with the tasks and expenses of each, and the form to add one.
// ?bearbeiten=<id> opens one in the edit dialog.
export const load: PageServerLoad = async ({ locals, url }) => {
	const accountId = requireAccount(locals);
	const serviceProviders = await listServiceProviders(locals.db, accountId);
	const editing =
		serviceProviders.find((row) => row.id === url.searchParams.get('bearbeiten')) ?? null;
	return { serviceProviders, editing };
};

export const actions: Actions = recordActions(providers, '/dienstleister', 'dienstleister');
