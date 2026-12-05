import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BookingInput, LettingInput } from '../forms/lettings';
import type { Database } from './db';
import { applicants, auditLog, viewingSlots } from './db/schema';
import { deleteExpired } from './lettings';
import {
	closeLetting,
	createApplicant,
	createLetting,
	deleteLetting,
	getApplicant,
	setApplicantStatus,
	updateApplicant
} from './lettings';
import {
	addViewingSlots,
	bookedByToken,
	bookingByToken,
	bookingCalendar,
	bookViewing,
	cancelBooking,
	createBookingLink,
	deleteViewingSlot,
	listViewingSlots,
	moveBooking,
	revokeBookingLink,
	slotLabel
} from './viewings';
import { contextA, contextB, integrityProblems, seedUnit, testDatabase } from './testing';

let db: Database;
// 10:00 UTC is 11:00 in Berlin.
const now = new Date('2026-11-14T10:00:00Z');

beforeEach(async () => {
	db = await testDatabase();
	vi.useFakeTimers({ toFake: ['Date'] });
	vi.setSystemTime(now);
});

afterEach(() => {
	vi.useRealTimers();
});

async function letting() {
	const { unitId } = await seedUnit(db, 'a', { name: 'Wohnung 14' });
	const terms: LettingInput = {
		unitId,
		availableFrom: '2027-02-01',
		baseRent: 81500,
		operatingCostPrepayment: 16000,
		heatingCostPrepayment: 14000,
		securityDeposit: 244500,
		requiresWbs: false,
		notes: null
	};
	const result = await createLetting(db, contextA, terms);
	if (!result.ok) throw new Error('no letting');
	return result.id;
}

const block = (overrides = {}) => ({
	date: '2026-11-17',
	from: '17:00',
	to: '18:00',
	minutes: 20,
	capacity: 1,
	...overrides
});

// Each first name books with an address of its own: one person books one slot.
const guest = (slotId: string, overrides: Partial<BookingInput> = {}): BookingInput => ({
	slotId,
	firstName: 'Miriam',
	lastName: 'Krüger',
	email: `${(overrides.firstName ?? 'Miriam').toLowerCase()}@example.org`,
	phone: null,
	...overrides
});

async function offered() {
	const lettingId = await letting();
	await addViewingSlots(db, contextA, lettingId, block());
	const token = (await createBookingLink(db, contextA, lettingId))!;
	const slots = await listViewingSlots(db, 'a', lettingId);
	return { lettingId, token, slots };
}

describe('viewing slots', () => {
	it('adds a block in steps and leaves out times the letting has', async () => {
		const lettingId = await letting();
		expect(await addViewingSlots(db, contextA, lettingId, block())).toBe(3);
		expect(await addViewingSlots(db, contextA, lettingId, block({ to: '18:20' }))).toBe(1);
		const slots = await listViewingSlots(db, 'a', lettingId);
		expect(slots.map((slot) => slot.startsAt)).toEqual([
			'2026-11-17T17:00',
			'2026-11-17T17:20',
			'2026-11-17T17:40',
			'2026-11-17T18:00'
		]);
		expect(slotLabel(slots[0])).toBe('Di., 17.11.2026, 17:00–17:20 Uhr');
	});

	it('refuses a closed letting and another account', async () => {
		const lettingId = await letting();
		expect(await addViewingSlots(db, contextB, lettingId, block())).toBeUndefined();
		await closeLetting(db, contextA, lettingId);
		expect(await addViewingSlots(db, contextA, lettingId, block())).toBeUndefined();
	});

	it('deletes a free slot but not a booked one', async () => {
		const { lettingId, token, slots } = await offered();
		await bookViewing(db, token, guest(slots[0].id));
		expect(await deleteViewingSlot(db, contextA, lettingId, slots[0].id)).toBe('booked');
		expect(await deleteViewingSlot(db, contextB, lettingId, slots[1].id)).toBe(false);
		expect(await deleteViewingSlot(db, contextA, lettingId, slots[1].id)).toBe(true);
		expect(await listViewingSlots(db, 'a', lettingId)).toHaveLength(2);
	});
});

describe('booking link', () => {
	it('opens the free future slots of an open letting', async () => {
		const { token } = await offered();
		const page = await bookingByToken(db, token);
		expect(page?.letting.unit.name).toBe('Wohnung 14');
		expect(page?.slots.map((slot) => slot.free)).toEqual([1, 1, 1]);
		expect(await bookingByToken(db, 'x'.repeat(43))).toBeUndefined();
		expect(await bookingByToken(db, 'short')).toBeUndefined();
	});

	it('stops working when locked, replaced or the letting closes', async () => {
		const { lettingId, token } = await offered();
		const next = (await createBookingLink(db, contextA, lettingId))!;
		expect(await bookingByToken(db, token)).toBeUndefined();
		expect(await bookingByToken(db, next)).toBeDefined();
		await revokeBookingLink(db, contextA, lettingId);
		expect(await bookingByToken(db, next)).toBeUndefined();
		const again = (await createBookingLink(db, contextA, lettingId))!;
		await closeLetting(db, contextA, lettingId);
		expect(await bookingByToken(db, again)).toBeUndefined();
		expect(await createBookingLink(db, contextA, lettingId)).toBeUndefined();
	});

	it('books a slot as an applicant with the status Besichtigung', async () => {
		const { lettingId, token, slots } = await offered();
		const result = await bookViewing(db, token, guest(slots[1].id, { phone: '0160 1' }));
		expect(result.ok).toBe(true);
		const [row] = await db.select().from(applicants).where(eq(applicants.lettingId, lettingId));
		expect(row).toMatchObject({
			status: 'viewing',
			firstName: 'Miriam',
			viewingAt: '2026-11-17T17:20',
			viewingSlotId: slots[1].id,
			phone: '0160 1'
		});
		const listed = await listViewingSlots(db, 'a', lettingId);
		expect(listed[1].booked).toEqual([
			{ id: row.id, name: 'Miriam Krüger', viaLink: true, open: true }
		]);
		expect(listed[1].free).toBe(0);
		const lines = await db.select().from(auditLog).where(eq(auditLog.entityId, row.id));
		expect(lines.map((line) => line.summary)).toEqual([
			'Mietinteressent Miriam Krüger hat für Wohnung 14 · Haus die Besichtigung Di., 17.11.2026, 17:20–17:40 Uhr gebucht'
		]);
		expect(await integrityProblems(db)).toEqual([]);
	});

	it('refuses a full slot, a past one and one of another letting', async () => {
		const { token, slots } = await offered();
		expect((await bookViewing(db, token, guest(slots[0].id))).ok).toBe(true);
		expect(await bookViewing(db, token, guest(slots[0].id, { firstName: 'Paul' }))).toEqual({
			ok: false,
			reason: 'full'
		});
		expect(await bookViewing(db, token, guest('unknown'))).toEqual({
			ok: false,
			reason: 'invalid'
		});
		// 17:10 in Berlin: the slot of 17:00 has begun.
		vi.setSystemTime(new Date('2026-11-17T16:10:00Z'));
		expect(await bookViewing(db, token, guest(slots[0].id))).toEqual({
			ok: false,
			reason: 'past'
		});
		expect((await bookViewing(db, token, guest(slots[2].id, { firstName: 'Lea' }))).ok).toBe(true);
	});

	it('gives the last place to one of two bookings at once', async () => {
		const { lettingId, token, slots } = await offered();
		const results = await Promise.all([
			bookViewing(db, token, guest(slots[0].id)),
			bookViewing(db, token, guest(slots[0].id, { firstName: 'Paul' })),
			bookViewing(db, token, guest(slots[0].id, { firstName: 'Lea' }))
		]);
		expect(results.filter((result) => result.ok)).toHaveLength(1);
		expect(results.filter((result) => !result.ok)).toEqual([
			{ ok: false, reason: 'full' },
			{ ok: false, reason: 'full' }
		]);
		expect(
			await db.select().from(applicants).where(eq(applicants.lettingId, lettingId))
		).toHaveLength(1);
	});

	it('adds a long block in several statements', async () => {
		const lettingId = await letting();
		expect(
			await addViewingSlots(db, contextA, lettingId, block({ from: '09:00', to: '17:00' }))
		).toBe(24);
	});

	it('books one slot per email or phone', async () => {
		const { lettingId, token, slots } = await offered();
		const mine = await bookViewing(db, token, guest(slots[0].id, { phone: '0160 123456' }));
		expect(
			await bookViewing(db, token, guest(slots[1].id, { email: 'MIRIAM@example.org' }))
		).toEqual({ ok: false, reason: 'booked' });
		expect(
			await bookViewing(db, token, guest(slots[1].id, { email: null, phone: '0160-123456' }))
		).toEqual({ ok: false, reason: 'booked' });
		// Someone else, and the same person again once they cancelled.
		const other = guest(slots[1].id, { email: 'paul@example.org' });
		expect((await bookViewing(db, token, other)).ok).toBe(true);
		if (!mine.ok) throw new Error('not booked');
		await cancelBooking(db, mine.token);
		expect((await bookViewing(db, token, guest(slots[2].id))).ok).toBe(true);
		const rows = await db.select().from(applicants).where(eq(applicants.lettingId, lettingId));
		expect(rows).toHaveLength(3);
	});

	it('fills a group viewing up to its places', async () => {
		const lettingId = await letting();
		await addViewingSlots(db, contextA, lettingId, block({ minutes: 60, capacity: 2 }));
		const token = (await createBookingLink(db, contextA, lettingId))!;
		const [slot] = await listViewingSlots(db, 'a', lettingId);
		expect((await bookViewing(db, token, guest(slot.id))).ok).toBe(true);
		expect((await bookViewing(db, token, guest(slot.id, { firstName: 'Paul' }))).ok).toBe(true);
		expect((await bookViewing(db, token, guest(slot.id, { firstName: 'Lea' }))).ok).toBe(false);
	});

	it('frees the place of an applicant who was decided on', async () => {
		const { lettingId, token, slots } = await offered();
		await bookViewing(db, token, guest(slots[0].id));
		const [row] = await db.select().from(applicants).where(eq(applicants.lettingId, lettingId));
		await setApplicantStatus(db, contextA, row, 'rejected');
		const [slot] = await listViewingSlots(db, 'a', lettingId);
		expect(slot.free).toBe(1);
		expect(slot.booked).toMatchObject([{ name: 'Miriam Krüger', open: false }]);
	});
});

describe("the applicant's own link", () => {
	it('shows the booked slot and the others with a place left', async () => {
		const { token, slots } = await offered();
		const booking = await bookViewing(db, token, guest(slots[0].id));
		if (!booking.ok) throw new Error('not booked');
		const page = await bookedByToken(db, booking.token);
		expect(page?.slot?.id).toBe(slots[0].id);
		expect(page?.slots.map((slot) => slot.id)).toEqual([slots[1].id, slots[2].id]);
		const calendar = bookingCalendar(page!)!;
		expect(calendar).toContain('DTSTART:20261117T170000');
		expect(calendar).toContain('DTEND:20261117T172000');
		expect(calendar).toContain('SUMMARY:Besichtigung Wohnung 14');
	});

	it('moves the booking to a free slot only', async () => {
		const { lettingId, token, slots } = await offered();
		const mine = await bookViewing(db, token, guest(slots[0].id));
		await bookViewing(db, token, guest(slots[1].id, { firstName: 'Paul' }));
		if (!mine.ok) throw new Error('not booked');
		expect(await moveBooking(db, mine.token, slots[1].id)).toEqual({ ok: false, reason: 'full' });
		expect(await moveBooking(db, mine.token, slots[2].id)).toEqual({ ok: true });
		const listed = await listViewingSlots(db, 'a', lettingId);
		expect(listed.map((slot) => slot.free)).toEqual([1, 0, 0]);
		const [row] = await db
			.select()
			.from(applicants)
			.where(eq(applicants.viewingSlotId, slots[2].id));
		expect(row.viewingAt).toBe('2026-11-17T17:40');
	});

	it('cancels: withdrawn from today, the slot free, the link dead', async () => {
		const { lettingId, token, slots } = await offered();
		const mine = await bookViewing(db, token, guest(slots[0].id));
		if (!mine.ok) throw new Error('not booked');
		expect(await cancelBooking(db, mine.token)).toBe(true);
		const [row] = await db.select().from(applicants).where(eq(applicants.lettingId, lettingId));
		expect(row).toMatchObject({
			status: 'withdrawn',
			decidedOn: '2026-11-14',
			viewingSlotId: null,
			bookingTokenHash: null,
			viewingAt: '2026-11-17T17:00'
		});
		expect(await bookedByToken(db, mine.token)).toBeUndefined();
		expect(await cancelBooking(db, mine.token)).toBe(false);
		expect((await listViewingSlots(db, 'a', lettingId))[0].free).toBe(1);
		// Deleted after the retention period like anyone who withdrew.
		expect(await deleteExpired(db, '2027-02-14')).toBe(1);
	});

	it('stops working once the letting closes', async () => {
		const { lettingId, token, slots } = await offered();
		const mine = await bookViewing(db, token, guest(slots[0].id));
		if (!mine.ok) throw new Error('not booked');
		await closeLetting(db, contextA, lettingId);
		expect(await bookedByToken(db, mine.token)).toBeUndefined();
	});
});

describe('with the rest of the Neuvermietung', () => {
	it('frees the slot when the landlord gives the applicant another time', async () => {
		const { lettingId, token, slots } = await offered();
		await bookViewing(db, token, guest(slots[0].id));
		const [row] = await db.select().from(applicants).where(eq(applicants.lettingId, lettingId));
		await updateApplicant(db, contextA, row, {
			...(row as unknown as Parameters<typeof updateApplicant>[3]),
			viewingAt: '2026-11-18T10:00'
		});
		expect((await getApplicant(db, 'a', lettingId, row.id))?.viewingSlotId).toBeNull();
	});

	it('keeps an applicant entered by hand out of the slots', async () => {
		const { lettingId } = await offered();
		await createApplicant(db, contextA, lettingId, {
			firstName: 'Paul',
			lastName: 'Neumann',
			viewingAt: '2026-11-17T17:00'
		} as never);
		expect((await listViewingSlots(db, 'a', lettingId))[0].free).toBe(1);
	});

	it('deletes the slots with the letting', async () => {
		const { lettingId, token, slots } = await offered();
		await bookViewing(db, token, guest(slots[0].id));
		await deleteLetting(db, contextA, lettingId);
		expect(await db.select().from(viewingSlots)).toEqual([]);
		expect(await integrityProblems(db)).toEqual([]);
	});

	it('deletes the slots with a closed letting after the retention period', async () => {
		const { lettingId, token, slots } = await offered();
		await bookViewing(db, token, guest(slots[0].id));
		await closeLetting(db, contextA, lettingId, '2026-11-20');
		await deleteExpired(db, '2027-02-20');
		expect(await db.select().from(viewingSlots)).toEqual([]);
		expect(await integrityProblems(db)).toEqual([]);
	});
});
