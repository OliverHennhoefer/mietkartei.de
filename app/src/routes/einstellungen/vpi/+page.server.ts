import {
	indexFetchConfigured,
	indexFetchRunning,
	lastIndexFetch,
	listIndexValues,
	startIndexRefresh
} from '#lib/server/consumer-price-index.ts';
import { requireAccount } from '#lib/server/session.ts';
import type { PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ locals, depends }) => {
	requireAccount(locals);
	depends('app:vpi');
	await startIndexRefresh(locals.db);
	// Read the status first so a completed fetch always includes its new values.
	const lastFetch = await lastIndexFetch(locals.db);
	const values = await listIndexValues(locals.db);
	return {
		values: values.map(({ month, value }) => ({ month, value })),
		configured: indexFetchConfigured,
		running: indexFetchRunning(lastFetch),
		lastFetch: lastFetch ?? null
	};
};
