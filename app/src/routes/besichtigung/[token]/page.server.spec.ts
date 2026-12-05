import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Database } from '#lib/server/db/index.ts';
import { applicants } from '#lib/server/db/schema.ts';
import { createLetting, listApplicants } from '#lib/server/lettings.ts';
import { addViewingSlots, createBookingLink, listViewingSlots } from '#lib/server/viewings.ts';
import { contextA, outcome, routeEvent, seedUnit, testDatabase } from '#lib/server/testing.ts';
import { actions, load } from './+page.server';
import { actions as ownActions, load as ownLoad } from '../termin/[token]/+page.server';
import { GET as calendar } from '../termin/[token]/termin.ics/+server';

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
	return outcome(() => handler(routeEvent(db, { user: null, ...options })));
}

async function offer() {
	const { unitId } = await seedUnit(db, 'a', { name: 'Wohnung 14' });
	const letting = await createLetting(db, contextA, {
		unitId,
		availableFrom: '2027-02-01',
		baseRent: 81500,
		operatingCostPrepayment: 16000,
		heatingCostPrepayment: 14000,
		securityDeposit: 244500,
		requiresWbs: false,
		notes: 'nur für den Vermieter'
	});
	if (!letting.ok) throw new Error(letting.reason);
	await addViewingSlots(db, contextA, letting.id, {
		date: '2026-11-17',
		from: '17:00',
		to: '17:40',
		minutes: 20,
		capacity: 1
	});
	const token = (await createBookingLink(db, contextA, letting.id))!;
	return { token, lettingId: letting.id, slots: await listViewingSlots(db, 'a', letting.id) };
}

describe('/besichtigung/[token]', () => {
	it('shows the free slots without who booked them, and books one', async () => {
		const { token, lettingId, slots } = await offer();
		const params = { token };
		const page = await run(load, { params });
		expect(page).toMatchObject({
			data: {
				state: 'open',
				offer: { unit: 'Wohnung 14', address: 'Lindenstraße 4, 10115 Berlin' },
				landlordName: 'Konto A',
				slots: [
					{ id: slots[0].id, label: 'Di., 17.11.2026, 17:00–17:20 Uhr', free: 1 },
					{ id: slots[1].id, label: 'Di., 17.11.2026, 17:20–17:40 Uhr', free: 1 }
				]
			}
		});
		expect(JSON.stringify(page)).not.toContain('nur für den Vermieter');

		const booked = (await run(actions.default, {
			params,
			form: { slotId: slots[0].id, firstName: 'Miriam', lastName: 'Krüger', email: 'm@example.org' }
		})) as { redirect: string };
		expect(booked.redirect).toMatch(/^\/besichtigung\/termin\/[A-Za-z0-9_-]+\?gebucht$/);
		expect(
			await run(actions.default, {
				params,
				form: { slotId: slots[0].id, firstName: 'Paul', lastName: 'Neumann', phone: '0160' }
			})
		).toMatchObject({ fail: 409, data: { errors: { slotId: expect.any(String) } } });
		const after = await run(load, { params });
		expect(JSON.stringify(after)).not.toContain('Krüger');
		expect(after).toMatchObject({ data: { slots: [{ free: 0 }, { free: 1 }] } });

		const own = { token: booked.redirect!.split('/')[3].split('?')[0] };
		expect(await run(ownLoad, { params: own, url: booked.redirect! })).toMatchObject({
			data: {
				state: 'open',
				booked: true,
				name: 'Miriam Krüger',
				slot: 'Di., 17.11.2026, 17:00–17:20 Uhr',
				slots: [{ id: slots[1].id }]
			}
		});
		const file = (await calendar(routeEvent(db, { user: null, params: own }) as never)) as Response;
		expect(file.headers.get('content-type')).toContain('text/calendar');
		expect(await file.text()).toContain('DTSTART:20261117T170000');

		expect(await run(ownActions.move, { params: own, form: { slotId: slots[1].id } })).toEqual({
			redirect: `/besichtigung/termin/${own.token}`
		});
		expect(await run(ownActions.cancel, { params: own })).toEqual({ data: { cancelled: true } });
		expect(await run(ownLoad, { params: own })).toEqual({ data: { state: 'invalid' } });
		expect((await listApplicants(db, 'a', lettingId))[0].status).toBe('withdrawn');
	});

	it('refuses moves to taken slots, keeps a time given by hand and ends with the booking', async () => {
		const { token, slots } = await offer();
		const book = async (slotId: string, firstName: string, email: string) => {
			const booked = (await run(actions.default, {
				params: { token },
				form: { slotId, firstName, lastName: 'Test', email }
			})) as { redirect: string };
			return { token: booked.redirect.split('/')[3].split('?')[0] };
		};
		const own = await book(slots[0].id, 'Miriam', 'm@example.org');

		expect(
			await run(actions.default, { params: { token }, form: { slotId: slots[0].id } })
		).toMatchObject({ fail: 400 });
		expect(
			await run(actions.default, {
				params: { token },
				form: { slotId: slots[1].id, firstName: 'M', lastName: 'K', email: 'M@example.org' }
			})
		).toMatchObject({ fail: 409, data: { values: { slotId: slots[1].id } } });

		await book(slots[1].id, 'Paul', 'p@example.org');

		expect(await run(ownActions.move, { params: own, form: { slotId: '' } })).toMatchObject({
			fail: 409,
			data: { error: 'Bitte wählen Sie einen Termin aus.' }
		});
		expect(
			await run(ownActions.move, { params: own, form: { slotId: slots[1].id } })
		).toMatchObject({ fail: 409, data: { error: expect.stringContaining('inzwischen vergeben') } });

		await db.update(applicants).set({ viewingSlotId: null, viewingAt: '2026-11-18T18:00' });
		expect(await run(ownLoad, { params: own })).toMatchObject({
			data: { state: 'open', booked: false, slot: 'Mi., 18.11.2026, 18:00 Uhr' }
		});
		const file = (await calendar(routeEvent(db, { user: null, params: own }) as never)) as Response;
		expect(await file.text()).toContain('DTSTART:20261118T180000');

		const unknown = { token: 'x'.repeat(43) };
		expect(await run(ownActions.cancel, { params: unknown })).toEqual({
			fail: 400,
			data: { invalid: true }
		});
		await expect(
			calendar(routeEvent(db, { user: null, params: unknown }) as never)
		).rejects.toMatchObject({ status: 404 });
	});

	it('shows a notice for an unknown link', async () => {
		expect(await run(load, { params: { token: 'x'.repeat(43) } })).toEqual({
			data: { state: 'invalid' }
		});
	});
});
