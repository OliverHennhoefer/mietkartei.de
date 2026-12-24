import { and, eq, gte, isNull, lt } from 'drizzle-orm';
import { localMinute } from '../dates';
import { appointmentLinkExpired, type TimeSlot } from '../domain/appointments';
import type { Database } from './db';
import { appointments, appointmentSlots } from './db/schema';

// The first 10 base64url characters of the public booking code carry 60 random bits.
// Print them as 12 case-insensitive digits, without 0, 1, l or o. Earlier short links
// used 15 characters (90 bits) and three groups of six. Neither format needs a new key.
const base64url = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
const readable = '23456789abcdefghijkmnpqrstuvwxyz';
const group = `[${readable}]{4}`;
const legacyGroup = `[${readable}]{6}`;
const shortShape = new RegExp(`^${group}-?${group}-?${group}$`, 'i');
const legacyShape = new RegExp(`^${legacyGroup}-?${legacyGroup}-?${legacyGroup}$`, 'i');
const prefixLength = 10;

/** Full tokens accepted by the booking pages, including on restored accounts. */
export const appointmentTokenShape = /^[A-Za-z0-9_-]{20,100}$/;

/** Convert whole groups of 30 bits between the two alphabets, keeping leading zero digits. */
function recode(value: string, from: string, to: string): string {
	let number = 0n;
	for (const char of value) number = number * BigInt(from.length) + BigInt(from.indexOf(char));
	let result = '';
	const base = BigInt(to.length);
	const length = (value.length * Math.log2(from.length)) / Math.log2(to.length);
	for (let i = 0; i < length; i++) {
		result = to[Number(number % base)] + result;
		number /= base;
	}
	return result;
}

/** Only for the shared notice, never for a guest's personal manage/cancel link. */
export function appointmentPath(code: string): string {
	const short = recode(code.slice(0, prefixLength), base64url, readable);
	return `/t/${short.slice(0, 4)}-${short.slice(4, 8)}-${short.slice(8)}`;
}

async function matchPrefix(db: Database, prefix: string) {
	// A binary range uses the existing unique index. '~' sorts after every base64url character.
	// Check ambiguity before expiry, so an expired code cannot resolve to a different account.
	const rows = await db
		.select({
			id: appointments.id,
			accountId: appointments.accountId,
			code: appointments.bookingCode
		})
		.from(appointments)
		.where(
			and(
				gte(appointments.bookingCode, prefix),
				lt(appointments.bookingCode, prefix + '~'),
				isNull(appointments.closedAt)
			)
		)
		.limit(2);
	return rows.length === 1 ? rows[0] : undefined;
}

/** Whether a public link is currently usable, without querying for a short-link prefix collision. */
export function appointmentLinkStatus(
	appointment: { bookingCode: string | null; closedAt: string | null },
	slots: TimeSlot[],
	now = new Date()
) {
	const code = appointment.bookingCode;
	const linkExpired = appointmentLinkExpired(slots, localMinute(now));
	const linkActive = Boolean(
		!linkExpired && !appointment.closedAt && code && appointmentTokenShape.test(code)
	);
	return { linkActive, linkExpired };
}

/** Both the share dialog and the notice fall back to the full link on a prefix collision. */
export async function appointmentShareLink(
	db: Database,
	appointment: { bookingCode: string | null; closedAt: string | null },
	slots: TimeSlot[],
	origin: string,
	now = new Date()
) {
	const { linkActive, linkExpired } = appointmentLinkStatus(appointment, slots, now);
	const code = appointment.bookingCode;
	if (!linkActive || !code) return { bookingUrl: null, linkExpired };
	const match = await matchPrefix(db, code.slice(0, prefixLength));
	const path = match?.code === code ? appointmentPath(code) : `/termin/${code}`;
	return { bookingUrl: origin + path, linkExpired };
}

export function appointmentTimes(db: Database, accountId: string, appointmentId: string) {
	return db
		.select({ startsAt: appointmentSlots.startsAt, minutes: appointmentSlots.minutes })
		.from(appointmentSlots)
		.where(
			and(
				eq(appointmentSlots.accountId, accountId),
				eq(appointmentSlots.appointmentId, appointmentId)
			)
		);
}

export async function resolveAppointmentCode(
	db: Database,
	short: string,
	now = new Date()
): Promise<string | undefined> {
	if (!shortShape.test(short) && !legacyShape.test(short)) return undefined;
	const digits = short.toLowerCase().replaceAll('-', '');
	const match = await matchPrefix(db, recode(digits, readable, base64url));
	if (!match?.code || !appointmentTokenShape.test(match.code)) return undefined;
	const slots = await appointmentTimes(db, match.accountId, match.id);
	return appointmentLinkExpired(slots, localMinute(now)) ? undefined : match.code;
}
