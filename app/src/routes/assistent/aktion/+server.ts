import { error, json } from '@sveltejs/kit';
import { assistantAvailable, userRole } from '#lib/server/assistant/index.ts';
import {
	chatCaller,
	decideAction,
	decideActions,
	MAX_PENDING_ACTIONS,
	type BatchActionDecision
} from '#lib/server/assistant/tools.ts';
import { readJson } from '#lib/server/feedback.ts';
import type { RequestHandler } from './$types';

const privateHeaders = { 'cache-control': 'private, no-store' };

// The user's decision on one proposed change or a multi-step action plan: run or discard each
// action as the user through the API's operation, with the account's role checked again.
export const POST: RequestHandler = async ({ locals, request, url }) => {
	const user = locals.user;
	if (!user) error(401, 'Nicht angemeldet');
	if (!(await assistantAvailable(locals.db, user.accountId))) error(404, 'Not found');
	if (request.headers.get('origin') !== url.origin) error(403, 'Forbidden');
	const read = await readJson(request);
	if (!read.ok) return json({ error: 'Ungültige Anfrage.' }, { status: read.status });
	const payload = (read.body ?? {}) as { id?: unknown; confirm?: unknown; actions?: unknown };
	const role = await userRole(locals.db, user);
	const caller = chatCaller(user, role);
	if ('actions' in payload && payload.actions !== undefined) {
		if (
			!Array.isArray(payload.actions) ||
			payload.actions.length === 0 ||
			payload.actions.length > MAX_PENDING_ACTIONS
		) {
			return json({ error: 'Ungültige Anfrage.' }, { status: 400 });
		}
		const seen = new Set<string>();
		const actions: BatchActionDecision[] = [];
		for (const item of payload.actions) {
			if (!item || typeof item !== 'object') {
				return json({ error: 'Ungültige Anfrage.' }, { status: 400 });
			}
			const { id, confirm } = item as { id?: unknown; confirm?: unknown };
			if (typeof id !== 'string' || !id || typeof confirm !== 'boolean' || seen.has(id)) {
				return json({ error: 'Ungültige Anfrage.' }, { status: 400 });
			}
			seen.add(id);
			actions.push({ id, confirm });
		}
		const result = await decideActions(locals.db, caller, actions, url.origin);
		return json(result, { headers: privateHeaders });
	}
	const { id, confirm } = payload;
	if (typeof id !== 'string' || typeof confirm !== 'boolean')
		return json({ error: 'Ungültige Anfrage.' }, { status: 400 });
	const result = await decideAction(locals.db, caller, id, confirm, url.origin);
	if (!result.ok) return json({ error: result.error }, { status: result.status });
	return json(result, { headers: privateHeaders });
};
