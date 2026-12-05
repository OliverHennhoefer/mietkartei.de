import { and, asc, eq, gt, inArray, isNotNull, sql } from 'drizzle-orm';
import { formatDate, localMinute, today, weekday } from '../dates';
import { isOpenStatus, openStatuses } from '../domain/applicants';
import { personName } from '../format';
import { slotStarts, type BookingInput, type ViewingSlotsInput } from '../forms/lettings';
import { landlordAddress } from './accounts';
import { auditEntry, type AuditContext } from './audit';
import { generateToken, hashToken } from './auth';
import type { Database } from './db';
import { chunk, rowsPerStatement, runBatch } from './db/batch';
import { isConflictError } from './db/errors';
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
	const rows = starts.map((startsAt) => ({
		id: crypto.randomUUID(),
		accountId: context.accountId,
		lettingId,
		startsAt,
		minutes: input.minutes,
		capacity: input.capacity
	}));
	await runBatch(db, [
		// D1 binds at most 100 parameters per statement.
		...chunk(rows, rowsPerStatement(viewingSlots)).map((group) =>
			db.insert(viewingSlots).values(group)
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
 * A batch statement that fails the whole batch when the slot holds more open applicants than it
 * has places: it then copies the slot onto its own primary key, which the key refuses. It goes
 * last in the batch that books or moves, so two requests for the last place cannot both win:
 * SQLite runs one batch after the other, and the later one sees the earlier one's row.
 */
function capacityGuard(db: Database, slotId: string) {
	const taken = db
		.select({ count: sql<number>`count(*)` })
		.from(applicants)
		.where(
			and(eq(applicants.viewingSlotId, slotId), inArray(applicants.status, [...openStatuses]))
		);
	return db.insert(viewingSlots).select(
		db
			.select()
			.from(viewingSlots)
			.where(and(eq(viewingSlots.id, slotId), gt(sql`(${taken})`, viewingSlots.capacity)))
	);
}

/** Runs a booking batch; false when the guard refused it because the slot was full. */
async function withinCapacity(run: () => Promise<unknown>): Promise<boolean> {
	try {
		await run();
		return true;
	} catch (cause) {
		if (isConflictError(cause)) return false;
		throw cause;
	}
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
	{ ok: true; token: string } | { ok: false; reason: 'invalid' | 'full' | 'past' | 'booked' };

/** Phone numbers compared by their digits: "0160 123" and "0160-123" are the same. */
const digits = (phone: string) => phone.replace(/\D/g, '');

/**
 * Whether someone with this email or phone already has an open booking in the letting: one
 * person books one slot and moves it through their own link. It keeps out double bookings by
 * mistake; someone who makes up addresses is not stopped by it.
 */
async function alreadyBooked(
	db: Database,
	letting: LettingWithPlace,
	input: Pick<BookingInput, 'email' | 'phone'>
): Promise<boolean> {
	const rows = await db
		.select({ email: applicants.email, phone: applicants.phone })
		.from(applicants)
		.where(
			and(
				eq(applicants.accountId, letting.accountId),
				eq(applicants.lettingId, letting.id),
				isNotNull(applicants.viewingSlotId),
				inArray(applicants.status, [...openStatuses])
			)
		);
	const email = input.email?.toLowerCase();
	const phone = input.phone ? digits(input.phone) : '';
	return rows.some(
		(row) =>
			(email && row.email?.toLowerCase() === email) ||
			(phone.length >= 5 && row.phone !== null && digits(row.phone) === phone)
	);
}

/**
 * Books a slot through the letting's link: a new applicant with the status Besichtigung and a
 * link of their own. 'invalid' when the link or slot no longer exists, 'full' when the slot has no
 * place left, 'past' when it has begun, 'booked' when the email or phone has a booking already.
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
	if (await alreadyBooked(db, letting, input)) return { ok: false, reason: 'booked' };
	await assertQuota(db, letting.accountId, 'applicants');
	const id = crypto.randomUUID();
	const own = generateToken();
	const tokenHash = await hashToken(own);
	const booked = await withinCapacity(() =>
		runBatch(db, [
			db.insert(applicants).values({
				id,
				accountId: letting.accountId,
				lettingId: letting.id,
				status: 'viewing',
				firstName: input.firstName,
				lastName: input.lastName,
				email: input.email,
				phone: input.phone,
				viewingAt: slot.startsAt,
				viewingSlotId: slot.id,
				bookingTokenHash: tokenHash,
				createdAt: now
			}),
			auditEntry(
				db,
				{ accountId: letting.accountId, userId: null },
				'applicant',
				id,
				'create',
				`Mietinteressent ${personName(input)} hat für ${lettingLabel(letting)} die Besichtigung ${slotLabel(slot)} gebucht`
			),
			capacityGuard(db, slot.id)
		])
	);
	return booked ? { ok: true, token: own } : { ok: false, reason: 'full' };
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
	const moved = await withinCapacity(() =>
		runBatch(db, [
			db
				.update(applicants)
				.set({ viewingAt: slot.startsAt, viewingSlotId: slot.id })
				.where(eq(applicants.id, applicant.id)),
			auditEntry(
				db,
				{ accountId: letting.accountId, userId: null },
				'applicant',
				applicant.id,
				'update',
				`Mietinteressent ${personName(applicant)} hat die Besichtigung auf ${slotLabel(slot)} verlegt`
			),
			capacityGuard(db, slot.id)
		])
	);
	return moved ? { ok: true } : { ok: false, reason: 'full' };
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
	const { letting, address, applicant } = page;
	// Without a slot, the time the landlord gave by hand, for the usual half hour.
	const slot =
		page.slot ?? (applicant.viewingAt ? { startsAt: applicant.viewingAt, minutes: 30 } : undefined);
	if (!slot) return undefined;
	const compact = (value: string) => value.replace(/[-:]/g, '');
	const end = `${slot.startsAt.slice(0, 11)}${slotEnd(slot)}`;
	const escape = (value: string) =>
		value
			.replace(/\\/g, '\\\\')
			.replace(/;/g, '\\;')
			.replace(/,/g, '\\,')
			// A line break would end the content line and could start a property of its own.
			.replace(/\r?\n/g, '\\n');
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
