import { FormParser, type ParseResult } from './fields';
import {
	MAX_SLOTS_PER_BLOCK,
	parseViewingSlots,
	slotStarts,
	type ViewingSlotsInput
} from './lettings';

// Forms of a Terminvergabe: the appointment itself, its slot blocks (reusing the viewing slot
// rules) and the public booking form.

export { MAX_SLOTS_PER_BLOCK, slotStarts };
export type AppointmentSlotsInput = ViewingSlotsInput;
export const parseAppointmentSlots = parseViewingSlots;

export type AppointmentInput = {
	title: string;
	propertyId: string | null;
	contact: string | null;
	note: string | null;
};

export function parseAppointment(form: FormData): ParseResult<AppointmentInput> {
	const parser = new FormParser<AppointmentInput>(form);
	const title = parser.text('title', { max: 120 });
	const propertyId = parser.id('propertyId', { required: false });
	const contact = parser.optionalText('contact', 150);
	const note = parser.optionalText('note', 2000);
	return parser.result(() => ({ title, propertyId, contact, note }));
}

export type AppointmentBookingInput = {
	slotId: string;
	firstName: string;
	lastName: string;
	email: string | null;
	phone: string | null;
	note: string | null;
};

/** What a guest sends when booking a slot: slot, name, one way to reach them and an optional unit/note. */
export function parseAppointmentBooking(form: FormData): ParseResult<AppointmentBookingInput> {
	const parser = new FormParser<AppointmentBookingInput>(form);
	const slotId = parser.id('slotId') ?? '';
	const firstName = parser.text('firstName', { max: 100 });
	const lastName = parser.text('lastName', { max: 100 });
	const email = parser.raw('email') ? parser.email('email') : null;
	const phone = parser.optionalText('phone', 50);
	const note = parser.optionalText('note', 200);
	if (!email && !phone) {
		parser.fail('email', 'Bitte geben Sie eine E-Mail-Adresse oder eine Telefonnummer an.');
	}
	return parser.result(() => ({ slotId, firstName, lastName, email, phone, note }));
}
