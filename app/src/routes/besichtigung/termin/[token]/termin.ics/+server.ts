import { error } from '@sveltejs/kit';
import { bookedByToken, bookingCalendar } from '#lib/server/viewings.ts';
import type { RequestHandler } from './$types';

// The booked viewing as a calendar file, for the applicant to add to their own calendar.
export const GET: RequestHandler = async ({ locals, params }) => {
	const page = await bookedByToken(locals.db, params.token);
	const calendar = page && bookingCalendar(page);
	if (!calendar) error(404, 'Diesen Termin gibt es nicht mehr.');
	return new Response(calendar, {
		headers: {
			'content-type': 'text/calendar; charset=utf-8',
			'content-disposition': 'attachment; filename="besichtigung.ics"',
			'cache-control': 'private, no-store'
		}
	});
};
