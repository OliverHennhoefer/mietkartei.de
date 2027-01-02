import { assignRentAccount, rentAccounts } from '#lib/server/bank/rent-account.ts';
import { error, fail, redirect } from '@sveltejs/kit';
import { today } from '#lib/dates.ts';
import { getLandlord, landlordAddress } from '#lib/server/accounts.ts';
import { addUnit, unitsWithOccupancy } from '#lib/server/properties.ts';
import { assignPropertySenderProfile, listSenderProfiles } from '#lib/server/sender-profiles.ts';
import { auditContext, requireOwner, requireUser } from '#lib/server/session.ts';
import { parseUnit } from '#lib/validation.ts';
import type { Actions, PageServerLoad } from './$types';

// The property itself comes from +layout.server.ts (data.property), which answers 404.
export const load: PageServerLoad = async ({ locals, params }) => {
	const { accountId, role } = requireUser(locals);
	const [units, banks, senderProfiles, landlord, effectiveLandlord] = await Promise.all([
		unitsWithOccupancy(locals.db, accountId, params.id, today()),
		role === 'owner' ? rentAccounts(locals.db, accountId) : null,
		listSenderProfiles(locals.db, accountId),
		getLandlord(locals.db, accountId),
		landlordAddress(locals.db, accountId, params.id)
	]);
	return { units, banks, senderProfiles, landlord, effectiveLandlord };
};

export const actions: Actions = {
	rentAccount: async ({ request, locals, params }) => {
		requireOwner(locals);
		const id = (await request.formData()).get('bankAccountId');
		if (
			typeof id !== 'string' ||
			!(await assignRentAccount(locals.db, auditContext(locals), 'property', params.id, id || null))
		)
			error(404, 'Diese Zuordnung ist nicht möglich.');
		redirect(303, `/objekte/${params.id}#mietkonto`);
	},
	senderProfile: async ({ request, locals, params }) => {
		const id = (await request.formData()).get('senderProfileId');
		if (
			typeof id !== 'string' ||
			!(await assignPropertySenderProfile(locals.db, auditContext(locals), params.id, id || null))
		)
			error(404, 'Diese Zuordnung ist nicht möglich.');
		redirect(303, `/objekte/${params.id}#absender`);
	},
	createUnit: async ({ request, locals, params }) => {
		const result = parseUnit(await request.formData());
		if (!result.ok) return fail(400, { errors: result.errors, values: result.values });
		const unit = await addUnit(locals.db, auditContext(locals), params.id, result.data);
		if (!unit) error(404, 'Dieses Objekt gibt es nicht.');
		return { created: result.data.name, id: unit.id };
	}
};
