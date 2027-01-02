import { error, fail } from '@sveltejs/kit';
import { formatDate, today, type IsoDate } from '#lib/dates.ts';
import { isHandoverSignatureCategory } from '#lib/domain/handover.ts';
import { portalOpenOn, portalOpenUntil, portalPath } from '#lib/domain/tenant-portal.ts';
import { listDocuments } from '#lib/server/documents.ts';
import { getLease } from '#lib/server/leases.ts';
import { formId } from '#lib/forms/fields.ts';
import {
	listPortalStatements,
	replyToInquiry,
	setReceiptShared
} from '#lib/server/portal-statements.ts';
import { auditContext, requireAccount } from '#lib/server/session.ts';
import {
	acceptMeterReport,
	createPortalLink,
	discardMeterReport,
	listDamageReports,
	listMeterReports,
	portalLink,
	revokePortalLink,
	setDocumentShared
} from '#lib/server/tenant-portal.ts';
import type { Actions, PageServerLoad } from './$types';

function portalWindow(endDate: IsoDate | null) {
	const openUntil = portalOpenUntil(endDate);
	const expiryNotice =
		openUntil && !portalOpenOn(endDate, today())
			? `Die Zugangsfrist für das Mieterportal endete am ${formatDate(openUntil)}. Du kannst keinen neuen Link mehr erstellen.`
			: null;
	return { openUntil, expiryNotice };
}

// The Mieterportal tab of a lease: the secret link for its tenants, the documents shown there,
// the meter readings they reported, waiting to be taken over, and their Schadensmeldungen.
export const load: PageServerLoad = async ({ locals, parent }) => {
	const accountId = requireAccount(locals);
	const { lease } = await parent();
	const [link, documents, meterReports, damages, statements] = await Promise.all([
		portalLink(locals.db, accountId, lease.id),
		listDocuments(locals.db, accountId, { leaseId: lease.id }),
		listMeterReports(locals.db, accountId, lease.id),
		listDamageReports(locals.db, accountId, lease.id),
		listPortalStatements(locals.db, accountId, lease.id)
	]);
	return {
		link,
		statements,
		...portalWindow(lease.endDate),
		documents: documents
			.filter(
				(document) => document.sharedWithTenant || !isHandoverSignatureCategory(document.category)
			)
			.map((document) => ({
				id: document.id,
				name: document.name,
				createdAt: document.createdAt,
				shared: document.sharedWithTenant,
				fromTenant: document.uploadedBy === null
			})),
		meterReports,
		damages
	};
};

async function leaseOf(locals: App.Locals, id: string) {
	const lease = await getLease(locals.db, requireAccount(locals), id);
	if (!lease) error(404, 'Diesen Mietvertrag gibt es nicht.');
	return lease;
}

export const actions: Actions = {
	reply: async ({ locals, params, request }) => {
		const form = await request.formData();
		const inquiryId = formId(form, 'inquiryId');
		if (!inquiryId) error(400, 'Bitte wähle ein Anliegen.');
		const value = form.get('reply');
		const reply = typeof value === 'string' ? value.trim() : '';
		if (!reply || reply.length > 2000)
			return fail(400, {
				inquiryId,
				replyError: 'Bitte gib eine Antwort mit höchstens 2000 Zeichen ein.'
			});
		if (!(await replyToInquiry(locals.db, auditContext(locals), params.id, inquiryId, reply)))
			return fail(409, {
				inquiryId,
				replyError: 'Das Anliegen wurde bereits beantwortet oder ist nicht mehr verfügbar.'
			});
		return { replied: inquiryId };
	},
	receipt: async ({ locals, params, request }) => {
		const form = await request.formData();
		const resultId = formId(form, 'resultId');
		const documentId = formId(form, 'documentId');
		const shared = form.get('shared');
		if (!resultId || !documentId || (shared !== '0' && shared !== '1'))
			error(400, 'Bitte wähle einen Beleg und eine Abrechnung.');
		if (
			!(await setReceiptShared(
				locals.db,
				auditContext(locals),
				params.id,
				resultId,
				documentId,
				shared === '1'
			))
		)
			error(404, 'Diesen Beleg gibt es in der Abrechnung nicht.');
		return { receipt: documentId, resultId };
	},
	link: async ({ locals, params, url }) => {
		const lease = await leaseOf(locals, params.id);
		const { expiryNotice } = portalWindow(lease.endDate);
		if (expiryNotice) return fail(409, { expiryNotice });
		const { token } = await createPortalLink(locals.db, auditContext(locals), lease);
		return { linkUrl: `${url.origin}${portalPath(token)}` };
	},
	revoke: async ({ locals, params }) => {
		const lease = await leaseOf(locals, params.id);
		await revokePortalLink(locals.db, auditContext(locals), lease);
		return { revoked: true };
	},
	share: async ({ locals, params, request }) => {
		const form = await request.formData();
		const documentId = formId(form, 'documentId');
		if (!documentId) error(400, 'Bitte gib an, welches Dokument gemeint ist.');
		const shared = form.get('shared') === '1';
		if (
			!(await setDocumentShared(locals.db, auditContext(locals), params.id, documentId, shared))
		) {
			error(404, 'Dieses Dokument gibt es nicht.');
		}
		return { shared };
	},
	accept: async ({ locals, params, request }) => {
		const reportId = formId(await request.formData(), 'reportId');
		if (!reportId) error(400, 'Bitte gib an, welcher Zählerstand gemeint ist.');
		const outcome = await acceptMeterReport(locals.db, auditContext(locals), params.id, reportId);
		if (outcome === 'missing') error(404, 'Diesen gemeldeten Zählerstand gibt es nicht mehr.');
		if (outcome === 'duplicate-date') {
			return fail(400, {
				reportId,
				message:
					'Der Zähler hat an diesem Tag schon einen Zählerstand. Prüfe ihn unter Objekt → Zähler und verwirf die Meldung.'
			});
		}
		return { accepted: true };
	},
	discard: async ({ locals, params, request }) => {
		const reportId = formId(await request.formData(), 'reportId');
		if (!reportId) error(400, 'Bitte gib an, welcher Zählerstand gemeint ist.');
		if (!(await discardMeterReport(locals.db, auditContext(locals), params.id, reportId))) {
			error(404, 'Diesen gemeldeten Zählerstand gibt es nicht mehr.');
		}
		return { discarded: true };
	}
};
