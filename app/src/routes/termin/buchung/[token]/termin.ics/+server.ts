import { error } from '@sveltejs/kit';
import { appointmentBookingByToken, appointmentBookingCalendar } from '#lib/server/appointments.ts';
import type { RequestHandler } from './$types';

// The booked appointment as a calendar file, for the guest to add to their own calendar.
export const GET: RequestHandler = async ({ locals, params }) => {
	const page = await appointmentBookingByToken(locals.db, params.token);
	const calendar = page && appointmentBookingCalendar(page);
	if (!calendar) error(404, 'Diesen Termin gibt es nicht mehr.');
	return new Response(calendar, {
		headers: {
			'content-type': 'text/calendar; charset=utf-8',
			'content-disposition': 'attachment; filename="termin.ics"',
			'cache-control': 'private, no-store'
		}
	});
};
