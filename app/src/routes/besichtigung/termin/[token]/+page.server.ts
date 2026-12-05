import { fail, redirect } from '@sveltejs/kit';
import { bookingPrivacyNotice } from '#lib/domain/applicants.ts';
import {
	bookedByToken,
	bookedPath,
	cancelBooking,
	moveBooking,
	slotLabel
} from '#lib/server/viewings.ts';
import type { Actions, PageServerLoad } from './$types';

// The applicant's own page for the viewing they booked: the time and the address, the slot as a
// calendar file, and moving or cancelling it. The token in the path is the only credential; it
// stops working once the applicant cancels, gets a decision or the letting closes.

export const load: PageServerLoad = async ({ locals, params, setHeaders, url }) => {
	setHeaders({ 'cache-control': 'private, no-store' });
	const page = await bookedByToken(locals.db, params.token);
	if (!page) return { state: 'invalid' as const };
	const { applicant, letting, address, landlord, slot, slots } = page;
	return {
		state: 'open' as const,
		booked: url.searchParams.has('gebucht'),
		name: `${applicant.firstName} ${applicant.lastName}`,
		unit: letting.unit.name,
		address: `${address.street}, ${address.postalCode} ${address.city}`,
		// The landlord may have given another time by hand, which frees the slot.
		slot: slot
			? slotLabel(slot)
			: applicant.viewingAt
				? `${slotLabel({ startsAt: applicant.viewingAt, minutes: 0 }).split('–')[0]} Uhr`
				: null,
		landlordName: landlord.name,
		notice: bookingPrivacyNotice(landlord),
		slots: slots.map(({ id, label }) => ({ id, label }))
	};
};

export const actions: Actions = {
	move: async ({ locals, params, request }) => {
		const slotId = String((await request.formData()).get('slotId') ?? '');
		const moved = await moveBooking(locals.db, params.token, slotId);
		if (!moved.ok) {
			return fail(409, {
				error:
					moved.reason === 'invalid'
						? 'Bitte wählen Sie einen Termin aus.'
						: 'Dieser Termin ist inzwischen vergeben. Bitte wählen Sie einen anderen.'
			});
		}
		redirect(303, bookedPath(params.token));
	},
	cancel: async ({ locals, params }) => {
		if (!(await cancelBooking(locals.db, params.token))) return fail(400, { invalid: true });
		return { cancelled: true };
	}
};
