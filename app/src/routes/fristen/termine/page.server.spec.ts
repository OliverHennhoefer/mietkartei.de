import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Database } from '#lib/server/db/index.ts';
import {
	bookAppointment,
	getAppointment,
	listAppointments,
	listAppointmentSlots
} from '#lib/server/appointments.ts';
import { outcome, ownerA, routeEvent, seedUnit, testDatabase } from '#lib/server/testing.ts';
import * as listPage from './+page.server';
import * as detailPage from './[id]/+page.server';
import * as noticePdf from './[id]/aushang/+server';
import * as noticeText from './[id]/aushang/text/+server';

let db: Database;

beforeEach(async () => {
	db = await testDatabase();
	vi.useFakeTimers({ toFake: ['Date'] });
	vi.setSystemTime(new Date('2026-11-14T10:00:00Z'));
});

afterEach(() => {
	vi.useRealTimers();
});

function run(handler: (event: never) => unknown, options: Parameters<typeof routeEvent>[1] = {}) {
	return outcome(() => handler(routeEvent(db, options)));
}

async function createSample(withProperty = true) {
	const propertyId = withProperty ? (await seedUnit(db, 'a')).propertyId : '';
	const created = await run(listPage.actions.create, {
		form: {
			title: 'Rauchwarnmelderprüfung',
			propertyId,
			contact: 'vermieter@example.org',
			note: 'Zugang zu Schlafräumen'
		}
	});
	expect(created).toMatchObject({
		redirect: expect.stringMatching(/^\/fristen\/termine\/[\w-]+$/)
	});
	const id = (created as { redirect: string }).redirect.split('/').at(-1)!;
	return { id, propertyId };
}

describe('/fristen/termine', () => {
	it('lists appointments and validates creation input', async () => {
		const { propertyId } = await seedUnit(db, 'a');
		expect(await run(listPage.load)).toMatchObject({
			data: {
				appointments: [],
				properties: [{ id: propertyId }],
				defaultContact: 'a@example.org'
			}
		});

		expect(await run(listPage.actions.create, { form: { title: '' } })).toMatchObject({
			fail: 400,
			data: { errors: { title: expect.any(String) } }
		});
		expect(
			await run(listPage.actions.create, {
				form: { title: 'Test', propertyId: 'unknown-prop', contact: '', note: '' }
			})
		).toMatchObject({
			fail: 400,
			data: { errors: { propertyId: 'Dieses Objekt gibt es nicht.' } }
		});

		const { id } = await createSample();
		const withoutProperty = await run(listPage.actions.create, {
			form: { title: 'Allgemeine Wartung', propertyId: '', contact: '', note: '' }
		});
		expect(withoutProperty).toMatchObject({
			redirect: expect.stringMatching(/^\/fristen\/termine\/[\w-]+$/)
		});
		const loaded = await run(listPage.load);
		expect(loaded).toMatchObject({
			data: {
				appointments: expect.arrayContaining([
					expect.objectContaining({
						id,
						title: 'Rauchwarnmelderprüfung',
						property: expect.objectContaining({ id: expect.any(String) }),
						slotCount: 0,
						bookingCount: 0,
						freeCount: 0,
						linkActive: true,
						closedAt: null
					}),
					expect.objectContaining({
						title: 'Allgemeine Wartung',
						property: null
					})
				])
			}
		});
	});
});

describe('/fristen/termine/[id]', () => {
	it('flags local booking links without changing the address guests receive', async () => {
		const { id } = await createSample();
		for (const [host, local] of [
			['localhost:3000', true],
			['192.168.1.5:3000', true],
			['[fd00::1]', true],
			['nas.local', true],
			['nas.lan', true],
			['nas.home.arpa', true],
			['termine.example.org', false],
			['localhost.example.org', false]
		] as const) {
			const url = `https://${host}/fristen/termine/${id}`;
			expect(await run(detailPage.load, { params: { id }, url })).toMatchObject({
				data: { localBookingLink: local, bookingUrl: expect.stringContaining(`https://${host}/t/`) }
			});
		}
	});

	it('loads detail, guards viewer edit dialog, updates and handles errors', async () => {
		expect(await run(detailPage.load, { params: { id: 'missing' } })).toMatchObject({ error: 404 });

		const { id, propertyId } = await createSample();
		const openEdit = await run(detailPage.load, {
			params: { id },
			url: `/fristen/termine/${id}?bearbeiten=1`
		});
		expect(openEdit).toMatchObject({
			data: {
				appointment: { id, title: 'Rauchwarnmelderprüfung', hasCustomNotice: false },
				bookingUrl: expect.stringMatching(
					/^http:\/\/localhost\/t\/[a-z2-9]{4}-[a-z2-9]{4}-[a-z2-9]{4}$/
				),
				editing: { title: 'Rauchwarnmelderprüfung', propertyId }
			}
		});

		// Viewers never receive the editing payload.
		const viewerEdit = await run(detailPage.load, {
			params: { id },
			url: `/fristen/termine/${id}?bearbeiten=1`,
			user: { ...ownerA, role: 'viewer' }
		});
		expect(viewerEdit).toMatchObject({ data: { editing: null } });

		// Update validation, missing, unknown property and success.
		expect(
			await run(detailPage.actions.update, { params: { id }, form: { title: '' } })
		).toMatchObject({ fail: 400, data: { edit: true } });
		expect(
			await run(detailPage.actions.update, {
				params: { id: 'missing' },
				form: { title: 'Neu', propertyId: '', contact: '', note: '' }
			})
		).toMatchObject({ error: 404 });
		expect(
			await run(detailPage.actions.update, {
				params: { id },
				form: { title: 'Neu', propertyId: 'fremd', contact: '', note: '' }
			})
		).toMatchObject({
			fail: 400,
			data: { edit: true, errors: { propertyId: expect.any(String) } }
		});
		expect(
			await run(detailPage.actions.update, {
				params: { id },
				form: { title: 'Wartung', propertyId: '', contact: '', note: '' }
			})
		).toEqual({ redirect: `/fristen/termine/${id}` });

		// Editing payload falls back to empty strings when optional fields are null.
		expect(
			await run(detailPage.load, { params: { id }, url: `/fristen/termine/${id}?bearbeiten=1` })
		).toMatchObject({
			data: { editing: { title: 'Wartung', propertyId: '', contact: '', note: '' } }
		});
	});

	it('marks an elapsed link in the list and details and removes the QR code from the notice', async () => {
		const { id } = await createSample();
		const params = { id };
		await run(detailPage.actions.addSlots, {
			params,
			form: { date: '2026-11-17', from: '09:00', to: '09:30', minutes: '15', capacity: '1' }
		});
		vi.setSystemTime(new Date('2026-11-17T08:29:59Z'));
		expect(await run(detailPage.load, { params })).toMatchObject({
			data: { linkExpired: false, bookingUrl: expect.any(String) }
		});
		vi.setSystemTime(new Date('2026-11-17T08:30:00Z'));
		expect(await run(detailPage.load, { params })).toMatchObject({
			data: { linkExpired: true, bookingUrl: null, localBookingLink: false }
		});
		expect(await run(listPage.load)).toMatchObject({
			data: { appointments: [{ id, linkActive: false, linkExpired: true, closedAt: null }] }
		});
		const letter = await noticeText.GET(routeEvent(db, { params }));
		const text = await letter.text();
		expect(text).not.toContain('qrCode');
		expect(text).not.toContain('QR-Code');
		expect(text).toContain('vermieter@example.org');
		expect(
			await run(detailPage.actions.addSlots, {
				params,
				form: { date: '2026-11-18', from: '09:00', to: '09:30', minutes: '15', capacity: '1' }
			})
		).toEqual({ data: { slotsAdded: 2, slotsDay: '18.11.2026', linkRotated: true } });
	});

	it('manages slots, bookings, link rotation/revocation, notice PDF/text, closing and deleting', async () => {
		const { id } = await createSample();
		const params = { id };

		// Add slots validation & success.
		expect(
			await run(detailPage.actions.addSlots, {
				params,
				form: { date: '2026-11-10', from: '09:00', to: '10:00', minutes: '15', capacity: '1' }
			})
		).toMatchObject({ fail: 400, data: { slotsRefused: true } });
		expect(
			await run(detailPage.actions.addSlots, {
				params: { id: 'missing' },
				form: { date: '2026-11-17', from: '09:00', to: '09:30', minutes: '15', capacity: '1' }
			})
		).toMatchObject({ error: 404 });
		expect(
			await run(detailPage.actions.addSlots, {
				params,
				form: { date: '2026-11-17', from: '09:00', to: '09:30', minutes: '15', capacity: '1' }
			})
		).toEqual({ data: { slotsAdded: 2, slotsDay: '17.11.2026' } });

		const slots = await listAppointmentSlots(db, 'a', id);
		const appointment = (await getAppointment(db, 'a', id))!;
		const booked = await bookAppointment(db, appointment.bookingCode!, {
			slotId: slots[0].id,
			firstName: 'Max',
			lastName: 'Mustermann',
			email: 'max@example.org',
			phone: null,
			note: '1. OG'
		});
		expect(booked.ok).toBe(true);

		// Detail load maps slots with their booked guests.
		expect(await run(detailPage.load, { params })).toMatchObject({
			data: {
				slots: [
					expect.objectContaining({ id: slots[0].id, free: 0, booked: [expect.anything()] }),
					expect.objectContaining({ id: slots[1].id, free: 1, booked: [] })
				]
			}
		});

		// Delete slot: missing field, missing id, booked, empty.
		expect(await run(detailPage.actions.deleteSlot, { params, form: {} })).toMatchObject({
			error: 404
		});
		expect(
			await run(detailPage.actions.deleteSlot, { params, form: { slotId: 'missing' } })
		).toMatchObject({ error: 404 });
		expect(
			await run(detailPage.actions.deleteSlot, { params, form: { slotId: slots[0].id } })
		).toMatchObject({ fail: 409, data: { slotMessage: expect.any(String) } });
		expect(
			await run(detailPage.actions.deleteSlot, { params, form: { slotId: slots[1].id } })
		).toEqual({ data: { slotDeleted: true } });

		// Cancel booking: missing field, missing id & success.
		expect(await run(detailPage.actions.cancelBooking, { params, form: {} })).toMatchObject({
			error: 404
		});
		expect(
			await run(detailPage.actions.cancelBooking, { params, form: { bookingId: 'missing' } })
		).toMatchObject({ error: 404 });
		const withBooking = await listAppointmentSlots(db, 'a', id);
		expect(
			await run(detailPage.actions.cancelBooking, {
				params,
				form: { bookingId: withBooking[0].booked[0].id }
			})
		).toEqual({ data: { bookingCancelled: true } });

		// Notice PDF & editable text endpoints.
		expect(await run(noticePdf.GET, { params: { id: 'missing' } })).toMatchObject({ error: 404 });
		const pdf = (await noticePdf.GET(routeEvent(db, { params }) as never)) as Response;
		expect(pdf.headers.get('content-type')).toBe('application/pdf');

		const textGet = (await noticeText.GET(routeEvent(db, { params }) as never)) as Response;
		const letterJson = (await textGet.json()) as {
			subject: string;
			blocks: Record<string, unknown>[];
		};
		expect(letterJson.subject).toBe('Rauchwarnmelderprüfung');
		expect(letterJson.blocks.some((block) => 'qrCode' in block)).toBe(true);

		const putRes = (await noticeText.PUT(
			routeEvent(db, {
				params,
				url: `/fristen/termine/${id}/aushang/text`,
				json: { paragraphs: ['Eigener Aushangtext.'] }
			}) as never
		)) as Response;
		expect(putRes.status).toBe(204);
		expect(await run(detailPage.actions.resetNotice, { params })).toEqual({
			data: { noticeReset: true }
		});

		// Link revoke & rotate.
		expect(await run(detailPage.actions.revokeLink, { params })).toEqual({
			data: { linkRevoked: true }
		});
		expect(await run(detailPage.actions.revokeLink, { params })).toMatchObject({ error: 404 });
		expect(await run(detailPage.actions.rotateLink, { params })).toEqual({
			data: { linkRotated: true }
		});
		expect(await run(detailPage.actions.rotateLink, { params: { id: 'missing' } })).toMatchObject({
			error: 404
		});

		// Close & refuse update on closed, then delete.
		expect(await run(detailPage.actions.close, { params })).toEqual({ data: { closed: true } });
		expect(
			await run(detailPage.load, { params, url: `/fristen/termine/${id}?bearbeiten=1` })
		).toMatchObject({ data: { bookingUrl: null, editing: null } });
		expect(await run(detailPage.actions.close, { params })).toMatchObject({ error: 404 });
		expect(
			await run(detailPage.actions.update, {
				params,
				form: { title: 'Spät', propertyId: '', contact: '', note: '' }
			})
		).toMatchObject({ error: 409 });

		expect(await run(detailPage.actions.delete, { params: { id: 'missing' } })).toMatchObject({
			error: 404
		});
		expect(await run(detailPage.actions.delete, { params })).toEqual({
			redirect: '/fristen/termine'
		});
		expect(await listAppointments(db, 'a')).toEqual([]);
	});
});
