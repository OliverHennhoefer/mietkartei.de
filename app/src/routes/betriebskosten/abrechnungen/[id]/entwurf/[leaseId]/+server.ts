import { error } from '@sveltejs/kit';
import { draftStatementFilename, statementLetter } from '#lib/domain/statement-letter.ts';
import { pdfResponse, renderLetter } from '#lib/server/pdf.ts';
import { requireAccount } from '#lib/server/session.ts';
import { getDraftLeasePreview } from '#lib/server/statements.ts';
import type { RequestHandler } from './$types';

// Preview PDF of one lease in a draft statement: computed on the fly, never stored or posted,
// and stamped as a draft on every page so it cannot be mistaken for an approved letter.
export const GET: RequestHandler = async ({ locals, params, url }) => {
	const accountId = requireAccount(locals);
	const preview = await getDraftLeasePreview(
		locals.db,
		accountId,
		params.id,
		params.leaseId,
		url.searchParams.get('lateApprovalJustified') === '1'
	);
	if (!preview) error(404, 'Zu dieser Abrechnung gibt es keinen Entwurf für diesen Mietvertrag.');
	const bytes = await renderLetter(statementLetter(preview.lease, { draft: true }));
	return pdfResponse(bytes, draftStatementFilename(preview.lease, preview.version));
};
