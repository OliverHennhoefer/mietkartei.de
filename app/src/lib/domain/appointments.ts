import { addDays, formatDate, weekday } from '../dates';

// Shared time-slot formatting, iCalendar event generation and defaults for general Terminvergaben
// (e.g. smoke detector inspections, maintenance access, meter readings).

export type TimeSlot = { startsAt: string; minutes: number };

const weekdayNames = ['So', 'Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa'];

/** The end of a slot as HH:MM. */
export function slotEnd(slot: TimeSlot): string {
	const start = Number(slot.startsAt.slice(11, 13)) * 60 + Number(slot.startsAt.slice(14, 16));
	const end = start + slot.minutes;
	if (end === 1440) return '24:00';
	return `${String(Math.floor(end / 60) % 24).padStart(2, '0')}:${String(end % 60).padStart(2, '0')}`;
}

/** The end of a slot as YYYY-MM-DDTHH:MM, advancing the date if it crosses midnight. */
function slotEndTimestamp(slot: TimeSlot): string {
	const day = slot.startsAt.slice(0, 10);
	const start = Number(slot.startsAt.slice(11, 13)) * 60 + Number(slot.startsAt.slice(14, 16));
	const total = start + slot.minutes;
	const dayOffset = Math.floor(total / 1440);
	const endDay = dayOffset > 0 ? addDays(day, dayOffset) : day;
	const minuteOfDay = total % 1440;
	const time = `${String(Math.floor(minuteOfDay / 60)).padStart(2, '0')}:${String(minuteOfDay % 60).padStart(2, '0')}`;
	return `${endDay}T${time}`;
}

/** A notice can be prepared before the first slot exists. Use the latest end, even for
 * overlapping blocks, fully booked slots or a last slot that is already in progress. */
export function appointmentLinkExpired(slots: TimeSlot[], minute: string): boolean {
	return slots.length > 0 && slots.every((slot) => slotEndTimestamp(slot) <= minute);
}

/** How a slot reads: "Do., 10.12.2026, 17:30–17:50 Uhr". */
export function slotLabel(slot: TimeSlot): string {
	const day = slot.startsAt.slice(0, 10);
	return `${weekdayNames[weekday(day)]}., ${formatDate(day)}, ${slot.startsAt.slice(11)}–${slotEnd(slot)} Uhr`;
}

/** How a day reads: "Do., 10.12.2026". */
export function dayLabel(day: string): string {
	return `${weekdayNames[weekday(day)]}., ${formatDate(day)}`;
}

/** Escapes text for an RFC 5545 iCalendar property value, including standalone CR characters. */
function icsEscape(value: string): string {
	return (
		value
			.replace(/\\/g, '\\\\')
			.replace(/;/g, '\\;')
			.replace(/,/g, '\\,')
			// Any line break (CRLF, CR or LF) would end the content line and could inject properties.
			.replace(/\r\n|\r|\n/g, '\\n')
	);
}

const encoder = new TextEncoder();

/** Folds an iCalendar content line at 75 UTF-8 octets per RFC 5545 §3.1 without splitting characters. */
function foldIcsLine(line: string): string {
	if (encoder.encode(line).length <= 75) return line;
	const parts: string[] = [];
	let current = '';
	let octets = 0;
	let limit = 75;
	for (const char of line) {
		const size = encoder.encode(char).length;
		if (octets + size > limit && current) {
			parts.push(current);
			current = char;
			octets = size;
			// Continuation lines start with a single space, leaving 74 octets for content.
			limit = 74;
		} else {
			current += char;
			octets += size;
		}
	}
	if (current) parts.push(current);
	return parts.join('\r\n ');
}

/** Builds a single-event iCalendar file with floating local times. */
export function calendarEvent(options: {
	prodId: string;
	uid: string;
	summary: string;
	location?: string | null;
	description?: string | null;
	startsAt: string;
	minutes: number;
	now?: Date;
}): string {
	const now = options.now ?? new Date();
	const compact = (value: string) => value.replace(/[-:]/g, '');
	const end = slotEndTimestamp(options);
	const lines = [
		'BEGIN:VCALENDAR',
		'VERSION:2.0',
		`PRODID:${options.prodId}`,
		'METHOD:PUBLISH',
		'BEGIN:VEVENT',
		`UID:${options.uid}`,
		`DTSTAMP:${now
			.toISOString()
			.replace(/[-:]/g, '')
			.replace(/\.\d{3}/, '')}`,
		// Floating local times: the appointment is at that clock time wherever the calendar is.
		`DTSTART:${compact(options.startsAt)}00`,
		`DTEND:${compact(end)}00`,
		`SUMMARY:${icsEscape(options.summary)}`,
		...(options.location ? [`LOCATION:${icsEscape(options.location)}`] : []),
		...(options.description ? [`DESCRIPTION:${icsEscape(options.description)}`] : []),
		'END:VEVENT',
		'END:VCALENDAR'
	];
	return lines.map(foldIcsLine).join('\r\n') + '\r\n';
}

type Landlord = {
	name: string;
	street: string | null;
	postalCode: string | null;
	city: string | null;
};

function landlordLine(landlord: Landlord): string {
	const place = [landlord.postalCode, landlord.city].filter(Boolean).join(' ');
	return [landlord.name, landlord.street, place].filter(Boolean).join(', ');
}

/**
 * Datenschutzhinweis for general Terminvergaben (Art. 13 DSGVO): how the guest's name and
 * optional details are used and who is responsible.
 */
export function appointmentPrivacyNotice(landlord: Landlord): string[] {
	return [
		`Verantwortlich für Ihre Angaben ist ${landlordLine(landlord) || 'der Vermieter'}.`,
		'Ihr Name, freiwillig angegebene Kontaktdaten und ein eventueller Hinweis zur Wohnung dienen ausschließlich dazu, den Termin zu koordinieren und Sie bei Rückfragen oder Änderungen zu erreichen (Art. 6 Abs. 1 lit. b bzw. lit. f DSGVO).',
		'Der Vermieter speichert die Angaben in der Mietverwaltung mietkartei. Der Betreiber der Software und dessen Hosting-Anbieter verarbeiten sie nur im Auftrag des Vermieters (Art. 28 DSGVO). Sagen Sie den Termin ab oder löscht der Vermieter die Terminvergabe, werden Ihre Angaben sofort entfernt.',
		'Sie haben das Recht auf Auskunft, Berichtigung, Löschung und Einschränkung der Verarbeitung sowie auf Widerspruch (Art. 15 bis 21 DSGVO). Wenden Sie sich dazu an den Vermieter. Sie können sich außerdem bei einer Datenschutz-Aufsichtsbehörde beschweren.'
	];
}

/**
 * Default paragraphs of the printable notice (Aushang / Brief) before the landlord edits it on
 * the sheet. Kept concise so the QR code block fits comfortably on one A4 page.
 */
export function defaultNoticeParagraphs(options: {
	title: string;
	address: string | null;
	note: string | null;
	contact: string | null;
	hasBookingLink: boolean;
	days: string[];
}): string[] {
	const place = options.address ? ` für ${options.address}` : '';
	const daysText =
		options.days.length === 0
			? ''
			: options.days.length === 1
				? ` Dafür stehen Zeitfenster am ${dayLabel(options.days[0])} zur Auswahl.`
				: ` Dafür stehen Zeitfenster an folgenden Tagen zur Auswahl: ${options.days.map(dayLabel).join(', ')}.`;
	const booking = options.hasBookingLink
		? ' Bitte wählen Sie online ein passendes Zeitfenster aus, indem Sie den QR-Code unten scannen oder den Link im Browser öffnen.'
		: '';
	const paragraphs = [
		'Sehr geehrte Bewohnerinnen und Bewohner,',
		`es steht folgender Termin an: ${options.title}${place}.${daysText}${booking}`
	];
	if (options.note) paragraphs.push(options.note);
	if (!options.contact) {
		paragraphs.push(
			'Sollte keiner der angebotenen Termine passen oder haben Sie Rückfragen, melden Sie sich bitte direkt bei der Hausverwaltung bzw. beim Vermieter.'
		);
	} else if (options.hasBookingLink) {
		// The booking box directly below already gives the contact details.
		paragraphs.push('Falls Ihnen keiner der Termine passt, melden Sie sich bitte bei uns.');
	} else {
		paragraphs.push(
			`Zur Terminvereinbarung und bei Rückfragen melden Sie sich bitte unter ${options.contact}.`
		);
	}
	return paragraphs;
}
