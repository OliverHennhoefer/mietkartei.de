import { isIsoDate, today } from '../dates';
import {
	durationError,
	maxPlanSlots,
	previewDay,
	type AppointmentPlan,
	type TimeWindow
} from '../domain/appointment-plan';
import { FormParser, type ParseResult } from './fields';
import {
	MAX_SLOTS_PER_BLOCK,
	parseViewingSlots,
	slotStarts,
	type ViewingSlotsInput
} from './lettings';

// Keep the single-block contract for existing clients of the API.
export { MAX_SLOTS_PER_BLOCK, slotStarts };
export type AppointmentSlotsInput = ViewingSlotsInput;
export const parseAppointmentSlots = parseViewingSlots;

/** Each window contributes one date/from/to triple. Never trust client-side slot counts. */
export function parseAppointmentPlan(form: FormData): ParseResult<AppointmentPlan> {
	const parser = new FormParser<AppointmentPlan>(form);
	const minutes = parser.number('minutes', { integer: true, min: 5, max: 1440 }) ?? 0;
	const capacity = parser.number('capacity', { integer: true, min: 1, max: 50 }) ?? 0;
	const issue = durationError(minutes);
	if (issue) parser.fail('minutes', issue);
	const dates = form.getAll('date'),
		from = form.getAll('from'),
		to = form.getAll('to');
	const byDate = new Map<string, TimeWindow[]>();
	// Preserve the values of the single-window form when JavaScript is unavailable.
	if (dates.length === 1) {
		parser.raw('date');
		parser.raw('from');
		parser.raw('to');
	}
	const earliest = today();
	if (
		!dates.length ||
		dates.length > maxPlanSlots ||
		dates.length !== from.length ||
		dates.length !== to.length
	) {
		parser.fail('days', 'Bitte prüfe die ausgewählten Tage und Zeiträume.');
	} else {
		for (const [i, entry] of dates.entries()) {
			const date = String(entry);
			if (!isIsoDate(date) || date < earliest) {
				parser.fail('days', 'Wähle einen gültigen Tag ab heute.');
				break;
			}
			const ranges = byDate.get(date) ?? [];
			ranges.push({ from: String(from[i]), to: String(to[i]) });
			byDate.set(date, ranges);
		}
	}
	const days = Array.from(byDate, ([date, ranges]) => ({ date, ranges }));
	let count = 0;
	for (const day of days) {
		const { error, slots } = previewDay(day.ranges, minutes);
		if (error) {
			parser.fail('days', error);
			break;
		}
		count += slots.length;
		if (count > maxPlanSlots) {
			parser.fail('days', 'Lege höchstens 1.000 Termine auf einmal an.');
			break;
		}
	}
	return parser.result(() => ({ days, minutes, capacity }));
}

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

/** Only the slot and the guest's name are required to book an appointment. */
export function parseAppointmentBooking(form: FormData): ParseResult<AppointmentBookingInput> {
	const parser = new FormParser<AppointmentBookingInput>(form);
	const slotId = parser.id('slotId') ?? '';
	const firstName = parser.text('firstName', { max: 100 });
	const lastName = parser.text('lastName', { max: 100 });
	const email = parser.raw('email') ? parser.email('email') : null;
	const phone = parser.optionalText('phone', 50);
	const note = parser.optionalText('note', 200);
	return parser.result(() => ({ slotId, firstName, lastName, email, phone, note }));
}
