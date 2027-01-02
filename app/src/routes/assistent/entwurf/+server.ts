import { error, json } from '@sveltejs/kit';
import { assistantAvailable } from '#lib/server/assistant/index.ts';
import { createDraft, parseDraftRequest } from '#lib/server/assistant/drafts.ts';
import { readJson } from '#lib/server/feedback.ts';
import type { RequestHandler } from './$types';

// Proactive human-in-the-loop AI drafts and audits ("KI-Vorschläge"):
// inquiry replies, statement pre-flight audits, fuzzy bank matches, and monthly briefings.
// Never persists prompts/answers and never performs writes.

const BODY_MAX_BYTES = 8 * 1024;
const NO_STORE = { 'cache-control': 'no-store' };

export const POST: RequestHandler = async ({ locals, request, url }) => {
	const user = locals.user;
	if (!user) error(401, 'Nicht angemeldet');
	if (!(await assistantAvailable(locals.db, user.accountId))) error(404, 'Not found');
	if (request.headers.get('origin') !== url.origin) error(403, 'Forbidden');
	const read = await readJson(request, BODY_MAX_BYTES);
	if (!read.ok)
		return json({ error: 'Ungültige Anfrage.' }, { status: read.status, headers: NO_STORE });
	const parsed = parseDraftRequest(read.body);
	if (!parsed.ok) return json({ error: parsed.error }, { status: 400, headers: NO_STORE });
	const result = await createDraft(locals.db, user, parsed.request);
	if (!result.ok) {
		return json(
			{
				error: result.error,
				...(result.consentNeeded
					? {
							consentNeeded: true,
							...(result.provider ? { provider: result.provider } : {}),
							...(result.privacyUrl ? { privacyUrl: result.privacyUrl } : {})
						}
					: {})
			},
			{ status: result.status, headers: NO_STORE }
		);
	}
	return json(result, { headers: NO_STORE });
};
