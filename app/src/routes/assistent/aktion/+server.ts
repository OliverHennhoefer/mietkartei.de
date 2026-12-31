import { error, json } from '@sveltejs/kit';
import { assistantAvailable, userRole } from '#lib/server/assistant/index.ts';
import { chatCaller, decideAction } from '#lib/server/assistant/tools.ts';
import { readJson } from '#lib/server/feedback.ts';
import type { RequestHandler } from './$types';

// The user's decision on a change the chat assistant proposed: run it or discard it. The change
// runs as the user through the API's operation, with the account's role checked again.
export const POST: RequestHandler = async ({ locals, request, url }) => {
	const user = locals.user;
	if (!user) error(401, 'Nicht angemeldet');
	if (!(await assistantAvailable(locals.db, user.accountId))) error(404, 'Not found');
	if (request.headers.get('origin') !== url.origin) error(403, 'Forbidden');
	const read = await readJson(request);
	if (!read.ok) return json({ error: 'Ungültige Anfrage.' }, { status: read.status });
	const { id, confirm } = (read.body ?? {}) as { id?: unknown; confirm?: unknown };
	if (typeof id !== 'string' || typeof confirm !== 'boolean')
		return json({ error: 'Ungültige Anfrage.' }, { status: 400 });
	const role = await userRole(locals.db, user);
	const result = await decideAction(locals.db, chatCaller(user, role), id, confirm, url.origin);
	if (!result.ok) return json({ error: result.error }, { status: result.status });
	return json(result, { headers: { 'cache-control': 'private, no-store' } });
};
