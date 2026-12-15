import { error, json } from '@sveltejs/kit';
import { assistantStatus, recordConsent } from '#lib/server/assistant/index.ts';
import type { RequestHandler } from './$types';

// The tick in the consent step of the chat assistant: the account agrees that questions go to
// the configured provider under the current notice (#lib/server/assistant).
export const POST: RequestHandler = async ({ locals, request, url }) => {
	const user = locals.user;
	if (!user) error(401, 'Nicht angemeldet');
	if (request.headers.get('origin') !== url.origin) error(403, 'Forbidden');
	if (!(await recordConsent(locals.db, user.accountId))) error(404, 'Not found');
	return json(await assistantStatus(locals.db, user.accountId));
};
