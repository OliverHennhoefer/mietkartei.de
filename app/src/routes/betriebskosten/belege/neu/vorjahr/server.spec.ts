import { expect, it } from 'vitest';
import { getCostItem } from '#lib/server/operating-costs.ts';
import {
	outcome,
	ownerA,
	routeEvent,
	seedCostItem,
	seedUnit,
	testDatabase
} from '#lib/server/testing.ts';
import { GET } from './+server';

it('requires a valid year and selection and returns only the account’s previous receipts', async () => {
	const db = await testDatabase();
	const { propertyId } = await seedUnit(db, 'a');
	const id = await seedCostItem(db, 'a', propertyId);
	const { categoryId } = (await getCostItem(db, 'a', id))!;
	const query = '?property=' + propertyId + '&category=' + categoryId + '&year=';
	const url = query + '2026';
	const response = await GET(routeEvent(db, { url }));
	expect(response.headers.get('cache-control')).toContain('no-store');
	expect(await response.json()).toMatchObject([{ id }]);
	const other = await GET(routeEvent(db, { url, user: { ...ownerA, accountId: 'b' } }));
	expect(await other.json()).toEqual([]);
	expect(await outcome(() => GET(routeEvent(db, { url, user: null })))).toMatchObject({
		redirect: '/anmelden'
	});
	for (const url of ['?year=2026', query, query + '1899', query + '2101', query + '2025.5']) {
		expect(await outcome(() => GET(routeEvent(db, { url })))).toMatchObject({ error: 400 });
	}
});
