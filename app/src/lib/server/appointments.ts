import {
	and,
	asc,
	count,
	eq,
	gt,
	gte,
	isNotNull,
	isNull,
	lt,
	ne,
	notExists,
	or,
	sql
} from 'drizzle-orm';
import { addDays, dayOf, formatDate, localMinute } from '../dates';
import { clock, occupiedByDay, previewDay, type AppointmentPlan } from '../domain/appointment-plan';
import {
	appointmentLinkExpired,
	calendarEvent,
	defaultNoticeParagraphs,
	slotEnd,
	slotLabel
} from '../domain/appointments';
import {
	letterText as editedLetterText,
	type Letter,
	type LetterBlock,
	type LetterTextResult
} from '../domain/letters';
import { personName } from '../format';
import {
	slotStarts,
	type AppointmentBookingInput,
	type AppointmentInput,
	type AppointmentSlotsInput
} from '../forms/appointments';
import { addressLines, landlordAddress } from './accounts';
import {
	appointmentPath,
	appointmentShareLink,
	appointmentTimes,
	appointmentTokenShape
} from './appointment-links';
import { auditEntry, type AuditContext } from './audit';
import { generateToken, hashToken } from './auth';
import type { Database } from './db';
import { chunk, rowsPerStatement, runBatch } from './db/batch';
import { deleteWithDependents } from './db/dependents';
import { isConflictError } from './db/errors';
import { appointmentBookings, appointments, appointmentSlots, properties } from './db/schema';
import { assertQuota } from './quotas';

// Terminvergabe: general self-service appointment booking (e.g. annual smoke detector checks,
// heating maintenance, meter readings). Each Terminvergabe carries a random booking code so the
// landlord can print or update an editable Aushang PDF with a QR code at any time, and can lock
// or rotate the link whenever needed. Guests book with their name and optional contact details or note
// without an account, and get a personal secret link to move or cancel their slot. Cancelling a
// booking deletes its row immediately and booking audit entries store no guest PII, so deleting
// or cancelling leaves no personal data behind.

export type Appointment = typeof appointments.$inferSelect;
export type AppointmentSlot = typeof appointmentSlots.$inferSelect;
export type AppointmentBooking = typeof appointmentBookings.$inferSelect;

export type AppointmentProperty = {
	id: string;
	name: string;
	street: string;
	postalCode: string;
	city: string;
};

export type AppointmentWithProperty = Appointment & {
	property: AppointmentProperty | null;
};

export type AppointmentRow = AppointmentWithProperty & {
	slotCount: number;
	linkExpired: boolean;
	bookingCount: number;
	freeCount: number;
};

/** The overview shared by the page and the API, without booking codes or guest details. */
export function appointmentSummary(row: AppointmentRow) {
	return {
		id: row.id,
		title: row.title,
		property: row.property ? { id: row.property.id, name: row.property.name } : null,
		slotCount: row.slotCount,
		bookingCount: row.bookingCount,
		freeCount: row.freeCount,
		linkActive: row.bookingCode !== null && !row.linkExpired && !row.closedAt,
		linkExpired: row.linkExpired,
		closedAt: row.closedAt
	};
}

export { appointmentPath, slotEnd, slotLabel };

/** The path of a guest's personal page for their booked slot. */
export const appointmentBookingPath = (token: string) => `/termin/buchung/${token}`;

function formatPropertyAddress(property: AppointmentProperty | null): string | null {
	if (!property) return null;
	return `${property.street}, ${property.postalCode} ${property.city}`;
}

/** Label for audit summaries: "Rauchwarnmelderprüfung · Musterstraße 1" or just the title. */
export function appointmentLabel(appointment: {
	title: string;
	property: { name: string } | null;
}): string {
	return appointment.property
		? `${appointment.title} · ${appointment.property.name}`
		: appointment.title;
}

const propertyColumns = {
	id: properties.id,
	name: properties.name,
	street: properties.street,
	postalCode: properties.postalCode,
	city: properties.city
};

/** One reminder per schedule and day for today's and tomorrow's remaining visits.
 * A locked booking link still has appointments to keep. Never load guest details here. */
export async function upcomingAppointmentDays(
	db: Database,
	accountId: string,
	minute = localMinute()
) {
	const today = minute.slice(0, 10);
	const slots = await db
		.select({
			id: appointments.id,
			title: appointments.title,
			propertyId: appointments.propertyId,
			startsAt: appointmentSlots.startsAt,
			minutes: appointmentSlots.minutes,
			bookings: count()
		})
		.from(appointments)
		.innerJoin(appointmentSlots, eq(appointmentSlots.appointmentId, appointments.id))
		.innerJoin(appointmentBookings, eq(appointmentBookings.slotId, appointmentSlots.id))
		.where(
			and(
				eq(appointments.accountId, accountId),
				eq(appointmentSlots.accountId, accountId),
				eq(appointmentBookings.accountId, accountId),
				isNull(appointments.closedAt),
				gte(appointmentSlots.startsAt, `${today}T00:00`),
				lt(appointmentSlots.startsAt, `${addDays(today, 2)}T00:00`)
			)
		)
		.groupBy(appointmentSlots.id)
		.orderBy(asc(appointmentSlots.startsAt));

	const days = new Map<
		string,
		{
			id: string;
			title: string;
			propertyId: string | null;
			day: string;
			from: string;
			to: string;
			bookings: number;
		}
	>();
	for (const slot of slots) {
		if (appointmentLinkExpired([slot], minute)) continue;
		const { id, title, propertyId, bookings, startsAt } = slot;
		const day = startsAt.slice(0, 10);
		const key = `${id}:${day}`;
		const to = slotEnd(slot);
		const existing = days.get(key);
		if (existing) {
			existing.bookings += bookings;
			if (to > existing.to) existing.to = to;
		} else {
			days.set(key, { id, title, propertyId, day, from: startsAt.slice(11), to, bookings });
		}
	}
	return [...days.values()];
}

/** All Terminvergaben of the account, open ones first, each with slot and active booking counts. */
export async function listAppointments(
	db: Database,
	accountId: string,
	now = new Date()
): Promise<AppointmentRow[]> {
	const [rows, slotRows, bookingRows] = await Promise.all([
		db
			.select({ appointment: appointments, property: propertyColumns })
			.from(appointments)
			.leftJoin(properties, eq(properties.id, appointments.propertyId))
			.where(eq(appointments.accountId, accountId)),
		db
			.select({
				id: appointmentSlots.id,
				appointmentId: appointmentSlots.appointmentId,
				startsAt: appointmentSlots.startsAt,
				minutes: appointmentSlots.minutes,
				capacity: appointmentSlots.capacity
			})
			.from(appointmentSlots)
			.where(eq(appointmentSlots.accountId, accountId)),
		db
			.select({
				appointmentId: appointmentBookings.appointmentId,
				slotId: appointmentBookings.slotId
			})
			.from(appointmentBookings)
			.where(eq(appointmentBookings.accountId, accountId))
	]);
	const slotsByAppointment = new Map<string, typeof slotRows>();
	for (const slot of slotRows) {
		const list = slotsByAppointment.get(slot.appointmentId);
		if (list) list.push(slot);
		else slotsByAppointment.set(slot.appointmentId, [slot]);
	}
	const bookingCountByAppointment = new Map<string, number>();
	const bookedBySlot = new Map<string, number>();
	for (const booking of bookingRows) {
		bookingCountByAppointment.set(
			booking.appointmentId,
			(bookingCountByAppointment.get(booking.appointmentId) ?? 0) + 1
		);
		if (booking.slotId) {
			bookedBySlot.set(booking.slotId, (bookedBySlot.get(booking.slotId) ?? 0) + 1);
		}
	}
	const minute = localMinute(now);
	return rows
		.map(({ appointment, property }) => {
			const ownSlots = slotsByAppointment.get(appointment.id) ?? [];
			const freeCount = ownSlots
				.filter((slot) => slot.startsAt >= minute)
				.reduce(
					(sum, slot) => sum + Math.max(0, slot.capacity - (bookedBySlot.get(slot.id) ?? 0)),
					0
				);
			return {
				...appointment,
				property: property?.id ? property : null,
				slotCount: ownSlots.length,
				linkExpired: appointmentLinkExpired(ownSlots, minute),
				bookingCount: bookingCountByAppointment.get(appointment.id) ?? 0,
				freeCount
			};
		})
		.sort(
			(a, b) =>
				Number(a.closedAt !== null) - Number(b.closedAt !== null) ||
				(b.closedAt ?? '').localeCompare(a.closedAt ?? '') ||
				b.createdAt.getTime() - a.createdAt.getTime()
		);
}

export async function getAppointment(
	db: Database,
	accountId: string,
	appointmentId: string
): Promise<AppointmentWithProperty | undefined> {
	const [row] = await db
		.select({ appointment: appointments, property: propertyColumns })
		.from(appointments)
		.leftJoin(properties, eq(properties.id, appointments.propertyId))
		.where(and(eq(appointments.accountId, accountId), eq(appointments.id, appointmentId)));
	if (!row) return undefined;
	return { ...row.appointment, property: row.property?.id ? row.property : null };
}

async function propertyOfAccount(
	db: Database,
	accountId: string,
	propertyId: string | null
): Promise<AppointmentProperty | null | undefined> {
	if (!propertyId) return null;
	const [property] = await db
		.select(propertyColumns)
		.from(properties)
		.where(and(eq(properties.accountId, accountId), eq(properties.id, propertyId)));
	return property;
}

export async function createAppointment(
	db: Database,
	context: AuditContext,
	input: AppointmentInput
): Promise<{ ok: true; id: string } | { ok: false; reason: 'unknown-property' }> {
	const property = await propertyOfAccount(db, context.accountId, input.propertyId);
	if (property === undefined) return { ok: false, reason: 'unknown-property' };
	await assertQuota(db, context.accountId, 'appointments');
	const id = crypto.randomUUID();
	const bookingCode = generateToken();
	await runBatch(db, [
		db.insert(appointments).values({
			id,
			accountId: context.accountId,
			title: input.title,
			propertyId: input.propertyId,
			contact: input.contact,
			note: input.note,
			bookingCode
		}),
		auditEntry(
			db,
			context,
			'appointment',
			id,
			'create',
			`Terminvergabe ${appointmentLabel({ title: input.title, property })} angelegt`
		)
	]);
	return { ok: true, id };
}

export async function updateAppointment(
	db: Database,
	context: AuditContext,
	appointmentId: string,
	input: AppointmentInput
): Promise<'updated' | 'missing' | 'closed' | 'unknown-property'> {
	const existing = await getAppointment(db, context.accountId, appointmentId);
	if (!existing) return 'missing';
	if (existing.closedAt) return 'closed';
	const property = await propertyOfAccount(db, context.accountId, input.propertyId);
	if (property === undefined) return 'unknown-property';
	const updated = await db
		.update(appointments)
		.set({
			title: input.title,
			propertyId: input.propertyId,
			contact: input.contact,
			note: input.note
		})
		.where(
			and(
				eq(appointments.accountId, context.accountId),
				eq(appointments.id, appointmentId),
				isNull(appointments.closedAt)
			)
		)
		.returning({ id: appointments.id });
	if (updated.length === 0) return 'closed';
	await auditEntry(
		db,
		context,
		'appointment',
		appointmentId,
		'update',
		`Terminvergabe ${appointmentLabel({ title: input.title, property })} geändert`
	);
	return 'updated';
}

export async function closeAppointment(
	db: Database,
	context: AuditContext,
	appointmentId: string,
	date = dayOf(new Date())
): Promise<boolean> {
	const appointment = await getAppointment(db, context.accountId, appointmentId);
	if (!appointment || appointment.closedAt) return false;
	const closed = await db
		.update(appointments)
		.set({ closedAt: date, bookingCode: null })
		.where(
			and(
				eq(appointments.accountId, context.accountId),
				eq(appointments.id, appointmentId),
				isNull(appointments.closedAt)
			)
		)
		.returning({ id: appointments.id });
	if (closed.length === 0) return false;
	await auditEntry(
		db,
		context,
		'appointment',
		appointmentId,
		'update',
		`Terminvergabe ${appointmentLabel(appointment)} abgeschlossen`
	);
	return true;
}

export async function deleteAppointment(
	db: Database,
	context: AuditContext,
	appointmentId: string
): Promise<boolean> {
	const appointment = await getAppointment(db, context.accountId, appointmentId);
	if (!appointment) return false;
	await runBatch(db, [
		...deleteWithDependents(
			db,
			appointments,
			and(eq(appointments.accountId, context.accountId), eq(appointments.id, appointmentId))
		),
		auditEntry(
			db,
			context,
			'appointment',
			appointmentId,
			'delete',
			`Terminvergabe ${appointmentLabel(appointment)} gelöscht`
		)
	]);
	return true;
}

export async function createAppointmentLink(
	db: Database,
	context: AuditContext,
	appointmentId: string
): Promise<string | undefined> {
	const appointment = await getAppointment(db, context.accountId, appointmentId);
	if (!appointment || appointment.closedAt) return undefined;
	const code = generateToken();
	const updated = await db
		.update(appointments)
		.set({ bookingCode: code })
		.where(
			and(
				eq(appointments.accountId, context.accountId),
				eq(appointments.id, appointmentId),
				isNull(appointments.closedAt)
			)
		)
		.returning({ id: appointments.id });
	if (updated.length === 0) return undefined;
	await auditEntry(
		db,
		context,
		'appointment',
		appointmentId,
		'update',
		`Terminvergabe ${appointmentLabel(appointment)}: neuen Buchungslink erstellt`
	);
	return code;
}

export async function revokeAppointmentLink(
	db: Database,
	context: AuditContext,
	appointmentId: string
): Promise<boolean> {
	const appointment = await getAppointment(db, context.accountId, appointmentId);
	if (!appointment || appointment.closedAt) return false;
	const updated = await db
		.update(appointments)
		.set({ bookingCode: null })
		.where(
			and(
				eq(appointments.accountId, context.accountId),
				eq(appointments.id, appointmentId),
				isNull(appointments.closedAt),
				isNotNull(appointments.bookingCode)
			)
		)
		.returning({ id: appointments.id });
	if (updated.length === 0) return false;
	await auditEntry(
		db,
		context,
		'appointment',
		appointmentId,
		'update',
		`Terminvergabe ${appointmentLabel(appointment)}: Buchungslink gesperrt`
	);
	return true;
}

export type AppointmentSlotRow = AppointmentSlot & {
	booked: {
		id: string;
		name: string;
		email: string | null;
		phone: string | null;
		note: string | null;
	}[];
	free: number;
	past: boolean;
};

/** The slots of a Terminvergabe by time, each with its active bookings. */
export async function listAppointmentSlots(
	db: Database,
	accountId: string,
	appointmentId: string,
	now = new Date()
): Promise<AppointmentSlotRow[]> {
	const [slots, bookings] = await Promise.all([
		db
			.select()
			.from(appointmentSlots)
			.where(
				and(
					eq(appointmentSlots.accountId, accountId),
					eq(appointmentSlots.appointmentId, appointmentId)
				)
			)
			.orderBy(asc(appointmentSlots.startsAt)),
		db
			.select({
				id: appointmentBookings.id,
				slotId: appointmentBookings.slotId,
				firstName: appointmentBookings.firstName,
				lastName: appointmentBookings.lastName,
				email: appointmentBookings.email,
				phone: appointmentBookings.phone,
				note: appointmentBookings.note
			})
			.from(appointmentBookings)
			.where(
				and(
					eq(appointmentBookings.accountId, accountId),
					eq(appointmentBookings.appointmentId, appointmentId)
				)
			)
			.orderBy(asc(appointmentBookings.createdAt))
	]);
	const bookingsBySlot = new Map<string, AppointmentSlotRow['booked']>();
	for (const row of bookings) {
		if (!row.slotId) continue;
		const entry = {
			id: row.id,
			name: personName(row),
			email: row.email,
			phone: row.phone,
			note: row.note
		};
		const list = bookingsBySlot.get(row.slotId);
		if (list) list.push(entry);
		else bookingsBySlot.set(row.slotId, [entry]);
	}
	const minute = localMinute(now);
	return slots.map((slot) => {
		const booked = bookingsBySlot.get(slot.id) ?? [];
		return {
			...slot,
			booked,
			free: Math.max(0, slot.capacity - booked.length),
			past: slot.startsAt < minute
		};
	});
}

/** When a schedule goes from expired to usable again, invalidate its old printed links
 * without undoing a lock or a rotation performed by a concurrent request. */
function replaceExpiredCode(db: Database, appointment: Appointment, onlyIfEmpty = false) {
	if (!appointment.bookingCode) return [];
	return [
		db
			.update(appointments)
			.set({ bookingCode: generateToken() })
			.where(
				and(
					eq(appointments.accountId, appointment.accountId),
					eq(appointments.id, appointment.id),
					isNull(appointments.closedAt),
					eq(appointments.bookingCode, appointment.bookingCode),
					onlyIfEmpty
						? notExists(appointmentTimes(db, appointment.accountId, appointment.id))
						: undefined
				)
			)
	];
}

/**
 * Adds a whole plan in one batch, including any code rotation and the audit entry.
 * The API still submits one block and skips duplicate starts. The planner also skips
 * partial overlaps. Undefined when the Terminvergabe is missing or closed;
 * otherwise how many slots were added (times that already exist are skipped) and whether an
 * expired public link was replaced with a new one.
 */
export async function addAppointmentSlots(
	db: Database,
	context: AuditContext,
	appointmentId: string,
	input: AppointmentSlotsInput | AppointmentPlan
): Promise<{ added: number; linkRotated: boolean; addedDays?: number } | undefined> {
	const appointment = await getAppointment(db, context.accountId, appointmentId);
	if (!appointment || appointment.closedAt) return undefined;
	const times = await appointmentTimes(db, context.accountId, appointmentId);
	let starts: string[];
	if ('days' in input) {
		const busy = occupiedByDay(times);
		starts = input.days.flatMap(({ date, ranges }) =>
			previewDay(ranges, input.minutes, busy.get(date)).slots.map(
				({ start }) => date + 'T' + clock(start)
			)
		);
	} else {
		const existing = new Set(times.map((row) => row.startsAt));
		starts = slotStarts(input)
			.map((time) => `${input.date}T${time}`)
			.filter((startsAt) => !existing.has(startsAt));
	}
	if (starts.length === 0) return { added: 0, linkRotated: false };
	const addedDays = new Set(starts.map((s) => s.slice(0, 10))).size;
	const when =
		addedDays === 1 ? 'am ' + formatDate(starts[0].slice(0, 10)) : `an ${addedDays} Tagen`;
	await assertQuota(db, context.accountId, 'appointmentSlots', starts.length);
	const rows = starts.map((startsAt) => ({
		id: crypto.randomUUID(),
		accountId: context.accountId,
		appointmentId,
		startsAt,
		minutes: input.minutes,
		capacity: input.capacity
	}));
	// Adding slots before the last one ends keeps the existing notices valid.
	const minute = localMinute();
	const renew = appointmentLinkExpired(times, minute) && !appointmentLinkExpired(rows, minute);
	const linkRotated = renew && appointment.bookingCode !== null;
	await runBatch(db, [
		...(linkRotated ? replaceExpiredCode(db, appointment) : []),
		...chunk(rows, rowsPerStatement(appointmentSlots)).map((group) =>
			db.insert(appointmentSlots).values(group).onConflictDoNothing()
		),
		auditEntry(
			db,
			context,
			'appointment',
			appointmentId,
			'update',
			`Terminvergabe ${appointmentLabel(appointment)}: ${starts.length === 1 ? 'einen Termin' : `${starts.length} Termine`} ${when} angelegt${linkRotated ? ' und neuen Buchungslink erstellt' : ''}`
		)
	]);
	return { added: starts.length, linkRotated, ...('days' in input ? { addedDays } : {}) };
}

/**
 * Deletes an unbooked slot atomically. Returns 'booked' when an active booking holds it (even if
 * booked concurrently), or false when the slot or Terminvergabe does not exist.
 */
export async function deleteAppointmentSlot(
	db: Database,
	context: AuditContext,
	appointmentId: string,
	slotId: string
): Promise<true | false | 'booked'> {
	const appointment = await getAppointment(db, context.accountId, appointmentId);
	if (!appointment) return false;
	const slot = await slotOfAppointment(db, context.accountId, appointmentId, slotId);
	if (!slot) return false;
	const remove = db
		.delete(appointmentSlots)
		.where(
			and(
				eq(appointmentSlots.accountId, context.accountId),
				eq(appointmentSlots.appointmentId, appointmentId),
				eq(appointmentSlots.id, slotId),
				notExists(
					db
						.select({ id: appointmentBookings.id })
						.from(appointmentBookings)
						.where(eq(appointmentBookings.slotId, slotId))
				)
			)
		);
	// Removing the very last elapsed slot makes this a draft again. Never let the
	// previous public link come back, even between deleting and adding slots.
	if (appointment.bookingCode && appointmentLinkExpired([slot], localMinute())) {
		await runBatch(db, [remove, ...replaceExpiredCode(db, appointment, true)]);
		if (await slotOfAppointment(db, context.accountId, appointmentId, slotId)) return 'booked';
	} else {
		const deleted = await remove.returning({ id: appointmentSlots.id });
		if (deleted.length === 0) {
			return (await slotOfAppointment(db, context.accountId, appointmentId, slotId))
				? 'booked'
				: false;
		}
	}
	await auditEntry(
		db,
		context,
		'appointment',
		appointmentId,
		'update',
		`Terminvergabe ${appointmentLabel(appointment)}: Termin ${slotLabel(slot)} gelöscht`
	);
	return true;
}

/** Cancels an active booking from the landlord's side, immediately deleting guest PII and freeing the slot. */
export async function cancelBookingByLandlord(
	db: Database,
	context: AuditContext,
	appointmentId: string,
	bookingId: string
): Promise<boolean> {
	const appointment = await getAppointment(db, context.accountId, appointmentId);
	if (!appointment || appointment.closedAt) return false;
	const deleted = await db
		.delete(appointmentBookings)
		.where(
			and(
				eq(appointmentBookings.accountId, context.accountId),
				eq(appointmentBookings.appointmentId, appointmentId),
				eq(appointmentBookings.id, bookingId)
			)
		)
		.returning({ id: appointmentBookings.id, startsAt: appointmentBookings.startsAt });
	if (deleted.length === 0) return false;
	await auditEntry(
		db,
		context,
		'appointment_booking',
		bookingId,
		'delete',
		`Terminbuchung am ${formatDate(deleted[0].startsAt.slice(0, 10))}, ${deleted[0].startsAt.slice(11)} Uhr für ${appointmentLabel(appointment)} storniert`
	);
	return true;
}

// Editable printable notice (Aushang / Brief) with QR code, link and contact.

/**
 * Replaces the custom paragraphs of the printable notice, edited on its sheet. Undefined when the
 * Terminvergabe is not in the account or is closed.
 */
export async function updateAppointmentNoticeText(
	db: Database,
	context: AuditContext,
	appointmentId: string,
	paragraphs: unknown
): Promise<LetterTextResult | undefined> {
	const appointment = await getAppointment(db, context.accountId, appointmentId);
	if (!appointment || appointment.closedAt) return undefined;
	const result = editedLetterText(paragraphs, 1);
	if (!result.ok || result.text === appointment.noticeText) return result;
	const updated = await db
		.update(appointments)
		.set({ noticeText: result.text })
		.where(
			and(
				eq(appointments.accountId, context.accountId),
				eq(appointments.id, appointmentId),
				isNull(appointments.closedAt)
			)
		)
		.returning({ id: appointments.id });
	if (updated.length === 0) return undefined;
	await auditEntry(
		db,
		context,
		'appointment',
		appointmentId,
		'update',
		`Aushang-Text für ${appointmentLabel(appointment)} geändert`
	);
	return result;
}

/** Resets a customized Aushang text back to the auto-generated default. */
export async function resetAppointmentNoticeText(
	db: Database,
	context: AuditContext,
	appointmentId: string
): Promise<boolean> {
	const appointment = await getAppointment(db, context.accountId, appointmentId);
	if (!appointment || appointment.closedAt) return false;
	const updated = await db
		.update(appointments)
		.set({ noticeText: null })
		.where(
			and(
				eq(appointments.accountId, context.accountId),
				eq(appointments.id, appointmentId),
				isNull(appointments.closedAt),
				isNotNull(appointments.noticeText)
			)
		)
		.returning({ id: appointments.id });
	if (updated.length === 0) return false;
	await auditEntry(
		db,
		context,
		'appointment',
		appointmentId,
		'update',
		`Aushang-Text für ${appointmentLabel(appointment)} auf Standard zurückgesetzt`
	);
	return true;
}

/** The editable text alone needs neither the public URL nor the personal booking links. */
export function appointmentNoticeParagraphs(
	appointment: AppointmentWithProperty,
	slots: AppointmentSlotRow[],
	hasBookingLink: boolean
) {
	if (appointment.noticeText) return appointment.noticeText.split('\n\n');
	return defaultNoticeParagraphs({
		title: appointment.title,
		address: formatPropertyAddress(appointment.property),
		note: appointment.note,
		contact: appointment.contact,
		hasBookingLink,
		days: [...new Set(slots.filter((slot) => !slot.past).map((slot) => slot.startsAt.slice(0, 10)))]
	});
}

/** Builds the printable DIN 5008 Aushang / Brief with QR code, link and contact details. */
export async function appointmentNoticeLetter(
	db: Database,
	accountId: string,
	appointmentId: string,
	origin: string,
	now = new Date()
): Promise<{ letter: Letter; filename: string } | undefined> {
	const appointment = await getAppointment(db, accountId, appointmentId);
	if (!appointment) return undefined;
	const [landlord, slots] = await Promise.all([
		landlordAddress(db, accountId, appointment.propertyId ?? undefined),
		listAppointmentSlots(db, accountId, appointmentId, now)
	]);
	const { bookingUrl } = await appointmentShareLink(db, appointment, slots, origin, now);
	const paragraphs = appointmentNoticeParagraphs(appointment, slots, Boolean(bookingUrl));
	const blocks: LetterBlock[] = [
		...paragraphs.map((paragraph) => ({ paragraph })),
		...(bookingUrl
			? [
					{
						qrCode: {
							payload: bookingUrl,
							title: 'Termin vereinbaren',
							lines: [
								bookingUrl,
								...(bookingUrl.includes('/t/')
									? ['Die Bindestriche im Code können Sie weglassen.']
									: []),
								...(appointment.contact ? [`Bei Rückfragen: ${appointment.contact}`] : [])
							]
						}
					}
				]
			: [])
	];
	const recipient = appointment.property
		? [
				'An alle Bewohnerinnen und Bewohner',
				appointment.property.street,
				`${appointment.property.postalCode} ${appointment.property.city}`
			]
		: ['An alle Bewohnerinnen und Bewohner'];
	const date = formatDate(dayOf(now));
	const letter: Letter = {
		sender: addressLines(landlord),
		recipient,
		date: landlord.city ? `${landlord.city}, ${date}` : date,
		subject: appointment.title,
		paragraphs: [],
		blocks,
		closing: landlord.name ? ['Mit freundlichen Grüßen', '', landlord.name] : undefined
	};
	return { letter, filename: `Aushang ${appointment.title}.pdf` };
}

// Public booking pages (/termin/<code> and /termin/buchung/<token>).

export type OpenAppointmentSlot = {
	id: string;
	startsAt: string;
	minutes: number;
	label: string;
	free: number;
};

function openSlots(rows: AppointmentSlotRow[]): OpenAppointmentSlot[] {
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

export type PublicAppointmentPage = {
	appointment: AppointmentWithProperty;
	address: string | null;
	landlord: Awaited<ReturnType<typeof landlordAddress>>;
	slots: OpenAppointmentSlot[];
};

/** What /termin/<code> opens, or undefined when unknown, expired, locked or closed. */
export async function appointmentByCode(
	db: Database,
	code: string,
	now = new Date()
): Promise<PublicAppointmentPage | undefined> {
	if (!appointmentTokenShape.test(code)) return undefined;
	const [row] = await db
		.select({ id: appointments.id, accountId: appointments.accountId })
		.from(appointments)
		.where(eq(appointments.bookingCode, code));
	if (!row) return undefined;
	const appointment = await getAppointment(db, row.accountId, row.id);
	if (!appointment || appointment.closedAt || appointment.bookingCode !== code) return undefined;
	const [landlord, slots] = await Promise.all([
		landlordAddress(db, row.accountId, appointment.propertyId ?? undefined),
		listAppointmentSlots(db, row.accountId, row.id, now)
	]);
	if (appointmentLinkExpired(slots, localMinute(now))) return undefined;
	return {
		appointment,
		address: formatPropertyAddress(appointment.property),
		landlord,
		slots: openSlots(slots)
	};
}

/**
 * Fails the batch when the slot holds more active bookings than its capacity: copies the slot
 * onto its own primary key, which SQLite refuses, preventing concurrent overbooking.
 */
function capacityGuard(db: Database, slotId: string) {
	const taken = db
		.select({ count: sql<number>`count(*)` })
		.from(appointmentBookings)
		.where(eq(appointmentBookings.slotId, slotId));
	return db.insert(appointmentSlots).select(
		db
			.select()
			.from(appointmentSlots)
			.where(and(eq(appointmentSlots.id, slotId), gt(sql`(${taken})`, appointmentSlots.capacity)))
	);
}

/**
 * Fails the batch if the appointment was closed or its booking link was locked/rotated while the
 * request was in flight (and optionally if a booking being moved was cancelled concurrently).
 */
function openAppointmentGuard(
	db: Database,
	appointmentId: string,
	options: { code?: string; bookingId?: string }
) {
	const invalidState = [
		isNotNull(appointments.closedAt),
		isNull(appointments.bookingCode),
		...(options.code ? [ne(appointments.bookingCode, options.code)] : []),
		...(options.bookingId
			? [
					notExists(
						db
							.select({ id: appointmentBookings.id })
							.from(appointmentBookings)
							.where(eq(appointmentBookings.id, options.bookingId))
					)
				]
			: [])
	];
	return db.insert(appointments).select(
		db
			.select()
			.from(appointments)
			.where(and(eq(appointments.id, appointmentId), or(...invalidState)))
	);
}

async function runGuarded(run: () => Promise<unknown>): Promise<boolean> {
	try {
		await run();
		return true;
	} catch (cause) {
		if (isConflictError(cause)) return false;
		throw cause;
	}
}

async function slotOfAppointment(
	db: Database,
	accountId: string,
	appointmentId: string,
	slotId: string
): Promise<AppointmentSlot | undefined> {
	const [slot] = await db
		.select()
		.from(appointmentSlots)
		.where(
			and(
				eq(appointmentSlots.accountId, accountId),
				eq(appointmentSlots.appointmentId, appointmentId),
				eq(appointmentSlots.id, slotId)
			)
		);
	return slot;
}

/** Match the same contact inside the write batch, even when two requests chose different slots. */
function bookingForContact(
	db: Database,
	appointment: AppointmentWithProperty,
	input: Pick<AppointmentBookingInput, 'email' | 'phone'>
) {
	const email = input.email?.toLowerCase();
	const phone = input.phone?.replace(/\D/g, '') ?? '';
	if (!email && phone.length < 5) return null;
	// SQLite has no regexp_replace. Keep the original formatting and compare only ASCII digits
	// (at most 50 characters per phone), including for bookings made before this check.
	const storedDigits = sql`(with recursive digits(rest, value) as (
		select ${appointmentBookings.phone}, ''
		union all
		select substr(rest, 2), value || case when substr(rest, 1, 1) glob '[0-9]'
			then substr(rest, 1, 1) else '' end
		from digits where rest <> ''
	) select value from digits where rest = '')`;
	return db
		.select()
		.from(appointmentBookings)
		.where(
			and(
				eq(appointmentBookings.accountId, appointment.accountId),
				eq(appointmentBookings.appointmentId, appointment.id),
				isNotNull(appointmentBookings.slotId),
				or(
					email ? sql`lower(${appointmentBookings.email}) = ${email}` : undefined,
					phone.length >= 5 ? sql`${storedDigits} = ${phone}` : undefined
				)
			)
		)
		.limit(1);
}

export type AppointmentBookingResult =
	| { ok: true; token: string }
	| { ok: false; reason: 'invalid' | 'full' | 'past' | 'booked' | 'unavailable' };

/** Books a slot through /termin/<code> and returns the guest's personal manage/cancel token. */
export async function bookAppointment(
	db: Database,
	code: string,
	input: AppointmentBookingInput,
	now = new Date()
): Promise<AppointmentBookingResult> {
	const page = await appointmentByCode(db, code, now);
	if (!page) return { ok: false, reason: 'invalid' };
	const { appointment } = page;
	const openSlot = page.slots.find((item) => item.id === input.slotId);
	if (!openSlot) {
		const slot = await slotOfAppointment(db, appointment.accountId, appointment.id, input.slotId);
		if (!slot) return { ok: false, reason: 'invalid' };
		return { ok: false, reason: 'past' };
	}
	if (openSlot.startsAt < localMinute(now)) return { ok: false, reason: 'past' };
	if (openSlot.free <= 0) return { ok: false, reason: 'full' };
	const duplicate = bookingForContact(db, appointment, input);
	try {
		await assertQuota(db, appointment.accountId, 'appointmentBookings');
	} catch {
		return { ok: false, reason: 'unavailable' };
	}
	const id = crypto.randomUUID();
	const token = generateToken();
	const tokenHash = await hashToken(token);
	const booked = await runGuarded(() =>
		runBatch(db, [
			// Like capacityGuard, an existing match conflicts with its own primary key.
			...(duplicate ? [db.insert(appointmentBookings).select(duplicate)] : []),
			db.insert(appointmentBookings).values({
				id,
				accountId: appointment.accountId,
				appointmentId: appointment.id,
				slotId: openSlot.id,
				startsAt: openSlot.startsAt,
				firstName: input.firstName,
				lastName: input.lastName,
				email: input.email,
				phone: input.phone,
				note: input.note,
				tokenHash,
				createdAt: now
			}),
			auditEntry(
				db,
				{ accountId: appointment.accountId, userId: null },
				'appointment_booking',
				id,
				'create',
				`Termin ${openSlot.label} für ${appointmentLabel(appointment)} gebucht`
			),
			openAppointmentGuard(db, appointment.id, { code }),
			capacityGuard(db, openSlot.id)
		])
	);
	if (booked) return { ok: true, token };
	if (duplicate && (await duplicate).length) return { ok: false, reason: 'booked' };
	const stillOpen = await appointmentByCode(db, code, now);
	const stillHasSlot = stillOpen?.slots.some((slot) => slot.id === openSlot.id);
	return { ok: false, reason: stillHasSlot ? 'full' : 'invalid' };
}

export type BookedAppointmentPage = {
	appointment: AppointmentWithProperty;
	address: string | null;
	landlord: Awaited<ReturnType<typeof landlordAddress>>;
	booking: AppointmentBooking;
	slot: AppointmentSlot | undefined;
	/** Other slots with a free place, to move to (empty when public link is locked). */
	slots: OpenAppointmentSlot[];
};

/** What /termin/buchung/<token> opens, or undefined when unknown, cancelled or closed. */
export async function appointmentBookingByToken(
	db: Database,
	token: string,
	now = new Date()
): Promise<BookedAppointmentPage | undefined> {
	if (!appointmentTokenShape.test(token)) return undefined;
	const [booking] = await db
		.select()
		.from(appointmentBookings)
		.where(eq(appointmentBookings.tokenHash, await hashToken(token)));
	if (!booking) return undefined;
	const appointment = await getAppointment(db, booking.accountId, booking.appointmentId);
	if (!appointment || appointment.closedAt) return undefined;
	const [landlord, rows] = await Promise.all([
		landlordAddress(db, booking.accountId, appointment.propertyId ?? undefined),
		listAppointmentSlots(db, booking.accountId, appointment.id, now)
	]);
	const slot = rows.find((row) => row.id === booking.slotId);
	return {
		appointment,
		address: formatPropertyAddress(appointment.property),
		landlord,
		booking,
		slot,
		slots: appointment.bookingCode
			? openSlots(rows).filter((row) => row.id !== slot?.id && row.free > 0)
			: []
	};
}

export async function moveAppointmentBooking(
	db: Database,
	token: string,
	slotId: string,
	now = new Date()
): Promise<{ ok: true } | { ok: false; reason: 'invalid' | 'full' | 'past' }> {
	const page = await appointmentBookingByToken(db, token, now);
	if (!page) return { ok: false, reason: 'invalid' };
	const { booking, appointment } = page;
	const slot = await slotOfAppointment(db, appointment.accountId, appointment.id, slotId);
	if (!slot) return { ok: false, reason: 'invalid' };
	if (slot.startsAt < localMinute(now)) return { ok: false, reason: 'past' };
	if (!page.slots.some((open) => open.id === slot.id)) return { ok: false, reason: 'full' };
	const moved = await runGuarded(() =>
		runBatch(db, [
			db
				.update(appointmentBookings)
				.set({ slotId: slot.id, startsAt: slot.startsAt })
				.where(eq(appointmentBookings.id, booking.id)),
			auditEntry(
				db,
				{ accountId: appointment.accountId, userId: null },
				'appointment_booking',
				booking.id,
				'update',
				`Termin für ${appointmentLabel(appointment)} auf ${slotLabel(slot)} verlegt`
			),
			openAppointmentGuard(db, appointment.id, { bookingId: booking.id }),
			capacityGuard(db, slot.id)
		])
	);
	if (moved) return { ok: true };
	const stillValid = await appointmentBookingByToken(db, token, now);
	const stillHasSlot = stillValid?.slots.some((open) => open.id === slot.id);
	return { ok: false, reason: stillHasSlot ? 'full' : 'invalid' };
}

/** Guest cancels their booking: immediately deletes the booking row and frees the slot. */
export async function cancelAppointmentBooking(
	db: Database,
	token: string,
	now = new Date()
): Promise<boolean> {
	const page = await appointmentBookingByToken(db, token, now);
	if (!page) return false;
	const { booking, appointment } = page;
	const deleted = await db
		.delete(appointmentBookings)
		.where(eq(appointmentBookings.id, booking.id))
		.returning({ id: appointmentBookings.id });
	if (deleted.length === 0) return false;
	await auditEntry(
		db,
		{ accountId: appointment.accountId, userId: null },
		'appointment_booking',
		booking.id,
		'delete',
		`Terminbuchung am ${formatDate(booking.startsAt.slice(0, 10))}, ${booking.startsAt.slice(11)} Uhr für ${appointmentLabel(appointment)} abgesagt`
	);
	return true;
}

/** The booked slot as an iCalendar event for the guest's own calendar. */
export function appointmentBookingCalendar(
	page: BookedAppointmentPage,
	now = new Date()
): string | undefined {
	const slot = page.slot ?? { startsAt: page.booking.startsAt, minutes: 30 };
	const description = [
		page.appointment.note,
		page.appointment.contact ? `Bei Rückfragen: ${page.appointment.contact}` : null
	]
		.filter(Boolean)
		.join('\n\n');
	return calendarEvent({
		prodId: '-//mietkartei//Terminvergabe//DE',
		uid: `appointment-${page.booking.id}@mietkartei`,
		summary: page.appointment.title,
		location: page.address,
		description: description || null,
		startsAt: slot.startsAt,
		minutes: slot.minutes,
		now
	});
}
