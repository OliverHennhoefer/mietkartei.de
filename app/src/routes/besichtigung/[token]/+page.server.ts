import { fail, redirect } from '@sveltejs/kit';
import { bookingPrivacyNotice } from '#lib/domain/applicants.ts';
import { parseBooking } from '#lib/forms/lettings.ts';
import { bookedPath, bookingByToken, bookViewing } from '#lib/server/viewings.ts';
import type { Actions, PageServerLoad } from './$types';

// The page behind the booking link the landlord passes on: the free viewing slots of a
// Neuvermietung, and a short form with name and contact. The token in the path is the only
// credential. Who booked a slot is never shown, only whether a place is left.

export const load: PageServerLoad = async ({ locals, params, setHeaders }) => {
	setHeaders({ 'cache-control': 'private, no-store' });
	const page = await bookingByToken(locals.db, params.token);
	if (!page) return { state: 'invalid' as const };
	const { letting, address, landlord, slots } = page;
	return {
		state: 'open' as const,
		offer: {
			unit: letting.unit.name,
			address: `${address.street}, ${address.postalCode} ${address.city}`,
			baseRent: letting.baseRent,
			operatingCostPrepayment: letting.operatingCostPrepayment,
			heatingCostPrepayment: letting.heatingCostPrepayment,
			availableFrom: letting.availableFrom
		},
		landlordName: landlord.name,
		notice: bookingPrivacyNotice(landlord),
		slots: slots.map(({ id, label, free }) => ({ id, label, free }))
	};
};

const refused = {
	invalid: 'Dieser Termin ist nicht mehr buchbar.',
	full: 'Dieser Termin ist inzwischen vergeben. Bitte wählen Sie einen anderen.',
	past: 'Dieser Termin hat schon begonnen. Bitte wählen Sie einen anderen.',
	booked:
		'Mit dieser E-Mail-Adresse oder Telefonnummer ist schon ein Termin gebucht. Verlegen oder absagen können Sie ihn über den Link, den Sie nach der Buchung bekommen haben.'
};

export const actions: Actions = {
	default: async ({ locals, params, request }) => {
		const result = parseBooking(await request.formData());
		if (!result.ok) return fail(400, { errors: result.errors, values: result.values });
		const booking = await bookViewing(locals.db, params.token, result.data);
		if (!booking.ok) {
			return fail(409, {
				errors: { slotId: refused[booking.reason] },
				values: {
					...result.data,
					slotId: booking.reason === 'booked' ? result.data.slotId : ''
				} as Record<string, string | null>
			});
		}
		redirect(303, `${bookedPath(booking.token)}?gebucht`);
	}
};
