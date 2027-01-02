import { error, fail, redirect } from '@sveltejs/kit';
import { formatDate } from '#lib/dates.ts';
import {
	parseAppointment,
	parseAppointmentPlan,
	parseAppointmentSlots
} from '#lib/forms/appointments.ts';
import { landlordAddress } from '#lib/server/accounts.ts';
import { appointmentShareLink } from '#lib/server/appointment-links.ts';
import {
	addAppointmentSlots,
	cancelBookingByLandlord,
	closeAppointment,
	createAppointmentLink,
	deleteAppointment,
	deleteAppointmentSlot,
	getAppointment,
	listAppointmentSlots,
	resetAppointmentNoticeText,
	revokeAppointmentLink,
	slotLabel,
	updateAppointment
} from '#lib/server/appointments.ts';
import { isLocalHostname } from '#lib/server/notifications.ts';
import { listProperties } from '#lib/server/properties.ts';
import { auditContext, requireAccount } from '#lib/server/session.ts';
import type { Actions, PageServerLoad } from './$types';

const missing = 'Diese Terminvergabe gibt es nicht.';

export const load: PageServerLoad = async ({ locals, params, url }) => {
	const accountId = requireAccount(locals);
	const appointment = await getAppointment(locals.db, accountId, params.id);
	if (!appointment) error(404, missing);
	const now = new Date();
	const [slots, landlord, properties] = await Promise.all([
		listAppointmentSlots(locals.db, accountId, appointment.id, now),
		landlordAddress(locals.db, accountId, appointment.propertyId ?? undefined),
		listProperties(locals.db, accountId)
	]);
	const link = await appointmentShareLink(locals.db, appointment, slots, url.origin, now);
	return {
		appointment: {
			id: appointment.id,
			title: appointment.title,
			property: appointment.property,
			contact: appointment.contact,
			note: appointment.note,
			closedAt: appointment.closedAt,
			hasCustomNotice: appointment.noticeText !== null
		},
		...link,
		localBookingLink: link.bookingUrl !== null && isLocalHostname(url.hostname),
		slots: slots.map((slot) => ({
			id: slot.id,
			day: slot.startsAt.slice(0, 10),
			startsAt: slot.startsAt,
			minutes: slot.minutes,
			label: slotLabel(slot),
			capacity: slot.capacity,
			free: slot.free,
			past: slot.past,
			booked: slot.booked
		})),
		properties: properties.map((property) => ({ id: property.id, name: property.name })),
		landlordComplete: landlord.complete,
		editing:
			url.searchParams.has('bearbeiten') && !appointment.closedAt && locals.user?.role !== 'viewer'
				? {
						title: appointment.title,
						propertyId: appointment.propertyId ?? '',
						contact: appointment.contact ?? '',
						note: appointment.note ?? ''
					}
				: null
	};
};

export const actions: Actions = {
	update: async ({ request, locals, params }) => {
		const result = parseAppointment(await request.formData());
		if (!result.ok) return fail(400, { edit: true, errors: result.errors, values: result.values });
		const outcome = await updateAppointment(
			locals.db,
			auditContext(locals),
			params.id,
			result.data
		);
		if (outcome === 'missing') error(404, missing);
		if (outcome === 'closed') error(409, 'Abgeschlossene Terminvergaben lassen sich nicht ändern.');
		if (outcome === 'unknown-property') {
			return fail(400, {
				edit: true,
				errors: { propertyId: 'Dieses Objekt gibt es nicht.' },
				values: {
					title: result.data.title,
					propertyId: result.data.propertyId ?? '',
					contact: result.data.contact ?? '',
					note: result.data.note ?? ''
				}
			});
		}
		redirect(303, `/fristen/termine/${params.id}`);
	},
	addSlots: async ({ request, locals, params }) => {
		const form = await request.formData();
		const result = form.has('plan') ? parseAppointmentPlan(form) : parseAppointmentSlots(form);
		if (!result.ok) {
			return fail(400, { slotsRefused: true, errors: result.errors, values: result.values });
		}
		const outcome = await addAppointmentSlots(
			locals.db,
			auditContext(locals),
			params.id,
			result.data
		);
		if (outcome === undefined) error(404, missing);
		return {
			slotsAdded: outcome.added,
			slotsDay:
				'days' in result.data
					? result.data.days.length === 1
						? formatDate(result.data.days[0].date)
						: ''
					: formatDate(result.data.date),
			...(outcome.addedDays !== undefined ? { addedDays: outcome.addedDays } : {}),
			...(outcome.linkRotated ? { linkRotated: true } : {})
		};
	},
	deleteSlot: async ({ request, locals, params }) => {
		const slotId = String((await request.formData()).get('slotId') ?? '');
		const deleted = await deleteAppointmentSlot(locals.db, auditContext(locals), params.id, slotId);
		if (deleted === false) error(404, 'Diesen Termin gibt es nicht.');
		if (deleted === 'booked') {
			return fail(409, {
				slotMessage:
					'Der Termin ist gebucht. Storniere erst die Buchung, um das Zeitfenster zu löschen.'
			});
		}
		return { slotDeleted: true };
	},
	cancelBooking: async ({ request, locals, params }) => {
		const bookingId = String((await request.formData()).get('bookingId') ?? '');
		if (!(await cancelBookingByLandlord(locals.db, auditContext(locals), params.id, bookingId))) {
			error(404, 'Diese Buchung gibt es nicht.');
		}
		return { bookingCancelled: true };
	},
	rotateLink: async ({ locals, params }) => {
		const code = await createAppointmentLink(locals.db, auditContext(locals), params.id);
		if (!code) error(404, missing);
		return { linkRotated: true };
	},
	revokeLink: async ({ locals, params }) => {
		if (!(await revokeAppointmentLink(locals.db, auditContext(locals), params.id))) {
			error(404, missing);
		}
		return { linkRevoked: true };
	},
	resetNotice: async ({ locals, params }) => {
		await resetAppointmentNoticeText(locals.db, auditContext(locals), params.id);
		return { noticeReset: true };
	},
	close: async ({ locals, params }) => {
		if (!(await closeAppointment(locals.db, auditContext(locals), params.id))) error(404, missing);
		return { closed: true };
	},
	delete: async ({ locals, params }) => {
		if (!(await deleteAppointment(locals.db, auditContext(locals), params.id))) error(404, missing);
		redirect(303, '/fristen/termine');
	}
};
