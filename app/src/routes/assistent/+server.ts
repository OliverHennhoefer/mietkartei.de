import { error, json } from '@sveltejs/kit';
import {
	answer,
	assistantAvailable,
	assistantStatus,
	parseConversation
} from '#lib/server/assistant/index.ts';
import { readJson } from '#lib/server/feedback.ts';
import type { RequestHandler } from './$types';

// The chat assistant (AssistantChat.svelte): GET tells the panel whether it has to ask for
// consent and how many questions are left, POST answers the last question of the conversation.
// Viewers may ask as well: with them the assistant reads at most, whatever the account's role.

/** A conversation of a few turns; the browser sends only the last ones. */
const BODY_MAX_BYTES = 64 * 1024;

export const GET: RequestHandler = async ({ locals }) => {
	const user = locals.user;
	if (!user) error(401, 'Nicht angemeldet');
	if (!(await assistantAvailable(locals.db, user.accountId))) error(404, 'Not found');
	return json(await assistantStatus(locals.db, user), {
		headers: { 'cache-control': 'no-store' }
	});
};

export const POST: RequestHandler = async ({ locals, request, url }) => {
	const user = locals.user;
	if (!user) error(401, 'Nicht angemeldet');
	if (!(await assistantAvailable(locals.db, user.accountId))) error(404, 'Not found');
	if (request.headers.get('origin') !== url.origin) error(403, 'Forbidden');
	const read = await readJson(request, BODY_MAX_BYTES);
	if (!read.ok) return json({ error: 'Ungültige Anfrage.' }, { status: read.status });
	const parsed = parseConversation((read.body as { messages?: unknown } | null)?.messages);
	if (!parsed.ok) return json({ error: parsed.error }, { status: 400 });
	const result = await answer(locals.db, user, parsed.messages, { origin: url.origin });
	if (!result.ok)
		return json(
			{ error: result.error, consentNeeded: result.consentNeeded },
			{ status: result.status }
		);
	return json(result);
};
