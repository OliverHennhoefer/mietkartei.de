import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { addDays } from '../dates';
import {
	accounts,
	bankAccounts,
	contraAccounts,
	documents,
	expenses,
	lettings,
	properties,
	serviceProviders,
	units
} from './db/schema';
import { lettingSuggestions } from './lettings';
import { navigationContext } from './navigation';
import { seedCostItem, seedLease, seedUnit, testDatabase } from './testing';

const date = '2026-03-10';
const empty = {
	analysis: false,
	letting: false,
	providers: false,
	bank: false,
	costs: false,
	documents: false
};
beforeEach(() => {
	vi.useFakeTimers({ toFake: ['Date'] });
	vi.setSystemTime(new Date(date + 'T12:00:00Z'));
});
afterEach(() => {
	vi.useRealTimers();
});

it('follows the records in the signed-in account and no other account', async () => {
	const db = await testDatabase();
	const accountId = 'a';
	const current = () => navigationContext(db, accountId);
	expect(await current()).toEqual(empty);
	const { unitId } = await seedUnit(db, accountId);
	expect(await current()).toEqual({ ...empty, letting: true, costs: true });
	await seedLease(db, accountId, unitId);
	expect(await current()).toEqual({ ...empty, analysis: true, costs: true });
	await db.insert(lettings).values({ accountId, unitId });
	await db.insert(serviceProviders).values({ accountId, name: 'Elektro' });
	await db
		.insert(documents)
		.values({ accountId, name: 'Brief', storageKey: 'brief', mimeType: 'text/plain', size: 3 });
	const [bank] = await db
		.insert(bankAccounts)
		.values({ accountId, name: 'Giro', iban: 'DE00', holder: 'Vermieter' })
		.returning();
	expect(await current()).toEqual({
		analysis: true,
		letting: true,
		providers: true,
		bank: true,
		costs: true,
		documents: true
	});
	expect(await navigationContext(db, 'b')).toEqual(empty);

	await db.update(lettings).set({ closedAt: date }).where(eq(lettings.accountId, accountId));
	await db.delete(bankAccounts).where(eq(bankAccounts.id, bank.id));
	expect(await current()).toMatchObject({ letting: false, bank: false });
	await db.update(accounts).set({ datevAdvisorNumber: '123' }).where(eq(accounts.id, accountId));
	expect((await current()).bank).toBe(true);
	await db.update(accounts).set({ datevAdvisorNumber: null }).where(eq(accounts.id, accountId));
	await db.insert(contraAccounts).values({ accountId, kind: 'private', name: 'Privat' });
	expect((await current()).bank).toBe(true);
});

it('keeps past costs and expenses accessible but does not offer a sold property for letting', async () => {
	const db = await testDatabase();
	const { propertyId } = await seedUnit(db, 'a');
	await db.update(properties).set({ archivedAt: date }).where(eq(properties.id, propertyId));
	expect(await navigationContext(db, 'a')).toEqual(empty);
	await seedCostItem(db, 'a', propertyId);
	await db
		.insert(expenses)
		.values({ accountId: 'a', category: 'maintenance', description: 'Dach', amount: 12345, date });
	expect(await navigationContext(db, 'a')).toEqual({ ...empty, costs: true, analysis: true });
});

it('uses the same 120-day cutoff, follow-on leases and extra units as the letting suggestions', async () => {
	const db = await testDatabase();
	const { unitId, propertyId } = await seedUnit(db, 'a');
	const [parking] = await db
		.insert(units)
		.values({ accountId: 'a', propertyId, kind: 'parking', name: 'Garage' })
		.returning();
	const endDate = addDays(date, 121);
	await seedLease(db, 'a', unitId, { endDate, extraUnitIds: [parking.id] });
	expect((await navigationContext(db, 'a')).letting).toBe(false);
	vi.setSystemTime(new Date(addDays(date, 1) + 'T12:00:00Z'));
	expect((await navigationContext(db, 'a')).letting).toBe(true);
	const suggested = await lettingSuggestions(db, 'a');
	expect(suggested).toMatchObject([{ unit: { id: unitId }, freeFrom: addDays(endDate, 1) }]);
	await seedLease(db, 'a', unitId, { startDate: addDays(endDate, 1) });
	expect((await navigationContext(db, 'a')).letting).toBe(false);
	expect(await lettingSuggestions(db, 'a')).toEqual([]);
});
