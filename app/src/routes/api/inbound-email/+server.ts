import { json } from '@sveltejs/kit';
import {
	MAX_INBOUND_EMAIL_BYTES,
	parseInboundJsonPayload,
	parseInboundMime
} from '#lib/domain/inbound-email.ts';
import {
	inboundEmailEnabled,
	ingestInboundEmail,
	readBodyWithLimit,
	verifyInboundSecret
} from '#lib/server/inbound-email.ts';
import type { RequestHandler } from './$types';

// Machine-to-machine endpoint receiving forwarded emails from Cloudflare Email Routing (worker.js),
// Resend Inbound, Postmark, Mailgun, or n8n. Authenticated via INBOUND_EMAIL_SECRET Bearer token.
// Accepts raw RFC-2822 (`message/rfc822`) or structured JSON (`application/json`).

export const POST: RequestHandler = async ({ request, locals }) => {
	if (!inboundEmailEnabled()) {
		return json({ error: 'E-Mail-Eingang ist nicht konfiguriert.' }, { status: 404 });
	}
	if (!(await verifyInboundSecret(request))) {
		return json({ error: 'Nicht autorisiert.' }, { status: 401 });
	}

	const contentType = request.headers.get('content-type')?.split(';', 1)[0].trim().toLowerCase();
	if (contentType !== 'message/rfc822' && contentType !== 'application/json') {
		return json({ error: 'Erwartet message/rfc822 oder application/json.' }, { status: 415 });
	}

	const bytes = await readBodyWithLimit(request, MAX_INBOUND_EMAIL_BYTES);
	if (!bytes) {
		return json({ error: 'E-Mail überschreitet die maximale Größe von 20 MB.' }, { status: 413 });
	}

	let parsed;
	if (contentType === 'message/rfc822') {
		parsed = parseInboundMime(bytes);
		const envelopeTo = request.headers.get('x-inbound-email-to')?.trim();
		// When the relay provides the SMTP envelope recipient, ignore forgeable MIME To/Cc headers.
		if (envelopeTo) parsed.to = [envelopeTo];
	} else {
		let body: unknown;
		try {
			body = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
		} catch {
			return json({ error: 'Ungültiges JSON.' }, { status: 400 });
		}
		parsed = parseInboundJsonPayload(body);
		if (!parsed) {
			return json({ error: 'Ungültige E-Mail-Nutzdaten.' }, { status: 400 });
		}
	}

	const result = await ingestInboundEmail(locals.db, parsed);
	if (!result.ok) {
		const message =
			result.reason === 'read-only'
				? 'Das Konto ist derzeit schreibgeschützt.'
				: result.reason === 'quota'
					? 'Speicherlimit oder Dokumentenkontingent des Kontos erreicht.'
					: 'Unbekannte Eingangsadresse.';
		return json({ error: message }, { status: result.status });
	}
	return json({ ok: true, stored: result.stored, skipped: result.skipped });
};
