import { error, json } from '@sveltejs/kit';
import {
	LIMIT_MESSAGES,
	RELAY_DAILY_LIMIT,
	RELAY_GLOBAL_DAILY_LIMIT,
	addressSender,
	feedbackMail,
	feedbackMode,
	FEEDBACK_ADDRESS,
	parseRelayed,
	readJson,
	releaseFeedbackSlot,
	takeFeedbackSlot
} from '#lib/server/feedback.ts';
import { sendMail } from '#lib/server/mail.ts';
import { getFeedbackLimiter } from '#lib/server/rate-limit/index.ts';
import type { RequestHandler } from './$types';

// The central endpoint the feedback form of self-hosted instances posts to (FEEDBACK_URL), from
// their servers, not from browsers: JSON with title, description and technical context, no
// session and no address of a person. Only app.mietkartei.de answers it; anywhere else it is a
// page that does not exist. Counted per client address, first every post (one a minute), then
// valid ones per day in feedback_sends, and all relayed feedback together per day.
export const POST: RequestHandler = async ({ locals, request, getClientAddress }) => {
	if (feedbackMode() !== 'hosted') error(404, 'Not found');
	const address = getClientAddress();
	const limiter = await getFeedbackLimiter();
	if (!(await limiter.limit(address))) {
		return json({ error: LIMIT_MESSAGES['too-soon'], limit: 'too-soon' }, { status: 429 });
	}
	const read = await readJson(request);
	if (!read.ok) return json({ error: 'Ungültige Anfrage.' }, { status: read.status });
	const parsed = parseRelayed(read.body);
	if (!parsed.ok) return json({ error: parsed.error }, { status: 400 });

	const slot = await takeFeedbackSlot(locals.db, await addressSender(address), RELAY_DAILY_LIMIT, {
		prefix: 'ip:',
		limit: RELAY_GLOBAL_DAILY_LIMIT
	});
	if (!slot.ok) {
		return json({ error: LIMIT_MESSAGES[slot.reason], limit: slot.reason }, { status: 429 });
	}

	try {
		await sendMail(locals.db, {
			to: FEEDBACK_ADDRESS,
			...feedbackMail(parsed.feedback, { relayed: true })
		});
	} catch (failure) {
		console.error('[feedback] Relayed feedback not sent:', failure);
		await releaseFeedbackSlot(locals.db, slot.id);
		return json({ error: 'Nicht verschickt.' }, { status: 502 });
	}
	return json({ ok: true }, { status: 202 });
};
