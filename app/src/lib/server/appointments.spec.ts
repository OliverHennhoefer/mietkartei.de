import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PDFDocument } from 'pdf-lib';
import { calendarEvent } from '../domain/appointments';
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
	resetAppointmentNoticeText,
	revokeAppointmentLink,
	updateAppointment,
	updateAppointmentNoticeText
} from './appointments';
import type { Database } from './db';
import { appointmentBookings, auditLog } from './db/schema';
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

		// Closed appointments reject further edits, notice updates, link actions and slot additions.
		expect(
			await updateAppointment(db, contextA, appointment.id, {
				title: 'Spät',
				propertyId: null,
				contact: null,
				note: null
			})
		).toBe('closed');
		expect(
			await updateAppointmentNoticeText(db, contextA, appointment.id, ['Text'])
		).toBeUndefined();
		expect(await revokeAppointmentLink(db, contextA, appointment.id)).toBe(false);
		expect(await createAppointmentLink(db, contextA, appointment.id)).toBeUndefined();
		expect(
			await addAppointmentSlots(db, contextA, appointment.id, block({ date: '2026-11-18' }))
		).toBeUndefined();

		expect(await deleteAppointment(db, contextA, appointment.id)).toBe(true);
		expect(await listAppointments(db, 'a')).toHaveLength(0);
		expect(await integrityProblems(db)).toEqual([]);
	});

	it('skips duplicate slot times and refuses to delete a booked slot without orphaning bookings', async () => {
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

		// Booked slot and booking stay intact and visible.
		const remaining = await listAppointmentSlots(db, 'a', appointment.id);
		expect(remaining[0].booked).toHaveLength(1);
		expect(await integrityProblems(db)).toEqual([]);
	});
});

describe('public booking, move, cancel, privacy and calendar', () => {
	it('books a slot, prevents email/phone duplicates and enforces capacity under concurrency', async () => {
		const { appointment, code, slots } = await setupAppointment();
		const page = await appointmentByCode(db, code);
		expect(page?.appointment.title).toBe('Rauchwarnmelderprüfung 2026');
		expect(page?.slots).toHaveLength(3);

		const first = await bookAppointment(db, code, guest(slots[0].id, { phone: '0170 123456' }));
		expect(first.ok).toBe(true);

		// Same person cannot book twice by email or normalized phone number.
		expect(
			await bookAppointment(db, code, guest(slots[1].id, { email: 'ANNA@example.org' }))
		).toEqual({ ok: false, reason: 'booked' });
		expect(
			await bookAppointment(db, code, guest(slots[1].id, { email: null, phone: '0170-123456' }))
		).toEqual({ ok: false, reason: 'booked' });

		// Two concurrent guests racing for the last seat of slot 1: only one wins.
		const [r1, r2] = await Promise.all([
			bookAppointment(db, code, guest(slots[1].id, { firstName: 'Ben' })),
			bookAppointment(db, code, guest(slots[1].id, { firstName: 'Clara' }))
		]);
		expect([r1.ok, r2.ok].sort()).toEqual([false, true]);
		const loser = r1.ok ? r2 : r1;
		expect(loser).toEqual({ ok: false, reason: 'full' });

		const rows = await listAppointmentSlots(db, 'a', appointment.id);
		expect(rows[0].free).toBe(0);
		expect(rows[0].booked[0]).toMatchObject({ name: 'Anna Weber', note: '2. OG links' });
		expect(rows[1].booked).toHaveLength(1);
	});

	it('lets a guest view, export ICS, move and cancel without leaving PII behind', async () => {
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
		expect(ics).toContain('vermieter@example.org');

		expect(await moveAppointmentBooking(db, booked.token, slots[2].id)).toEqual({ ok: true });
		const moved = await appointmentBookingByToken(db, booked.token);
		expect(moved?.slot?.id).toBe(slots[2].id);

		// Cancelling deletes the booking row immediately and leaves no guest PII in audit_log.
		expect(await cancelAppointmentBooking(db, booked.token)).toBe(true);
		expect(await appointmentBookingByToken(db, booked.token)).toBeUndefined();
		const rowsLeft = await db
			.select()
			.from(appointmentBookings)
			.where(eq(appointmentBookings.appointmentId, appointment.id));
		expect(rowsLeft).toHaveLength(0);
		const logs = await db
			.select({ summary: auditLog.summary })
			.from(auditLog)
			.where(eq(auditLog.accountId, 'a'));
		expect(logs.every((row) => !row.summary.includes('Anna Weber'))).toBe(true);

		const after = await listAppointmentSlots(db, 'a', appointment.id);
		expect(after.every((slot) => slot.free === 1)).toBe(true);
	});

	it('handles landlord cancellation, link rotation/revocation and move refusals cleanly', async () => {
		const { appointment, code, slots } = await setupAppointment();
		const booked = await bookAppointment(db, code, guest(slots[0].id));
		if (!booked.ok) throw new Error('expected booking');

		// Revoking link keeps the booked page readable, but disallows moving.
		expect(await revokeAppointmentLink(db, contextA, appointment.id)).toBe(true);
		expect(await appointmentByCode(db, code)).toBeUndefined();
		const whileLocked = await appointmentBookingByToken(db, booked.token);
		expect(whileLocked?.slots).toEqual([]);
		expect(await moveAppointmentBooking(db, booked.token, slots[1].id)).toEqual({
			ok: false,
			reason: 'full'
		});

		const rotated = await createAppointmentLink(db, contextA, appointment.id);
		expect(rotated).toBeTruthy();
		expect(rotated).not.toBe(code);
		expect(await appointmentByCode(db, rotated!)).toBeTruthy();

		// Past slot is rejected on book and move.
		const later = new Date('2026-11-17T08:05:00Z'); // 09:05 Berlin: 09:00 slot has started
		expect(
			await bookAppointment(db, rotated!, guest(slots[0].id, { firstName: 'Eva' }), later)
		).toEqual({
			ok: false,
			reason: 'past'
		});

		// Landlord cancels booking: deletes row and frees slot.
		const before = await listAppointmentSlots(db, 'a', appointment.id);
		const bookingId = before[0].booked[0].id;
		expect(await cancelBookingByLandlord(db, contextA, appointment.id, bookingId)).toBe(true);
		expect(await appointmentBookingByToken(db, booked.token)).toBeUndefined();
	});

	it('handles ICS midnight wraparound, bare CR escaping and RFC 5545 75-octet folding', () => {
		const ics = calendarEvent({
			prodId: '-//mietkartei//Terminvergabe//DE',
			uid: 'test-midnight@mietkartei',
			summary: 'Nachtkontrolle',
			description: `Zeile 1\rZeile 2; mit, Komma\\und ${'ä'.repeat(50)}`,
			startsAt: '2026-11-17T23:45',
			minutes: 30,
			now
		});
		expect(ics).toContain('DTSTART:20261117T234500');
		expect(ics).toContain('DTEND:20261118T001500');
		// No bare CR outside CRLF line endings.
		expect(ics.replaceAll('\r\n', '')).not.toContain('\r');
		// Every physical line obeys the 75-octet RFC 5545 limit.
		const encoder = new TextEncoder();
		for (const line of ics.trimEnd().split('\r\n')) {
			expect(encoder.encode(line).length).toBeLessThanOrEqual(75);
		}
	});
});

describe('editable Aushang notice with QR code', () => {
	it('uses the given date, persists edited text, resets to default and renders a valid PDF', async () => {
		const { appointment, code } = await setupAppointment();
		const origin = 'https://app.mietkartei.de';
		const customDate = new Date('2026-11-16T10:00:00Z');

		const initial = await appointmentNoticeLetter(db, 'a', appointment.id, origin, customDate);
		expect(initial).toBeDefined();
		expect(initial!.letter.subject).toBe('Rauchwarnmelderprüfung 2026');
		expect(initial!.letter.date).toContain('16.11.2026');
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

		const updated = await appointmentNoticeLetter(db, 'a', appointment.id, origin, customDate);
		expect(
			updated!.letter.blocks?.filter((item) => 'paragraph' in item).map((item) => item.paragraph)
		).toEqual([
			'Liebe Hausgemeinschaft,',
			'bitte buchen Sie Ihren Wunschtermin bis Freitag über den QR-Code.'
		]);

		const pdfBytes = await renderLetter(updated!.letter);
		const doc = await PDFDocument.load(pdfBytes);
		expect(doc.getPageCount()).toBe(1);

		// Reset restores auto-generated default paragraphs.
		expect(await resetAppointmentNoticeText(db, contextA, appointment.id)).toBe(true);
		const reset = await appointmentNoticeLetter(db, 'a', appointment.id, origin, customDate);
		expect(reset!.letter.blocks?.filter((item) => 'paragraph' in item)[0]?.paragraph).toBe(
			'Sehr geehrte Bewohnerinnen und Bewohner,'
		);
	});
});
