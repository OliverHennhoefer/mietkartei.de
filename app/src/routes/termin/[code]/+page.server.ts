import { fail, redirect } from '@sveltejs/kit';
import { appointmentPrivacyNotice } from '#lib/domain/appointments.ts';
import { parseAppointmentBooking } from '#lib/forms/appointments.ts';
import {
	appointmentBookingPath,
	appointmentByCode,
	bookAppointment
} from '#lib/server/appointments.ts';
import type { Actions, PageServerLoad } from './$types';

// Public booking page behind /termin/<code> (and its QR code on the Aushang). Only the free time
// slots and appointment details are shown; never who booked another slot.

export const load: PageServerLoad = async ({ locals, params, setHeaders }) => {
	setHeaders({ 'cache-control': 'private, no-store' });
	const page = await appointmentByCode(locals.db, params.code);
	if (!page) return { state: 'invalid' as const };
	const { appointment, address, landlord, slots } = page;
	return {
		state: 'open' as const,
		title: appointment.title,
		address,
		note: appointment.note,
		contact: appointment.contact,
		landlordName: landlord.name,
		notice: appointmentPrivacyNotice(landlord),
		slots: slots.map(({ id, label, free }) => ({ id, label, free }))
	};
};

const refused = {
	invalid: 'Dieser Termin ist nicht mehr buchbar.',
	full: 'Dieser Termin ist inzwischen vergeben. Bitte wählen Sie einen anderen.',
	past: 'Dieser Termin hat schon begonnen. Bitte wählen Sie einen anderen.',
	booked:
		'Mit dieser E-Mail-Adresse oder Telefonnummer ist schon ein Termin gebucht. Über Ihren persönlichen Link können Sie ihn verlegen oder absagen. Für eine weitere Wohnung wenden Sie sich bitte an den Vermieter.',
	unavailable:
		'Eine Buchung ist derzeit nicht möglich. Bitte wenden Sie sich direkt an den Vermieter.'
};

export const actions: Actions = {
	default: async ({ locals, params, request }) => {
		const result = parseAppointmentBooking(await request.formData());
		// Only log the reason, never the booking code, slot or guest details.
		if (!result.ok) {
			console.info('[appointment_booking] rejected', 'validation');
			return fail(400, { errors: result.errors, values: result.values });
		}
		const booking = await bookAppointment(locals.db, params.code, result.data);
		if (!booking.ok) {
			console.info('[appointment_booking] rejected', booking.reason);
			return fail(409, {
				errors: { slotId: refused[booking.reason] },
				values: {
					...result.data,
					slotId: booking.reason === 'booked' ? result.data.slotId : ''
				} as Record<string, string | null>
			});
		}
		redirect(303, `${appointmentBookingPath(booking.token)}?gebucht`);
	}
};
