import { PDFDocument } from 'pdf-lib';
import { describe, expect, it } from 'vitest';
import { outcome, routeEvent, seedUnit, testDatabase } from '#lib/server/testing.ts';
import { GET } from './+server';

describe('GET /auswertung/bankmappe/pdf', () => {
	it('streams a Bankmappe PDF for authenticated users and redirects anonymous callers', async () => {
		const db = await testDatabase();
		const { propertyId } = await seedUnit(db, 'a');
		const res = await GET(
			routeEvent(db, { url: `/auswertung/bankmappe/pdf?objekt=${propertyId}` })
		);
		expect(res.headers.get('Content-Type')).toBe('application/pdf');
		const pdf = await PDFDocument.load(new Uint8Array(await res.arrayBuffer()));
		expect(pdf.getPageCount()).toBeGreaterThanOrEqual(1);

		const allRes = await GET(routeEvent(db, { url: '/auswertung/bankmappe/pdf' }));
		expect(allRes.headers.get('Content-Type')).toBe('application/pdf');

		expect(
			await outcome(() => GET(routeEvent(db, { url: '/auswertung/bankmappe/pdf?objekt=missing' })))
		).toMatchObject({ error: 404 });

		expect(
			await outcome(() => GET(routeEvent(db, { url: '/auswertung/bankmappe/pdf', user: null })))
		).toMatchObject({ redirect: '/anmelden' });
	});
});
