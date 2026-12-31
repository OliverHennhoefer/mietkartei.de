import { error, fail, redirect } from '@sveltejs/kit';
import { parseApproval, parseDelivered } from '#lib/forms/statements.ts';
import { statementPortals } from '#lib/server/portal-statements.ts';
import { auditContext, requireAccount, requireUser } from '#lib/server/session.ts';
import { reviewStatement } from '#lib/server/statement-review.ts';
import {
	approveStatement,
	saveRoomEvidence,
	createCorrection,
	deleteDraft,
	setDelivered,
	statementExists
} from '#lib/server/statements.ts';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ locals, params }) => {
	const user = requireUser(locals);
	const review = await reviewStatement(locals.db, user, params.id);
	if (!review) error(404, 'Diese Abrechnung gibt es nicht.');
	const portals = review.view.leaseResults.some((row) => row.deliveredOn)
		? await statementPortals(locals.db, user.accountId, params.id, review.today)
		: null;
	return { ...review, portals };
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
		const allocationVersion = form.get('allocationVersion');
		const approved = await approveStatement(locals.db, auditContext(locals), params.id, {
			...result.data,
			recipientVersion: form.has('recipientVersion')
				? String(form.get('recipientVersion'))
				: undefined,
			confirmedRecipientIds: form.getAll('confirmedRecipientIds').map(String),
			emptyConfirmed: form.get('emptyConfirmed') === 'on',
			previousDeliveriesConfirmed: form.get('previousDeliveriesConfirmed') === 'on',
			...(allocationVersion
				? { expectedAllocationVersion: String(allocationVersion) }
				: {
						expectedHeating: String(form.get('heating') ?? '') || null,
						expectedRoomEvidence: String(form.get('roomEvidence') ?? '') || null
					})
		});
		if (!approved.ok && approved.code)
			return fail(409, { code: approved.code, message: approved.message });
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
