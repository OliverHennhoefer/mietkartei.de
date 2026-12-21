import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PDFDocument } from 'pdf-lib';
import type { AppointmentBookingInput } from '../forms/appointments';
import {
	addAppointmentSlots,
	appointmentBookingByToken,
	appointmentBookingCalendar,
	appointmentByCode,
	appointmentNoticeLetter,
	bookAppointment,
	cancelAppointmentBooking,
	cancelBookingByLandlord,
	closeAppointment,
	createAppointment,
	createAppointmentLink,
	deleteAppointment,
	deleteAppointmentSlot,
	getAppointment,
	listAppointments,
	listAppointmentSlots,
	moveAppointmentBooking,
	revokeAppointmentLink,
	updateAppointment,
	updateAppointmentNoticeText
} from './appointments';
import type { Database } from './db';
import { renderLetter } from './pdf';
import { contextA, contextB, integrityProblems, seedUnit, testDatabase } from './testing';

let db: Database;
const now = new Date('2026-11-14T10:00:00Z');

beforeEach(async () => {
	db = await testDatabase();
	vi.useFakeTimers({ toFake: ['Date'] });
	vi.setSystemTime(now);
});

afterEach(() => {
	vi.useRealTimers();
});

const block = (overrides = {}) => ({
	date: '2026-11-17',
	from: '09:00',
	to: '09:45',
	minutes: 15,
	capacity: 1,
	...overrides
});

const guest = (
	slotId: string,
	overrides: Partial<AppointmentBookingInput> = {}
): AppointmentBookingInput => ({
	slotId,
	firstName: 'Anna',
	lastName: 'Weber',
	email: `${(overrides.firstName ?? 'Anna').toLowerCase()}@example.org`,
	phone: null,
	note: '2. OG links',
	...overrides
});

async function setupAppointment(withProperty = true) {
	const propertyId = withProperty ? (await seedUnit(db, 'a')).propertyId : null;
	const created = await createAppointment(db, contextA, {
		title: 'Rauchwarnmelderprüfung 2026',
		propertyId,
		contact: 'vermieter@example.org',
		note: 'Bitte Zugang zu allen Schlafräumen ermöglichen.'
	});
	if (!created.ok) throw new Error('no appointment');
	const appointment = (await getAppointment(db, 'a', created.id))!;
	await addAppointmentSlots(db, contextA, appointment.id, block());
	const slots = await listAppointmentSlots(db, 'a', appointment.id);
	return { appointment, code: appointment.bookingCode!, slots };
}

describe('appointments lifecycle & slots', () => {
	it('creates, updates, lists, closes and deletes a Terminvergabe cleanly', async () => {
		const { appointment } = await setupAppointment();
		expect(appointment.bookingCode).toBeTruthy();

		expect(
			await updateAppointment(db, contextA, appointment.id, {
				title: 'Rauchwarnmelderprüfung Herbst',
				propertyId: appointment.propertyId,
				contact: '0170 123456',
				note: null
			})
		).toBe('updated');

		// Account B cannot access or update Account A's Terminvergabe.
		expect(await getAppointment(db, 'b', appointment.id)).toBeUndefined();
		expect(
			await updateAppointment(db, contextB, appointment.id, {
				title: 'Fremd',
				propertyId: null,
				contact: null,
				note: null
			})
		).toBe('missing');

		const list = await listAppointments(db, 'a');
		expect(list).toHaveLength(1);
		expect(list[0]).toMatchObject({
			title: 'Rauchwarnmelderprüfung Herbst',
			slotCount: 3,
			bookingCount: 0,
			freeCount: 3
		});

		expect(await closeAppointment(db, contextA, appointment.id)).toBe(true);
		const closed = (await getAppointment(db, 'a', appointment.id))!;
		expect(closed.closedAt).toBeTruthy();
		expect(closed.bookingCode).toBeNull();

		expect(await deleteAppointment(db, contextA, appointment.id)).toBe(true);
		expect(await listAppointments(db, 'a')).toHaveLength(0);
		expect(await integrityProblems(db)).toEqual([]);
	});

	it('skips duplicate slot times and refuses to delete a booked slot', async () => {
		const { appointment, code, slots } = await setupAppointment(false);
		expect(slots.map((slot) => slot.startsAt)).toEqual([
			'2026-11-17T09:00',
			'2026-11-17T09:15',
			'2026-11-17T09:30'
		]);
		expect(await addAppointmentSlots(db, contextA, appointment.id, block({ to: '10:00' }))).toBe(1);

		const booked = await bookAppointment(db, code, guest(slots[0].id));
		expect(booked.ok).toBe(true);
		expect(await deleteAppointmentSlot(db, contextA, appointment.id, slots[0].id)).toBe('booked');
		expect(await deleteAppointmentSlot(db, contextA, appointment.id, slots[1].id)).toBe(true);
	});
});

describe('public booking, move, cancel and calendar', () => {
	it('books a slot, prevents double bookings and respects slot capacity', async () => {
		const { appointment, code, slots } = await setupAppointment();
		const page = await appointmentByCode(db, code);
		expect(page?.appointment.title).toBe('Rauchwarnmelderprüfung 2026');
		expect(page?.slots).toHaveLength(3);

		const first = await bookAppointment(db, code, guest(slots[0].id));
		expect(first.ok).toBe(true);

		// Same person cannot book twice by email.
		const duplicate = await bookAppointment(
			db,
			code,
			guest(slots[1].id, { email: 'ANNA@example.org' })
		);
		expect(duplicate).toEqual({ ok: false, reason: 'booked' });

		// Another person cannot take a full slot.
		const full = await bookAppointment(db, code, guest(slots[0].id, { firstName: 'Ben' }));
		expect(full).toEqual({ ok: false, reason: 'full' });

		const rows = await listAppointmentSlots(db, 'a', appointment.id);
		expect(rows[0].free).toBe(0);
		expect(rows[0].booked[0]).toMatchObject({ name: 'Anna Weber', note: '2. OG links' });
	});

	it('lets a guest view, export ICS, move and cancel their booking', async () => {
		const { appointment, code, slots } = await setupAppointment();
		const booked = await bookAppointment(db, code, guest(slots[0].id));
		if (!booked.ok) throw new Error('expected booking');

		const own = await appointmentBookingByToken(db, booked.token);
		expect(own?.slot?.id).toBe(slots[0].id);
		expect(own?.slots.map((slot) => slot.id)).toEqual([slots[1].id, slots[2].id]);

		const ics = appointmentBookingCalendar(own!, now);
		expect(ics).toContain('SUMMARY:Rauchwarnmelderprüfung 2026');
		expect(ics).toContain('DTSTART:20261117T090000');
		expect(ics).toContain('DTEND:20261117T091500');

		expect(await moveAppointmentBooking(db, booked.token, slots[2].id)).toEqual({ ok: true });
		const moved = await appointmentBookingByToken(db, booked.token);
		expect(moved?.slot?.id).toBe(slots[2].id);

		expect(await cancelAppointmentBooking(db, booked.token)).toBe(true);
		expect(await appointmentBookingByToken(db, booked.token)).toBeUndefined();
		const after = await listAppointmentSlots(db, 'a', appointment.id);
		expect(after.every((slot) => slot.free === 1)).toBe(true);
	});

	it('lets the landlord cancel a booking and rotate or revoke the link', async () => {
		const { appointment, code, slots } = await setupAppointment();
		const booked = await bookAppointment(db, code, guest(slots[0].id));
		if (!booked.ok) throw new Error('expected booking');

		const before = await listAppointmentSlots(db, 'a', appointment.id);
		const bookingId = before[0].booked[0].id;
		expect(await cancelBookingByLandlord(db, contextA, appointment.id, bookingId)).toBe(true);
		expect(await appointmentBookingByToken(db, booked.token)).toBeUndefined();

		const rotated = await createAppointmentLink(db, contextA, appointment.id);
		expect(rotated).toBeTruthy();
		expect(rotated).not.toBe(code);
		expect(await appointmentByCode(db, code)).toBeUndefined();
		expect(await appointmentByCode(db, rotated!)).toBeTruthy();

		expect(await revokeAppointmentLink(db, contextA, appointment.id)).toBe(true);
		expect(await appointmentByCode(db, rotated!)).toBeUndefined();
	});
});

describe('editable Aushang notice with QR code', () => {
	it('builds a printable PDF with QR code and persists edited notice paragraphs', async () => {
		const { appointment, code } = await setupAppointment();
		const origin = 'https://app.mietkartei.de';

		const initial = await appointmentNoticeLetter(db, 'a', appointment.id, origin, now);
		expect(initial).toBeDefined();
		expect(initial!.letter.subject).toBe('Rauchwarnmelderprüfung 2026');
		const qrBlock = initial!.letter.blocks?.find((item) => 'qrCode' in item);
		expect(qrBlock && 'qrCode' in qrBlock ? qrBlock.qrCode.payload : '').toBe(
			`${origin}/termin/${code}`
		);

		const saved = await updateAppointmentNoticeText(db, contextA, appointment.id, [
			'Liebe Hausgemeinschaft,',
			'bitte buchen Sie Ihren Wunschtermin bis Freitag über den QR-Code.'
		]);
		expect(saved).toEqual({
			ok: true,
			text: 'Liebe Hausgemeinschaft,\n\nbitte buchen Sie Ihren Wunschtermin bis Freitag über den QR-Code.'
		});

		const updated = await appointmentNoticeLetter(db, 'a', appointment.id, origin, now);
		expect(
			updated!.letter.blocks?.filter((item) => 'paragraph' in item).map((item) => item.paragraph)
		).toEqual([
			'Liebe Hausgemeinschaft,',
			'bitte buchen Sie Ihren Wunschtermin bis Freitag über den QR-Code.'
		]);

		const pdfBytes = await renderLetter(updated!.letter);
		const doc = await PDFDocument.load(pdfBytes);
		expect(doc.getPageCount()).toBe(1);
	});
});
