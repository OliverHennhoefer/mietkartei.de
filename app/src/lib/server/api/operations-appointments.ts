import { dayMinutes, maxPlanSlots, step } from '../../domain/appointment-plan';
import { MAX_LETTER_PARAGRAPHS, MAX_PARAGRAPH_LENGTH } from '../../domain/letters';
import { parseAppointmentPlan } from '../../forms/appointments';
import {
	addAppointmentSlots,
	appointmentNoticeLetter,
	cancelBookingByLandlord,
	closeAppointment,
	createAppointmentLink,
	deleteAppointment,
	deleteAppointmentSlot,
	getAppointment,
	resetAppointmentNoticeText,
	revokeAppointmentLink,
	updateAppointment,
	updateAppointmentNoticeText,
	type Appointment
} from '../appointments';
import type { AuditContext } from '../audit';
import type { Database } from '../db';
import { pdfResponse, renderLetter } from '../pdf';
import { auditContextOf } from './audit';
import { ApiError } from './errors';
import { date, flag, id, integer, text } from './fields';
import { schema, type Field, type InputObject } from './input';
import type { Operation } from './operations';
import { optionalText } from './optional-text';

export const appointmentFields = {
	title: text('Title of the appointment schedule.', 120),
	propertyId: id('property'),
	contact: text('Public contact for questions.', 150),
	note: text('Public instructions for guests.', 2000)
};

const scheduleId = id('appointment schedule from list_appointments');

/** Landlord actions never use a guest's personal token. Only deletion is offered after closing. */
function change(spec: {
	name: string;
	description: string;
	path: string;
	fields?: Record<string, Field>;
	required?: string[];
	destructive?: boolean;
	allowClosed?: boolean;
	apply: (
		db: Database,
		context: AuditContext,
		appointment: Appointment,
		input: InputObject
	) => Promise<boolean | Record<string, unknown>>;
}): Operation {
	return {
		name: spec.name,
		description: spec.description,
		method: 'POST',
		path: spec.path,
		scope: 'write',
		readOnly: false,
		destructive: spec.destructive,
		input: schema({ id: scheduleId, ...spec.fields }, ['id', ...(spec.required ?? [])]),
		async run({ db, caller }, input) {
			const context = auditContextOf(caller);
			const appointment = await getAppointment(db, context.accountId, String(input.id));
			if (!appointment) throw new ApiError(404, 'not_found', 'Diese Terminvergabe gibt es nicht.');
			if (appointment.closedAt && !spec.allowClosed) {
				throw new ApiError(409, 'refused', 'Diese Terminvergabe ist bereits abgeschlossen.');
			}
			const result = await spec.apply(db, context, appointment, input);
			if (!result) {
				throw new ApiError(409, 'conflict', 'Bitte lade die Terminvergabe erneut.');
			}
			return { ok: true, id: appointment.id, ...(result === true ? {} : result) };
		}
	};
}

export const appointmentManagement: Operation[] = [
	change({
		name: 'update_appointment',
		description:
			'Changes the title, property address, contact or instructions visible to guests of an open Terminvergabe. Omitted fields stay unchanged. Guests are not notified.',
		path: '/appointments/{id}',
		fields: {
			...appointmentFields,
			clearProperty: flag('Remove the property and its public address.'),
			clearContact: flag('Remove the public contact.'),
			clearNote: flag('Remove the public instructions.')
		},
		async apply(db, context, appointment, input) {
			const result = await updateAppointment(db, context, appointment.id, {
				title: String(input.title ?? appointment.title),
				propertyId: optionalText(input, 'propertyId', 'clearProperty', appointment.propertyId),
				contact: optionalText(input, 'contact', 'clearContact', appointment.contact),
				note: optionalText(input, 'note', 'clearNote', appointment.note)
			});
			if (result === 'unknown-property')
				throw new ApiError(400, 'refused', 'Dieses Objekt gibt es nicht.');
			return result === 'updated';
		}
	}),
	change({
		name: 'plan_appointment_slots',
		description: `Adds up to ${maxPlanSlots} appointment slots (Zeitfenster) across several days at once. Skips slots overlapping existing times. If linkRotated is true, replace the expired notice with the new link from get_appointment.`,
		path: '/appointments/{id}/slots/plan',
		fields: {
			windows: {
				type: 'array',
				description: 'Non-overlapping windows in Europe/Berlin. Use several on one day for breaks.',
				minItems: 1,
				maxItems: maxPlanSlots,
				items: schema(
					{
						date: date('Today or later.'),
						from: text('Start as HH:MM.', 5),
						to: text('End as HH:MM, up to 24:00.', 5)
					},
					['date', 'from', 'to']
				)
			},
			minutes: integer('Length of each slot in five-minute increments.', step, dayMinutes),
			capacity: integer('Parties per slot.', 1, 50)
		},
		required: ['windows', 'minutes', 'capacity'],
		async apply(db, context, appointment, input) {
			const form = new FormData();
			form.set('minutes', String(input.minutes));
			form.set('capacity', String(input.capacity));
			for (const window of input.windows as InputObject[]) {
				for (const name of ['date', 'from', 'to']) form.append(name, String(window[name]));
			}
			const plan = parseAppointmentPlan(form);
			if (!plan.ok) throw new ApiError(400, 'refused', Object.values(plan.errors).join(' '));
			const result = await addAppointmentSlots(db, context, appointment.id, plan.data);
			if (!result) return false;
			return {
				slotsAdded: result.added,
				addedDays: result.addedDays ?? 0,
				linkRotated: result.linkRotated
			};
		}
	}),
	change({
		name: 'delete_appointment_slot',
		description:
			'Deletes one unbooked time slot (Zeitfenster) from an open Terminvergabe. A slot with any booking is refused.',
		path: '/appointments/{id}/slots/delete',
		destructive: true,
		fields: { slotId: id('slot from get_appointment') },
		required: ['slotId'],
		async apply(db, context, appointment, input) {
			const result = await deleteAppointmentSlot(db, context, appointment.id, String(input.slotId));
			if (!result) throw new ApiError(404, 'not_found', 'Diesen Termin gibt es nicht.');
			if (result === 'booked')
				throw new ApiError(409, 'refused', 'Der Termin ist gebucht. Storniere zuerst die Buchung.');
			return { slotDeleted: true };
		}
	}),
	change({
		name: 'cancel_appointment_booking',
		description:
			'Cancels one guest booking without notifying the guest. The guest details are deleted immediately and the place becomes free. Inform the guest separately. Get bookingId from get_appointment with includeBookings=true.',
		path: '/appointments/{id}/bookings/cancel',
		destructive: true,
		fields: { bookingId: id('booking under slots[].booked[]') },
		required: ['bookingId'],
		async apply(db, context, appointment, input) {
			if (!(await cancelBookingByLandlord(db, context, appointment.id, String(input.bookingId)))) {
				throw new ApiError(404, 'not_found', 'Diese Buchung gibt es nicht.');
			}
			return { bookingCancelled: true };
		}
	}),
	change({
		name: 'rotate_appointment_link',
		description:
			'Creates a new public booking link, invalidating the old link and QR code. Existing bookings remain. Retrieve the new bookingUrl with get_appointment and includeBookingUrl=true. An expired schedule also needs new slots to reopen.',
		path: '/appointments/{id}/link/rotate',
		destructive: true,
		// The service returns a private code. Only the opt-in read may produce a share URL.
		apply: async (db, context, appointment) =>
			Boolean(await createAppointmentLink(db, context, appointment.id))
	}),
	change({
		name: 'revoke_appointment_link',
		description:
			'Locks the public booking link and blocks new bookings and moves. Existing bookings remain and guests can still cancel them. Sends no email.',
		path: '/appointments/{id}/link/revoke',
		destructive: true,
		async apply(db, context, appointment) {
			if (!appointment.bookingCode) return { linkRevoked: false };
			return (await revokeAppointmentLink(db, context, appointment.id)) && { linkRevoked: true };
		}
	}),
	change({
		name: 'update_appointment_notice',
		description:
			'Replaces the text of the printable notice (Aushang). The QR code and public booking page are unchanged. Read it first via get_appointment with includeNoticeText=true. Does not send the notice.',
		path: '/appointments/{id}/notice',
		destructive: true,
		fields: {
			text: text(
				`Up to ${MAX_LETTER_PARAGRAPHS} paragraphs of at most ${MAX_PARAGRAPH_LENGTH} characters each, separated by a blank line.`,
				MAX_LETTER_PARAGRAPHS * (MAX_PARAGRAPH_LENGTH + 2)
			)
		},
		required: ['text'],
		async apply(db, context, appointment, input) {
			const paragraphs = String(input.text)
				.replaceAll('\r', '')
				.split(/\n\s*\n/);
			const result = await updateAppointmentNoticeText(db, context, appointment.id, paragraphs);
			if (!result) return false;
			if (!result.ok) throw new ApiError(400, 'refused', result.message);
			return { noticeText: result.text };
		}
	}),
	change({
		name: 'reset_appointment_notice',
		description:
			'Discards the custom text of the printable notice (Aushang) and restores the generated text. Does not send the notice.',
		path: '/appointments/{id}/notice/reset',
		destructive: true,
		async apply(db, context, appointment) {
			if (!appointment.noticeText) return { noticeReset: false };
			return (
				(await resetAppointmentNoticeText(db, context, appointment.id)) && { noticeReset: true }
			);
		}
	}),
	{
		name: 'download_appointment_notice_pdf',
		description:
			'Downloads the printable notice as PDF, including the public link and QR code when active. REST only.',
		method: 'GET',
		path: '/appointments/{id}/notice/pdf',
		scope: 'read',
		readOnly: true,
		restOnly: true,
		input: schema({ id: scheduleId }, ['id']),
		async run({ db, caller, origin }, input) {
			const notice = await appointmentNoticeLetter(
				db,
				caller.user.accountId,
				String(input.id),
				origin
			);
			if (!notice) throw new ApiError(404, 'not_found', 'Diese Terminvergabe gibt es nicht.');
			return pdfResponse(await renderLetter(notice.letter), notice.filename);
		}
	},
	change({
		name: 'close_appointment',
		description:
			'Permanently closes a Terminvergabe. Public and personal links stop working. Bookings remain for documentation. Guests are not notified.',
		path: '/appointments/{id}/close',
		destructive: true,
		apply: (db, context, appointment) => closeAppointment(db, context, appointment.id)
	}),
	change({
		name: 'delete_appointment',
		description:
			'Permanently deletes a Terminvergabe with all slots, bookings and guest details. Guests are not notified. Use close_appointment to retain the bookings.',
		path: '/appointments/{id}/delete',
		destructive: true,
		allowClosed: true,
		apply: (db, context, appointment) => deleteAppointment(db, context, appointment.id)
	})
];
