import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Database } from '#lib/server/db/index.ts';
import {
	addAppointmentSlots,
	createAppointment,
	getAppointment,
	listAppointmentSlots
} from '#lib/server/appointments.ts';
import { contextA, outcome, routeEvent, seedUnit, testDatabase } from '#lib/server/testing.ts';
import { actions, load } from './+page.server';
import { actions as ownActions, load as ownLoad } from '../buchung/[token]/+page.server';
import { GET as calendar } from '../buchung/[token]/termin.ics/+server';

let db: Database;

beforeEach(async () => {
	db = await testDatabase();
	vi.useFakeTimers({ toFake: ['Date'] });
	vi.setSystemTime(new Date('2026-11-14T10:00:00Z'));
});

afterEach(() => {
	vi.restoreAllMocks();
	vi.useRealTimers();
});

function run(handler: (event: never) => unknown, options: Parameters<typeof routeEvent>[1] = {}) {
	return outcome(() => handler(routeEvent(db, { user: null, ...options })));
}

async function offer() {
	const { propertyId } = await seedUnit(db, 'a');
	const created = await createAppointment(db, contextA, {
		title: 'Rauchwarnmelderprüfung',
		propertyId,
		contact: 'vermieter@example.org',
		note: 'Bitte Zugang zu den Schlafräumen ermöglichen.'
	});
	if (!created.ok) throw new Error(created.reason);
	await addAppointmentSlots(db, contextA, created.id, {
		date: '2026-11-17',
		from: '09:00',
		to: '09:30',
		minutes: 15,
		capacity: 1
	});
	const appointment = (await getAppointment(db, 'a', created.id))!;
	return {
		id: created.id,
		code: appointment.bookingCode!,
		slots: await listAppointmentSlots(db, 'a', created.id)
	};
}

describe('/termin/[code] and /termin/buchung/[token]', () => {
	it('returns invalid for unknown codes/tokens and rejects incomplete booking forms', async () => {
		const log = vi.spyOn(console, 'info').mockImplementation(() => {});
		expect(await run(load, { params: { code: 'invalid' } })).toEqual({
			data: { state: 'invalid' }
		});
		expect(await run(ownLoad, { params: { token: 'invalid' } })).toEqual({
			data: { state: 'invalid' }
		});
		expect(await run(calendar, { params: { token: 'invalid' } })).toMatchObject({ error: 404 });

		const { code, slots } = await offer();
		expect(
			await run(actions.default, {
				params: { code },
				form: { slotId: slots[0].id, firstName: 'Anna', lastName: '' }
			})
		).toMatchObject({ fail: 400, data: { errors: { lastName: expect.any(String) } } });
		expect(log.mock.calls).toEqual([['[appointment_booking] rejected', 'validation']]);
	});

	it('accepts a name alone and keeps the slot reserved until the guest cancels', async () => {
		const { id, code, slots } = await offer();
		const form = { slotId: slots[0].id, firstName: 'Anna', lastName: 'Weber' };
		const booked = (await run(actions.default, { params: { code }, form })) as { redirect: string };
		expect(booked.redirect).toMatch(/^\/termin\/buchung\/[A-Za-z0-9_-]+\?gebucht$/);
		const [slot] = await listAppointmentSlots(db, 'a', id);
		expect(slot).toMatchObject({
			free: 0,
			booked: [{ name: 'Anna Weber', email: null, phone: null }]
		});
		expect(await run(actions.default, { params: { code }, form })).toMatchObject({ fail: 409 });
		const token = booked.redirect.split('/')[3].split('?')[0];
		expect(await run(ownActions.cancel, { params: { token } })).toEqual({
			data: { cancelled: true }
		});
		expect((await listAppointmentSlots(db, 'a', id))[0].free).toBe(1);
	});

	it('books a slot without leaking other guests, serves ICS, moves and cancels cleanly', async () => {
		const log = vi.spyOn(console, 'info').mockImplementation(() => {});
		const { code, slots } = await offer();
		const params = { code };

		const page = await run(load, { params });
		expect(page).toMatchObject({
			data: {
				state: 'open',
				title: 'Rauchwarnmelderprüfung',
				address: 'Lindenstraße 4, 10115 Berlin',
				contact: 'vermieter@example.org',
				slots: [
					{ id: slots[0].id, label: 'Di., 17.11.2026, 09:00–09:15 Uhr', free: 1 },
					{ id: slots[1].id, label: 'Di., 17.11.2026, 09:15–09:30 Uhr', free: 1 }
				]
			}
		});

		const booked = (await run(actions.default, {
			params,
			form: {
				slotId: slots[0].id,
				firstName: 'Anna',
				lastName: 'Weber',
				email: 'anna@example.org',
				note: '2. OG links'
			}
		})) as { redirect: string };
		expect(booked.redirect).toMatch(/^\/termin\/buchung\/[A-Za-z0-9_-]+\?gebucht$/);

		// Taken slot and duplicate booking return 409; guest name never appears on public load.
		expect(
			await run(actions.default, {
				params,
				form: { slotId: slots[0].id, firstName: 'Ben', lastName: 'Klein', phone: '0170 12345' }
			})
		).toMatchObject({ fail: 409, data: { errors: { slotId: expect.any(String) } } });
		expect(
			await run(actions.default, {
				params,
				form: {
					slotId: slots[1].id,
					firstName: 'Anna',
					lastName: 'Weber',
					email: 'anna@example.org'
				}
			})
		).toMatchObject({ fail: 409, data: { errors: { slotId: expect.any(String) } } });

		expect(log.mock.calls).toEqual([
			['[appointment_booking] rejected', 'full'],
			['[appointment_booking] rejected', 'booked']
		]);
		const after = await run(load, { params });
		expect(JSON.stringify(after)).not.toContain('Weber');
		expect(after).toMatchObject({ data: { slots: [{ free: 0 }, { free: 1 }] } });

		const own = { token: booked.redirect.split('/')[3].split('?')[0] };
		expect(await run(ownLoad, { params: own, url: booked.redirect })).toMatchObject({
			data: {
				state: 'open',
				booked: true,
				title: 'Rauchwarnmelderprüfung',
				note: '2. OG links',
				slot: 'Di., 17.11.2026, 09:00–09:15 Uhr',
				slots: [{ id: slots[1].id }]
			}
		});

		const file = (await calendar(routeEvent(db, { user: null, params: own }) as never)) as Response;
		expect(file.headers.get('content-type')).toContain('text/calendar');
		const ics = await file.text();
		expect(ics).toContain('DTSTART:20261117T090000');
		expect(ics).toContain('SUMMARY:Rauchwarnmelderprüfung');

		// Move: missing/empty slotId -> 400, unknown slotId -> 409, full slot -> 409, valid -> redirect.
		expect(await run(ownActions.move, { params: own, form: {} })).toMatchObject({ fail: 400 });
		expect(await run(ownActions.move, { params: own, form: { slotId: '' } })).toMatchObject({
			fail: 400
		});
		expect(
			await run(ownActions.move, { params: own, form: { slotId: 'nonexistent' } })
		).toMatchObject({ fail: 409 });

		// Fill slots[1] with a second guest, verify move returns 'full' (409), then cancel second guest.
		const second = (await run(actions.default, {
			params,
			form: { slotId: slots[1].id, firstName: 'Ben', lastName: 'Klein', phone: '0170 12345' }
		})) as { redirect: string };
		const secondToken = second.redirect.split('/')[3].split('?')[0];
		expect(
			await run(ownActions.move, { params: own, form: { slotId: slots[1].id } })
		).toMatchObject({ fail: 409, data: { error: expect.stringContaining('vergeben') } });
		expect(await run(ownActions.cancel, { params: { token: secondToken } })).toEqual({
			data: { cancelled: true }
		});

		expect(await run(ownActions.move, { params: own, form: { slotId: slots[1].id } })).toEqual({
			redirect: `/termin/buchung/${own.token}?verlegt`
		});
		expect(
			await run(ownLoad, { params: own, url: `/termin/buchung/${own.token}?verlegt` })
		).toMatchObject({
			data: {
				state: 'open',
				booked: false,
				moved: true,
				slot: 'Di., 17.11.2026, 09:15–09:30 Uhr'
			}
		});

		// Past move fails cleanly.
		vi.setSystemTime(new Date('2026-11-17T08:05:00Z')); // 09:05 Berlin
		expect(
			await run(ownActions.move, { params: own, form: { slotId: slots[0].id } })
		).toMatchObject({
			fail: 409,
			data: { error: expect.stringContaining('begonnen') }
		});

		// Cancel works once and invalidates the token.
		expect(await run(ownActions.cancel, { params: own })).toEqual({ data: { cancelled: true } });
		expect(await run(ownActions.cancel, { params: own })).toMatchObject({
			fail: 400,
			data: { invalid: true }
		});
	});
});
