import { error, fail } from '@sveltejs/kit';
import { parseDocumentCategory } from '#lib/forms/documents.ts';
import { formId } from '#lib/forms/fields.ts';
import {
	createOrRotateInboundInbox,
	getInboundInbox,
	inboundEmailDomain,
	inboundEmailEnabled,
	revokeInboundInbox,
	updateInboundInboxDefaults
} from '#lib/server/inbound-email.ts';
import { listProperties } from '#lib/server/properties.ts';
import { auditContext, requireOwner } from '#lib/server/session.ts';
import type { Actions, PageServerLoad } from './$types';

function owner(locals: App.Locals) {
	if (!inboundEmailEnabled()) error(404, 'Nicht gefunden.');
	return requireOwner(locals);
}

export const load: PageServerLoad = async ({ locals }) => {
	const { accountId } = owner(locals);
	const [inbox, properties] = await Promise.all([
		getInboundInbox(locals.db, accountId),
		listProperties(locals.db, accountId)
	]);
	return {
		inbox,
		properties: properties.map((property) => ({ id: property.id, name: property.name })),
		domain: inboundEmailDomain()
	};
};

export const actions: Actions = {
	create: async ({ locals }) => {
		owner(locals);
		const result = await createOrRotateInboundInbox(locals.db, auditContext(locals));
		if (!result.ok) {
			return fail(400, { message: 'Die Standardwerte konnten nicht übernommen werden.' });
		}
		return { token: result.token, address: result.address };
	},
	defaults: async ({ locals, request }) => {
		owner(locals);
		const form = await request.formData();
		const categoryResult = parseDocumentCategory(form);
		if (!categoryResult.ok) return fail(400, { message: categoryResult.message });
		const defaultPropertyId = formId(form, 'defaultPropertyId');
		const result = await updateInboundInboxDefaults(locals.db, auditContext(locals), {
			defaultPropertyId,
			defaultCategory: categoryResult.category ?? null
		});
		if (!result.ok) {
			const message =
				result.reason === 'missing'
					? 'Richte zuerst eine Eingangsadresse ein.'
					: result.reason === 'unknown-property'
						? 'Das gewählte Objekt gibt es nicht mehr.'
						: 'Gib eine gültige Dokumentart ein.';
			return fail(result.reason === 'missing' ? 404 : 400, { message });
		}
		return { saved: true };
	},
	revoke: async ({ locals }) => {
		owner(locals);
		if (!(await revokeInboundInbox(locals.db, auditContext(locals)))) {
			return fail(404, { message: 'Es gibt keine E-Mail-Eingangsadresse.' });
		}
		return { revoked: true };
	}
};
