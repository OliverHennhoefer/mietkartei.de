import { resolveAppointmentCode } from '#lib/server/appointment-links.ts';
import { getApiLimiter } from '#lib/server/rate-limit/index.ts';
import type { RequestHandler } from './$types';

// Keep scans and manual entry separate from the limits on sign-in and booking forms.
export const GET: RequestHandler = async ({ locals, params, getClientAddress }) => {
	const limiter = await getApiLimiter();
	if (!(await limiter.limit(`appointment-link:${getClientAddress()}`))) {
		return new Response('Zu viele Versuche. Bitte warten Sie eine Minute.', {
			status: 429,
			headers: { 'cache-control': 'no-store', 'retry-after': '60' }
		});
	}
	const code = await resolveAppointmentCode(locals.db, params.code);
	// The booking page handles invalid links and checks the full code again on every request.
	return new Response(null, {
		status: 302,
		headers: {
			location: `/termin/${code ?? 'ungueltig'}`,
			'cache-control': 'private, no-store'
		}
	});
};
