import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ApiCaller } from '../api-keys';
import {
	appointmentPath,
	bookAppointment,
	closeAppointment,
	createAppointment,
	getAppointment,
	listAppointmentSlots,
	revokeAppointmentLink
} from '../appointments';
import type { Database } from '../db';
import { contextA, contextB, ownerA, seedUnit, testDatabase } from '../testing';
import { listTools } from './mcp';
import { operationByName } from './operations';
import { runOperation } from './request';

let db: Database;
const origin = 'https://verwaltung.example.org';
const writer: ApiCaller = { user: ownerA, scope: 'write', keyId: 'key-a' };
const reader: ApiCaller = { ...writer, scope: 'read' };
const block = { date: '2027-01-12', from: '09:00', to: '09:30', minutes: 15, capacity: 2 };
const call = (name: string, input: Record<string, unknown> = {}, caller = writer) =>
	runOperation(db, caller, operationByName.get(name)!, input, false, undefined, origin);

beforeEach(async () => {
	db = await testDatabase();
	vi.useFakeTimers({ toFake: ['Date'] });
	vi.setSystemTime(new Date('2027-01-11T12:00:00Z'));
});

afterEach(() => {
	vi.useRealTimers();
});

async function create(propertyId?: string) {
	const result = await call('create_appointment', {
		title: 'Heizungswartung',
		propertyId,
		contact: 'haus@example.org',
		note: 'Zugang freihalten'
	});
	expect(result).toEqual({ ok: true, id: expect.any(String) });
	return (result as { id: string }).id;
}

describe('Terminvergabe tools', () => {
	it('shows occupancy by default and offers guest data and the public URL separately', async () => {
		const { propertyId } = await seedUnit(db, 'a');
		const id = await create(propertyId);
		expect(await call('add_appointment_slots', { id, ...block })).toMatchObject({ slotsAdded: 2 });
		expect(await call('add_appointment_slots', { id, ...block })).toMatchObject({ slotsAdded: 0 });
		const code = (await getAppointment(db, 'a', id))!.bookingCode!;
		const [slot] = await listAppointmentSlots(db, 'a', id);
		const guest = await bookAppointment(db, code, {
			slotId: slot.id,
			firstName: 'Anna',
			lastName: 'Weber',
			email: 'anna@example.org',
			phone: null,
			note: 'OG'
		});
		if (!guest.ok) throw new Error(guest.reason);

		await create();
		expect(await call('list_appointments', { propertyId }, reader)).toEqual([
			{
				id,
				title: 'Heizungswartung',
				property: { id: propertyId, name: 'Haus' },
				slotCount: 2,
				bookingCount: 1,
				freeCount: 3,
				linkActive: true,
				linkExpired: false,
				closedAt: null
			}
		]);
		const detail = await call('get_appointment', { id }, reader);
		expect(detail).toMatchObject({
			contact: 'haus@example.org',
			note: 'Zugang freihalten',
			slots: [
				{
					id: slot.id,
					startsAt: '2027-01-12T09:00',
					capacity: 2,
					minutes: 15,
					free: 1,
					past: false,
					bookingCount: 1
				},
				{ startsAt: '2027-01-12T09:15', free: 2, bookingCount: 0 }
			]
		});
		expect(JSON.stringify(detail)).not.toMatch(/bookingCode|bookingUrl|booked|Weber|anna@/);
		const guests = await call('get_appointment', { id, includeBookings: true }, reader);
		expect(guests).toMatchObject({
			slots: [
				{ booked: [{ name: 'Anna Weber', email: 'anna@example.org', note: 'OG' }] },
				{ booked: [] }
			]
		});
		expect(JSON.stringify(guests)).not.toMatch(/bookingCode|bookingUrl|tokenHash|accountId/);
		expect(JSON.stringify(guests)).not.toContain(guest.token);
		const link = await call('get_appointment', { id, includeBookingUrl: true }, reader);
		expect(link).toMatchObject({ bookingUrl: origin + appointmentPath(code) });
		expect(JSON.stringify(link)).not.toMatch(/bookingCode|booked|Weber/);
	});

	it('respects expiry, revocation and closure even when filtering by day', async () => {
		const id = await create();
		await call('add_appointment_slots', { id, ...block });
		const readLink = () =>
			call('get_appointment', { id, date: '2027-01-13', includeBookingUrl: true });
		vi.setSystemTime(new Date('2027-01-12T08:30:00Z'));
		expect(await readLink()).toMatchObject({
			slots: [],
			linkActive: false,
			linkExpired: true,
			bookingUrl: null
		});
		expect(await call('add_appointment_slots', { id, ...block, date: '2027-01-13' })).toMatchObject(
			{ slotsAdded: 2, linkRotated: true }
		);
		expect(await readLink()).toMatchObject({
			slots: [{ startsAt: '2027-01-13T09:00' }, { startsAt: '2027-01-13T09:15' }],
			linkActive: true,
			bookingUrl: expect.any(String)
		});
		await revokeAppointmentLink(db, contextA, id);
		expect(await readLink()).toMatchObject({
			linkActive: false,
			linkExpired: false,
			bookingUrl: null
		});
		await closeAppointment(db, contextA, id);
		expect(await readLink()).toMatchObject({ closedAt: '2027-01-12', bookingUrl: null });
		await expect(call('add_appointment_slots', { id, ...block })).rejects.toMatchObject({
			status: 404
		});
	});

	it('keeps read keys read-only and refuses invalid blocks and cross-account references', async () => {
		const names = listTools(reader).map((tool) => tool.name);
		expect(names).toEqual(expect.arrayContaining(['list_appointments', 'get_appointment']));
		for (const name of ['create_appointment', 'add_appointment_slots']) {
			expect(names).not.toContain(name);
			await expect(call(name, {}, reader)).rejects.toMatchObject({ status: 403 });
		}
		const { propertyId } = await seedUnit(db, 'b');
		await expect(
			call('create_appointment', { title: 'Wartung', propertyId })
		).rejects.toMatchObject({ status: 400 });
		const foreign = await createAppointment(db, contextB, {
			title: 'Fremd',
			propertyId,
			contact: null,
			note: null
		});
		if (!foreign.ok) throw new Error(foreign.reason);
		expect(await call('list_appointments')).toEqual([]);
		await expect(
			call('get_appointment', { id: foreign.id, includeBookings: true, includeBookingUrl: true })
		).rejects.toMatchObject({ status: 404 });
		await expect(call('add_appointment_slots', { id: foreign.id, ...block })).rejects.toMatchObject(
			{ status: 404 }
		);
		const id = await create();
		await expect(call('add_appointment_slots', { id, ...block, minutes: 4 })).rejects.toMatchObject(
			{ status: 400 }
		);
		await expect(
			call('add_appointment_slots', { id, ...block, from: '10:00' })
		).rejects.toMatchObject({ status: 400 });
		expect(await listAppointmentSlots(db, 'a', id)).toEqual([]);
	});
});
