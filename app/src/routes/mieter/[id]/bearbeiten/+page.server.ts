import { error, fail, redirect } from '@sveltejs/kit';
import { parseTenant } from '#lib/forms/tenants.ts';
import { auditContext, requireAccount } from '#lib/server/session.ts';
import { listLeases } from '#lib/server/leases.ts';
import { getTenant, postalAddress, updateTenant } from '#lib/server/tenants.ts';
import type { Actions, PageServerLoad } from './$types';

/** Only return to a draft or turnover page, including after a validation error. */
function recipientReturnPath(value: FormDataEntryValue | null) {
	if (typeof value !== 'string') return null;
	if (/^\/betriebskosten\/abrechnungen\/[\w-]{1,64}$/.test(value)) return value;
	return /^\/vertraege\/[\w-]{1,64}\/mieterwechsel$/.test(value) ? value : null;
}

export const load: PageServerLoad = async ({ locals, params, url }) => {
	const accountId = requireAccount(locals);
	const [tenant, leases] = await Promise.all([
		getTenant(locals.db, accountId, params.id),
		listLeases(locals.db, accountId, { tenantId: params.id })
	]);
	if (!tenant) error(404, 'Diesen Mieter gibt es nicht.');
	// The unit's address for the form's hint, as if the tenant had no address of their own.
	const leaseAddress = postalAddress(
		{ id: tenant.id, street: null, postalCode: null, city: null },
		leases
	);
	return {
		tenant,
		leaseAddress: leaseAddress?.line ?? null,
		returnTo: recipientReturnPath(url.searchParams.get('return'))
	};
};

export const actions: Actions = {
	update: async ({ request, locals, params }) => {
		const context = auditContext(locals);
		const form = await request.formData();
		const returnTo = recipientReturnPath(form.get('return'));
		const result = parseTenant(form);
		if (!result.ok) return fail(400, { errors: result.errors, values: result.values, returnTo });
		const updated = await updateTenant(locals.db, context, params.id, result.data);
		if (!updated) error(404, 'Diesen Mieter gibt es nicht.');
		redirect(303, returnTo ?? `/mieter/${params.id}`);
	}
};
