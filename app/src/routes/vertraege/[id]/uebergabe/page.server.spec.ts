import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Database } from '#lib/server/db/index.ts';
import { auditLog, meterReadings, meters, units } from '#lib/server/db/schema.ts';
import { handoverReport, listHandovers } from '#lib/server/handovers.ts';
import { getDocument, listDocuments, updateDocumentLinks } from '#lib/server/documents.ts';
import { getLease } from '#lib/server/leases.ts';
import {
	contextA,
	integrityProblems,
	memoryStorage,
	outcome,
	routeEvent,
	seedLease,
	seedTenant,
	seedUnit,
	testDatabase
} from '#lib/server/testing.ts';
import { GET as pdf } from './[art]/+server';
import { actions, load } from './+page.server';

// The Übergabe tab: the move-in and move-out protocols of a lease, their readings and PDFs.

let db: Database;
let leaseId: string;
let meterId: string;

vi.mock('#lib/server/storage/index.ts', async (original) => ({
	...(await original<typeof import('#lib/server/storage/index.ts')>()),
	getStorage: async () => storage
}));
let storage: ReturnType<typeof memoryStorage>;

beforeEach(async () => {
	storage = memoryStorage();
	vi.useFakeTimers({ toFake: ['Date'] });
	vi.setSystemTime(new Date('2026-10-01T10:00:00Z'));
	db = await testDatabase();
	const { unitId, propertyId } = await seedUnit(db, 'a');
	await db.update(units).set({ rooms: 3 }).where(eq(units.id, unitId));
	const tenantId = await seedTenant(db, 'a', { lastName: 'Muster' });
	leaseId = await seedLease(db, 'a', unitId, {
		startDate: '2024-01-01',
		endDate: '2026-06-30',
		tenantIds: [tenantId]
	});
	[{ id: meterId }] = await db
		.insert(meters)
		.values({
			accountId: 'a',
			propertyId,
			unitId,
			kind: 'cold_water',
			serialNumber: '123',
			unit: 'm³'
		})
		.returning({ id: meters.id });
});

afterEach(() => {
	vi.useRealTimers();
});

async function page(query = '', id = leaseId) {
	const parent = { lease: await getLease(db, 'a', id) };
	return outcome(() =>
		load(routeEvent(db, { params: { id }, url: `/vertraege/${id}/uebergabe${query}`, parent }))
	);
}

function act(action: keyof typeof actions, form: Record<string, string | File> = {}, id = leaseId) {
	return outcome(() => actions[action](routeEvent(db, { params: { id }, form })));
}

const moveIn = {
	art: 'einzug',
	date: '2024-01-02',
	attendees: 'Vermieterin, Mieter',
	room1: 'Küche',
	condition1: 'good',
	room2: 'Bad',
	condition2: 'worn',
	roomNote2: 'Fuge am Waschbecken',
	key1: 'Wohnungstür',
	keyCount1: '2',
	notes: ''
};

describe('the Übergabe tab', () => {
	it('uses an existing reading once and refuses conflicting values and estimates', async () => {
		const readAt = '2026-06-30';
		await db.insert(meterReadings).values({ accountId: 'a', meterId, readAt, value: 0 });
		expect(await page('?protokoll=auszug')).toMatchObject({
			data: { nearby: { [meterId]: { readAt, value: 0, estimated: false } } }
		});
		const moveOut = { ...moveIn, art: 'auszug', date: readAt, [`reading-${meterId}`]: '0' };
		expect(await act('save', { ...moveOut, [`reading-${meterId}`]: '2' })).toMatchObject({
			fail: 400,
			data: { message: expect.stringContaining('Kaltwasser 123') }
		});
		expect(await listHandovers(db, 'a', leaseId)).toEqual({});
		expect(await act('save', moveOut)).toMatchObject({ redirect: expect.any(String) });
		expect(await db.select().from(meterReadings)).toHaveLength(1);
		await db.update(meterReadings).set({ estimated: true });
		expect(await act('save', moveOut)).toMatchObject({
			fail: 400,
			data: { message: expect.stringContaining('geschätzt') }
		});
		expect(await act('save', { ...moveOut, date: '2026-07-01' })).toMatchObject({
			redirect: expect.any(String)
		});
		expect(await db.select().from(meterReadings)).toHaveLength(2);
	});

	it('keeps photos with their protocol and detaches them when it or their lease goes', async () => {
		await act('save', moveIn);
		const handoverId = (await listHandovers(db, 'a', leaseId)).move_in!.id;
		const file = new File([new Uint8Array([0xff, 0xd8, 0xff])], 'camera.jpg', {
			type: 'image/jpeg'
		});
		const other = await seedUnit(db, 'a');
		const anotherLease = await seedLease(db, 'a', other.unitId);
		const foreign = await seedUnit(db, 'b');
		const foreignLease = await seedLease(db, 'b', foreign.unitId);
		expect(await act('photo', { file, handoverId }, foreignLease)).toMatchObject({ error: 404 });
		expect(await act('photo', { file, handoverId }, anotherLease)).toMatchObject({ fail: 400 });
		expect(await act('photo', { file })).toMatchObject({ error: 400 });
		expect(await act('photo', { handoverId })).toMatchObject({ fail: 400 });
		const fake = new File(['%PDF-'], 'camera.jpg', { type: 'image/jpeg' });
		expect(await act('photo', { file: fake, handoverId })).toMatchObject({
			fail: 400,
			data: { photoError: expect.stringContaining('JPEG') }
		});
		expect(storage.files.size).toBe(0);

		expect(await act('photo', { file, handoverId, leaseId: foreignLease, name: 'Küche' })).toEqual({
			redirect: `/vertraege/${leaseId}/uebergabe`
		});
		await act('save', { ...moveIn, notes: 'Kratzer' });
		const [photo] = await listDocuments(db, 'a');
		expect(photo).toMatchObject({
			leaseId,
			handoverId,
			sharedWithTenant: false,
			name: 'Küche.jpg'
		});
		expect(await page()).toMatchObject({
			data: { photos: [{ id: photo.id, handoverId, name: 'Küche.jpg' }] }
		});
		expect(await page('', anotherLease)).toMatchObject({ data: { photos: [] } });
		await updateDocumentLinks(db, contextA, photo.id, { leaseId });
		expect((await getDocument(db, 'a', photo.id))?.handoverId).toBe(handoverId);
		await updateDocumentLinks(db, contextA, photo.id, { leaseId: anotherLease });
		expect((await getDocument(db, 'a', photo.id))?.handoverId).toBeNull();
		await act('photo', { file, handoverId });
		await act('delete', { art: 'einzug' });
		expect(await listDocuments(db, 'a', { leaseId })).toMatchObject([
			{ name: 'camera.jpg', handoverId: null }
		]);
		expect(await act('photo', { file, handoverId })).toMatchObject({ fail: 400 });
		expect(await integrityProblems(db)).toEqual([]);
	});

	it('proposes the rooms, keys and meters of the lease', async () => {
		expect(await page()).toMatchObject({ data: { protocols: {}, editing: null, form: null } });
		const opened = (await page('?protokoll=einzug')) as {
			data: { form: { date: string; rooms: unknown[]; keys: unknown[] }; meters: unknown[] };
		};
		expect(opened.data.form.date).toBe('2024-01-01');
		expect(opened.data.form.rooms).toHaveLength(6);
		expect(opened.data.form.keys).toHaveLength(4);
		expect(opened.data.meters).toEqual([
			{ id: meterId, label: 'Kaltwasser 123', unit: 'm³', installedAt: null, removedAt: null }
		]);
	});

	it('gives every meter with its dates and refuses readings of one not in use', async () => {
		await db.update(meters).set({ removedAt: '2026-06-15' }).where(eq(meters.id, meterId));
		expect(await page('?protokoll=auszug')).toMatchObject({
			data: {
				form: { date: '2026-06-30' },
				meters: [{ id: meterId, installedAt: null, removedAt: '2026-06-15' }]
			}
		});
		expect(
			await act('save', {
				...moveIn,
				art: 'auszug',
				date: '2026-06-30',
				[`reading-${meterId}`]: '80'
			})
		).toMatchObject({
			fail: 400,
			data: { message: expect.stringContaining('Am 30.06.2026 sind andere Zähler in Betrieb') }
		});
	});

	it('saves both protocols with their readings and prints the move-out against the move-in', async () => {
		expect(await act('save', { ...moveIn, [`reading-${meterId}`]: '12,5' })).toEqual({
			redirect: `/vertraege/${leaseId}/uebergabe`
		});
		const readings = await db.select().from(meterReadings);
		expect(readings).toMatchObject([
			{
				meterId,
				readAt: '2024-01-02',
				value: 12.5,
				note: 'Übergabeprotokoll Einzug vom 02.01.2024'
			}
		]);

		// The move-out starts from the move-in's rooms and keys and the lease end.
		const opened = (await page('?protokoll=auszug')) as {
			data: { form: { date: string; rooms: { name: string }[] } };
		};
		expect(opened.data.form.date).toBe('2026-06-30');
		expect(opened.data.form.rooms.map((room) => room.name)).toEqual(['Küche', 'Bad']);
		const moveOut = {
			...moveIn,
			art: 'auszug',
			date: '2026-06-30',
			condition2: 'damaged',
			roomNote2: 'Badtür gesplittert',
			keyCount1: '1',
			notes: 'Ein Schlüssel fehlt.'
		};
		expect(await act('save', { ...moveOut, date: '2023-12-31' })).toMatchObject({
			fail: 400,
			data: { message: expect.stringContaining('vor dem Einzug am 02.01.2024') }
		});
		expect(await act('save', moveOut)).toEqual({ redirect: `/vertraege/${leaseId}/uebergabe` });
		// Saving again changes the protocol.
		expect(await act('save', { ...moveOut, keyCount1: '0' })).toMatchObject({
			redirect: expect.any(String)
		});
		const protocols = await listHandovers(db, 'a', leaseId);
		expect(protocols.move_out?.keys).toEqual([{ label: 'Wohnungstür', count: 0 }]);
		expect(await act('save', { ...moveIn, date: '2026-07-01' })).toMatchObject({
			fail: 400,
			data: { message: expect.stringContaining('nach dem Auszug') }
		});

		const report = await handoverReport(db, 'a', leaseId, 'move_out');
		expect(report?.report.title).toBe('Übergabeprotokoll Auszug');
		expect(report?.filename).toBe('Übergabeprotokoll Auszug Muster 30.06.2026.pdf');
		expect(report?.report.blocks[0]).toMatchObject({
			table: { rows: [['Küche', 'In Ordnung', 'In Ordnung'], expect.anything()] }
		});
		const printed = (await outcome(() =>
			pdf(routeEvent(db, { params: { id: leaseId, art: 'auszug' } }))
		)) as { data: Response };
		expect(printed.data.headers.get('Content-Type')).toBe('application/pdf');
		expect(
			await outcome(() => pdf(routeEvent(db, { params: { id: leaseId, art: 'umzug' } })))
		).toMatchObject({ error: 404 });

		expect(await act('delete', { art: 'auszug' })).toEqual({
			redirect: `/vertraege/${leaseId}/uebergabe`
		});
		expect(await act('delete', { art: 'auszug' })).toMatchObject({ fail: 404 });
		expect(
			await outcome(() => pdf(routeEvent(db, { params: { id: leaseId, art: 'auszug' } })))
		).toMatchObject({ error: 404 });
		// The readings stay with the meter.
		expect(await db.select().from(meterReadings)).toHaveLength(1);
		const audit = (await db.select().from(auditLog)).map((entry) => entry.summary);
		expect(audit).toEqual(
			expect.arrayContaining([
				'Übergabeprotokoll Einzug vom 02.01.2024 angelegt',
				'Übergabeprotokoll Auszug vom 30.06.2026 geändert',
				'Übergabeprotokoll Auszug vom 30.06.2026 gelöscht'
			])
		);
	});

	it('refuses invalid rows, the future, an unknown kind and another account', async () => {
		expect(await act('save', { ...moveIn, art: 'umzug' })).toMatchObject({ fail: 400 });
		expect(
			await act('save', {
				...moveIn,
				room1: '',
				room2: '',
				roomNote2: '',
				key1: '',
				keyCount1: '2'
			})
		).toMatchObject({
			fail: 400,
			data: { errors: { room1: expect.any(String), key1: expect.any(String) } }
		});
		expect(await act('save', { ...moveIn, condition1: 'shiny' })).toMatchObject({
			fail: 400,
			data: { errors: { condition1: expect.any(String) } }
		});
		expect(await act('save', { ...moveIn, date: '2026-12-01' })).toMatchObject({
			fail: 400,
			data: {
				message: 'Das Protokoll kann nicht in der Zukunft liegen.',
				values: { room1: 'Küche' }
			}
		});
		const { unitId } = await seedUnit(db, 'b');
		const foreign = await seedLease(db, 'b', unitId);
		expect(await act('save', moveIn, foreign)).toMatchObject({ error: 404 });
		expect(await act('delete', { art: 'einzug' }, foreign)).toMatchObject({ fail: 404 });
		expect(
			await outcome(() => pdf(routeEvent(db, { params: { id: foreign, art: 'einzug' } })))
		).toMatchObject({ error: 404 });
	});

	it('captures, replaces, deletes digital PNG signatures and embeds photos and signatures in PDF', async () => {
		const tinyPngBase64 =
			'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
		const tinyPngBytes = Uint8Array.from(atob(tinyPngBase64), (char) => char.charCodeAt(0));
		const dataUrl = `data:image/png;base64,${tinyPngBase64}`;

		// Missing protocol refuses signing.
		expect(
			await act('signature', { art: 'einzug', rolle: 'landlord', signatureData: dataUrl })
		).toMatchObject({ fail: 400 });

		await act('save', moveIn);
		const handoverId = (await listHandovers(db, 'a', leaseId)).move_in!.id;

		// Validation errors.
		expect(await act('signature', { art: 'umzug', rolle: 'landlord' })).toMatchObject({
			fail: 400
		});
		expect(await act('signature', { art: 'einzug', rolle: 'owner' })).toMatchObject({ fail: 400 });
		expect(await act('signature', { art: 'einzug', rolle: 'landlord' })).toMatchObject({
			fail: 400,
			data: { signatureError: expect.stringContaining('PNG') }
		});
		expect(
			await act('signature', {
				art: 'einzug',
				rolle: 'landlord',
				signatureData: 'data:image/jpeg;base64,/9j/'
			})
		).toMatchObject({ fail: 400 });
		expect(
			await act('signature', {
				art: 'einzug',
				rolle: 'landlord',
				signatureData: 'data:image/png;base64,!!!'
			})
		).toMatchObject({ fail: 400 });
		expect(
			await act('signature', {
				art: 'einzug',
				rolle: 'landlord',
				signatureData: `data:image/png;base64,${btoa('%PDF-1.7')}`
			})
		).toMatchObject({ fail: 400 });

		// Save landlord via canvas data URL and tenant via noscript PNG file upload.
		expect(
			await act('signature', { art: 'einzug', rolle: 'landlord', signatureData: dataUrl })
		).toEqual({ redirect: `/vertraege/${leaseId}/uebergabe` });
		const firstId = (await listDocuments(db, 'a', { leaseId }))[0].id;
		const pngFile = new File([tinyPngBytes], 'sig.png', { type: 'image/png' });
		expect(
			await act('signature', { art: 'einzug', rolle: 'tenant', signatureFile: pngFile })
		).toEqual({ redirect: `/vertraege/${leaseId}/uebergabe` });

		// Replacing landlord deletes the old signature document.
		expect(
			await act('signature', { art: 'einzug', rolle: 'landlord', signatureData: dataUrl })
		).toEqual({ redirect: `/vertraege/${leaseId}/uebergabe` });
		expect(await getDocument(db, 'a', firstId)).toBeUndefined();

		// Add a real PNG photo and verify signatures are excluded from handoverPhotos.
		await act('photo', { file: pngFile, handoverId, name: 'Flur' });
		const loaded = (await page()) as {
			data: { photos: { name: string }[]; signatures: { role: string }[] };
		};
		expect(loaded.data.photos).toEqual([expect.objectContaining({ name: 'Flur.png' })]);
		expect(loaded.data.signatures.map((sig) => sig.role).sort()).toEqual(['landlord', 'tenant']);

		// Verify PDF includes both embedded signatures and the photo appendix.
		const report = await handoverReport(db, 'a', leaseId, 'move_in');
		expect(report?.report.signatures).toMatchObject([
			{ label: 'Vermieter', bytes: expect.any(Uint8Array), signedAt: expect.any(String) },
			{ label: 'Mieter', bytes: expect.any(Uint8Array), signedAt: expect.any(String) }
		]);
		expect(report?.report.images).toHaveLength(1);
		const printed = (await outcome(() =>
			pdf(routeEvent(db, { params: { id: leaseId, art: 'einzug' } }))
		)) as { data: Response };
		expect(printed.data.headers.get('Content-Type')).toBe('application/pdf');
		expect((await printed.data.arrayBuffer()).byteLength).toBeGreaterThan(500);

		// Verify unshared signatures are hidden from the tenant portal tab load.
		const { load: loadPortal } = await import('../mieterportal/+page.server');
		const portalLease = await getLease(db, 'a', leaseId);
		const portalData = (await outcome(() =>
			loadPortal(
				routeEvent(db, {
					params: { id: leaseId },
					parent: { lease: portalLease }
				})
			)
		)) as { data: { documents: { name: string }[] } };
		expect(portalData.data.documents.map((doc) => doc.name)).toEqual(['Flur.png']);

		// Remove landlord signature and confirm 404 when missing.
		expect(await act('deleteSignature', { art: 'einzug', rolle: 'landlord' })).toEqual({
			redirect: `/vertraege/${leaseId}/uebergabe`
		});
		expect(await act('deleteSignature', { art: 'einzug', rolle: 'landlord' })).toMatchObject({
			fail: 404
		});
	});
});
