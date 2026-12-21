import { error } from '@sveltejs/kit';
import { appointmentNoticeLetter } from '#lib/server/appointments.ts';
import { pdfResponse, renderLetter } from '#lib/server/pdf.ts';
import { requireAccount } from '#lib/server/session.ts';
import type { RequestHandler } from './$types';

/** The printable Aushang / Brief for a Terminvergabe as PDF, with QR code and booking link. */
export const GET: RequestHandler = async ({ locals, params, url }) => {
	const accountId = requireAccount(locals);
	const result = await appointmentNoticeLetter(locals.db, accountId, params.id, url.origin);
	if (!result) error(404, 'Diese Terminvergabe gibt es nicht.');
	return pdfResponse(await renderLetter(result.letter), result.filename);
};
