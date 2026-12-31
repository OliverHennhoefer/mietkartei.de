import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ApiCaller } from '../api-keys';
import {
	appointmentBookingByToken,
	appointmentByCode,
	appointmentPath,
	bookAppointment,
	closeAppointment,
	createAppointment,
	getAppointment,
	listAppointmentSlots,
	revokeAppointmentLink
} from '../appointments';
import type { Database } from '../db';
import { appointmentBookings, appointmentSlots, auditLog } from '../db/schema';
import { contextA, contextB, ownerA, seedUnit, testDatabase } from '../testing';
import { handleMessage, listTools } from './mcp';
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

async function bookedSchedule() {
	const id = await create();
	await call('add_appointment_slots', { id, ...block });
	const code = (await getAppointment(db, 'a', id))!.bookingCode!;
	const [slot] = await listAppointmentSlots(db, 'a', id);
	const booking = await bookAppointment(db, code, {
		slotId: slot.id,
		firstName: 'Anna',
		lastName: 'Weber',
		email: 'anna@example.org',
		phone: null,
		note: null
	});
	if (!booking.ok) throw new Error(booking.reason);
	const detail = (await call('get_appointment', { id, includeBookings: true })) as {
		slots: { booked: { id: string }[] }[];
	};
	return {
		id,
		code,
		token: booking.token,
		slotId: slot.id,
		bookingId: detail.slots[0].booked[0].id
	};
}

describe('Terminvergabe tools', () => {
	it('patches public fields, checks the property and only clears values explicitly', async () => {
		const { propertyId } = await seedUnit(db, 'a');
		const id = await create(propertyId);
		await call('update_appointment', { id, title: 'Wartung', note: ' ' });
		expect(await call('get_appointment', { id })).toMatchObject({
			title: 'Wartung',
			property: { id: propertyId },
			note: 'Zugang freihalten',
			contact: 'haus@example.org'
		});
		const other = await seedUnit(db, 'b');
		await expect(
			call('update_appointment', { id, propertyId: other.propertyId })
		).rejects.toMatchObject({ status: 400 });
		await expect(
			call('update_appointment', { id, propertyId, clearProperty: true })
		).rejects.toMatchObject({ code: 'invalid_input' });
		await call('update_appointment', {
			id,
			clearProperty: true,
			clearContact: true,
			clearNote: true
		});
		expect(await call('get_appointment', { id })).toMatchObject({
			title: 'Wartung',
			property: null,
			contact: null,
			note: null
		});
		await call('update_appointment', { id, propertyId, contact: 'Rathaus', note: 'Raum 2' });
		expect(await call('get_appointment', { id })).toMatchObject({
			property: { id: propertyId },
			contact: 'Rathaus',
			note: 'Raum 2'
		});
	});

	it('plans several days through MCP, avoids existing slots and rotates an expired link', async () => {
		const id = await create();
		await call('add_appointment_slots', { id, ...block });
		const plan = {
			id,
			minutes: 15,
			capacity: 3,
			windows: [
				{ date: block.date, from: '09:15', to: '09:45' },
				{ date: '2027-01-13', from: '10:00', to: '10:30' }
			]
		};
		const reply = await handleMessage(db, writer, {
			jsonrpc: '2.0',
			id: 1,
			method: 'tools/call',
			params: { name: 'plan_appointment_slots', arguments: plan }
		});
		expect(reply).toMatchObject({
			result: { structuredContent: { slotsAdded: 3, addedDays: 2, linkRotated: false } }
		});
		expect(await call('plan_appointment_slots', plan)).toMatchObject({
			slotsAdded: 0,
			addedDays: 0
		});
		await expect(
			call('plan_appointment_slots', { ...plan, windows: [plan.windows[0], plan.windows[0]] })
		).rejects.toMatchObject({ status: 400 });
		await expect(call('plan_appointment_slots', { ...plan, minutes: 6 })).rejects.toMatchObject({
			status: 400
		});
		expect(await listAppointmentSlots(db, 'a', id)).toHaveLength(5);
		vi.setSystemTime(new Date('2027-01-14T12:00:00Z'));
		expect(
			await call('plan_appointment_slots', {
				...plan,
				windows: [{ ...plan.windows[1], date: '2027-01-15' }]
			})
		).toMatchObject({ slotsAdded: 2, addedDays: 1, linkRotated: true });
	});

	it('requires the correct booking and schedule, then frees the place and erases guest details', async () => {
		const { id, slotId, bookingId, token } = await bookedSchedule();
		const other = await create();
		await expect(call('delete_appointment_slot', { id: other, slotId })).rejects.toMatchObject({
			status: 404
		});
		await expect(call('delete_appointment_slot', { id, slotId })).rejects.toMatchObject({
			status: 409
		});
		await expect(
			call('cancel_appointment_booking', { id: other, bookingId })
		).rejects.toMatchObject({ status: 404 });
		expect(await appointmentBookingByToken(db, token)).toBeDefined();
		expect(await call('cancel_appointment_booking', { id, bookingId })).toEqual({
			id,
			ok: true,
			bookingCancelled: true
		});
		expect(await appointmentBookingByToken(db, token)).toBeUndefined();
		expect(await db.select().from(appointmentBookings)).toEqual([]);
		expect((await listAppointmentSlots(db, 'a', id))[0]).toMatchObject({ free: 2, booked: [] });
		expect(await call('delete_appointment_slot', { id, slotId })).toMatchObject({
			slotDeleted: true
		});
		expect(await listAppointmentSlots(db, 'a', id)).toHaveLength(1);
		const entries = await db.select().from(auditLog);
		expect(entries).toContainEqual(
			expect.objectContaining({ entityId: bookingId, userId: ownerA.id, action: 'delete' })
		);
		expect(JSON.stringify(entries)).not.toMatch(/Weber|anna@/);
	});

	it('revokes and renews only the public link, closes without erasing and deletes dependents', async () => {
		const { id, code, token } = await bookedSchedule();
		expect(await call('revoke_appointment_link', { id })).toMatchObject({ linkRevoked: true });
		expect(await call('revoke_appointment_link', { id })).toMatchObject({ linkRevoked: false });
		expect(await appointmentByCode(db, code)).toBeUndefined();
		expect(await appointmentBookingByToken(db, token)).toMatchObject({ slots: [] });
		expect(await call('rotate_appointment_link', { id })).toEqual({ id, ok: true });
		const next = (await getAppointment(db, 'a', id))!.bookingCode!;
		expect(next).not.toBe(code);
		expect(await call('get_appointment', { id, includeBookingUrl: true })).toMatchObject({
			bookingUrl: origin + appointmentPath(next)
		});
		expect((await appointmentBookingByToken(db, token))?.slots).toHaveLength(1);
		await call('rotate_appointment_link', { id });
		expect(await appointmentByCode(db, next)).toBeUndefined();
		await call('close_appointment', { id });
		expect(await appointmentBookingByToken(db, token)).toBeUndefined();
		expect((await listAppointmentSlots(db, 'a', id))[0].booked).toHaveLength(1);
		await expect(call('update_appointment', { id, title: 'Neu' })).rejects.toMatchObject({
			status: 409
		});
		await call('delete_appointment', { id });
		expect(await db.select().from(appointmentSlots)).toEqual([]);
		expect(await db.select().from(appointmentBookings)).toEqual([]);
		await expect(call('get_appointment', { id })).rejects.toMatchObject({ status: 404 });
	});

	it('edits only printable paragraphs, with a separate opt-in and a reset to generated text', async () => {
		const { id, code, token } = await bookedSchedule();
		const read = () => call('get_appointment', { id, includeNoticeText: true }, reader);
		const original = await read();
		expect(original).toMatchObject({
			hasCustomNotice: false,
			noticeText: expect.stringContaining('Heizungswartung')
		});
		expect(JSON.stringify(original)).not.toContain(appointmentPath(code));
		expect(JSON.stringify(original)).not.toContain(token);
		const text = 'Bitte vormerken.\n\nVielen Dank.';
		expect(
			await call('update_appointment_notice', { id, text: text.replaceAll('\n', '\r\n') })
		).toMatchObject({ noticeText: text });
		expect(await read()).toMatchObject({ noticeText: text, hasCustomNotice: true });
		expect(JSON.stringify(await call('get_appointment', { id }))).not.toContain('vormerken');
		await expect(
			call('update_appointment_notice', { id, text: 'x'.repeat(4001) })
		).rejects.toMatchObject({ status: 400 });
		expect(await call('reset_appointment_notice', { id })).toMatchObject({ noticeReset: true });
		expect(await call('reset_appointment_notice', { id })).toMatchObject({ noticeReset: false });
		expect(await read()).toEqual(original);
	});

	it('checks scopes and account ownership on every landlord action, and marks destructive tools', async () => {
		const foreign = await createAppointment(db, contextB, {
			title: 'Fremd',
			propertyId: null,
			note: null,
			contact: null
		});
		if (!foreign.ok) throw new Error(foreign.reason);
		const id = foreign.id;
		const actions = {
			update_appointment: { title: 'Neu' },
			plan_appointment_slots: {
				minutes: 15,
				capacity: 1,
				windows: [{ date: block.date, from: block.from, to: block.to }]
			},
			delete_appointment_slot: { slotId: 'slot' },
			cancel_appointment_booking: { bookingId: 'booking' },
			rotate_appointment_link: {},
			revoke_appointment_link: {},
			update_appointment_notice: { text: 'Neu' },
			reset_appointment_notice: {},
			close_appointment: {},
			delete_appointment: {}
		};
		const tools = listTools(writer);
		const readable = listTools(reader).map((tool) => tool.name);
		for (const [name, args] of Object.entries(actions)) {
			expect(readable).not.toContain(name);
			const destructiveHint = name !== 'plan_appointment_slots' && name !== 'update_appointment';
			expect(tools.find((tool) => tool.name === name)).toMatchObject({
				annotations: { readOnlyHint: false, destructiveHint }
			});
			await expect(call(name, { id, ...args }, reader)).rejects.toMatchObject({ status: 403 });
			await expect(call(name, { id, ...args })).rejects.toMatchObject({ status: 404 });
		}
		expect(tools.map((tool) => tool.name)).not.toContain('download_appointment_notice_pdf');
		await expect(call('download_appointment_notice_pdf', { id })).rejects.toMatchObject({
			status: 404
		});
	});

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
