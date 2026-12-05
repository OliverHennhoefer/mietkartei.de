import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { formDataOf } from './fields';
import {
	parseApplicant,
	parseBooking,
	parseLetting,
	parseSelfDisclosure,
	parseViewingSlots,
	slotStarts
} from './lettings';

describe('parseLetting', () => {
	it('reads the terms and needs a unit and a Kaltmiete', () => {
		expect(
			parseLetting(
				formDataOf({
					unitId: 'u1',
					availableFrom: '2027-02-01',
					baseRent: '815,00',
					operatingCostPrepayment: '160',
					heatingCostPrepayment: '',
					securityDeposit: '2.445,00',
					requiresWbs: 'on',
					notes: ' Balkon '
				})
			)
		).toEqual({
			ok: true,
			data: {
				unitId: 'u1',
				availableFrom: '2027-02-01',
				baseRent: 81500,
				operatingCostPrepayment: 16000,
				heatingCostPrepayment: 0,
				securityDeposit: 244500,
				requiresWbs: true,
				notes: 'Balkon'
			}
		});
		const refused = parseLetting(formDataOf({ availableFrom: 'morgen' }));
		expect(refused).toMatchObject({
			ok: false,
			errors: {
				unitId: expect.any(String),
				baseRent: expect.any(String),
				availableFrom: expect.any(String)
			}
		});
	});
});

describe('parseSelfDisclosure', () => {
	it('needs only the names', () => {
		const result = parseSelfDisclosure(formDataOf({ firstName: 'Miriam', lastName: 'Krüger' }));
		expect(result).toMatchObject({
			ok: true,
			data: {
				firstName: 'Miriam',
				lastName: 'Krüger',
				email: null,
				adults: null,
				netIncome: null,
				insolvency: null,
				hasWbs: null,
				coFirstName: null
			}
		});
	});

	it('reads every answer', () => {
		const result = parseSelfDisclosure(
			formDataOf({
				salutation: 'Frau',
				firstName: 'Miriam',
				lastName: 'Krüger',
				birthDate: '1991-04-07',
				email: 'Miriam@Example.org',
				phone: '0160 3318274',
				street: 'brandenburger str. 31',
				postalCode: '14467',
				city: 'Potsdam',
				adults: '2',
				children: '1',
				occupation: 'Ingenieurin',
				employer: 'Havelwerke',
				netIncome: '4.200',
				pets: 'eine Katze',
				insolvency: 'nein',
				hasWbs: 'ja',
				moveInDate: '2027-02-01',
				coFirstName: 'Jan',
				coLastName: 'Krüger',
				coBirthDate: '1990-01-02',
				coOccupation: 'Lehrer',
				coEmployer: 'Land Brandenburg',
				message: 'Wir freuen uns.'
			})
		);
		expect(result).toMatchObject({
			ok: true,
			data: {
				email: 'miriam@example.org',
				adults: 2,
				children: 1,
				netIncome: 420000,
				insolvency: false,
				hasWbs: true,
				coLastName: 'Krüger'
			}
		});
	});

	it('refuses what cannot be right', () => {
		const result = parseSelfDisclosure(
			formDataOf({
				firstName: '',
				lastName: 'Krüger',
				birthDate: '2090-01-01',
				coBirthDate: '2090-01-01',
				email: 'kaputt',
				postalCode: '123',
				adults: '0',
				children: '1,5',
				netIncome: 'viel',
				insolvency: 'vielleicht',
				coFirstName: 'Jan'
			})
		);
		expect(result).toMatchObject({
			ok: false,
			errors: {
				firstName: expect.any(String),
				birthDate: 'Das Datum liegt in der Zukunft.',
				coBirthDate: 'Das Datum liegt in der Zukunft.',
				email: expect.any(String),
				postalCode: 'Die Postleitzahl hat fünf Ziffern.',
				adults: expect.any(String),
				children: expect.any(String),
				netIncome: expect.any(String),
				insolvency: 'Bitte wähle ja oder nein.',
				coLastName: 'Bitte gib Vor- und Nachnamen der weiteren Person an.'
			}
		});
		expect(
			parseSelfDisclosure(formDataOf({ firstName: 'A', lastName: 'B', coLastName: 'C' }))
		).toMatchObject({ ok: false, errors: { coFirstName: expect.any(String) } });
	});
});

describe('parseApplicant', () => {
	it('adds the viewing, the note and the stars', () => {
		expect(
			parseApplicant(
				formDataOf({
					firstName: 'Miriam',
					lastName: 'Krüger',
					viewingAt: '2026-11-18T17:30',
					notes: 'Über Inserat',
					rating: '4'
				})
			)
		).toMatchObject({
			ok: true,
			data: { viewingAt: '2026-11-18T17:30', notes: 'Über Inserat', rating: 4 }
		});
		expect(
			parseApplicant(
				formDataOf({ firstName: 'A', lastName: 'B', viewingAt: '2026-11-18', rating: '6' })
			)
		).toMatchObject({
			ok: false,
			errors: { viewingAt: expect.any(String), rating: expect.any(String) }
		});
		expect(
			parseApplicant(formDataOf({ firstName: 'A', lastName: 'B', viewingAt: '2026-13-45T10:00' }))
		).toMatchObject({ ok: false, errors: { viewingAt: expect.any(String) } });
	});
});

describe('viewing slots', () => {
	beforeEach(() => {
		vi.useFakeTimers({ toFake: ['Date'] });
		vi.setSystemTime(new Date('2026-11-14T10:00:00Z'));
	});
	afterEach(() => {
		vi.useRealTimers();
	});

	it('splits a block into slots that end by its end', () => {
		expect(slotStarts({ from: '17:00', to: '18:00', minutes: 20 })).toEqual([
			'17:00',
			'17:20',
			'17:40'
		]);
		expect(slotStarts({ from: '17:00', to: '17:50', minutes: 20 })).toEqual(['17:00', '17:20']);
		expect(slotStarts({ from: '11:00', to: '12:00', minutes: 60 })).toEqual(['11:00']);
	});

	it('reads a block and refuses one that makes no slot or too many', () => {
		const form = (overrides: Record<string, string> = {}) =>
			parseViewingSlots(
				formDataOf({
					date: '2026-11-17',
					from: '17:00',
					to: '18:00',
					minutes: '20',
					capacity: '1',
					...overrides
				})
			);
		expect(form()).toEqual({
			ok: true,
			data: { date: '2026-11-17', from: '17:00', to: '18:00', minutes: 20, capacity: 1 }
		});
		expect(form({ to: '16:00' })).toMatchObject({ ok: false, errors: { to: expect.any(String) } });
		expect(form({ minutes: '90' })).toMatchObject({
			ok: false,
			errors: { to: 'In diese Zeit passt kein Termin dieser Länge.' }
		});
		expect(form({ from: '00:00', to: '23:55', minutes: '5' })).toMatchObject({
			ok: false,
			errors: { minutes: expect.any(String) }
		});
		expect(form({ date: '2026-11-13' })).toMatchObject({
			ok: false,
			errors: { date: 'Der Tag liegt in der Vergangenheit.' }
		});
		expect(form({ from: '7 Uhr' })).toMatchObject({
			ok: false,
			errors: { from: expect.any(String) }
		});
	});

	it('needs a name and one way to reach the applicant for a booking', () => {
		expect(
			parseBooking(
				formDataOf({ slotId: 's1', firstName: 'Miriam', lastName: 'Krüger', phone: '0160 1' })
			)
		).toEqual({
			ok: true,
			data: {
				slotId: 's1',
				firstName: 'Miriam',
				lastName: 'Krüger',
				email: null,
				phone: '0160 1',
				message: null
			}
		});
		expect(
			parseBooking(formDataOf({ slotId: 's1', firstName: 'Miriam', lastName: 'Krüger' }))
		).toMatchObject({ ok: false, errors: { email: expect.any(String) } });
		expect(
			parseBooking(formDataOf({ firstName: 'Miriam', lastName: 'Krüger', email: 'a@b.de' }))
		).toMatchObject({ ok: false, errors: { slotId: expect.any(String) } });
	});
});
