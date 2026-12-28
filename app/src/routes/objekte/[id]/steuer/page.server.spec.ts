import { beforeEach, describe, expect, it } from 'vitest';
import type { Database } from '#lib/server/db/index.ts';
import { associationStatements, expenses, payments, taxSelfUse } from '#lib/server/db/schema.ts';
import { getProperty } from '#lib/server/properties.ts';
import { outcome, routeEvent, seedLease, seedUnit, testDatabase } from '#lib/server/testing.ts';
import { GET as csv } from './csv/+server';
import { GET as pdf } from './pdf/+server';
import { actions, load } from './+page.server';
import { taxYearOf } from './year';

let db: Database;
let propertyId: string;
let unitId: string;

beforeEach(async () => {
	db = await testDatabase();
	({ propertyId, unitId } = await seedUnit(db, 'a'));
});

async function run(handler: (event: never) => unknown, options: Parameters<typeof routeEvent>[1]) {
	const property = await getProperty(db, 'a', propertyId);
	return outcome(() => handler(routeEvent(db, { parent: { property }, ...options })));
}

it('confirms and undoes January attribution and rejects missing and invalid submissions', async () => {
	const leaseId = await seedLease(db, 'a', unitId);
	const [row] = await db
		.insert(payments)
		.values({ leaseId, accountId: 'a', date: '2025-12-30', amount: 80000, note: 'Miete 01/2026' })
		.returning();
	const params = { id: propertyId };
	const fields = { id: row.id, year: '2025', january: '2026', mode: 'confirm' };
	const submit = (changes: Record<string, string>) =>
		run(actions.rentYear, { params, form: { ...fields, ...changes } });
	expect(await submit({ id: '' })).toMatchObject({ fail: 400 });
	expect(await submit({ id: 'missing' })).toMatchObject({ fail: 400 });
	expect(await submit({ january: '2024' })).toMatchObject({ fail: 400 });
	expect(await submit({ mode: 'x' })).toMatchObject({ fail: 400 });
	expect(await submit({})).toEqual({
		redirect: `/objekte/${propertyId}/steuer?jahr=2025#januarmiete`
	});
	expect(await run(load, { params, url: '/?jahr=2026' })).toMatchObject({
		data: { tax: { incomeTotal: 80000 }, januaryRents: [{ confirmed: true }] }
	});
	expect(await submit({ mode: 'undo' })).toMatchObject({ redirect: expect.any(String) });
	expect(await run(load, { params, url: '/?jahr=2025' })).toMatchObject({
		data: { tax: { incomeTotal: 80000 }, januaryRents: [{ confirmed: false }] }
	});
});

const basis = {
	year: '2025',
	acquisitionDate: '2020-01-01',
	acquisitionCost: '300.000,00',
	buildingShare: '80',
	depreciationRate: '2'
};

describe('objekte/[id]/steuer', () => {
	it('stores, corrects and removes self use, rejecting conflicts and foreign units', async () => {
		const params = { id: propertyId };
		const period = { year: '2025', unitId, startDate: '2025-01-01' };
		const save = (extra = {}) => run(actions.selfUse, { params, form: { ...period, ...extra } });
		expect(await save({ startDate: 'x' })).toMatchObject({ fail: 400 });
		expect(await save({ unitId: (await seedUnit(db, 'b')).unitId })).toMatchObject({ error: 404 });
		expect(await save({ id: 'missing' })).toMatchObject({ error: 404 });
		expect(await save()).toMatchObject({
			redirect: `/objekte/${propertyId}/steuer?jahr=2025#eigennutzung`
		});
		const [{ id }] = await db.select().from(taxSelfUse);
		expect(await save({ startDate: '2026-01-01' })).toMatchObject({ fail: 400 });
		expect(await run(load, { params, url: '/?jahr=2026' })).toMatchObject({
			data: { tax: { usage: { rentalShare: 0 } } }
		});
		await seedLease(db, 'a', unitId, { startDate: '2026-01-01' });
		expect(await run(load, { params, url: '/?jahr=2025' })).toMatchObject({
			data: {
				tax: {
					findings: expect.not.arrayContaining([
						expect.objectContaining({ code: 'self-use-overlap' })
					])
				}
			}
		});
		expect(await run(load, { params, url: '/?jahr=2026' })).toMatchObject({
			data: {
				tax: {
					findings: expect.arrayContaining([expect.objectContaining({ code: 'self-use-overlap' })])
				}
			}
		});
		expect(await save({ id, endDate: '2026-01-01' })).toMatchObject({
			fail: 400,
			data: { errors: { startDate: expect.stringContaining('Mietvertrag') } }
		});
		expect(await save({ id, endDate: '2025-12-31' })).toHaveProperty('redirect');
		expect(await run(load, { params, url: '/?jahr=2026' })).toMatchObject({
			data: { tax: { usage: { rentalShare: 100 } } }
		});
		const form = { id, year: '2025' };
		expect(await run(actions.removeSelfUse, { params: { id: 'other' }, form })).toMatchObject({
			error: 404
		});
		expect(await run(actions.removeSelfUse, { params, form })).toHaveProperty('redirect');
		expect(await db.select().from(taxSelfUse)).toEqual([]);
	});

	it('checks extra units in the payment years behind the current instalments', async () => {
		const params = { id: propertyId };
		await db
			.insert(taxSelfUse)
			.values({ accountId: 'a', unitId, startDate: '2023-01-01', endDate: '2023-06-30' });
		const main = await seedUnit(db, 'a');
		await seedLease(db, 'a', main.unitId, { startDate: '2023-06-01', extraUnitIds: [unitId] });
		await db.insert(expenses).values({
			accountId: 'a',
			propertyId,
			date: '2023-09-01',
			amount: 9_000_00,
			category: 'maintenance',
			description: 'Dach',
			maintenanceYears: 3
		});
		const conflict = expect.arrayContaining([
			expect.objectContaining({ code: 'self-use-overlap' })
		]);
		expect(await run(load, { params, url: '/?jahr=2025' })).toMatchObject({
			data: { tax: { findings: conflict } }
		});
		expect(await run(load, { params, url: '/?jahr=2026' })).toMatchObject({
			data: { tax: { selfUse: [{ conflict: false }] } }
		});
	});

	it('keeps the original annual share independent from the interest and later years', async () => {
		const params = { id: propertyId };
		const form = { year: '2022', rentalShare: '60' };
		expect(await run(actions.rentalShare, { params: { id: 'other' }, form })).toMatchObject({
			error: 404
		});
		expect(
			await run(actions.rentalShare, { params, form: { ...form, rentalShare: '101' } })
		).toMatchObject({ fail: 400 });
		expect(await run(actions.rentalShare, { params, form })).toHaveProperty('redirect');
		await run(actions.interest, { params, form: { year: '2022', loanInterest: '100' } });
		const [repair, fee] = await db
			.insert(expenses)
			.values([
				{
					accountId: 'a',
					unitId: null,
					propertyId,
					date: '2022-01-01',
					category: 'maintenance',
					amount: 100_00,
					description: 'Dach'
				},
				{
					accountId: 'a',
					unitId,
					propertyId: null,
					date: '2022-02-01',
					category: 'management',
					amount: 10_00,
					description: 'Porto'
				}
			])
			.returning();
		const change = (extra = {}) =>
			run(actions.treatment, {
				params,
				form: { year: '2022', kind: 'expense', id: repair.id, maintenanceYears: '3', ...extra }
			});
		expect(await change({ maintenanceYears: '7' })).toMatchObject({ fail: 400 });
		expect(await change({ year: '2023' })).toMatchObject({ error: 404 });
		expect(await change({ id: fee.id })).toMatchObject({ fail: 400 });
		expect(await change({ id: fee.id, maintenanceYears: '', rentalShare: '50' })).toHaveProperty(
			'redirect'
		);
		expect(await change()).toHaveProperty('redirect');
		expect(await run(load, { params, url: '/?jahr=2022' })).toMatchObject({
			data: { tax: { loanInterest: 100_00, costsTotal: 85_00 } }
		});
		expect(await run(load, { params, url: '/?jahr=2023' })).toMatchObject({
			data: { tax: { years: expect.arrayContaining([2023]), costsTotal: 20_00 } }
		});
		await run(actions.rentalShare, { params, form: { ...form, rentalShare: '' } });
		expect(await run(load, { params, url: '/?jahr=2022' })).toMatchObject({
			data: { tax: { usage: { rentalShare: 100 }, loanInterest: 100_00 } }
		});
		expect(await change({ maintenanceYears: '' })).toHaveProperty('redirect');
		expect(await run(load, { params, url: '/?jahr=2023' })).toMatchObject({
			data: { tax: { costsTotal: 0 } }
		});
	});

	it('only spreads the withdrawal belonging to the selected property and year', async () => {
		const [statement, empty] = await db
			.insert(associationStatements)
			.values(
				[100_00, 0].map((reserveWithdrawal, i) => ({
					accountId: 'a',
					propertyId,
					periodStart: `2023-0${i + 1}-01`,
					periodEnd: `2023-0${i + 1}-28`,
					allocableCosts: 0,
					nonAllocableCosts: 0,
					reserveContribution: 0,
					feesDue: 0,
					reserveWithdrawal
				}))
			)
			.returning();
		const params = { id: propertyId };
		const form = {
			year: '2023',
			kind: 'withdrawal',
			id: statement.id,
			rentalShare: '75',
			maintenanceYears: '3',
			maintenanceEndYear: '2024'
		};
		expect(await run(actions.treatment, { params: { id: 'other' }, form })).toMatchObject({
			error: 404
		});
		expect(await run(actions.treatment, { params, form: { ...form, id: empty.id } })).toMatchObject(
			{ fail: 400 }
		);
		expect(await run(actions.treatment, { params, form })).toHaveProperty('redirect');
		expect(await run(load, { params, url: '/?jahr=2024' })).toMatchObject({
			data: { tax: { costsTotal: 50_00 } }
		});
	});

	it('shows the year asked for, by default the last one', async () => {
		expect(await run(load, { params: { id: propertyId }, url: '/?jahr=2024' })).toMatchObject({
			data: { year: 2024, tax: { incomeTotal: 0 } }
		});
		expect(taxYearOf(null, '2026-10-24')).toBe(2025);
		expect(taxYearOf('2027', '2026-10-24')).toBe(2025);
		expect(taxYearOf('1800', '2026-10-24')).toBe(2025);
		expect(taxYearOf('2026', '2026-10-24')).toBe(2026);
	});

	it('saves the AfA basis and shows the AfA of the year', async () => {
		const params = { id: propertyId };
		expect(await run(actions.depreciation, { params, form: basis })).toEqual({
			redirect: `/objekte/${propertyId}/steuer?jahr=2025`
		});
		expect(await run(load, { params, url: '/?jahr=2025' })).toMatchObject({
			data: { tax: { depreciation: { base: 240_000_00, amount: 4_800_00 } } }
		});
		expect(
			await run(actions.depreciation, { params, form: { ...basis, buildingShare: '' } })
		).toMatchObject({
			fail: 400,
			data: { form: 'depreciation', errors: { buildingShare: expect.any(String) } }
		});
		expect(await run(actions.depreciation, { params: { id: 'fremd' }, form: basis })).toMatchObject(
			{
				error: 404
			}
		);
	});

	it('saves the interest of a year', async () => {
		const params = { id: propertyId };
		expect(
			await run(actions.interest, { params, form: { year: '2024', loanInterest: '1.000,00' } })
		).toEqual({ redirect: `/objekte/${propertyId}/steuer?jahr=2024` });
		expect(await run(load, { params, url: '/?jahr=2024' })).toMatchObject({
			data: { tax: { loanInterest: 1_000_00 } }
		});
		expect(await run(actions.interest, { params, form: { year: 'x' } })).toMatchObject({
			fail: 400,
			data: { form: 'interest' }
		});
		expect(
			await run(actions.interest, { params: { id: 'fremd' }, form: { year: '2024' } })
		).toMatchObject({ error: 404 });
	});

	it('downloads the overview as CSV and PDF', async () => {
		const params = { id: propertyId };
		const csvOutcome = await run(csv, { params, url: '/?jahr=2025' });
		const csvResponse = (csvOutcome as { data: Response }).data;
		expect(csvResponse.headers.get('content-type')).toBe('text/csv; charset=utf-8');
		expect(await csvResponse.text()).toContain('Steuerübersicht 2025');
		const pdfOutcome = await run(pdf, { params, url: '/?jahr=2025' });
		const pdfResponse = (pdfOutcome as { data: Response }).data;
		expect(pdfResponse.headers.get('content-type')).toBe('application/pdf');
		expect(await run(csv, { params: { id: 'fremd' } })).toMatchObject({ error: 404 });
		expect(await run(pdf, { params: { id: 'fremd' } })).toMatchObject({ error: 404 });
	});
});
