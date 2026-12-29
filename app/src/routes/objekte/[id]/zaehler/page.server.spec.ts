import { beforeEach, describe, expect, it } from 'vitest';
import type { Database } from '#lib/server/db/index.ts';
import { getMeter, listMeters, listReadings } from '#lib/server/operating-costs.ts';
import { load as dashboard } from '../../../aufgaben/+page.server';
import { outcome, routeEvent, seedUnit, testDatabase } from '#lib/server/testing.ts';
import { actions, load } from './+page.server';

let db: Database;
let propertyId: string;
let unitId: string;

beforeEach(async () => {
	db = await testDatabase();
	({ propertyId, unitId } = await seedUnit(db, 'a'));
});

const meter = { kind: 'heat', unit: 'kWh', serialNumber: 'W-1', installedAt: '2024-01-01' };

function act(action: keyof typeof actions, form: Record<string, string>, id = propertyId) {
	return outcome(() => actions[action](routeEvent(db, { params: { id }, form })));
}

function page(query = '') {
	return outcome(() =>
		load(
			routeEvent(db, {
				url: `/objekte/${propertyId}/zaehler${query}`,
				parent: { property: { id: propertyId } }
			})
		)
	);
}

/** Creates a meter of the unit and returns its id. */
async function createMeter(): Promise<string> {
	await act('createMeter', { ...meter, unitId });
	return (await listMeters(db, 'a', propertyId))[0].id;
}

describe('zaehler', () => {
	it('edits calibration independently of readings, preserving omitted fields and allowing a reset', async () => {
		await act('createMeter', { ...meter, unitId, calibrationYear: '2022' });
		const [{ id: meterId }] = await listMeters(db, 'a', propertyId);
		const url = `?meter=${meterId}`;
		const edit = { ...meter, meterId, unitId };
		expect(await page(url)).toMatchObject({
			data: { expanded: { calibration: { date: '2028-12-31', suggested: true } } }
		});
		const calibrationDueDate = '2025-03-16';
		await act('updateMeter', { ...edit, calibrationDueDate });
		await act('updateMeter', { ...edit, location: 'Flur' });
		expect(await page(url)).toMatchObject({
			data: {
				expanded: {
					calibrationYear: 2022,
					calibration: { date: calibrationDueDate, suggested: false }
				}
			}
		});
		expect(await outcome(() => dashboard(routeEvent(db)))).toMatchObject({
			data: {
				upcoming: [{ meterId, href: `/objekte/${propertyId}/zaehler${url}#eichfrist` }],
				open: []
			}
		});
		expect(await act('updateMeter', { ...edit, unit: 'HKV' })).toMatchObject({
			fail: 400,
			data: { errors: { calibrationYear: expect.any(String) }, values: { calibrationDueDate } }
		});
		await act('createReading', { meterId, readAt: '2025-12-31', value: '18' });
		await act('updateMeter', { ...edit, calibrationDueDate: '' });
		expect(await page(url)).toMatchObject({
			data: { expanded: { calibration: { suggested: true } } }
		});
		await act('updateMeter', { ...edit, calibrationYear: '' });
		expect(await page(url)).toMatchObject({
			data: { expanded: { calibration: null }, readings: [{ value: 18 }] }
		});
	});

	it('prefills a reading date from a turnover', async () => {
		expect(await page('?datum=2025-06-30')).toMatchObject({ data: { readAt: '2025-06-30' } });
	});

	it('creates a meter and opens it, keeping the unit filter', async () => {
		const result = await act('createMeter', { ...meter, unitId, filterUnit: unitId });
		const [created] = await listMeters(db, 'a', propertyId);
		expect(result).toEqual({
			redirect: `/objekte/${propertyId}/zaehler?unit=${unitId}&meter=${created.id}`
		});
	});

	it('refuses a meter on a foreign unit or property', async () => {
		const other = await seedUnit(db, 'b');
		expect(await act('createMeter', { ...meter, unitId: other.unitId })).toMatchObject({
			fail: 400,
			data: { form: 'meter', errors: { unitId: expect.any(String) } }
		});
		expect(await act('createMeter', meter, other.propertyId)).toMatchObject({ error: 404 });
		expect(await act('createMeter', { ...meter, kind: 'wind' })).toMatchObject({ fail: 400 });
	});

	it('filters by unit and shows the readings of the expanded meter', async () => {
		const meterId = await createMeter();
		await act('createMeter', { ...meter, serialNumber: 'Haus' });
		await act('createReading', { meterId, readAt: '2025-01-01', value: '100' });
		expect(await page()).toMatchObject({
			data: { meters: [{}, {}], expanded: null, readings: [] }
		});
		expect(await page(`?unit=${unitId}&meter=${meterId}`)).toMatchObject({
			data: {
				meters: [{ id: meterId }],
				filterUnit: { id: unitId },
				expanded: { id: meterId },
				readings: [{ value: 100 }]
			}
		});
		expect(await page('?unit=fremd&meter=fremd')).toMatchObject({
			data: { filterUnit: null, expanded: null }
		});
	});

	it('adds readings once per day, edits and deletes them', async () => {
		const meterId = await createMeter();
		const reading = { meterId, readAt: '2025-01-01', value: '100' };
		expect(await act('createReading', reading)).toEqual({
			redirect: `/objekte/${propertyId}/zaehler?meter=${meterId}`
		});
		expect(await act('createReading', reading)).toMatchObject({
			fail: 400,
			data: { form: 'reading', errors: { readAt: expect.any(String) } }
		});
		expect(await act('createReading', { ...reading, value: '-1' })).toMatchObject({ fail: 400 });
		const [{ id: readingId }] = await listReadings(db, 'a', meterId);
		expect(await page(`?meter=${meterId}&bearbeiten=${readingId}`)).toMatchObject({
			data: { editing: { id: readingId, value: 100 } }
		});
		await act('createReading', { ...reading, readAt: '2025-06-30' });
		const edit = { meterId, readingId, readAt: '2025-06-30', value: '120,5' };
		expect(await act('updateReading', edit)).toMatchObject({
			fail: 400,
			data: { form: 'editReading', errors: { readAt: expect.any(String) } }
		});
		expect(await act('updateReading', { ...edit, readAt: '2025-01-02' })).toEqual({
			redirect: `/objekte/${propertyId}/zaehler?meter=${meterId}`
		});
		expect(
			(await listReadings(db, 'a', meterId)).find((row) => row.id === readingId)
		).toMatchObject({ readAt: '2025-01-02', value: 120.5 });
		expect(await act('updateReading', { ...edit, value: '-1' })).toMatchObject({
			fail: 400,
			data: { form: 'editReading' }
		});
		expect(await act('updateReading', { ...edit, readingId: '' })).toMatchObject({ error: 404 });
		expect(await act('updateReading', { ...edit, readingId: 'fremd' })).toMatchObject({
			error: 404
		});
		expect(await act('deleteReading', { meterId, readingId: 'fremd' })).toMatchObject({
			error: 404
		});
		expect(await act('deleteReading', { meterId, readingId })).toEqual({
			redirect: `/objekte/${propertyId}/zaehler?meter=${meterId}`
		});
		expect(await listReadings(db, 'a', meterId)).toHaveLength(1);
	});

	it('removes a meter from service, not before it was installed, and deletes it', async () => {
		const meterId = await createMeter();
		expect(await act('removeMeter', { meterId, removedAt: '2023-12-31' })).toMatchObject({
			fail: 400,
			data: { form: 'removal', errors: { removedAt: 'Der Ausbau liegt vor dem Einbau.' } }
		});
		expect(await act('removeMeter', { meterId, removedAt: '' })).toMatchObject({ fail: 400 });
		expect(await act('removeMeter', { meterId, removedAt: '2025-06-30' })).toEqual({
			redirect: `/objekte/${propertyId}/zaehler`
		});
		expect((await getMeter(db, 'a', meterId))?.removedAt).toBe('2025-06-30');
		expect(await act('deleteMeter', { meterId })).toEqual({
			redirect: `/objekte/${propertyId}/zaehler`
		});
		expect(await getMeter(db, 'a', meterId)).toBeUndefined();
	});

	it('updates a meter and refuses invalid input, a foreign unit, or installation after removal', async () => {
		const meterId = await createMeter();
		const other = await seedUnit(db, 'b');
		expect(
			await act('updateMeter', {
				meterId,
				unitId: '',
				kind: 'cold_water',
				serialNumber: 'KW-9',
				unit: 'm³',
				location: 'Keller',
				installedAt: '2024-02-01',
				filterUnit: unitId
			})
		).toEqual({
			redirect: `/objekte/${propertyId}/zaehler?unit=${unitId}&meter=${meterId}`
		});
		expect(await getMeter(db, 'a', meterId)).toMatchObject({
			unitId: null,
			kind: 'cold_water',
			serialNumber: 'KW-9',
			unit: 'm³',
			location: 'Keller',
			installedAt: '2024-02-01'
		});
		expect(await act('updateMeter', { meterId, kind: 'water', unit: 'm³' })).toMatchObject({
			fail: 400,
			data: { form: 'editMeter', errors: { kind: expect.any(String) } }
		});
		expect(await act('updateMeter', { ...meter, meterId, unitId: other.unitId })).toMatchObject({
			fail: 400,
			data: { form: 'editMeter', errors: { unitId: expect.any(String) } }
		});
		await act('removeMeter', { meterId, removedAt: '2025-06-30' });
		expect(
			await act('updateMeter', { ...meter, meterId, installedAt: '2025-07-01' })
		).toMatchObject({
			fail: 400,
			data: { form: 'editMeter', errors: { installedAt: 'Der Einbau liegt nach dem Ausbau.' } }
		});
	});

	it('answers 404 for a meter of another property', async () => {
		const meterId = await createMeter();
		const second = await seedUnit(db, 'a', { propertyName: 'Zweites' });
		for (const action of [
			'updateMeter',
			'createReading',
			'removeMeter',
			'deleteMeter',
			'updateReading',
			'deleteReading'
		] as const) {
			expect(await act(action, { meterId }, second.propertyId), action).toMatchObject({
				error: 404
			});
		}
		expect(await act('deleteMeter', {})).toMatchObject({ error: 404 });
	});
});
