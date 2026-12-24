import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { appointmentPath, appointmentShareLink } from '#lib/server/appointment-links.ts';
import {
	appointmentByCode,
	closeAppointment,
	createAppointment,
	createAppointmentLink,
	getAppointment,
	revokeAppointmentLink
} from '#lib/server/appointments.ts';
import type { Database } from '#lib/server/db/index.ts';
import { appointments } from '#lib/server/db/schema.ts';
import { API_LIMIT } from '#lib/server/rate-limit/index.ts';
import { contextA, contextB, routeEvent, testDatabase } from '#lib/server/testing.ts';
import { GET } from './+server';

let db: Database;

beforeEach(async () => {
	db = await testDatabase();
});

async function offer(context = contextA) {
	const created = await createAppointment(db, context, {
		title: 'Wartung',
		propertyId: null,
		contact: null,
		note: null
	});
	if (!created.ok) throw new Error(created.reason);
	const appointment = await getAppointment(db, context.accountId, created.id);
	return { id: created.id, code: appointment!.bookingCode! };
}

function open(code: string, clientAddress?: string) {
	return GET(routeEvent(db, { user: null, params: { code }, clientAddress }));
}

describe('/t/[code]', () => {
	it('accepts printed and typed codes and always points to the original booking page', async () => {
		const { id, code } = await offer();
		const path = appointmentPath(code);
		expect(path).toMatch(/^\/t\/[2-9a-km-np-z]{4}(-[2-9a-km-np-z]{4}){2}$/);
		const short = path.slice(3);
		for (const input of [short, short.toUpperCase().replaceAll('-', ''), short.replace('-', '')]) {
			const response = await open(input);
			expect(response.status).toBe(302);
			expect(response.headers.get('location')).toBe(`/termin/${code}`);
			expect(response.headers.get('cache-control')).toBe('private, no-store');
		}
		expect((await appointmentByCode(db, code))?.appointment.id).toBe(id);
		expect(await appointmentByCode(db, short)).toBeUndefined();
	});

	it('preserves leading zeroes, rejects malformed codes and never picks between two matches', async () => {
		const first = await offer();
		const second = await offer(contextB);
		const code = 'A'.repeat(43);
		const short = '2222-2222-2222';
		await db.update(appointments).set({ bookingCode: code }).where(eq(appointments.id, first.id));
		expect(appointmentPath(code)).toBe(`/t/${short}`);
		expect((await open(short)).headers.get('location')).toBe(`/termin/${code}`);
		for (const input of [
			short.slice(1),
			short + '2',
			'o'.repeat(12),
			'../' + short,
			'z'.repeat(12)
		]) {
			expect((await open(input)).headers.get('location')).toBe('/termin/ungueltig');
		}
		// A malformed restored value must never reach the Location header.
		await db
			.update(appointments)
			.set({ bookingCode: code + '/other' })
			.where(eq(appointments.id, first.id));
		expect((await open(short)).headers.get('location')).toBe('/termin/ungueltig');
		await db.update(appointments).set({ bookingCode: code }).where(eq(appointments.id, first.id));
		const legacy = '222222-222222-222222';
		await db
			.update(appointments)
			.set({ bookingCode: 'A'.repeat(10) + 'B'.repeat(33) })
			.where(eq(appointments.id, second.id));
		expect((await open(short)).headers.get('location')).toBe('/termin/ungueltig');
		expect((await open(legacy)).headers.get('location')).toBe(`/termin/${code}`);
		const original = (await getAppointment(db, 'a', first.id))!;
		expect(await appointmentShareLink(db, original, [], 'https://example.org')).toMatchObject({
			bookingUrl: `https://example.org/termin/${code}`
		});
		await db
			.update(appointments)
			.set({ bookingCode: 'A'.repeat(15) + 'B'.repeat(28) })
			.where(eq(appointments.id, second.id));
		expect((await open(legacy)).headers.get('location')).toBe('/termin/ungueltig');
	});

	it('invalidates both forms on rotation, locking and closing', async () => {
		const { id } = await offer();
		const code = 'e5q52PcWNVRzkrHQ7w4tTGuKqcjnBiVEY4KhwN_-HTw';
		await db.update(appointments).set({ bookingCode: code }).where(eq(appointments.id, id));
		const legacy = 'hgfdmq-9r4sup-awwkq9';
		expect(appointmentPath(code)).toBe('/t/hgfd-mq9r-4sup');
		for (const input of [legacy, 'HGFDMQ9R4SUPAWWKQ9']) {
			expect((await open(input)).headers.get('location')).toBe(`/termin/${code}`);
		}
		async function expectInactive(previous: string) {
			expect((await open(appointmentPath(previous).slice(3))).headers.get('location')).toBe(
				'/termin/ungueltig'
			);
			expect(await appointmentByCode(db, previous)).toBeUndefined();
		}
		const rotated = (await createAppointmentLink(db, contextA, id))!;
		await expectInactive(code);
		expect((await open(legacy)).headers.get('location')).toBe('/termin/ungueltig');
		expect((await open(appointmentPath(rotated).slice(3))).headers.get('location')).toBe(
			`/termin/${rotated}`
		);
		await revokeAppointmentLink(db, contextA, id);
		await expectInactive(rotated);
		const reactivated = (await createAppointmentLink(db, contextA, id))!;
		await closeAppointment(db, contextA, id);
		await expectInactive(reactivated);
	});

	it('limits repeated lookups per address', async () => {
		for (let i = 0; i < API_LIMIT; i++) {
			expect((await open('invalid', '192.0.2.10')).status).toBe(302);
		}
		const refused = await open('invalid', '192.0.2.10');
		expect(refused.status).toBe(429);
		expect(refused.headers.get('retry-after')).toBe('60');
		expect((await open('invalid', '192.0.2.11')).status).toBe(302);
	});
});
