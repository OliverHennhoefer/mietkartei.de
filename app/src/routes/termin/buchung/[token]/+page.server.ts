import { fail, redirect } from '@sveltejs/kit';
import { appointmentPrivacyNotice } from '#lib/domain/appointments.ts';
import {
	appointmentBookingByToken,
	appointmentBookingPath,
	cancelAppointmentBooking,
	moveAppointmentBooking,
	slotLabel
} from '#lib/server/appointments.ts';
import type { Actions, PageServerLoad } from './$types';

// Guest's personal page for their booked appointment: confirmation, calendar download, move or
// cancel. The token in the path is the only credential.

export const load: PageServerLoad = async ({ locals, params, setHeaders, url }) => {
	setHeaders({ 'cache-control': 'private, no-store' });
	const page = await appointmentBookingByToken(locals.db, params.token);
	if (!page) return { state: 'invalid' as const };
	const { booking, appointment, address, landlord, slot, slots } = page;
	return {
		state: 'open' as const,
		booked: url.searchParams.has('gebucht'),
		moved: url.searchParams.has('verlegt'),
		title: appointment.title,
		address,
		contact: appointment.contact,
		note: booking.note,
		slot: slot
			? slotLabel(slot)
			: `${slotLabel({ startsAt: booking.startsAt, minutes: 0 }).split('–')[0]} Uhr`,
		landlordName: landlord.name,
		notice: appointmentPrivacyNotice(landlord),
		slots: slots.map(({ id, label }) => ({ id, label }))
	};
};

export const actions: Actions = {
	move: async ({ locals, params, request }) => {
		const slotId = String((await request.formData()).get('slotId') ?? '');
		if (!slotId) return fail(400, { error: 'Bitte wählen Sie einen Termin aus.' });
		const moved = await moveAppointmentBooking(locals.db, params.token, slotId);
		if (!moved.ok) {
			return fail(409, {
				error:
					moved.reason === 'past'
						? 'Dieser Termin hat schon begonnen. Bitte wählen Sie einen anderen.'
						: moved.reason === 'full'
							? 'Dieser Termin ist inzwischen vergeben. Bitte wählen Sie einen anderen.'
							: 'Der Termin lässt sich leider nicht mehr verlegen.'
			});
		}
		redirect(303, `${appointmentBookingPath(params.token)}?verlegt`);
	},
	cancel: async ({ locals, params }) => {
		if (!(await cancelAppointmentBooking(locals.db, params.token))) {
			return fail(400, { invalid: true });
		}
		return { cancelled: true };
	}
};
