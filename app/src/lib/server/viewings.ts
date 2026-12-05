import { and, asc, eq, inArray } from 'drizzle-orm';
import { formatDate, localMinute, today, weekday } from '../dates';
import { isOpenStatus, openStatuses } from '../domain/applicants';
import { personName } from '../format';
import { slotStarts, type BookingInput, type ViewingSlotsInput } from '../forms/lettings';
import { landlordAddress } from './accounts';
import { auditEntry, type AuditContext } from './audit';
import { generateToken, hashToken } from './auth';
import type { Database } from './db';
import { runBatch } from './db/batch';
import { applicants, lettings, properties, viewingSlots } from './db/schema';
import { getLetting, lettingLabel, type Applicant, type LettingWithPlace } from './lettings';
import { assertQuota } from './quotas';

// Besichtigungstermine: the landlord offers slots for a Neuvermietung and sends one secret link
// (for example in the reply on a listing portal); Mietinteressenten pick a free slot themselves and
// leave only name and contact. Each booking is an applicant with the status Besichtigung, so the
// comparison, the rating, the Selbstauskunft and the deletion after the retention period apply as
// to anyone the landlord enters. The booking page shows the applicant a link of their own to move
// or cancel the slot. The app sends no mail: the landlord passes the link on, the applicant keeps
// theirs.

export type ViewingSlot = typeof viewingSlots.$inferSelect;

const weekdayNames = ['So', 'Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa'];

/** How a slot reads: "Do., 10.12.2026, 17:30–17:50 Uhr". */
export function slotLabel(slot: Pick<ViewingSlot, 'startsAt' | 'minutes'>): string {
	const day = slot.startsAt.slice(0, 10);
	return `${weekdayNames[weekday(day)]}., ${formatDate(day)}, ${slot.startsAt.slice(11)}–${slotEnd(slot)} Uhr`;
}

/** The end of a slot as HH:MM. */
export function slotEnd(slot: Pick<ViewingSlot, 'startsAt' | 'minutes'>): string {
	const start = Number(slot.startsAt.slice(11, 13)) * 60 + Number(slot.startsAt.slice(14, 16));
	const end = start + slot.minutes;
	return `${String(Math.floor(end / 60) % 24).padStart(2, '0')}:${String(end % 60).padStart(2, '0')}`;
}

export type SlotRow = ViewingSlot & {
	/**
	 * The applicants who booked the slot or were given it, also those decided on since; an
	 * applicant who cancelled has left it.
	 */
	booked: { id: string; name: string; viaLink: boolean; open: boolean }[];
	/** Places left: only open applicants take one. */
	free: number;
	past: boolean;
};

/** The slots of a letting by time, each with whom it is booked by. */
export async function listViewingSlots(
	db: Database,
	accountId: string,
	lettingId: string,
	now = new Date()
): Promise<SlotRow[]> {
	const [slots, bookings] = await Promise.all([
		db
			.select()
			.from(viewingSlots)
			.where(and(eq(viewingSlots.accountId, accountId), eq(viewingSlots.lettingId, lettingId)))
			.orderBy(asc(viewingSlots.startsAt)),
		db
			.select({
				id: applicants.id,
				firstName: applicants.firstName,
				lastName: applicants.lastName,
				viewingSlotId: applicants.viewingSlotId,
				bookingTokenHash: applicants.bookingTokenHash,
				status: applicants.status
			})
			.from(applicants)
			.where(and(eq(applicants.accountId, accountId), eq(applicants.lettingId, lettingId)))
			.orderBy(asc(applicants.createdAt))
	]);
	const minute = localMinute(now);
	return slots.map((slot) => {
		const booked = bookings
			.filter((row) => row.viewingSlotId === slot.id)
			.map((row) => ({
				id: row.id,
				name: personName(row),
				viaLink: row.bookingTokenHash !== null,
				open: isOpenStatus(row.status)
			}));
		return {
			...slot,
			booked,
			free: Math.max(0, slot.capacity - booked.filter((row) => row.open).length),
			past: slot.startsAt < minute
		};
	});
}

/**
 * Adds a block of slots on one day. Undefined when the letting is not in the account or closed;
 * otherwise the number of slots added (times the letting already has are left out).
 */
export async function addViewingSlots(
	db: Database,
	context: AuditContext,
	lettingId: string,
	input: ViewingSlotsInput
): Promise<number | undefined> {
	const letting = await getLetting(db, context.accountId, lettingId);
	if (!letting || letting.closedAt) return undefined;
	const existing = new Set(
		(
			await db
				.select({ startsAt: viewingSlots.startsAt })
				.from(viewingSlots)
				.where(
					and(eq(viewingSlots.accountId, context.accountId), eq(viewingSlots.lettingId, lettingId))
				)
		).map((row) => row.startsAt)
	);
	const starts = slotStarts(input)
		.map((time) => `${input.date}T${time}`)
		.filter((startsAt) => !existing.has(startsAt));
	if (starts.length === 0) return 0;
	await assertQuota(db, context.accountId, 'viewingSlots', starts.length);
	await runBatch(db, [
		db.insert(viewingSlots).values(
			starts.map((startsAt) => ({
				id: crypto.randomUUID(),
				accountId: context.accountId,
				lettingId,
				startsAt,
				minutes: input.minutes,
				capacity: input.capacity
			}))
		),
		auditEntry(
			db,
			context,
			'letting',
			lettingId,
			'update',
			`Neuvermietung ${lettingLabel(letting)}: ${starts.length === 1 ? 'ein Besichtigungstermin' : `${starts.length} Besichtigungstermine`} am ${formatDate(input.date)} angelegt`
		)
	]);
	return starts.length;
}

/**
 * Deletes a slot nobody open has booked. 'booked' when someone has; false when it is not in the
 * account's letting.
 */
export async function deleteViewingSlot(
	db: Database,
	context: AuditContext,
	lettingId: string,
	slotId: string
): Promise<true | false | 'booked'> {
	const letting = await getLetting(db, context.accountId, lettingId);
	if (!letting) return false;
	const [slot] = await db
		.select()
		.from(viewingSlots)
		.where(
			and(
				eq(viewingSlots.accountId, context.accountId),
				eq(viewingSlots.lettingId, lettingId),
				eq(viewingSlots.id, slotId)
			)
		);
	if (!slot) return false;
	const [taken] = await db
		.select({ id: applicants.id })
		.from(applicants)
		.where(
			and(
				eq(applicants.accountId, context.accountId),
				eq(applicants.viewingSlotId, slotId),
				inArray(applicants.status, [...openStatuses])
			)
		)
		.limit(1);
	if (taken) return 'booked';
	await runBatch(db, [
		// Applicants who cancelled or were decided on keep their viewing time, not the slot.
		db
			.update(applicants)
			.set({ viewingSlotId: null })
			.where(
				and(eq(applicants.accountId, context.accountId), eq(applicants.viewingSlotId, slotId))
			),
		db.delete(viewingSlots).where(eq(viewingSlots.id, slotId)),
		auditEntry(
			db,
			context,
			'letting',
			lettingId,
			'update',
			`Neuvermietung ${lettingLabel(letting)}: Besichtigungstermin ${slotLabel(slot)} gelöscht`
		)
	]);
	return true;
}

/** The path of the page where Mietinteressenten book a slot. */
export const bookingPath = (token: string) => `/besichtigung/${token}`;

/** The path of an applicant's own page for the booked slot. */
export const bookedPath = (token: string) => `/besichtigung/termin/${token}`;

/**
 * A new secret booking link for the letting; it replaces an earlier one. Only its hash is stored,
 * so the token is shown once. Undefined when the letting is not in the account or closed.
 */
export async function createBookingLink(
	db: Database,
	context: AuditContext,
	lettingId: string
): Promise<string | undefined> {
	const letting = await getLetting(db, context.accountId, lettingId);
	if (!letting || letting.closedAt) return undefined;
	const token = generateToken();
	await runBatch(db, [
		db
			.update(lettings)
			.set({ bookingTokenHash: await hashToken(token) })
			.where(and(eq(lettings.accountId, context.accountId), eq(lettings.id, lettingId))),
		auditEntry(
			db,
			context,
			'letting',
			lettingId,
			'update',
			`Neuvermietung ${lettingLabel(letting)}: Link zur Terminbuchung erstellt`
		)
	]);
	return token;
}

export async function revokeBookingLink(
	db: Database,
	context: AuditContext,
	lettingId: string
): Promise<boolean> {
	const letting = await getLetting(db, context.accountId, lettingId);
	if (!letting) return false;
	await runBatch(db, [
		db
			.update(lettings)
			.set({ bookingTokenHash: null })
			.where(and(eq(lettings.accountId, context.accountId), eq(lettings.id, lettingId))),
		auditEntry(
			db,
			context,
			'letting',
			lettingId,
			'update',
			`Neuvermietung ${lettingLabel(letting)}: Link zur Terminbuchung gesperrt`
		)
	]);
	return true;
}

const tokenShape = /^[A-Za-z0-9_-]{20,100}$/;

export type Offer = {
	letting: LettingWithPlace;
	address: { street: string; postalCode: string; city: string };
	landlord: Awaited<ReturnType<typeof landlordAddress>>;
};

async function offerOf(db: Database, letting: LettingWithPlace): Promise<Offer> {
	const [address] = await db
		.select({
			street: properties.street,
			postalCode: properties.postalCode,
			city: properties.city
		})
		.from(properties)
		.where(eq(properties.id, letting.property.id));
	return { letting, address, landlord: await landlordAddress(db, letting.accountId) };
}

/** A slot as the booking page shows it: when, and whether a place is left. */
export type OpenSlot = {
	id: string;
	startsAt: string;
	minutes: number;
	label: string;
	free: number;
};

function openSlots(rows: SlotRow[]): OpenSlot[] {
	return rows
		.filter((slot) => !slot.past)
		.map((slot) => ({
			id: slot.id,
			startsAt: slot.startsAt,
			minutes: slot.minutes,
			label: slotLabel(slot),
			free: slot.free
		}));
}

export type BookingPage = Offer & { slots: OpenSlot[] };

/** What the booking link opens, or undefined when it is unknown, locked or its letting closed. */
export async function bookingByToken(
	db: Database,
	token: string,
	now = new Date()
): Promise<BookingPage | undefined> {
	if (!tokenShape.test(token)) return undefined;
	const [row] = await db
		.select({ id: lettings.id, accountId: lettings.accountId })
		.from(lettings)
		.where(eq(lettings.bookingTokenHash, await hashToken(token)));
	if (!row) return undefined;
	const letting = await getLetting(db, row.accountId, row.id);
	if (!letting || letting.closedAt) return undefined;
	return {
		...(await offerOf(db, letting)),
		slots: openSlots(await listViewingSlots(db, row.accountId, row.id, now))
	};
}

/**
 * Whether the applicant still fits into the slot: the open applicants of the slot in the order
 * they took it, and the applicant among the first `capacity`. Two bookings of the last place at
 * once both pass the check before either writes; this tells the later one it lost.
 */
async function fitsInSlot(db: Database, slot: ViewingSlot, applicantId: string): Promise<boolean> {
	const rows = await db
		.select({ id: applicants.id })
		.from(applicants)
		.where(
			and(eq(applicants.viewingSlotId, slot.id), inArray(applicants.status, [...openStatuses]))
		)
		.orderBy(asc(applicants.createdAt), asc(applicants.id));
	const index = rows.findIndex((row) => row.id === applicantId);
	return index >= 0 && index < slot.capacity;
}

async function slotOfLetting(
	db: Database,
	accountId: string,
	lettingId: string,
	slotId: string
): Promise<ViewingSlot | undefined> {
	const [slot] = await db
		.select()
		.from(viewingSlots)
		.where(
			and(
				eq(viewingSlots.accountId, accountId),
				eq(viewingSlots.lettingId, lettingId),
				eq(viewingSlots.id, slotId)
			)
		);
	return slot;
}

export type BookingResult =
	{ ok: true; token: string } | { ok: false; reason: 'invalid' | 'full' | 'past' };

/**
 * Books a slot through the letting's link: a new applicant with the status Besichtigung and a
 * link of their own. 'invalid' when the link or slot no longer exists, 'full' when the slot has no
 * place left, 'past' when it has begun.
 */
export async function bookViewing(
	db: Database,
	token: string,
	input: BookingInput,
	now = new Date()
): Promise<BookingResult> {
	const page = await bookingByToken(db, token, now);
	if (!page) return { ok: false, reason: 'invalid' };
	const { letting } = page;
	const slot = await slotOfLetting(db, letting.accountId, letting.id, input.slotId);
	if (!slot) return { ok: false, reason: 'invalid' };
	if (slot.startsAt < localMinute(now)) return { ok: false, reason: 'past' };
	if (!page.slots.some((open) => open.id === slot.id && open.free > 0)) {
		return { ok: false, reason: 'full' };
	}
	await assertQuota(db, letting.accountId, 'applicants');
	const id = crypto.randomUUID();
	const own = generateToken();
	await db.insert(applicants).values({
		id,
		accountId: letting.accountId,
		lettingId: letting.id,
		status: 'viewing',
		firstName: input.firstName,
		lastName: input.lastName,
		email: input.email,
		phone: input.phone,
		message: input.message,
		viewingAt: slot.startsAt,
		viewingSlotId: slot.id,
		bookingTokenHash: await hashToken(own),
		createdAt: now
	});
	if (!(await fitsInSlot(db, slot, id))) {
		await db.delete(applicants).where(eq(applicants.id, id));
		return { ok: false, reason: 'full' };
	}
	await auditEntry(
		db,
		{ accountId: letting.accountId, userId: null },
		'applicant',
		id,
		'create',
		`Mietinteressent ${personName(input)} hat für ${lettingLabel(letting)} die Besichtigung ${slotLabel(slot)} gebucht`
	);
	return { ok: true, token: own };
}

export type BookedPage = Offer & {
	applicant: Applicant;
	slot: ViewingSlot | undefined;
	/** Other slots with a place left, to move to. */
	slots: OpenSlot[];
};

/**
 * What an applicant's own link opens, or undefined when it is unknown, the applicant cancelled
 * or was decided on, or the letting closed.
 */
export async function bookedByToken(
	db: Database,
	token: string,
	now = new Date()
): Promise<BookedPage | undefined> {
	if (!tokenShape.test(token)) return undefined;
	const [applicant] = await db
		.select()
		.from(applicants)
		.where(eq(applicants.bookingTokenHash, await hashToken(token)));
	if (!applicant || !isOpenStatus(applicant.status)) return undefined;
	const letting = await getLetting(db, applicant.accountId, applicant.lettingId);
	if (!letting || letting.closedAt) return undefined;
	const rows = await listViewingSlots(db, applicant.accountId, letting.id, now);
	const slot = rows.find((row) => row.id === applicant.viewingSlotId);
	return {
		...(await offerOf(db, letting)),
		applicant,
		slot,
		// Moving needs the landlord's link to be live: a locked link closes the booking.
		slots: letting.bookingTokenHash
			? openSlots(rows).filter((row) => row.id !== slot?.id && row.free > 0)
			: []
	};
}

/** Moves the applicant to another slot of the letting. Same reasons as bookViewing. */
export async function moveBooking(
	db: Database,
	token: string,
	slotId: string,
	now = new Date()
): Promise<{ ok: true } | { ok: false; reason: 'invalid' | 'full' | 'past' }> {
	const page = await bookedByToken(db, token, now);
	if (!page) return { ok: false, reason: 'invalid' };
	const { applicant, letting } = page;
	const slot = await slotOfLetting(db, letting.accountId, letting.id, slotId);
	if (!slot) return { ok: false, reason: 'invalid' };
	if (slot.startsAt < localMinute(now)) return { ok: false, reason: 'past' };
	if (!page.slots.some((open) => open.id === slot.id)) return { ok: false, reason: 'full' };
	const before = { viewingAt: applicant.viewingAt, viewingSlotId: applicant.viewingSlotId };
	await db
		.update(applicants)
		.set({ viewingAt: slot.startsAt, viewingSlotId: slot.id })
		.where(eq(applicants.id, applicant.id));
	if (!(await fitsInSlot(db, slot, applicant.id))) {
		await db.update(applicants).set(before).where(eq(applicants.id, applicant.id));
		return { ok: false, reason: 'full' };
	}
	await auditEntry(
		db,
		{ accountId: letting.accountId, userId: null },
		'applicant',
		applicant.id,
		'update',
		`Mietinteressent ${personName(applicant)} hat die Besichtigung auf ${slotLabel(slot)} verlegt`
	);
	return { ok: true };
}

/**
 * The applicant cancels: they count as withdrawn from today, their link stops working, and their
 * data is deleted after the retention period like that of anyone else who withdrew.
 */
export async function cancelBooking(
	db: Database,
	token: string,
	now = new Date()
): Promise<boolean> {
	const page = await bookedByToken(db, token, now);
	if (!page) return false;
	const { applicant, letting } = page;
	const cancelled = await db
		.update(applicants)
		.set({
			status: 'withdrawn',
			decidedOn: today(),
			viewingSlotId: null,
			bookingTokenHash: null
		})
		.where(and(eq(applicants.id, applicant.id), inArray(applicants.status, [...openStatuses])))
		.returning({ id: applicants.id });
	if (cancelled.length === 0) return false;
	await auditEntry(
		db,
		{ accountId: letting.accountId, userId: null },
		'applicant',
		applicant.id,
		'update',
		`Mietinteressent ${personName(applicant)} hat die Besichtigung für ${lettingLabel(letting)} abgesagt`
	);
	return true;
}

/** The booked slot as an iCalendar event, for the applicant's own calendar. */
export function bookingCalendar(page: BookedPage, now = new Date()): string | undefined {
	const { slot, letting, address } = page;
	if (!slot) return undefined;
	const compact = (value: string) => value.replace(/[-:]/g, '');
	const end = `${slot.startsAt.slice(0, 11)}${slotEnd(slot)}`;
	const escape = (value: string) =>
		value.replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,');
	const lines = [
		'BEGIN:VCALENDAR',
		'VERSION:2.0',
		'PRODID:-//mietkartei//Besichtigung//DE',
		'METHOD:PUBLISH',
		'BEGIN:VEVENT',
		`UID:viewing-${page.applicant.id}@mietkartei`,
		`DTSTAMP:${now
			.toISOString()
			.replace(/[-:]/g, '')
			.replace(/\.\d{3}/, '')}`,
		// Floating local times: the viewing is at that clock time wherever the calendar is.
		`DTSTART:${compact(slot.startsAt)}00`,
		`DTEND:${compact(end)}00`,
		`SUMMARY:${escape(`Besichtigung ${letting.unit.name}`)}`,
		`LOCATION:${escape(`${address.street}, ${address.postalCode} ${address.city}`)}`,
		'END:VEVENT',
		'END:VCALENDAR'
	];
	return lines.join('\r\n') + '\r\n';
}
