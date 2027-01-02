import { beforeEach, describe, expect, it } from 'vitest';
import { today } from '#lib/dates.ts';
import type { Database } from '#lib/server/db/index.ts';
import { createBankAccount } from '#lib/server/bank/accounts.ts';
import { assignExpense } from '#lib/server/bank/transactions.ts';
import { createServiceProvider } from '#lib/server/service-providers.ts';
import { bankTransactions } from '#lib/server/db/schema.ts';
import { listExpenses } from '#lib/server/expenses.ts';
import {
	contextA,
	outcome,
	routeEvent,
	seedCostItem,
	seedLease,
	seedUnit,
	testDatabase
} from '#lib/server/testing.ts';
import { actions, load as loadExpenses } from './ausgaben/+page.server';
import { load } from './+page.server';
import { load as loadRent } from './mieteinnahmen/+page.server';
import { load as loadComparison } from './vergleich/+page.server';
import { load as loadBenchmark } from './nebenkosten/+page.server';
import { load as loadForecast } from './prognose/+page.server';
import { actions as returnsActions, load as loadReturns } from './rendite/+page.server';

let db: Database;
let propertyId: string;
let unitId: string;

beforeEach(async () => {
	db = await testDatabase();
	({ propertyId, unitId } = await seedUnit(db, 'a'));
	await seedLease(db, 'a', unitId, { startDate: '2024-01-01' });
});

function run(handler: (event: never) => unknown, options: Parameters<typeof routeEvent>[1] = {}) {
	return outcome(() => handler(routeEvent(db, options)));
}

const year = Number(today().slice(0, 4));

describe('auswertung', () => {
	it('keeps the year linked from ownership selectable before the first booking', async () => {
		const url = `/auswertung?objekt=${propertyId}&jahr=2023`;
		expect(await run(load, { url })).toMatchObject({
			data: { period: 2023, years: expect.arrayContaining([2023]) }
		});
	});

	it('shows the current year by default, a chosen year or all years', async () => {
		expect(await run(load)).toMatchObject({ data: { period: year, propertyId: null } });
		expect(await run(load, { url: '/auswertung?jahr=2024' })).toMatchObject({
			data: { period: 2024, series: { length: 12 } }
		});
		const all = await run(load, { url: `/auswertung?jahr=gesamt&objekt=${propertyId}` });
		expect(all).toMatchObject({ data: { period: 'all', propertyId } });
		expect((all as { data: { years: number[] } }).data.years.at(-1)).toBe(2024);
		// Nonsense falls back to the current year.
		expect(await run(load, { url: '/auswertung?jahr=abc' })).toMatchObject({
			data: { period: year }
		});
	});
});

describe('auswertung/mieteinnahmen', () => {
	it('always shows every year, for one property when asked', async () => {
		const result = await run(loadRent, { url: `/auswertung/mieteinnahmen?jahr=2024` });
		expect(result).toMatchObject({ data: { period: 'all', propertyId: null } });
		const { data } = result as { data: { series: { key: string }[]; propertySeries: unknown[] } };
		expect(data.series[0].key).toBe('2024');
		expect(data.propertySeries).toHaveLength(1);
	});
});

describe('auswertung/vergleich', () => {
	it('reads the same filters as the Überblick', async () => {
		expect(
			await run(loadComparison, { url: `/auswertung/vergleich?jahr=2024&objekt=${propertyId}` })
		).toMatchObject({ data: { period: 2024, propertyId, units: { length: 1 } } });
	});
});

describe('auswertung/rendite', () => {
	it('shows the last twelve months by default and saves the purchase and the loan', async () => {
		expect(await run(loadReturns)).toMatchObject({
			data: { window: 'last12', propertyId: null, months: 12, rates: { gross: null } }
		});
		expect(await run(loadReturns, { url: '/auswertung/rendite?zeitraum=2024' })).toMatchObject({
			data: { window: 2024, range: { start: '2024-01-01', end: '2024-12-31' } }
		});
		expect(
			await run(returnsActions.financing, {
				form: { propertyId, acquisitionCost: '250.000,00', loanAmount: '200000' }
			})
		).toEqual({ data: { saved: propertyId } });
		const { data } = (await run(loadReturns)) as {
			data: { properties: { acquisitionCost: number; ownCapital: number }[] };
		};
		expect(data.properties[0]).toMatchObject({
			acquisitionCost: 250_000_00,
			ownCapital: 50_000_00
		});
	});

	it('rejects a broken amount and a property of another account', async () => {
		expect(
			await run(returnsActions.financing, { form: { propertyId, acquisitionCost: 'viel' } })
		).toMatchObject({ fail: 400, data: { errors: { acquisitionCost: expect.any(String) } } });
		expect(
			await run(returnsActions.financing, { form: { propertyId: 'fremd', loanAmount: '1' } })
		).toMatchObject({ error: 404 });
	});
});

describe('auswertung/nebenkosten', () => {
	it('compares the latest year over with the Mieterbund, or a chosen one', async () => {
		expect(await run(loadBenchmark)).toMatchObject({ data: { years: [], amount: 0 } });
		await seedCostItem(db, 'a', propertyId);
		const result = await run(loadBenchmark);
		// 600 € Grundsteuer for 2025 on 64 m².
		expect(result).toMatchObject({ data: { year: 2025, years: [2025], area: 64, amount: 600_00 } });
		const { data } = result as { data: { rows: { key: string; perSqm: number }[] } };
		expect(data.rows.find((row) => row.key === 'propertyTax')!.perSqm).toBeCloseTo(60000 / 64 / 12);
		expect(await run(loadBenchmark, { url: '/auswertung/nebenkosten?jahr=2024' })).toMatchObject({
			data: { year: 2024, amount: 0 }
		});
	});
});

describe('auswertung/prognose', () => {
	it('runs the next twelve months of the lease, for one property when asked', async () => {
		const result = await run(loadForecast);
		expect(result).toMatchObject({
			data: { propertyId: null, months: { length: 12 }, propertyOptions: [{ id: propertyId }] }
		});
		const { data } = result as { data: { months: { rent: number }[] } };
		expect(data.months[0].rent).toBeGreaterThan(0);
		expect(await run(loadForecast, { url: '/auswertung/prognose?objekt=fremd' })).toMatchObject({
			data: { propertyId: 'fremd', increases: [], settlements: [] }
		});
	});
});

describe('auswertung/ausgaben', () => {
	it('creates an expense on a unit, lists it in its year, edits and deletes it', async () => {
		expect(
			await run(actions.create, {
				form: {
					date: `${year}-02-01`,
					amount: '89,90',
					category: 'maintenance',
					scope: `unit:${unitId}`,
					description: 'Silikonfuge'
				}
			})
		).toMatchObject({ data: { created: expect.any(String) } });
		const [expense] = await listExpenses(db, 'a');
		expect(await run(loadExpenses)).toMatchObject({
			data: { year, expenses: [{ id: expense.id, amount: 8990 }] }
		});
		expect(
			await run(loadExpenses, { url: `/auswertung/ausgaben?bearbeiten=${expense.id}` })
		).toMatchObject({ data: { editing: { id: expense.id, scope: `unit:${unitId}` } } });
		const edit = {
			id: expense.id,
			date: `${year}-02-03`,
			amount: '99,90',
			category: 'modernization',
			scope: `property:${propertyId}`,
			description: 'Silikonfuge Bad'
		};
		expect(await run(actions.update, { form: { ...edit, amount: 'x' } })).toMatchObject({
			fail: 400,
			data: { edit: true, errors: { amount: expect.any(String) } }
		});
		expect(await run(actions.update, { form: { ...edit, scope: 'unit:fremd' } })).toMatchObject({
			fail: 400,
			data: { edit: true, errors: { scope: expect.any(String) } }
		});
		expect(await run(actions.update, { form: edit })).toEqual({
			redirect: `/auswertung/ausgaben?jahr=${year}`
		});
		expect(await listExpenses(db, 'a')).toMatchObject([
			{ amount: 9990, propertyId, unitId: null, description: 'Silikonfuge Bad' }
		]);
		expect(await run(actions.delete, { form: { id: expense.id } })).toEqual({
			redirect: '/auswertung/ausgaben'
		});
		expect(await run(actions.update, { form: edit })).toMatchObject({ fail: 404 });
		expect(await run(actions.delete, { form: { id: expense.id } })).toMatchObject({ fail: 404 });
	});

	it('creates and edits a manual refund and subtracts it from the Dienstleister total', async () => {
		const caretaker = await createServiceProvider(db, contextA, {
			name: 'WEG Verwaltung',
			service: null,
			phone: null,
			email: null,
			note: null
		});
		await run(actions.create, {
			form: {
				date: `${year}-01-15`,
				amount: '300,00',
				category: 'operating_costs',
				scope: `property:${propertyId}`,
				description: 'Hausgeld Januar',
				serviceProviderId: caretaker
			}
		});
		const bad = await run(actions.create, {
			form: {
				date: `${year}-04-23`,
				amount: '0',
				refund: 'on',
				category: 'operating_costs',
				scope: `property:${propertyId}`,
				description: 'Guthaben Hausgeldabrechnung',
				serviceProviderId: caretaker
			}
		});
		expect(bad).toMatchObject({
			fail: 400,
			data: { errors: { amount: expect.any(String) }, values: { refund: 'on' } }
		});
		await run(actions.create, {
			form: {
				date: `${year}-04-23`,
				amount: '100,00',
				refund: 'on',
				category: 'operating_costs',
				scope: `property:${propertyId}`,
				description: 'Guthaben Hausgeldabrechnung',
				serviceProviderId: caretaker
			}
		});
		const page = (await run(loadExpenses)) as {
			data: {
				expenses: { id: string; amount: number; description: string }[];
				byServiceProvider: { id: string | null; count: number; total: number }[];
			};
		};
		const refund = page.data.expenses.find((row) => row.amount < 0)!;
		expect(refund).toMatchObject({ amount: -10000, description: 'Guthaben Hausgeldabrechnung' });
		expect(page.data.byServiceProvider).toMatchObject([{ id: caretaker, count: 2, total: 20000 }]);
		expect(
			await run(actions.update, {
				form: {
					id: refund.id,
					date: `${year}-04-23`,
					amount: '125,00',
					refund: 'on',
					category: 'operating_costs',
					scope: `property:${propertyId}`,
					description: 'Guthaben Hausgeldabrechnung',
					serviceProviderId: caretaker
				}
			})
		).toEqual({ redirect: `/auswertung/ausgaben?jahr=${year}` });
		expect((await listExpenses(db, 'a', { id: refund.id }))[0]).toMatchObject({ amount: -12500 });
	});

	it('names the Dienstleister or leaves it unknown and sums the year by Dienstleister', async () => {
		const caretaker = await createServiceProvider(db, contextA, {
			name: 'Hausmeisterservice Krüger',
			service: 'Hausmeisterdienst',
			phone: null,
			email: null,
			note: null
		});
		const expense = (amount: string, serviceProviderId: string) =>
			run(actions.create, {
				form: {
					date: `${year}-02-01`,
					amount,
					category: 'operating_costs',
					scope: 'portfolio',
					description: 'Hausmeisterdienst',
					serviceProviderId
				}
			});
		expect(await expense('10,00', 'fremd')).toMatchObject({
			fail: 400,
			data: { errors: { serviceProviderId: 'Diesen Dienstleister gibt es nicht.' } }
		});
		await expense('600,00', caretaker);
		await expense('120,00', caretaker);
		await expense('900,00', '');
		expect(await run(loadExpenses)).toMatchObject({
			data: {
				serviceProviders: [
					{ id: caretaker, name: 'Hausmeisterservice Krüger (Hausmeisterdienst)' }
				],
				byServiceProvider: [
					{ id: caretaker, name: 'Hausmeisterservice Krüger', count: 2, total: 72000 },
					{ id: null, name: 'Unbekannt', count: 1, total: 90000 }
				]
			}
		});
	});

	it('keeps an expense booked from a bank transaction, which is undone under Bank', async () => {
		const bank = await createBankAccount(db, contextA, {
			name: 'Mietkonto',
			iban: 'DE02120300000000202051',
			bic: null,
			holder: 'Oliver'
		});
		if (!bank.ok) throw new Error('setup failed');
		await db.insert(bankTransactions).values({
			id: 't1',
			accountId: 'a',
			bankAccountId: bank.id,
			bookingDate: `${year}-03-05`,
			amount: -12050,
			counterpartName: 'Hausmeister GmbH',
			purpose: 'Rechnung',
			fingerprint: 't1'
		});
		await assignExpense(db, contextA, 't1', {
			category: 'operating_costs',
			scope: { kind: 'property', id: propertyId },
			description: 'Hausmeister'
		});
		const [expense] = await listExpenses(db, 'a');
		expect(
			await run(loadExpenses, { url: `/auswertung/ausgaben?bearbeiten=${expense.id}` })
		).toMatchObject({ data: { editing: null } });
		expect(await run(actions.delete, { form: { id: expense.id } })).toEqual({
			fail: 400,
			data: {
				message: 'Diese Ausgabe stammt aus einem Bankumsatz; hebe die Zuordnung unter Bank auf.'
			}
		});
		expect(
			await run(actions.update, {
				form: {
					id: expense.id,
					date: `${year}-03-05`,
					amount: '120,50',
					category: 'operating_costs',
					scope: `property:${propertyId}`,
					description: 'Hausmeister März'
				}
			})
		).toMatchObject({ fail: 400, data: { message: expect.stringContaining('Bankumsatz') } });
		expect(await listExpenses(db, 'a')).toMatchObject([{ description: 'Hausmeister' }]);
	});

	it('offers every year back to the earliest expense', async () => {
		expect(
			await run(actions.create, {
				form: {
					date: '2015-06-01',
					amount: '10',
					category: 'other',
					scope: 'portfolio',
					description: 'Alt'
				}
			})
		).toMatchObject({ data: { year: 2015 } });
		const page = (await run(loadExpenses)) as { data: { years: number[] } };
		expect(page.data.years[0]).toBe(year);
		expect(page.data.years.at(-1)).toBe(2015);
		expect(await run(loadExpenses, { url: '/auswertung/ausgaben?jahr=2015' })).toMatchObject({
			data: { year: 2015, expenses: [{ description: 'Alt' }] }
		});
	});

	it("refuses a form error and another account's unit", async () => {
		const other = await seedUnit(db, 'b');
		expect(
			await run(actions.create, {
				form: {
					date: `${year}-02-01`,
					amount: '10',
					category: 'other',
					scope: `unit:${other.unitId}`,
					description: 'x'
				}
			})
		).toMatchObject({ fail: 400, data: { errors: { scope: 'Diese Zuordnung gibt es nicht.' } } });
		expect(await run(actions.create, { form: { amount: 'x' } })).toMatchObject({ fail: 400 });
		expect(await listExpenses(db, 'a')).toEqual([]);
	});
});
