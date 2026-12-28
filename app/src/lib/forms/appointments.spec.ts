import { describe, expect, it } from 'vitest';
import {
	appointmentPrivacyNotice,
	calendarEvent,
	dayLabel,
	defaultNoticeParagraphs,
	slotEnd,
	slotLabel
} from '../domain/appointments';
import { parseAppointment, parseAppointmentBooking } from './appointments';

function formData(entries: Record<string, string>): FormData {
	const data = new FormData();
	for (const [key, value] of Object.entries(entries)) data.set(key, value);
	return data;
}

describe('appointment form parsers', () => {
	it('parses Terminvergabe inputs with optional fields', () => {
		expect(
			parseAppointment(
				formData({
					title: 'Rauchwarnmelderprüfung',
					propertyId: 'prop-1',
					contact: 'mail@example.org',
					note: 'Zugang zu allen Räumen'
				})
			)
		).toEqual({
			ok: true,
			data: {
				title: 'Rauchwarnmelderprüfung',
				propertyId: 'prop-1',
				contact: 'mail@example.org',
				note: 'Zugang zu allen Räumen'
			}
		});

		expect(
			parseAppointment(formData({ title: 'Wartung', propertyId: '', contact: '', note: '' }))
		).toEqual({
			ok: true,
			data: { title: 'Wartung', propertyId: null, contact: null, note: null }
		});

		expect(parseAppointment(formData({ title: '' }))).toMatchObject({
			ok: false,
			errors: { title: expect.any(String) }
		});
	});

	it('accepts optional contact details and validates supplied addresses', () => {
		expect(
			parseAppointmentBooking(
				formData({
					slotId: 'slot-1',
					firstName: 'Anna',
					lastName: 'Weber',
					email: 'anna@example.org',
					phone: '',
					note: '2. OG links'
				})
			)
		).toEqual({
			ok: true,
			data: {
				slotId: 'slot-1',
				firstName: 'Anna',
				lastName: 'Weber',
				email: 'anna@example.org',
				phone: null,
				note: '2. OG links'
			}
		});

		expect(
			parseAppointmentBooking(
				formData({
					slotId: 'slot-1',
					firstName: 'Anna',
					lastName: 'Weber',
					email: '',
					phone: '0170 12345',
					note: ''
				})
			)
		).toMatchObject({ ok: true, data: { email: null, phone: '0170 12345', note: null } });

		expect(
			parseAppointmentBooking(
				formData({ slotId: 'slot-1', firstName: 'Anna', lastName: 'Weber', email: '', phone: '' })
			)
		).toMatchObject({ ok: true, data: { email: null, phone: null } });

		expect(
			parseAppointmentBooking(
				formData({ slotId: 'slot-1', firstName: 'Anna', lastName: 'Weber', email: 'invalid' })
			)
		).toMatchObject({ ok: false, errors: { email: expect.any(String) } });

		expect(
			parseAppointmentBooking(
				formData({ firstName: 'Anna', lastName: 'Weber', email: 'anna@example.org' })
			)
		).toMatchObject({ ok: false, errors: { slotId: expect.any(String) } });
	});
});

describe('appointment domain helpers', () => {
	it('formats slot labels, day labels, privacy notice, ICS and default notice paragraphs', () => {
		expect(slotEnd({ startsAt: '2026-11-17T09:00', minutes: 15 })).toBe('09:15');
		expect(slotLabel({ startsAt: '2026-11-17T09:00', minutes: 15 })).toBe(
			'Di., 17.11.2026, 09:00–09:15 Uhr'
		);
		expect(dayLabel('2026-11-17')).toBe('Di., 17.11.2026');

		const ics = calendarEvent({
			prodId: '-//mietkartei//Test//DE',
			uid: 'u1@mietkartei',
			summary: 'Kurztermin',
			startsAt: '2026-11-17T09:00',
			minutes: 15
		});
		expect(ics).toContain('SUMMARY:Kurztermin');
		expect(ics).not.toContain('DESCRIPTION:');
		expect(ics).not.toContain('LOCATION:');

		expect(
			appointmentPrivacyNotice({ name: '', street: null, postalCode: null, city: null })[0]
		).toContain('der Vermieter');
		expect(
			appointmentPrivacyNotice({
				name: 'Erika Muster',
				street: 'Hauptstraße 1',
				postalCode: '10115',
				city: 'Berlin'
			})[0]
		).toContain('Erika Muster, Hauptstraße 1, 10115 Berlin');

		expect(
			defaultNoticeParagraphs({
				title: 'Prüfung',
				hasBookingLink: true,
				address: null,
				note: null,
				contact: null,
				days: []
			})
		).toHaveLength(3);
		expect(
			defaultNoticeParagraphs({
				title: 'Prüfung',
				hasBookingLink: true,
				address: 'Hauptstraße 1, 10115 Berlin',
				note: 'Hinweis',
				contact: 'mail@example.org',
				days: ['2026-11-17']
			})[1]
		).toContain('am Di., 17.11.2026');
		expect(
			defaultNoticeParagraphs({
				title: 'Prüfung',
				hasBookingLink: true,
				address: null,
				note: null,
				contact: null,
				days: ['2026-11-17', '2026-11-18']
			})[1]
		).toContain('Di., 17.11.2026, Mi., 18.11.2026');
	});
});
