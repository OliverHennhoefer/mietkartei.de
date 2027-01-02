import { error, json } from '@sveltejs/kit';
import {
	EXTRACT_BODY_MAX_BYTES,
	extractDocument,
	extractionStatus,
	parseExtractRequest
} from '#lib/server/assistant/extract.ts';
import { readJson } from '#lib/server/feedback.ts';
import type { RequestHandler } from './$types';

// Hybrid AI extraction endpoint ("Mit KI auslesen"): returns validated, reviewable drafts for
// Belegeingang, WEG-Import, Datenübernahme and PDF bank statements. Never writes to the DB.

const NO_STORE = { 'cache-control': 'no-store' };

export const GET: RequestHandler = async ({ locals }) => {
	const user = locals.user;
	if (!user) error(401, 'Nicht angemeldet');
	return json(await extractionStatus(locals.db, user), { headers: NO_STORE });
};

export const POST: RequestHandler = async ({ locals, request, url }) => {
	const user = locals.user;
	if (!user) error(401, 'Nicht angemeldet');
	if (request.headers.get('origin') !== url.origin) error(403, 'Forbidden');
	const read = await readJson(request, EXTRACT_BODY_MAX_BYTES);
	if (!read.ok) {
		return json({ error: 'Ungültige Anfrage.' }, { status: read.status, headers: NO_STORE });
	}
	const parsed = parseExtractRequest(read.body);
	if (!parsed.ok) {
		return json({ error: parsed.error }, { status: 400, headers: NO_STORE });
	}
	const result = await extractDocument(locals.db, user, parsed.request);
	if (!result.ok) {
		return json(
			{ error: result.error, ...(result.consentNeeded ? { consentNeeded: true } : {}) },
			{ status: result.status, headers: NO_STORE }
		);
	}
	return json(result, { headers: NO_STORE });
};
