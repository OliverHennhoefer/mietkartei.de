import { eq } from 'drizzle-orm';
import { SQLiteSyncDialect } from 'drizzle-orm/sqlite-core';
import { describe, expect, it, vi } from 'vitest';
import { formatCents } from '#lib/money.ts';
import { hitsPerKind, maxSearchLength } from '#lib/portfolio-search.ts';
import { refusesWrite } from '#lib/server/billing.ts';
import type { Database } from '#lib/server/db/index.ts';
import {
	bankAccounts,
	bankTransactions,
	documents,
	leaseTenants,
	payments,
	properties,
	tenants
} from '#lib/server/db/schema.ts';
import { searchPortfolio } from '#lib/server/portfolio-search.ts';
import { refusesViewer } from '#lib/server/roles.ts';
import {
	managerA,
	outcome,
	ownerA,
	routeEvent,
	seedCostItem,
	seedLease,
	seedTenant,
	seedUnit,
	testDatabase
} from '#lib/server/testing.ts';
import { viewerWritesOn } from '#lib/viewer-paths.ts';
import { actions } from './+page.server';

async function seedPortfolio(db: Database, accountId: string) {
	const { propertyId, unitId } = await seedUnit(db, accountId, {
		propertyName: 'Hofgarten',
		name: 'DG links'
	});
	const tenantId = await seedTenant(db, accountId, { firstName: 'Zoë', lastName: 'Müller' });
	const second = await seedTenant(db, accountId, { firstName: 'Özgür', lastName: 'Yılmaz' });
	const leaseId = await seedLease(db, accountId, unitId, { tenantIds: [tenantId, second] });
	const receipt = await seedCostItem(db, accountId, propertyId, {
		description: 'Rohre',
		supplier: 'Straßenbau Süd',
		amount: 7327
	});
	const base = { accountId, id: accountId };
	await db
		.insert(bankAccounts)
		.values({ ...base, name: 'Hauskonto', iban: 'DE-Private', holder: 'Privat' });
	await db.insert(bankTransactions).values({
		...base,
		bankAccountId: accountId,
		counterpartName: 'Straßenbau Süd',
		amount: -7327,
		bookingDate: '2025-03-02',
		purpose: 'Rechnung 58',
		fingerprint: 'private',
		status: 'matched'
	});
	await db.insert(payments).values({
		...base,
		leaseId,
		date: '2025-03-05',
		amount: 7327,
		note: 'Restzahlung März'
	});
	await db.insert(documents).values({
		...base,
		name: 'Müller-Übergabe.pdf',
		unitId,
		mimeType: 'application/pdf',
		size: 2,
		storageKey: 'private'
	});
	return { propertyId, unitId, tenantId, leaseId, receipt };
}

async function search(db: Database, query: string, user = ownerA) {
	const result = await searchPortfolio(db, user, query);
	if ('message' in result) throw new Error(result.message);
	return result;
}

describe('portfolio search', () => {
	it('connects address, unit, contracts and costs, including the archive and earlier leases', async () => {
		const db = await testDatabase();
		const data = await seedPortfolio(db, 'a');
		const former = await seedLease(db, 'a', data.unitId, {
			startDate: '2023-05-01',
			endDate: '2024-12-31',
			tenantIds: [data.tenantId]
		});
		await db.update(properties).set({ archivedAt: '2026-03-01' });
		await db.update(tenants).set({ archivedAt: '2026-02-01' }).where(eq(tenants.id, data.tenantId));
		const { hits } = await search(db, 'berlin 10115 LindenSTRASSE');
		expect(hits.map((hit) => hit.href)).toEqual([
			`/objekte/${data.propertyId}`,
			`/objekte/${data.propertyId}/einheiten/${data.unitId}`,
			`/vertraege/${data.leaseId}`,
			`/vertraege/${former}`,
			`/betriebskosten/belege/${data.receipt}`
		]);
		expect(hits[0].detail).toContain('Archiviert');
		expect(hits[2].detail).toBe('ab 01.01.2025 · Hofgarten · DG links');
		expect(hits[3].detail).toBe('01.05.2023 – 31.12.2024 · Hofgarten · DG links');
		expect((await search(db, 'Hofgarten DG')).hits).toEqual(hits.slice(1, 4));
		expect((await search(db, 'muller zoe')).hits[0]).toMatchObject({
			destination: 'Mieter',
			title: 'Zoë Müller',
			detail: 'Hofgarten · DG links · Archiviert'
		});
		expect((await search(db, 'yilmaz müller')).hits).toEqual([hits[2]]);
		expect((await search(db, 'ozgur')).hits[1].title).toContain('Özgür Yılmaz');
	});

	it('matches exact signed and unsigned amounts, DATEV input, notes and suppliers', async () => {
		const db = await testDatabase();
		const { leaseId, receipt } = await seedPortfolio(db, 'a');
		const { hits } = await search(db, '73,27 €');
		expect(hits).toEqual([
			{
				href: '/bank?umsatz=a',
				destination: 'Bankumsatz',
				title: `${formatCents(-7327)} · Straßenbau Süd`,
				detail: '02.03.2025 · Hauskonto · Rechnung 58'
			},
			{
				href: `/vertraege/${leaseId}/mietkonto?from=2025-03&to=2025-03#zahlung-a`,
				destination: 'Mietkonto',
				title: `${formatCents(7327)} · Restzahlung März`,
				detail: '05.03.2025 · Hofgarten · DG links'
			},
			{
				href: `/betriebskosten/belege/${receipt}`,
				destination: 'Beleg',
				title: `${formatCents(7327)} · Rohre`,
				detail: '01.01.2025 – 31.12.2025 · Hofgarten · Straßenbau Süd'
			}
		]);
		expect((await search(db, '-73.27')).hits).toEqual([hits[0]]);
		expect((await search(db, '+73,27')).hits).toEqual(hits.slice(1));
		expect((await search(db, 'rechnung 58')).hits).toEqual([hits[0]]);
		expect((await search(db, '2.3.2025')).hits).toEqual([hits[0]]);
		expect((await search(db, '73,27 marz')).hits).toEqual([hits[1]]);
		expect((await search(db, 'strassenbau Grundsteuer')).hits).toEqual([hits[2]]);
		expect((await search(db, '7327', { ...ownerA, amountInput: 'datev' })).hits).toEqual(hits);
		expect((await search(db, '7327')).hits).toEqual([]);
		expect((await search(db, '20')).hits).toEqual([]);
	});

	it('opens document details by filename, escapes wildcards and never searches storage keys or private fields', async () => {
		const db = await testDatabase();
		await seedPortfolio(db, 'a');
		await seedTenant(db, 'a', { companyName: 'Haus[?]* GmbH', notes: 'private' });
		expect((await search(db, 'muller ubergabe')).hits).toEqual([
			{
				destination: 'Dokument',
				href: '/dokumente?bearbeiten=a',
				title: 'Müller-Übergabe.pdf',
				detail: expect.stringContaining('Hofgarten · DG links')
			}
		]);
		expect((await search(db, '[?]*')).hits).toEqual([
			expect.objectContaining({ title: 'Haus[?]* GmbH · Erika Mustermann' })
		]);
		for (const query of ['private', '%_', '*?', "' OR 1=1 --"]) {
			expect((await search(db, query)).hits).toEqual([]);
		}
	});

	it('handles decomposed accents, Turkish/Polish/Czech names, unlisted marks and long names', async () => {
		const db = await testDatabase();
		await seedTenant(db, 'a', { firstName: 'Ana', lastName: 'Mu\u0308ller' });
		await seedTenant(db, 'a', { firstName: 'Aylin', lastName: 'Şahin' });
		await seedTenant(db, 'a', { firstName: 'Łukasz', lastName: 'Szymański' });
		await seedTenant(db, 'a', { firstName: 'Petr', lastName: 'Dvořák' });
		await seedTenant(db, 'a', { firstName: 'Ion', lastName: 'Țară' });
		expect((await search(db, 'MÜLLER')).hits[0].title).toBe('Ana Mu\u0308ller');
		expect((await search(db, 'sahin')).hits[0].title).toBe('Aylin Şahin');
		expect((await search(db, 'Şahin')).hits[0].title).toBe('Aylin Şahin');
		expect((await search(db, 'lukasz szymanski')).hits[0].title).toBe('Łukasz Szymański');
		expect((await search(db, 'dvorak')).hits[0].title).toBe('Petr Dvořák');
		expect((await search(db, 'Țară')).hits[0].title).toBe('Ion Țară');
		const name = 'Übernahme-' + 'A'.repeat(140) + '.pdf';
		await db.insert(documents).values([
			{ accountId: 'a', name, storageKey: 'key', mimeType: 'application/pdf', size: 2 },
			{
				accountId: 'a',
				name: 'Cha\u0302teau-Erdog\u0306an.pdf',
				storageKey: 'key2',
				mimeType: 'application/pdf',
				size: 2
			}
		]);
		expect((await search(db, 'Château Erdoğan')).hits[0].title).toBe(
			'Cha\u0302teau-Erdog\u0306an.pdf'
		);
		const { hits } = await search(db, 'a'.repeat(maxSearchLength));
		expect(hits[0].title).toHaveLength(120);
		expect(hits[0].title.endsWith('…')).toBe(true);
	});

	it('uses one bounded statement and leaves space for each kind', async () => {
		const db = await testDatabase();
		await seedPortfolio(db, 'a');
		for (let i = 0; i < hitsPerKind; i++) await seedTenant(db, 'a', { lastName: 'Müller' });
		const all = vi.spyOn(db, 'all');
		const { hits, more } = await search(db, 'muller');
		expect(all).toHaveBeenCalledTimes(1);
		expect(hits.filter((hit) => hit.destination === 'Mieter')).toHaveLength(hitsPerKind);
		expect(hits.at(-1)?.destination).toBe('Dokument');
		expect(more).toBe(true);
		const numeric = await search(db, '12 34 56 78 90 01');
		expect(numeric).toMatchObject({ more: false, hits: [] });
		await search(db, Array(6).fill('01.01.2026').join(' '));
		await search(db, 'aeioucgsnyrzl aa ee ii oo uu');
		for (const [statement] of all.mock.calls) {
			if (typeof statement === 'string') throw new Error('Expected a bound query');
			const { params, sql } = new SQLiteSyncDialect().sqlToQuery(statement.getSQL());
			expect(params.length).toBeLessThanOrEqual(100);
			expect(new TextEncoder().encode(sql).length).toBeLessThan(100_000);
		}
	});

	it.each([ownerA, managerA, { ...managerA, role: 'viewer' as const }])(
		'uses the signed-in $role account even with a forged account or a broken cross-account link',
		async (user) => {
			const db = await testDatabase();
			const own = await seedPortfolio(db, 'a');
			const other = await seedPortfolio(db, 'b');
			const foreign = await seedTenant(db, 'b', { lastName: 'Fremder' });
			await db.insert(leaseTenants).values({ tenantId: foreign, leaseId: own.leaseId });
			const request = async (query: string) => {
				const result = await actions.default(
					routeEvent(db, {
						user,
						url: '/suche',
						form: { query, accountId: 'b', role: 'owner' }
					})
				);
				if (!('hits' in result)) throw new Error('Search failed');
				return result.hits.map((hit) => hit.href);
			};
			expect(await request('  muller ')).toEqual([
				`/mieter/${own.tenantId}`,
				`/vertraege/${own.leaseId}`,
				'/dokumente?bearbeiten=a'
			]);
			expect(await request('fremder')).toEqual([]);
			expect(await request('hofgarten')).toEqual([
				`/objekte/${own.propertyId}`,
				`/objekte/${own.propertyId}/einheiten/${own.unitId}`,
				`/vertraege/${own.leaseId}`,
				`/betriebskosten/belege/${own.receipt}`
			]);
			const links = await request('73,27');
			expect(links).toEqual([
				'/bank?umsatz=a',
				expect.stringContaining(own.leaseId),
				`/betriebskosten/belege/${own.receipt}`
			]);
			expect(links.join('')).not.toContain(other.leaseId);
			for (const href of links)
				expect(refusesViewer('GET', new URL(href, 'http://localhost').pathname)).toBe(false);
		}
	);

	it('permits a read-only search, refuses writes and requires a session even with a portal token', async () => {
		expect(viewerWritesOn('/suche')).toBe(true);
		expect(refusesViewer('POST', '/suche')).toBe(false);
		expect(refusesViewer('POST', '/dokumente', 'assign')).toBe(true);
		expect(refusesWrite('expired', 'POST', '/suche', true)).toBe(false);
		expect(refusesWrite('expired', 'POST', '/bank', true)).toBe(true);
		const event = routeEvent(undefined as never, {
			user: null,
			form: { query: 'Müller', token: 'portal' }
		});
		expect(await outcome(() => actions.default(event))).toEqual({ redirect: '/anmelden' });
	});

	it('rejects invalid input before querying and keeps database errors private', async () => {
		const db = await testDatabase();
		const all = vi.spyOn(db, 'all').mockImplementation(() => {
			throw new Error('params: private');
		});
		for (const query of [
			'',
			' ',
			'a',
			'ü',
			'aa\0',
			'ab '.repeat(7),
			'a'.repeat(maxSearchLength + 1),
			new File([], 'file')
		]) {
			expect(
				await outcome(() => actions.default(routeEvent(db, { form: { query } })))
			).toMatchObject({ fail: 400 });
		}
		expect(all).not.toHaveBeenCalled();
		const failure = await outcome(() =>
			actions.default(routeEvent(db, { form: { query: 'private' } }))
		);
		expect(failure).toMatchObject({ fail: 500 });
		expect(JSON.stringify(failure)).not.toContain('private');
	});
});
