import { error } from '@sveltejs/kit';
import { isIsoDate, today } from '#lib/dates.ts';
import { buildLeaseCertificate, certificateKindFromSlug } from '#lib/server/certificates.ts';
import { pdfResponse, renderLetter } from '#lib/server/pdf.ts';
import { requireAccount } from '#lib/server/session.ts';
import type { RequestHandler } from './$types';

/**
 * Landlord certificate PDFs for a lease:
 * - /bescheinigungen/wohnungsgeber?art=einzug|auszug&datum=YYYY-MM-DD&eigentuemer=0|1&eigentuemerName=...&personen=...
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
	const moveDateParam = url.searchParams.get('datum');
	const moveDate = moveDateParam && isIsoDate(moveDateParam) ? moveDateParam : undefined;
	const ownerInfo = url.searchParams.get('eigentuemerName')?.trim().slice(0, 300) || undefined;
	const occupants = url.searchParams.get('personen')?.trim().slice(0, 500) || undefined;
	const cutoffParam = url.searchParams.get('stichtag');
	const asOf = cutoffParam && isIsoDate(cutoffParam) ? cutoffParam : undefined;
	if (kind === 'mietschuldenfreiheit' && asOf && asOf > today()) {
		error(400, 'Der Stichtag darf nicht in der Zukunft liegen.');
	}

	const certificate = await buildLeaseCertificate(locals.db, accountId, params.id, kind, {
		mode,
		owner,
		asOf,
		moveDate,
		ownerInfo,
		occupants
	});
	if (!certificate) {
		error(
			404,
			kind === 'kuendigung'
				? 'Eine Kündigungsbestätigung gibt es erst, wenn ein Vertragsende eingetragen ist.'
				: kind === 'wohnungsgeber'
					? 'Eine Wohnungsgeber- oder Auszugsbestätigung gibt es nur für Wohnraummietverhältnisse.'
					: 'Diesen Mietvertrag gibt es nicht.'
		);
	}
	return pdfResponse(await renderLetter(certificate.letter), certificate.filename);
};
