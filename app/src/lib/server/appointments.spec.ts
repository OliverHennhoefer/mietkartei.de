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
	appointmentPath,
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
	upcomingAppointmentDays,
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
	it('groups remaining bookings by schedule and day without creating tasks or loading guest details', async () => {
		const { appointment, code, slots } = await setupAppointment();
		await addAppointmentSlots(
			db,
			contextA,
			appointment.id,
			block({ date: '2026-11-18', capacity: 2 })
		);
		const [, , , next] = await listAppointmentSlots(db, 'a', appointment.id);
		const first = await bookAppointment(db, code, guest(slots[0].id));
		const second = await bookAppointment(db, code, guest(slots[2].id, { firstName: 'Ben' }));
		const third = await bookAppointment(db, code, guest(next.id, { email: null, phone: null }));
		if (!first.ok || !second.ok || !third.ok) throw new Error('expected three bookings');
		const remaining = (minute: string) => upcomingAppointmentDays(db, 'a', minute);
		const morning = '2026-11-17T09:10';
		const schedule = {
			id: appointment.id,
			title: appointment.title,
			propertyId: appointment.propertyId
		};
		const today = { ...schedule, day: '2026-11-17', from: '09:00', to: '09:45', bookings: 2 };
		const tomorrow = { ...schedule, day: '2026-11-18', from: '09:00', to: '09:15', bookings: 1 };
		expect(await upcomingAppointmentDays(db, 'b', morning)).toEqual([]);
		expect(await remaining('2026-11-15T12:00')).toEqual([]);
		expect(await remaining('2026-11-16T12:00')).toEqual([today]);
		expect(await remaining(morning)).toEqual([today, tomorrow]);
		expect(await remaining('2026-11-17T09:15')).toEqual([
			{ ...today, from: '09:30', bookings: 1 },
			tomorrow
		]);
		expect(await remaining('2026-11-17T09:45')).toEqual([tomorrow]);

		expect(await moveAppointmentBooking(db, second.token, next.id)).toEqual({ ok: true });
		expect(await cancelAppointmentBooking(db, first.token)).toBe(true);
		await revokeAppointmentLink(db, contextA, appointment.id);
		expect(await remaining(morning)).toEqual([{ ...tomorrow, bookings: 2 }]);
		await closeAppointment(db, contextA, appointment.id);
		expect(await remaining(morning)).toEqual([]);
	});

	it('keeps the latest end time when overlapping slots end earlier', async () => {
		const { appointment, code } = await setupAppointment(false);
		await addAppointmentSlots(
			db,
			contextA,
			appointment.id,
			block({ date: '2026-11-18', from: '09:00', to: '10:00', minutes: 60 })
		);
		await addAppointmentSlots(
			db,
			contextA,
			appointment.id,
			block({ date: '2026-11-18', from: '09:15', to: '09:30', minutes: 15 })
		);
		const slots = (await listAppointmentSlots(db, 'a', appointment.id)).filter((slot) =>
			slot.startsAt.startsWith('2026-11-18')
		);
		const longSlot = await bookAppointment(db, code, guest(slots[0].id));
		const innerSlot = await bookAppointment(
			db,
			code,
			guest(slots[1].id, { firstName: 'Ben', email: null })
		);
		if (!longSlot.ok || !innerSlot.ok) throw new Error('expected two bookings');
		expect(await upcomingAppointmentDays(db, 'a', '2026-11-18T08:00')).toEqual([
			{
				id: appointment.id,
				title: appointment.title,
				propertyId: null,
				day: '2026-11-18',
				from: '09:00',
				to: '10:00',
				bookings: 2
			}
		]);
	});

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
		expect(await addAppointmentSlots(db, contextA, appointment.id, block({ to: '10:00' }))).toEqual(
			{
				added: 1,
				linkRotated: false
			}
		);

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
	it('lets twelve households use one code independently, including guests without contacts', async () => {
		const { appointment, code } = await setupAppointment();
		await addAppointmentSlots(db, contextA, appointment.id, block({ from: '09:45', to: '12:00' }));
		const slots = await listAppointmentSlots(db, 'a', appointment.id);
		const results = await Promise.all(
			slots.map(({ id }, i) =>
				bookAppointment(db, code, guest(id, { email: i < 2 ? null : `guest${i}@example.org` }))
			)
		);
		const tokens = results.flatMap((result) => (result.ok ? [result.token] : []));
		expect(new Set(tokens).size).toBe(12);
		expect((await getAppointment(db, 'a', appointment.id))?.bookingCode).toBe(code);
	});

	it.each([
		[{ email: 'anna@example.org' }, { email: 'ANNA@example.org' }],
		[
			{ email: null, phone: '0170 (12) 34-56' },
			{ email: 'ben@example.org', phone: '0170/123456' }
		]
	])('accepts one simultaneous booking per contact across slots: %o and %o', async (a, b) => {
		const { appointment, code, slots } = await setupAppointment();
		const results = await Promise.all([
			bookAppointment(db, code, guest(slots[0].id, a)),
			bookAppointment(db, code, guest(slots[1].id, b))
		]);
		expect(results.filter((result) => !result.ok)).toEqual([{ ok: false, reason: 'booked' }]);
		expect(await db.select().from(appointmentBookings)).toHaveLength(1);
		expect(
			await db.select().from(auditLog).where(eq(auditLog.entity, 'appointment_booking'))
		).toHaveLength(1);
		expect((await getAppointment(db, 'a', appointment.id))?.bookingCode).toBe(code);

		const winner = results.find((result) => result.ok)!;
		expect(await cancelAppointmentBooking(db, winner.token)).toBe(true);
		expect((await bookAppointment(db, code, guest(slots[2].id, b))).ok).toBe(true);
	});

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

describe('expiry of the public notice', () => {
	it('expires at the latest end in Berlin, including overlapping slots, without closing or deleting anything', async () => {
		const { appointment, code, slots } = await setupAppointment();
		// This slot starts earlier than the 09:30 one, but ends later at 10:00.
		await addAppointmentSlots(
			db,
			contextA,
			appointment.id,
			block({ from: '08:00', to: '10:00', minutes: 120 })
		);
		const booked = await bookAppointment(db, code, guest(slots[0].id));
		if (!booked.ok) throw new Error('expected booking');
		const before = await listAppointmentSlots(db, 'a', appointment.id);
		const lastMinute = new Date('2026-11-17T08:59:59Z');
		const end = new Date('2026-11-17T09:00:00Z');
		expect((await appointmentByCode(db, code, lastMinute))?.slots).toEqual([]);
		expect(await appointmentByCode(db, code, end)).toBeUndefined();
		expect(await bookAppointment(db, code, guest(slots[1].id), end)).toEqual({
			ok: false,
			reason: 'invalid'
		});
		expect((await listAppointments(db, 'a', end))[0]).toMatchObject({
			linkExpired: true,
			bookingCount: 1,
			closedAt: null
		});
		const letter = await appointmentNoticeLetter(
			db,
			'a',
			appointment.id,
			'https://example.org',
			end
		);
		expect(letter?.letter.blocks?.some((block) => 'qrCode' in block)).toBe(false);
		expect((await appointmentBookingByToken(db, booked.token, end))?.slot?.id).toBe(slots[0].id);
		expect(await getAppointment(db, 'a', appointment.id)).toEqual(appointment);
		expect(await listAppointmentSlots(db, 'a', appointment.id)).toEqual(before);
		expect(await integrityProblems(db)).toEqual([]);
	});

	it('keeps printed codes when extending an active offer, never revives expired or locked links', async () => {
		const { appointment, code } = await setupAppointment();
		vi.setSystemTime(new Date('2026-11-17T08:44:59Z'));
		expect(
			await addAppointmentSlots(db, contextA, appointment.id, block({ date: '2026-11-18' }))
		).toEqual({
			added: 3,
			linkRotated: false
		});
		expect((await appointmentByCode(db, code))?.appointment.id).toBe(appointment.id);
		vi.setSystemTime(new Date('2026-11-18T08:45:00Z'));
		expect(await appointmentByCode(db, code)).toBeUndefined();
		expect(
			await addAppointmentSlots(db, contextA, appointment.id, block({ date: '2026-11-19' }))
		).toEqual({
			added: 3,
			linkRotated: true
		});
		expect(await appointmentByCode(db, code)).toBeUndefined();
		const logs = await db
			.select({ summary: auditLog.summary })
			.from(auditLog)
			.where(eq(auditLog.entityId, appointment.id));
		expect(logs.map((row) => row.summary)).toContain(
			'Terminvergabe Rauchwarnmelderprüfung 2026 · Haus: 3 Termine am 19.11.2026 angelegt und neuen Buchungslink erstellt'
		);
		const fresh = (await getAppointment(db, 'a', appointment.id))!.bookingCode!;
		expect((await appointmentByCode(db, fresh))?.slots).toHaveLength(3);
		await revokeAppointmentLink(db, contextA, appointment.id);
		vi.setSystemTime(new Date('2026-11-19T08:45:00Z'));
		expect(
			await addAppointmentSlots(db, contextA, appointment.id, block({ date: '2026-11-20' }))
		).toEqual({
			added: 3,
			linkRotated: false
		});
		expect((await getAppointment(db, 'a', appointment.id))!.bookingCode).toBeNull();
	});

	it('cannot restore expired access by removing the last slot, or remove a booked slot', async () => {
		const { appointment, code, slots } = await setupAppointment();
		const booked = await bookAppointment(db, code, guest(slots[0].id));
		if (!booked.ok) throw new Error('expected booking');
		vi.setSystemTime(new Date('2026-11-17T09:00:00Z'));
		expect(await deleteAppointmentSlot(db, contextA, appointment.id, slots[0].id)).toBe('booked');
		expect(await cancelAppointmentBooking(db, booked.token)).toBe(true);
		for (const slot of slots) {
			expect(await deleteAppointmentSlot(db, contextA, appointment.id, slot.id)).toBe(true);
			expect(await appointmentByCode(db, code)).toBeUndefined();
		}
		const draft = (await getAppointment(db, 'a', appointment.id))!;
		expect((await appointmentByCode(db, draft.bookingCode!))?.slots).toEqual([]);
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
		const url = `${origin}${appointmentPath(code)}`;
		expect(qrBlock).toMatchObject({
			qrCode: {
				title: 'Termin vereinbaren',
				payload: url,
				lines: expect.arrayContaining([url, 'Bei Rückfragen: vermieter@example.org'])
			}
		});
		expect(JSON.stringify(initial!.letter.blocks).match(/vermieter@example\.org/g)).toHaveLength(1);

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
		expect(await resetAppointmentNoticeText(db, contextA, appointment.id)).toBe(false);
		const reset = await appointmentNoticeLetter(db, 'a', appointment.id, origin, customDate);
		expect(reset!.letter.blocks?.filter((item) => 'paragraph' in item)[0]?.paragraph).toBe(
			'Sehr geehrte Bewohnerinnen und Bewohner,'
		);

		// Invalid or unchanged notice edits return cleanly without error.
		expect(await updateAppointmentNoticeText(db, contextA, appointment.id, [])).toMatchObject({
			ok: false
		});
		const same = await updateAppointmentNoticeText(db, contextA, appointment.id, ['Nur ein Satz.']);
		expect(same).toEqual({ ok: true, text: 'Nur ein Satz.' });
		expect(
			await updateAppointmentNoticeText(db, contextA, appointment.id, ['Nur ein Satz.'])
		).toEqual({ ok: true, text: 'Nur ein Satz.' });

		// Notice without property, contact, or active booking link omits QR block and uses generic recipient.
		const bare = await createAppointment(db, contextA, {
			title: 'Heizungswartung',
			propertyId: null,
			contact: null,
			note: null
		});
		if (!bare.ok) throw new Error('no bare appointment');
		await revokeAppointmentLink(db, contextA, bare.id);
		const bareLetter = await appointmentNoticeLetter(db, 'a', bare.id, origin, customDate);
		expect(bareLetter!.letter.recipient).toEqual(['An alle Bewohnerinnen und Bewohner']);
		expect(bareLetter!.letter.blocks?.some((item) => 'qrCode' in item)).toBe(false);
		expect(await appointmentNoticeLetter(db, 'a', 'missing', origin, customDate)).toBeUndefined();
	});

	it('covers multi-booking listing, slot/booking edge cases and calendar fallbacks', async () => {
		const { appointment, code } = await setupAppointment(false);
		// Re-adding exact same times skips all; adding one new slot logs singular text.
		expect(await addAppointmentSlots(db, contextA, appointment.id, block())).toEqual({
			added: 0,
			linkRotated: false
		});
		expect(
			await addAppointmentSlots(
				db,
				contextA,
				appointment.id,
				block({ from: '10:00', to: '10:15', minutes: 15, capacity: 2 })
			)
		).toEqual({ added: 1, linkRotated: false });
		const allSlots = await listAppointmentSlots(db, 'a', appointment.id);
		const groupSlot = allSlots.find((slot) => slot.capacity === 2)!;
		const singleSlot = allSlots.find((slot) => slot.capacity === 1)!;

		// Two guests in the same capacity-2 slot test Map grouping and listAppointments counts.
		const first = await bookAppointment(db, code, guest(groupSlot.id, { firstName: 'Clara' }), now);
		const second = await bookAppointment(
			db,
			code,
			guest(groupSlot.id, { firstName: 'David', email: null, phone: '0170 555555' }),
			now
		);
		expect(first.ok && second.ok).toBe(true);
		const slotsWithBookings = await listAppointmentSlots(db, 'a', appointment.id);
		expect(slotsWithBookings.find((s) => s.id === groupSlot.id)?.booked).toHaveLength(2);

		// Second appointment (closed) verifies open-before-closed sorting in listAppointments.
		const secondApp = await createAppointment(db, contextA, {
			title: 'Abgeschlossen',
			propertyId: null,
			contact: null,
			note: null
		});
		if (!secondApp.ok) throw new Error('no second appointment');
		await closeAppointment(db, contextA, secondApp.id, '2026-11-10');
		const listed = await listAppointments(db, 'a', now);
		expect(listed.map((row) => row.id)).toEqual([appointment.id, secondApp.id]);
		expect(listed[0].bookingCount).toBe(2);

		// Invalid codes/tokens/slotIds and closed-appointment guards.
		expect(await bookAppointment(db, 'invalid-code', guest(singleSlot.id), now)).toEqual({
			ok: false,
			reason: 'invalid'
		});
		expect(await bookAppointment(db, code, guest('nonexistent-slot'), now)).toEqual({
			ok: false,
			reason: 'invalid'
		});
		expect(await moveAppointmentBooking(db, 'invalid-token', singleSlot.id, now)).toEqual({
			ok: false,
			reason: 'invalid'
		});
		if (first.ok && second.ok) {
			// Booking full singleSlot then attempting move returns 'full'.
			const third = await bookAppointment(
				db,
				code,
				guest(singleSlot.id, { firstName: 'Emil' }),
				now
			);
			expect(third.ok).toBe(true);
			expect(await moveAppointmentBooking(db, first.token, singleSlot.id, now)).toEqual({
				ok: false,
				reason: 'full'
			});
			expect(await moveAppointmentBooking(db, first.token, 'unknown-slot', now)).toEqual({
				ok: false,
				reason: 'invalid'
			});
			expect(
				await moveAppointmentBooking(
					db,
					first.token,
					singleSlot.id,
					new Date('2026-11-17T08:05:00Z')
				)
			).toEqual({ ok: false, reason: 'past' });

			// Calendar fallback when slot is missing and appointment has no note/contact.
			const bookedPage = (await appointmentBookingByToken(db, first.token, now))!;
			const fallbackIcs = appointmentBookingCalendar(
				{
					...bookedPage,
					slot: undefined,
					appointment: { ...bookedPage.appointment, note: null, contact: null }
				},
				now
			);
			expect(fallbackIcs).toContain('SUMMARY:Rauchwarnmelderprüfung 2026');
			expect(fallbackIcs).not.toContain('DESCRIPTION:');
		}

		// Delete slot on missing appointment, cancel booking / notice edits on closed appointment.
		expect(await deleteAppointmentSlot(db, contextA, 'missing', singleSlot.id)).toBe(false);
		expect(await cancelBookingByLandlord(db, contextA, secondApp.id, 'any')).toBe(false);
		expect(await updateAppointmentNoticeText(db, contextA, secondApp.id, ['Text'])).toBeUndefined();
		expect(await resetAppointmentNoticeText(db, contextA, secondApp.id)).toBe(false);
	});
});
