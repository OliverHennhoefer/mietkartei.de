import { beforeEach, describe, expect, it } from 'vitest';
import type { Database } from '#lib/server/db/index.ts';
import { auditLog, expenses, propertyShares } from '#lib/server/db/schema.ts';
import { deleteProperty, propertyDeletion } from '#lib/server/deletion.ts';
import { exportJson, type ExportData } from '#lib/server/export.ts';
import { restoreExport } from '#lib/server/restore.ts';
import { listCoOwners, ownershipHistory, saveShares } from '#lib/server/ownership.ts';
import { getProperty } from '#lib/server/properties.ts';
import { createPayment } from '#lib/server/ledger.ts';
import { ownerTaxReport, taxReport } from '#lib/server/tax.ts';
import {
	contextA,
	contextB,
	integrityProblems,
	managerA,
	outcome,
	ownerA,
	routeEvent,
	seedLease,
	seedUnit,
	testDatabase,
	type RouteEventOptions
} from '#lib/server/testing.ts';
import { load as cash } from '../../../auswertung/+page.server';
import { actions as propertyActions, load as properties } from '../../+page.server';
import { load as tax } from '../steuer/+page.server';
import { GET as csv } from '../steuer/csv/+server';
import { GET as pdf } from '../steuer/pdf/+server';
import { actions, load } from './+page.server';

let db: Database;
let propertyId: string;
let unitId: string;
const form = { coOwnerId: ['', ''], name: ['Anna', 'Jan'], percent: ['60', '40'] };
const year = '/?jahr=2025';
const viewer = { ...ownerA, role: 'viewer' as const };

beforeEach(async () => {
	db = await testDatabase();
	({ propertyId, unitId } = await seedUnit(db, 'a'));
});

async function run(handler: (event: never) => unknown, options: RouteEventOptions = {}) {
	const property = await getProperty(db, 'a', propertyId);
	return outcome(() =>
		handler(
			routeEvent(db, { parent: { property }, params: { id: propertyId }, url: year, ...options })
		)
	);
}

async function setup() {
	expect(await run(actions.save, { form })).toMatchObject({
		redirect: `/objekte/${propertyId}/eigentum?jahr=2025&gespeichert`
	});
	return listCoOwners(db, 'a');
}

describe('property co-ownership', () => {
	it('is optional and private to the account owner, even on a direct post', async () => {
		expect(await run(load)).toMatchObject({ data: { shares: [], profiles: [], changes: [] } });
		expect(await run(load, { url: '/?jahr=bad' })).toMatchObject({ error: 400 });
		for (const user of [managerA, viewer]) {
			for (const handler of [load, ...Object.values(actions)]) {
				expect(await run(handler, { user, form })).toMatchObject({ error: 403 });
			}
		}
		const foreign = await seedUnit(db, 'b');
		expect(await run(actions.save, { form, params: { id: foreign.propertyId } })).toMatchObject({
			error: 404
		});
		expect(await run(actions.save, { form: { ...form, percent: ['10', '40'] } })).toMatchObject({
			fail: 400
		});
		expect(await listCoOwners(db, 'a')).toEqual([]);
	});

	it('reuses profiles across properties and changes just one year at a time', async () => {
		const [anna, jan] = await setup();
		const existing = { name: ['', ''], coOwnerId: [anna.id, jan.id], percent: ['50', '50'] };
		expect(await run(actions.save, { form: existing, url: '/?jahr=2027' })).toHaveProperty(
			'redirect'
		);
		expect(
			await run(actions.save, {
				form: existing,
				params: { id: (await seedUnit(db, 'a')).propertyId }
			})
		).toHaveProperty('redirect');
		expect(await listCoOwners(db, 'a')).toHaveLength(2);
		expect(await run(load, { url: '/?jahr=2026' })).toMatchObject({
			data: {
				shares: [
					{ name: 'Anna', basisPoints: 6000 },
					{ name: 'Jan', basisPoints: 4000 }
				],
				changes: [{ start: 2027 }, { start: 2025 }]
			}
		});
		expect(
			await run(actions.save, { form: { ...existing, percent: ['70', '30'] } })
		).toHaveProperty('redirect');
		expect(await run(actions.save, { form })).toMatchObject({ fail: 400 });
		expect(
			await run(actions.save, { form: { ...existing, coOwnerId: [anna.id, 'other'] } })
		).toMatchObject({ fail: 400 });
		expect(await run(load)).toMatchObject({
			data: { shares: [{ basisPoints: 7000 }, { basisPoints: 3000 }] }
		});
		expect(await run(actions.remove)).toHaveProperty('redirect');
		expect(await run(actions.remove)).toMatchObject({ error: 404 });
		expect(await run(load)).toMatchObject({ data: { shares: [] } });
		expect(await run(load, { url: '/?jahr=2028' })).toMatchObject({
			data: { shares: [{ basisPoints: 5000 }, { basisPoints: 5000 }] }
		});
		expect(await integrityProblems(db)).toEqual([]);
	});

	it('keeps identifiers out of the audit log and blocks other accounts and deletion while referenced', async () => {
		const [anna] = await setup();
		const data = {
			id: anna.id,
			name: 'Erika',
			taxNumber: '12/345/67890',
			iban: 'DE89370400440532013000',
			advisorNumber: '1001',
			clientNumber: '8'
		};
		expect(await run(actions.profile, { form: {} })).toMatchObject({ error: 400 });
		expect(await run(actions.profile, { form: { ...data, iban: 'bad' } })).toMatchObject({
			fail: 400
		});
		expect(await run(actions.profile, { form: { ...data, name: 'JAN' } })).toMatchObject({
			fail: 400
		});
		const user = { ...ownerA, accountId: 'b', id: 'user-b' };
		expect(await run(actions.profile, { form: data, user })).toMatchObject({ error: 404 });
		expect(await run(actions.profile, { form: data })).toEqual({ data: { savedProfile: anna.id } });
		expect(await run(propertyActions.deleteProfile, { form: data })).toMatchObject({ error: 409 });
		expect(await run(properties)).toMatchObject({ data: { unusedProfiles: [] } });
		expect(await ownershipHistory(db, 'b')).toEqual([]);
		expect(await ownershipHistory(db, 'a')).toMatchObject([{ name: 'Erika' }, { name: 'Jan' }]);
		const log = JSON.stringify(await db.select().from(auditLog));
		expect(log).not.toContain(data.taxNumber);
		expect(log).not.toContain(data.iban);
	});

	it('lets only the account owner remove unused profiles after deleting the last property', async () => {
		const [anna, jan] = await setup();
		expect((await propertyDeletion(db, 'a', propertyId)).removes).toContain(
			'die Eigentumsanteile aller Jahre (die Profile bleiben erhalten)'
		);
		expect(await deleteProperty(db, contextA, propertyId)).toBe('deleted');
		const page = await properties(routeEvent(db));
		expect(page?.properties).toEqual([]);
		expect(page?.unusedProfiles).toEqual([
			{ id: anna.id, name: 'Anna' },
			{ id: jan.id, name: 'Jan' }
		]);
		const form = { id: anna.id };
		for (const user of [managerA, viewer]) {
			expect(await run(properties, { user })).toMatchObject({ data: { unusedProfiles: [] } });
			expect(await run(propertyActions.deleteProfile, { form, user })).toMatchObject({
				error: 403
			});
		}
		const user = { ...ownerA, accountId: 'b', id: 'user-b' };
		expect(await run(propertyActions.deleteProfile, { form, user })).toMatchObject({ error: 409 });
		expect(await run(propertyActions.deleteProfile, { form })).toEqual({ data: { deleted: true } });
		expect(await listCoOwners(db, 'a')).toMatchObject([{ name: 'Jan' }]);
	});

	it('separates joint cash, tax and individual PDFs including profile details', async () => {
		const [anna] = await setup();
		await run(actions.profile, {
			form: {
				id: anna.id,
				name: 'Anna',
				taxNumber: '22/333/44444',
				advisorNumber: '1001',
				clientNumber: '12'
			}
		});
		const leaseId = await seedLease(db, 'a', unitId, { startDate: '2025-01-01' });
		await createPayment(db, contextA, {
			leaseId,
			date: '2025-01-02',
			amount: 80000,
			source: 'manual'
		});
		await db.insert(expenses).values([
			{
				accountId: 'a',
				propertyId,
				date: '2025-01-04',
				category: 'management',
				description: 'Verwaltung',
				amount: 10001
			},
			{
				accountId: 'a',
				propertyId,
				date: '2025-01-05',
				category: 'loan_repayment',
				description: 'Tilgung',
				amount: 5000
			}
		]);
		expect(await run(cash)).toMatchObject({
			data: {
				ownership: {
					owners: [
						{ name: 'Anna', received: 48000, expenses: 9001 },
						{ name: 'Jan', expenses: 6000 }
					]
				}
			}
		});
		const page = await tax(
			routeEvent(db, { url: year, parent: { property: await getProperty(db, 'a', propertyId) } })
		);
		if (!page?.tax.owners) throw new Error('Missing owners');
		expect(page.tax.owners).toMatchObject([
			{ name: 'Anna', incomeTotal: 48000, costsTotal: 6001, result: 41999 },
			{ name: 'Jan', result: 28000 }
		]);
		expect(JSON.stringify(page)).not.toContain('22/333');
		const property = await getProperty(db, 'a', propertyId);
		const own = await ownerTaxReport(db, 'a', property, page.tax, page.tax.owners[0]);
		expect(own.subtitle.join(' ')).toContain('22/333/44444');
		expect(own.subtitle.join(' ')).toContain('Mandantennummer 12');
		expect(JSON.stringify(own)).not.toContain('Jan');
		const full = JSON.stringify(await taxReport(db, 'a', property, page.tax));
		expect(full).toContain('Jan');
		expect(full).not.toContain('22/333');
		const link = year + '&anteil=' + anna.id;
		const response = await pdf(routeEvent(db, { params: { id: propertyId }, url: link }));
		expect(response.headers.get('content-type')).toBe('application/pdf');
		const download = await csv(routeEvent(db, { params: { id: propertyId }, url: year }));
		const csvText = await download.text();
		expect(csvText).toContain('Ergebnis;85;Überschuss;Eigentümer: Anna (60 %);419,99');
		const ownerLine = csvText
			.split('\r\n')
			.find((line) => line.startsWith('Ergebnis;85;Überschuss;Eigentümer: Anna'));
		expect(ownerLine?.split(';')).toHaveLength(6);
		expect(ownerLine?.split(';')[4]).toBe('419,99');
		expect(ownerLine?.split(';')[5]).toContain('Anlage V 2025 · Ergebnis · Zeile 85');
		expect(await run(pdf, { url: year + '&anteil=unknown' })).toMatchObject({ error: 404 });
		for (const user of [viewer, managerA]) {
			expect(await run(pdf, { url: link, user })).toMatchObject({ error: 404 });
			expect(JSON.stringify(await run(tax, { user }))).not.toContain('Anna');
			expect(await run(cash, { user })).toMatchObject({ data: { ownership: null } });
			const plain = await csv(routeEvent(db, { params: { id: propertyId }, url: year, user }));
			expect(await plain.text()).not.toContain('Anna');
		}
	});

	it('round trips the account export and refuses a partial distribution', async () => {
		await setup();
		let text = '';
		for await (const part of exportJson(db, 'a')) text += part;
		const target = await testDatabase();
		const data = JSON.parse(text) as ExportData;
		expect(await restoreExport(target, contextB, data)).toMatchObject({ ok: true });
		expect(await ownershipHistory(target, 'b')).toEqual(await ownershipHistory(db, 'a'));
		expect(await integrityProblems(target)).toEqual([]);
		for (const value of [0, 5000]) {
			const invalid = JSON.parse(text) as ExportData;
			invalid.tables.property_shares[0].basisPoints = value;
			expect(await restoreExport(target, contextA, invalid)).toMatchObject({
				ok: false,
				reason: 'malformed'
			});
		}
		data.tables.property_shares[0].fromYear = 1899;
		expect(await restoreExport(target, contextA, data)).toMatchObject({
			ok: false,
			fields: ['property_shares.fromYear']
		});
		await db.update(propertyShares).set({ basisPoints: 4900 });
		expect(await integrityProblems(db)).toEqual([expect.stringContaining('property shares')]);
		expect(await saveShares(db, contextA, propertyId, 2025, [])).toBe('invalid');
	});
});
