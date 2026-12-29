import { error, fail, redirect } from '@sveltejs/kit';
import { today } from '#lib/dates.ts';
import { parseApproval, parseDelivered } from '#lib/forms/statements.ts';
import { statementHintScope, withDismissals } from '#lib/server/hints.ts';
import { unbilledPayments } from '#lib/server/operating-costs.ts';
import { auditContext, requireAccount, requireUser } from '#lib/server/session.ts';
import { receiptCount } from '#lib/server/statement-receipts.ts';
import {
	approveStatement,
	saveRoomEvidence,
	createCorrection,
	deleteDraft,
	getStatement,
	setDelivered,
	statementExists
} from '#lib/server/statements.ts';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ locals, params }) => {
	const accountId = requireAccount(locals);
	const view = await getStatement(locals.db, accountId, params.id, {
		bankLinks: requireUser(locals).role === 'owner'
	});
	if (!view) error(404, 'Diese Abrechnung gibt es nicht.');
	const receipts = await receiptCount(locals.db, accountId, view.result.property.items);
	// Closed Hinweise stay closed in a correction of the same year as long as their text holds.
	const hints = await withDismissals(
		locals.db,
		requireUser(locals).id,
		statementHintScope(view.property.id, view.statement.periodStart),
		view.result.property.warnings
	);
	// Before approving: recurring Betriebskosten of the period that no Beleg holds, e.g. Abschläge
	// whose Jahresrechnung is missing.
	const { periodStart, periodEnd } = view.statement;
	const unbilled =
		view.statement.status === 'draft'
			? await unbilledPayments(locals.db, accountId, {
					from: periodStart,
					to: periodEnd,
					propertyId: view.property.id
				})
			: [];
	return { view, receipts, hints, unbilled, today: today() };
};

/** Every action answers 404 for a statement of another account before it reads the form. */
async function requireStatement(locals: App.Locals, id: string): Promise<void> {
	if (!(await statementExists(locals.db, requireAccount(locals), id))) {
		error(404, 'Diese Abrechnung gibt es nicht.');
	}
}

export const actions: Actions = {
	roomEvidence: async ({ request, locals, params }) => {
		await requireStatement(locals, params.id);
		const form = await request.formData();
		const saved = await saveRoomEvidence(locals.db, auditContext(locals), params.id, form);
		if (!saved.ok)
			return fail(400, {
				message: saved.message,
				evidence: Object.fromEntries([...form].map(([key, value]) => [key, String(value)]))
			});
		redirect(303, '/betriebskosten/abrechnungen/' + params.id + '#zimmernachweise');
	},
	approve: async ({ request, locals, params }) => {
		await requireStatement(locals, params.id);
		const form = await request.formData();
		const result = parseApproval(form);
		if (!result.ok) return fail(400, { errors: result.errors, values: result.values });
		const approved = await approveStatement(locals.db, auditContext(locals), params.id, {
			...result.data,
			recipientVersion: form.has('recipientVersion')
				? String(form.get('recipientVersion'))
				: undefined,
			confirmedRecipientIds: form.getAll('confirmedRecipientIds').map(String),
			emptyConfirmed: form.get('emptyConfirmed') === 'on',
			previousDeliveriesConfirmed: form.get('previousDeliveriesConfirmed') === 'on',
			expectedHeating: String(form.get('heating') ?? '') || null,
			expectedRoomEvidence: String(form.get('roomEvidence') ?? '') || null
		});
		if (!approved.ok) return fail(400, { message: approved.message });
		return { approved: true };
	},

	delete: async ({ locals, params }) => {
		await requireStatement(locals, params.id);
		const deleted = await deleteDraft(locals.db, auditContext(locals), params.id);
		if (!deleted) return fail(400, { message: 'Nur ein Entwurf kann gelöscht werden.' });
		redirect(303, '/betriebskosten');
	},

	correct: async ({ locals, params }) => {
		await requireStatement(locals, params.id);
		const correction = await createCorrection(locals.db, auditContext(locals), params.id);
		if (!correction.ok) return fail(400, { message: correction.message });
		redirect(303, `/betriebskosten/abrechnungen/${correction.id}`);
	},

	deliver: async ({ request, locals, params }) => {
		await requireStatement(locals, params.id);
		const fields = await request.formData();
		const result = parseDelivered(fields);
		if (!result.ok) {
			return fail(400, { message: 'Bitte gib ein gültiges Datum der Zustellung an.' });
		}
		const done = await setDelivered(
			locals.db,
			auditContext(locals),
			params.id,
			result.data.leaseId,
			result.data.deliveredOn,
			fields.get('confirmDelivery') === 'on'
		);
		if (!done.ok) return fail(400, { message: done.message });
		return { delivered: result.data.leaseId, reversed: done.reversed };
	}
};
