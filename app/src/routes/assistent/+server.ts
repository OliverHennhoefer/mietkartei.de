import { error, json } from '@sveltejs/kit';
import {
	answer,
	assistantAvailable,
	assistantStatus,
	formatSseEvent,
	parseConversation,
	parsePageContext
} from '#lib/server/assistant/index.ts';
import { readLimited } from '#lib/server/feedback.ts';
import type { RequestHandler } from './$types';

// The chat assistant (AssistantChat.svelte): GET tells the panel whether it has to ask for
// consent and how many questions are left, POST answers the last question of the conversation
// (as JSON, or as Server-Sent Events when Accept includes text/event-stream).
// Viewers may ask as well: with them the assistant reads at most, whatever the account's role.

/** A conversation of a few turns; the browser sends only the last ones. */
const BODY_MAX_BYTES = 64 * 1024;
/** Raised limit only when image/PDF attachments are declared and present. */
const BODY_WITH_ATTACHMENTS_MAX_BYTES = 4 * 1024 * 1024;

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
	const type = request.headers.get('content-type')?.split(';', 1)[0].trim().toLowerCase();
	if (type !== 'application/json') return json({ error: 'Ungültige Anfrage.' }, { status: 415 });
	const hasAttachmentsHeader = request.headers.get('x-assistant-attachments') === '1';
	const raw = await readLimited(
		request,
		hasAttachmentsHeader ? BODY_WITH_ATTACHMENTS_MAX_BYTES : BODY_MAX_BYTES
	);
	if (raw === null) return json({ error: 'Ungültige Anfrage.' }, { status: 413 });
	let body: unknown;
	try {
		body = JSON.parse(raw.text);
	} catch {
		return json({ error: 'Ungültige Anfrage.' }, { status: 400 });
	}
	const { messages, context: rawContext } = (body && typeof body === 'object' ? body : {}) as {
		messages?: unknown;
		context?: unknown;
	};
	const parsed = parseConversation(messages);
	if (!parsed.ok) return json({ error: parsed.error }, { status: 400 });
	const hasAttachments = parsed.messages.some((turn) => turn.attachments?.length);
	if (!hasAttachments && raw.bytes > BODY_MAX_BYTES) {
		return json({ error: 'Ungültige Anfrage.' }, { status: 413 });
	}
	const context = parsePageContext(rawContext);
	const wantsStream = (request.headers.get('accept') ?? '').includes('text/event-stream');
	if (!wantsStream) {
		const result = await answer(locals.db, user, parsed.messages, {
			origin: url.origin,
			context,
			signal: request.signal
		});
		if (!result.ok)
			return json(
				{ error: result.error, consentNeeded: result.consentNeeded },
				{ status: result.status }
			);
		return json(result);
	}
	const encoder = new TextEncoder();
	const streamAbort = new AbortController();
	const signal = AbortSignal.any([request.signal, streamAbort.signal]);
	let closed = false;
	let run: Promise<void> | undefined;
	const stream = new ReadableStream<Uint8Array>({
		start(controller) {
			const emit = (event: string, data: unknown) => {
				if (closed) return;
				try {
					controller.enqueue(encoder.encode(formatSseEvent(event, data)));
				} catch {
					closed = true;
				}
			};
			run = (async () => {
				try {
					const result = await answer(locals.db, user, parsed.messages, {
						origin: url.origin,
						context,
						signal,
						onStatus: (label) => emit('status', { label })
					});
					if (signal.aborted) return;
					if (!result.ok) {
						emit('error', {
							error: result.error,
							status: result.status,
							...(result.consentNeeded ? { consentNeeded: result.consentNeeded } : {})
						});
					} else {
						emit('done', result);
					}
				} catch (err) {
					if (signal.aborted) return;
					console.error('assistant: stream failed', err);
					emit('error', {
						error: 'Das hat nicht geklappt. Bitte versuch es später noch einmal.',
						status: 500
					});
				} finally {
					if (!closed) {
						closed = true;
						try {
							controller.close();
						} catch {
							// Stream was already cancelled or closed by the client.
						}
					}
				}
			})();
			return run;
		},
		async cancel() {
			closed = true;
			streamAbort.abort();
			if (__DEPLOY_TARGET__ === 'cloudflare' && run) {
				const { waitUntil } = await import('cloudflare:workers');
				waitUntil(run.catch(() => {}));
			}
		}
	});
	return new Response(stream, {
		headers: {
			'content-type': 'text/event-stream; charset=utf-8',
			'cache-control': 'private, no-store, no-transform',
			'x-accel-buffering': 'no'
		}
	});
};
