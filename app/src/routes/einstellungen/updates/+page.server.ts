import { error, fail } from '@sveltejs/kit';
import { DEMO, HOSTED } from '$app/env/private';
import { requireOwner } from '#lib/server/session.ts';
import { checkForUpdates, updateCheckEnabled, updateOverview } from '#lib/server/updates.ts';
import type { Actions, PageServerLoad } from './$types';

function assertSelfHosted() {
	if (HOSTED || DEMO) error(404, 'Nicht gefunden.');
}

export const load: PageServerLoad = async ({ locals }) => {
	assertSelfHosted();
	requireOwner(locals);
	return updateOverview(locals.db);
};

export const actions: Actions = {
	default: async ({ locals }) => {
		assertSelfHosted();
		requireOwner(locals);
		if (!updateCheckEnabled()) {
			return fail(400, {
				error: 'Die Update-Prüfung ist über UPDATE_CHECK_URL=off ausgeschaltet.'
			});
		}
		await checkForUpdates(locals.db, { force: true });
		return { checked: true };
	}
};
