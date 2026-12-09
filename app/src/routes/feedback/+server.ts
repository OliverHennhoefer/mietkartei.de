import { error, json } from '@sveltejs/kit';
import {
	LIMIT_MESSAGES,
	USER_DAILY_LIMIT,
	browserContext,
	currentInstallation,
	deliverFeedback,
	feedbackMode,
	oneLine,
	parseFeedback,
	readJson,
	releaseFeedbackSlot,
	takeFeedbackSlot
} from '#lib/server/feedback.ts';
import type { RequestHandler } from './$types';

// The feedback form of the app (FeedbackDialog.svelte) posts here: title, description and what
// the browser knows of itself. The instance adds its version and kind, the browser's user agent
// and the user's role, counts the post toward the user's limits and sends it on, see
// #lib/server/feedback.ts. Viewers and accounts that may only read can send feedback as well.
export const POST: RequestHandler = async ({ locals, request, url }) => {
	const user = locals.user;
	if (!user) error(401, 'Nicht angemeldet');
	if (feedbackMode() === 'off') error(404, 'Not found');
	// Only the app's own pages post here; JSON from another site would need CORS, which this
	// path never allows, but the check costs nothing.
	if (request.headers.get('origin') !== url.origin) error(403, 'Forbidden');
	const read = await readJson(request);
	if (!read.ok) return json({ error: 'Ungültige Anfrage.' }, { status: read.status });
	const body = (read.body ?? {}) as Record<string, unknown>;

	const userAgent = oneLine(request.headers.get('user-agent') ?? '').slice(0, 300) || undefined;
	const parsed = parseFeedback(body.title, body.description, {
		...browserContext(body.context),
		version: __APP_VERSION__,
		installation: currentInstallation(),
		userAgent,
		role: user.role
	});
	if (!parsed.ok) return json({ error: parsed.error }, { status: 400 });

	const slot = await takeFeedbackSlot(locals.db, `user:${user.id}`, USER_DAILY_LIMIT);
	if (!slot.ok) return json({ error: LIMIT_MESSAGES[slot.reason] }, { status: 429 });

	const delivery = await deliverFeedback(locals.db, parsed.feedback, user);
	if (!delivery.ok) {
		await releaseFeedbackSlot(locals.db, slot.id);
		return json({ error: delivery.error }, { status: delivery.status });
	}
	return json({ ok: true });
};
