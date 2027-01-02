import { describe, expect, it } from 'vitest';
import { outcome, routeEvent, testDatabase } from '#lib/server/testing.ts';
import { GET } from './+server';

describe('GET /objekte/kappungsgrenze', () => {
	it('returns the matched Kappungsgrenzenverordnung for a valid German postal code and city', async () => {
		const db = await testDatabase();
		const res = await GET(
			routeEvent(db, { url: '/objekte/kappungsgrenze?plz=10115&ort=Berlin&land=BE' })
		);
		const body = (await res.json()) as { capping: { percent: number; municipalityKey: string } };
		expect(body.capping.percent).toBe(15);
		expect(body.capping.municipalityKey).toBe('11000000');

		const empty = await GET(routeEvent(db, { url: '/objekte/kappungsgrenze?plz=123&ort=' }));
		expect(await empty.json()).toEqual({ capping: null });

		const missing = await GET(routeEvent(db, { url: '/objekte/kappungsgrenze' }));
		expect(await missing.json()).toEqual({ capping: null });

		expect(
			await outcome(() =>
				GET(routeEvent(db, { url: '/objekte/kappungsgrenze?plz=10115&ort=Berlin', user: null }))
			)
		).toMatchObject({ redirect: '/anmelden' });
	});
});
