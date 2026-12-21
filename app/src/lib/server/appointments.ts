import { and, asc, eq, gt, isNotNull, isNull, sql } from 'drizzle-orm';
import { formatDate, localMinute, today } from '../dates';
import { calendarEvent, defaultNoticeParagraphs, slotEnd, slotLabel } from '../domain/appointments';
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
// or rotate the link whenever needed. Guests book with name, contact and an optional unit/note
// without an account, and get a personal secret link to move or cancel their slot.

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
	bookingCount: number;
	freeCount: number;
};

export { slotEnd, slotLabel };

/** The path of the public booking page. */
export const appointmentPath = (code: string) => `/termin/${code}`;

/** The path of a guest's personal page for their booked slot. */
export const appointmentBookingPath = (token: string) => `/termin/buchung/${token}`;

const tokenShape = /^[A-Za-z0-9_-]{20,100}$/;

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
			.where(
				and(eq(appointmentBookings.accountId, accountId), isNull(appointmentBookings.cancelledAt))
			)
	]);
	const minute = localMinute(now);
	return rows
		.map(({ appointment, property }) => {
			const ownSlots = slotRows.filter((slot) => slot.appointmentId === appointment.id);
			const ownBookings = bookingRows.filter((booking) => booking.appointmentId === appointment.id);
			const bookedBySlot = new Map<string, number>();
			for (const booking of ownBookings) {
				if (!booking.slotId) continue;
				bookedBySlot.set(booking.slotId, (bookedBySlot.get(booking.slotId) ?? 0) + 1);
			}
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
				bookingCount: ownBookings.length,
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
): Promise<'updated' | 'missing' | 'unknown-property'> {
	const existing = await getAppointment(db, context.accountId, appointmentId);
	if (!existing) return 'missing';
	const property = await propertyOfAccount(db, context.accountId, input.propertyId);
	if (property === undefined) return 'unknown-property';
	await runBatch(db, [
		db
			.update(appointments)
			.set({
				title: input.title,
				propertyId: input.propertyId,
				contact: input.contact,
				note: input.note
			})
			.where(
				and(eq(appointments.accountId, context.accountId), eq(appointments.id, appointmentId))
			),
		auditEntry(
			db,
			context,
			'appointment',
			appointmentId,
			'update',
			`Terminvergabe ${appointmentLabel({ title: input.title, property })} geändert`
		)
	]);
	return 'updated';
}

export async function closeAppointment(
	db: Database,
	context: AuditContext,
	appointmentId: string,
	date = today()
): Promise<boolean> {
	const appointment = await getAppointment(db, context.accountId, appointmentId);
	if (!appointment || appointment.closedAt) return false;
	await runBatch(db, [
		db
			.update(appointments)
			.set({ closedAt: date, bookingCode: null })
			.where(
				and(eq(appointments.accountId, context.accountId), eq(appointments.id, appointmentId))
			),
		auditEntry(
			db,
			context,
			'appointment',
			appointmentId,
			'update',
			`Terminvergabe ${appointmentLabel(appointment)} abgeschlossen`
		)
	]);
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
	await runBatch(db, [
		db
			.update(appointments)
			.set({ bookingCode: code })
			.where(
				and(eq(appointments.accountId, context.accountId), eq(appointments.id, appointmentId))
			),
		auditEntry(
			db,
			context,
			'appointment',
			appointmentId,
			'update',
			`Terminvergabe ${appointmentLabel(appointment)}: neuen Buchungslink erstellt`
		)
	]);
	return code;
}

export async function revokeAppointmentLink(
	db: Database,
	context: AuditContext,
	appointmentId: string
): Promise<boolean> {
	const appointment = await getAppointment(db, context.accountId, appointmentId);
	if (!appointment) return false;
	await runBatch(db, [
		db
			.update(appointments)
			.set({ bookingCode: null })
			.where(
				and(eq(appointments.accountId, context.accountId), eq(appointments.id, appointmentId))
			),
		auditEntry(
			db,
			context,
			'appointment',
			appointmentId,
			'update',
			`Terminvergabe ${appointmentLabel(appointment)}: Buchungslink gesperrt`
		)
	]);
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
			.select()
			.from(appointmentBookings)
			.where(
				and(
					eq(appointmentBookings.accountId, accountId),
					eq(appointmentBookings.appointmentId, appointmentId),
					isNull(appointmentBookings.cancelledAt)
				)
			)
			.orderBy(asc(appointmentBookings.createdAt))
	]);
	const minute = localMinute(now);
	return slots.map((slot) => {
		const booked = bookings
			.filter((row) => row.slotId === slot.id)
			.map((row) => ({
				id: row.id,
				name: personName(row),
				email: row.email,
				phone: row.phone,
				note: row.note
			}));
		return {
			...slot,
			booked,
			free: Math.max(0, slot.capacity - booked.length),
			past: slot.startsAt < minute
		};
	});
}

/**
 * Adds a block of slots on one day. Undefined when the Terminvergabe is missing or closed;
 * otherwise the number of slots added (times that already exist are skipped).
 */
export async function addAppointmentSlots(
	db: Database,
	context: AuditContext,
	appointmentId: string,
	input: AppointmentSlotsInput
): Promise<number | undefined> {
	const appointment = await getAppointment(db, context.accountId, appointmentId);
	if (!appointment || appointment.closedAt) return undefined;
	const existing = new Set(
		(
			await db
				.select({ startsAt: appointmentSlots.startsAt })
				.from(appointmentSlots)
				.where(
					and(
						eq(appointmentSlots.accountId, context.accountId),
						eq(appointmentSlots.appointmentId, appointmentId)
					)
				)
		).map((row) => row.startsAt)
	);
	const starts = slotStarts(input)
		.map((time) => `${input.date}T${time}`)
		.filter((startsAt) => !existing.has(startsAt));
	if (starts.length === 0) return 0;
	await assertQuota(db, context.accountId, 'appointmentSlots', starts.length);
	const rows = starts.map((startsAt) => ({
		id: crypto.randomUUID(),
		accountId: context.accountId,
		appointmentId,
		startsAt,
		minutes: input.minutes,
		capacity: input.capacity
	}));
	await runBatch(db, [
		...chunk(rows, rowsPerStatement(appointmentSlots)).map((group) =>
			db.insert(appointmentSlots).values(group)
		),
		auditEntry(
			db,
			context,
			'appointment',
			appointmentId,
			'update',
			`Terminvergabe ${appointmentLabel(appointment)}: ${starts.length === 1 ? 'einen Termin' : `${starts.length} Termine`} am ${formatDate(input.date)} angelegt`
		)
	]);
	return starts.length;
}

/**
 * Deletes an unbooked slot. 'booked' when an active booking holds it; false when missing.
 */
export async function deleteAppointmentSlot(
	db: Database,
	context: AuditContext,
	appointmentId: string,
	slotId: string
): Promise<true | false | 'booked'> {
	const appointment = await getAppointment(db, context.accountId, appointmentId);
	if (!appointment) return false;
	const [slot] = await db
		.select()
		.from(appointmentSlots)
		.where(
			and(
				eq(appointmentSlots.accountId, context.accountId),
				eq(appointmentSlots.appointmentId, appointmentId),
				eq(appointmentSlots.id, slotId)
			)
		);
	if (!slot) return false;
	const [taken] = await db
		.select({ id: appointmentBookings.id })
		.from(appointmentBookings)
		.where(
			and(
				eq(appointmentBookings.accountId, context.accountId),
				eq(appointmentBookings.slotId, slotId),
				isNull(appointmentBookings.cancelledAt)
			)
		)
		.limit(1);
	if (taken) return 'booked';
	await runBatch(db, [
		db
			.update(appointmentBookings)
			.set({ slotId: null })
			.where(
				and(
					eq(appointmentBookings.accountId, context.accountId),
					eq(appointmentBookings.slotId, slotId)
				)
			),
		db.delete(appointmentSlots).where(eq(appointmentSlots.id, slotId)),
		auditEntry(
			db,
			context,
			'appointment',
			appointmentId,
			'update',
			`Terminvergabe ${appointmentLabel(appointment)}: Termin ${slotLabel(slot)} gelöscht`
		)
	]);
	return true;
}

/** Cancels an active booking from the landlord's side, freeing the slot and invalidating its token. */
export async function cancelBookingByLandlord(
	db: Database,
	context: AuditContext,
	appointmentId: string,
	bookingId: string,
	now = new Date()
): Promise<boolean> {
	const appointment = await getAppointment(db, context.accountId, appointmentId);
	if (!appointment) return false;
	const [booking] = await db
		.select()
		.from(appointmentBookings)
		.where(
			and(
				eq(appointmentBookings.accountId, context.accountId),
				eq(appointmentBookings.appointmentId, appointmentId),
				eq(appointmentBookings.id, bookingId),
				isNull(appointmentBookings.cancelledAt)
			)
		);
	if (!booking) return false;
	await runBatch(db, [
		db
			.update(appointmentBookings)
			.set({ cancelledAt: now, slotId: null, tokenHash: null })
			.where(eq(appointmentBookings.id, booking.id)),
		auditEntry(
			db,
			context,
			'appointment_booking',
			booking.id,
			'update',
			`Terminbuchung von ${personName(booking)} für ${appointmentLabel(appointment)} storniert`
		)
	]);
	return true;
}

// Editable printable notice (Aushang / Brief) with QR code, link and contact.

/**
 * Replaces the custom paragraphs of the printable notice, edited on its sheet. Undefined when the
 * Terminvergabe is not in the account.
 */
export async function updateAppointmentNoticeText(
	db: Database,
	context: AuditContext,
	appointmentId: string,
	paragraphs: unknown
): Promise<LetterTextResult | undefined> {
	const appointment = await getAppointment(db, context.accountId, appointmentId);
	if (!appointment) return undefined;
	const result = editedLetterText(paragraphs, 1);
	if (!result.ok || result.text === appointment.noticeText) return result;
	await runBatch(db, [
		db
			.update(appointments)
			.set({ noticeText: result.text })
			.where(
				and(eq(appointments.accountId, context.accountId), eq(appointments.id, appointmentId))
			),
		auditEntry(
			db,
			context,
			'appointment',
			appointmentId,
			'update',
			`Aushang-Text für ${appointmentLabel(appointment)} geändert`
		)
	]);
	return result;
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
		landlordAddress(db, accountId),
		listAppointmentSlots(db, accountId, appointmentId, now)
	]);
	const address = formatPropertyAddress(appointment.property);
	const upcomingDays = [
		...new Set(slots.filter((slot) => !slot.past).map((slot) => slot.startsAt.slice(0, 10)))
	];
	const paragraphs = appointment.noticeText
		? appointment.noticeText.split('\n\n')
		: defaultNoticeParagraphs({
				title: appointment.title,
				address,
				note: appointment.note,
				contact: appointment.contact,
				days: upcomingDays
			});
	const bookingUrl = appointment.bookingCode
		? `${origin}${appointmentPath(appointment.bookingCode)}`
		: null;
	const blocks: LetterBlock[] = [
		...paragraphs.map((paragraph) => ({ paragraph })),
		...(bookingUrl
			? [
					{
						qrCode: {
							payload: bookingUrl,
							title: 'Termin online buchen: QR-Code scannen',
							lines: [
								bookingUrl,
								...(appointment.contact ? [`Kontakt bei Rückfragen: ${appointment.contact}`] : [])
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
	const date = formatDate(today());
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

/** What /termin/<code> opens, or undefined when unknown, locked or closed. */
export async function appointmentByCode(
	db: Database,
	code: string,
	now = new Date()
): Promise<PublicAppointmentPage | undefined> {
	if (!tokenShape.test(code)) return undefined;
	const [row] = await db
		.select({ id: appointments.id, accountId: appointments.accountId })
		.from(appointments)
		.where(eq(appointments.bookingCode, code));
	if (!row) return undefined;
	const appointment = await getAppointment(db, row.accountId, row.id);
	if (!appointment || appointment.closedAt) return undefined;
	const [landlord, slots] = await Promise.all([
		landlordAddress(db, row.accountId),
		listAppointmentSlots(db, row.accountId, row.id, now)
	]);
	return {
		appointment,
		address: formatPropertyAddress(appointment.property),
		landlord,
		slots: openSlots(slots)
	};
}

/**
 * Fails the batch when the slot holds more active bookings than it has capacity: copies the slot
 * onto its own primary key, which SQLite refuses, preventing two concurrent last-seat bookings.
 */
function capacityGuard(db: Database, slotId: string) {
	const taken = db
		.select({ count: sql<number>`count(*)` })
		.from(appointmentBookings)
		.where(and(eq(appointmentBookings.slotId, slotId), isNull(appointmentBookings.cancelledAt)));
	return db.insert(appointmentSlots).select(
		db
			.select()
			.from(appointmentSlots)
			.where(and(eq(appointmentSlots.id, slotId), gt(sql`(${taken})`, appointmentSlots.capacity)))
	);
}

async function withinCapacity(run: () => Promise<unknown>): Promise<boolean> {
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

const digits = (phone: string) => phone.replace(/\D/g, '');

async function alreadyBooked(
	db: Database,
	appointment: AppointmentWithProperty,
	input: Pick<AppointmentBookingInput, 'email' | 'phone'>
): Promise<boolean> {
	const rows = await db
		.select({ email: appointmentBookings.email, phone: appointmentBookings.phone })
		.from(appointmentBookings)
		.where(
			and(
				eq(appointmentBookings.accountId, appointment.accountId),
				eq(appointmentBookings.appointmentId, appointment.id),
				isNotNull(appointmentBookings.slotId),
				isNull(appointmentBookings.cancelledAt)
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

export type AppointmentBookingResult =
	{ ok: true; token: string } | { ok: false; reason: 'invalid' | 'full' | 'past' | 'booked' };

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
	const slot = await slotOfAppointment(db, appointment.accountId, appointment.id, input.slotId);
	if (!slot) return { ok: false, reason: 'invalid' };
	if (slot.startsAt < localMinute(now)) return { ok: false, reason: 'past' };
	if (!page.slots.some((open) => open.id === slot.id && open.free > 0)) {
		return { ok: false, reason: 'full' };
	}
	if (await alreadyBooked(db, appointment, input)) return { ok: false, reason: 'booked' };
	await assertQuota(db, appointment.accountId, 'appointmentBookings');
	const id = crypto.randomUUID();
	const token = generateToken();
	const tokenHash = await hashToken(token);
	const booked = await withinCapacity(() =>
		runBatch(db, [
			db.insert(appointmentBookings).values({
				id,
				accountId: appointment.accountId,
				appointmentId: appointment.id,
				slotId: slot.id,
				startsAt: slot.startsAt,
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
				`${personName(input)} hat für ${appointmentLabel(appointment)} den Termin ${slotLabel(slot)} gebucht`
			),
			capacityGuard(db, slot.id)
		])
	);
	return booked ? { ok: true, token } : { ok: false, reason: 'full' };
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
	if (!tokenShape.test(token)) return undefined;
	const [booking] = await db
		.select()
		.from(appointmentBookings)
		.where(
			and(
				eq(appointmentBookings.tokenHash, await hashToken(token)),
				isNull(appointmentBookings.cancelledAt)
			)
		);
	if (!booking) return undefined;
	const appointment = await getAppointment(db, booking.accountId, booking.appointmentId);
	if (!appointment || appointment.closedAt) return undefined;
	const [landlord, rows] = await Promise.all([
		landlordAddress(db, booking.accountId),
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
	const moved = await withinCapacity(() =>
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
				`${personName(booking)} hat den Termin für ${appointmentLabel(appointment)} auf ${slotLabel(slot)} verlegt`
			),
			capacityGuard(db, slot.id)
		])
	);
	return moved ? { ok: true } : { ok: false, reason: 'full' };
}

export async function cancelAppointmentBooking(
	db: Database,
	token: string,
	now = new Date()
): Promise<boolean> {
	const page = await appointmentBookingByToken(db, token, now);
	if (!page) return false;
	const { booking, appointment } = page;
	const cancelled = await db
		.update(appointmentBookings)
		.set({ cancelledAt: now, slotId: null, tokenHash: null })
		.where(and(eq(appointmentBookings.id, booking.id), isNull(appointmentBookings.cancelledAt)))
		.returning({ id: appointmentBookings.id });
	if (cancelled.length === 0) return false;
	await auditEntry(
		db,
		{ accountId: appointment.accountId, userId: null },
		'appointment_booking',
		booking.id,
		'update',
		`${personName(booking)} hat den Termin für ${appointmentLabel(appointment)} abgesagt`
	);
	return true;
}

/** The booked slot as an iCalendar event for the guest's own calendar. */
export function appointmentBookingCalendar(
	page: BookedAppointmentPage,
	now = new Date()
): string | undefined {
	const slot = page.slot ?? { startsAt: page.booking.startsAt, minutes: 30 };
	return calendarEvent({
		prodId: '-//mietkartei//Terminvergabe//DE',
		uid: `appointment-${page.booking.id}@mietkartei`,
		summary: page.appointment.title,
		location: page.address,
		description: page.appointment.note,
		startsAt: slot.startsAt,
		minutes: slot.minutes,
		now
	});
}
