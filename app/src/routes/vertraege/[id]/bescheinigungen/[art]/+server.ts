import { error } from '@sveltejs/kit';
import { isIsoDate } from '#lib/dates.ts';
import { buildLeaseCertificate, certificateKindFromSlug } from '#lib/server/certificates.ts';
import { pdfResponse, renderLetter } from '#lib/server/pdf.ts';
import { requireAccount } from '#lib/server/session.ts';
import type { RequestHandler } from './$types';

/**
 * Landlord certificate PDFs for a lease:
 * - /bescheinigungen/wohnungsgeber?art=einzug|auszug&eigentuemer=0|1
 * - /bescheinigungen/mietschuldenfreiheit?stichtag=YYYY-MM-DD
 * - /bescheinigungen/kuendigung
 */
export const GET: RequestHandler = async ({ locals, params, url }) => {
	const accountId = requireAccount(locals);
	const kind = certificateKindFromSlug(params.art);
	if (!kind) error(404, 'Diese Bescheinigung gibt es nicht.');

	const modeParam = url.searchParams.get('art');
	const mode = modeParam === 'auszug' ? 'auszug' : 'einzug';
	const owner = url.searchParams.get('eigentuemer') !== '0';
	const cutoffParam = url.searchParams.get('stichtag');
	const asOf = cutoffParam && isIsoDate(cutoffParam) ? cutoffParam : undefined;

	const certificate = await buildLeaseCertificate(locals.db, accountId, params.id, kind, {
		mode,
		owner,
		asOf
	});
	if (!certificate) {
		error(
			404,
			kind === 'kuendigung'
				? 'Eine Kündigungsbestätigung gibt es erst, wenn ein Vertragsende eingetragen ist.'
				: 'Diesen Mietvertrag gibt es nicht.'
		);
	}
	return pdfResponse(await renderLetter(certificate.letter), certificate.filename);
};
