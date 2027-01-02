import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PDFDocument } from 'pdf-lib';
import { createAssociationStatement } from './association-statements';
import type { Database } from './db';
import { auditLog, expenses, taxYears, units, type ExpenseCategory } from './db/schema';
import { reviewJanuaryRent, setJanuaryTaxYear } from './tax-rent';
import { saveSelfUse, saveTreatment } from './tax-allocation';
import { updateExpense } from './expenses';
import { createPayment } from './ledger';
import { renderReport } from './pdf';
import { getProperty, listProperties } from './properties';
import {
	csvResponse,
	loadTaxOverview,
	loadTaxOverviews,
	saveDepreciation,
	saveLoanInterest,
	taxCsv,
	taxFilename,
	taxReport
} from './tax';
import { contextA, contextB, seedLease, seedTenant, seedUnit, testDatabase } from './testing';

let db: Database;
let propertyId: string;
let unitId: string;
let leaseId: string;

async function expense(date: string, amount: number, category: ExpenseCategory, scope = {}) {
	await db.insert(expenses).values({
		accountId: 'a',
		propertyId,
		date,
		amount,
		category,
		description: category,
		...scope
	});
}

async function property() {
	return (await getProperty(db, 'a', propertyId))!;
}

afterEach(() => {
	vi.useRealTimers();
});

beforeEach(async () => {
	vi.useFakeTimers({ toFake: ['Date'] });
	vi.setSystemTime(new Date('2026-06-15T10:00:00Z'));
	db = await testDatabase();
	({ propertyId, unitId } = await seedUnit(db, 'a'));
	const tenantId = await seedTenant(db, 'a');
	leaseId = await seedLease(db, 'a', unitId, { tenantIds: [tenantId] });
	for (let month = 1; month <= 12; month++) {
		await createPayment(db, contextA, {
			leaseId,
			date: `2025-${String(month).padStart(2, '0')}-03`,
			amount: 800_00,
			source: 'manual'
		});
	}
});

describe('loadTaxOverview', () => {
	it('confirms an early recurring January rent once in both tax years without changing the payment date', async () => {
		vi.setSystemTime(new Date('2027-01-08T10:00:00Z'));
		const object = await property();
		const summary = (year: number) => loadTaxOverview(db, 'a', object, year);
		for (let month = 1; month <= 12; month++) {
			await createPayment(db, contextA, {
				leaseId,
				date: `2026-${String(month).padStart(2, '0')}-03`,
				amount: 80000,
				source: 'manual'
			});
		}
		const early = await createPayment(db, contextA, {
			leaseId,
			date: '2026-12-30',
			amount: 80000,
			note: 'Miete Januar 2027',
			source: 'manual'
		});
		const candidate = {
			id: early,
			january: 2027,
			date: '2026-12-30',
			amount: 80000,
			confirmed: false
		};
		expect(await reviewJanuaryRent(db, 'a', propertyId, 2026)).toMatchObject([candidate]);
		expect(await reviewJanuaryRent(db, 'a', propertyId, 2027)).toMatchObject([candidate]);
		expect((await summary(2026)).incomeTotal).toBe(1040000);
		expect(await setJanuaryTaxYear(db, contextB, propertyId, early!, 2027, true)).toBe(false);
		expect(await setJanuaryTaxYear(db, contextA, propertyId, early!, 2026, true)).toBe(false);
		expect(await setJanuaryTaxYear(db, contextA, propertyId, early!, 2027, true)).toBe(true);
		expect(await setJanuaryTaxYear(db, contextA, propertyId, early!, 2027, true)).toBe(false);
		const before = await summary(2026);
		expect(before.incomeTotal).toBe(960000);
		expect(taxCsv(object, before)).toContain('Zehntagesregel');
		expect((await summary(2027)).incomeTotal).toBe(80000);
		expect(await reviewJanuaryRent(db, 'a', propertyId, 2027)).toMatchObject([
			{ ...candidate, confirmed: true }
		]);
		expect(await setJanuaryTaxYear(db, contextA, propertyId, early!, 2027, false)).toBe(true);
		expect((await summary(2026)).incomeTotal).toBe(1040000);
		expect((await summary(2027)).incomeTotal).toBe(0);
	});

	it('does not move the excess over January rent into the next tax year', async () => {
		const payment = await createPayment(db, contextA, {
			leaseId,
			date: '2026-12-30',
			amount: 100000,
			note: 'Miete Januar 2027',
			source: 'manual'
		});
		expect(await reviewJanuaryRent(db, 'a', propertyId, 2026)).toEqual([]);
		expect(await setJanuaryTaxYear(db, contextA, propertyId, payment!, 2027, true)).toBe(false);
	});

	it('ignores a late December rent, a payment before the window and a later due date', async () => {
		const late = await seedUnit(db, 'a');
		const other = await seedLease(db, 'a', late.unitId, { startDate: '2027-01-12' });
		const add = (id: string, date: string, note: string) =>
			createPayment(db, contextA, { leaseId: id, date, amount: 80000, note, source: 'manual' });
		await add(leaseId, '2026-12-30', 'Miete Dezember 2026');
		await add(leaseId, '2026-12-21', 'Miete Januar 2027');
		await add(other, '2026-12-22', 'Miete Januar 2027');
		expect(await reviewJanuaryRent(db, 'a', propertyId, 2026)).toEqual([]);
		expect(await reviewJanuaryRent(db, 'a', late.propertyId, 2026)).toEqual([]);
	});
	it('keeps rents, unit expenses, interest and years separate across groups of properties', async () => {
		const other = await seedUnit(db, 'a', { propertyName: 'Zweites Haus' });
		const secondLease = await seedLease(db, 'a', other.unitId);
		await createPayment(db, contextA, {
			leaseId: secondLease,
			date: '2025-06-03',
			amount: 70000,
			source: 'manual'
		});
		await expense('2025-05-01', 18000, 'maintenance', { propertyId: null, unitId: other.unitId });
		await expense('2011-02-01', 30100, 'other');
		await saveLoanInterest(db, contextA, other.propertyId, 2025, 12000);
		for (let i = 0; i < 40; i++) await seedUnit(db, 'a', { propertyName: `Leerstand ${i}` });
		const objects = await listProperties(db, 'a');
		const reports = await loadTaxOverviews(db, 'a', objects, 2025);
		expect(reports).toHaveLength(42);
		const first = reports[0].page;
		expect(first.incomeTotal).toBe(960000);
		expect(first.costsTotal).toBe(0);
		expect(first.years).toContain(2011);
		const last = reports.at(-1)!;
		expect(last.page).toEqual(await loadTaxOverview(db, 'a', last.property, 2025));
		expect(last.page).toMatchObject({ incomeTotal: 70000, costsTotal: 30000, loanInterest: 12000 });
		expect(last.page.years).not.toContain(2011);
		expect(reports.slice(1, -1).every(({ page }) => page.result === 0)).toBe(true);
	});

	it('points out the expenses of the whole portfolio, of this account only', async () => {
		await expense('2025-02-15', 210_00, 'management', { propertyId: null });
		await db.insert(expenses).values({
			accountId: 'b',
			date: '2025-02-15',
			amount: 999_00,
			category: 'management',
			description: 'other account'
		});
		const page = await loadTaxOverview(db, 'a', await property(), 2025);
		expect(
			page.findings.find((finding) => finding.code === 'portfolio-expenses')?.message
		).toContain('2025 ist eine Ausgabe über 210,00');
		expect(page.costs.flatMap((line) => line.entries)).not.toContainEqual(
			expect.objectContaining({ amount: 210_00 })
		);
	});

	it('offers the year of an older portfolio expense, so its finding can be reached', async () => {
		await expense('2019-05-01', 120_00, 'management', { propertyId: null });
		const page = await loadTaxOverview(db, 'a', await property(), 2019);
		expect(page.years).toContain(2019);
	});

	it('adds up the payments, expenses and Hausgeld of the property for the year', async () => {
		await expense('2025-03-01', 1_000_00, 'maintenance');
		// Booked on the unit only, as the bank assignment does for a unit.
		await expense('2025-04-01', 200_00, 'management', { propertyId: null, unitId });
		await expense('2025-05-01', 3_000_00, 'association_fee');
		await expense('2025-06-01', 4_000_00, 'loan_payment');
		await expense('2024-06-01', 9_999_00, 'maintenance');
		await createAssociationStatement(db, contextA, propertyId, {
			periodStart: '2025-01-01',
			periodEnd: '2025-12-31',
			allocableCosts: 1_800_00,
			nonAllocableCosts: 600_00,
			associationIncome: 0,
			reserveContribution: 600_00,
			reserveWithdrawal: 100_00,
			feesDue: 3_000_00,
			statedBalance: null,
			note: null
		});
		await saveLoanInterest(db, contextA, propertyId, 2025, 1_500_00);
		await saveDepreciation(db, contextA, propertyId, {
			acquisitionDate: '2024-07-01',
			acquisitionCost: 200_000_00,
			buildingShare: 80,
			depreciationRate: 2
		});

		const page = await loadTaxOverview(db, 'a', await property(), 2025);
		expect(page.incomeTotal).toBe(9_600_00);
		expect(page.leases).toMatchObject([
			{ leaseId, label: 'EG links · Erika Mustermann', baseRent: 7_200_00, prorated: false }
		]);
		const amounts = Object.fromEntries(page.costs.map((line) => [line.key, line.amount]));
		expect(amounts).toEqual({
			depreciation: 3_200_00,
			interest: 1_500_00,
			maintenance: 1_100_00,
			allocatedCosts: 1_800_00,
			unallocatedCosts: 800_00
		});
		expect(page.loanInterest).toBe(1_500_00);
		expect(page.years).toEqual([2026, 2025, 2024]);
	});

	it('shows nothing of another account', async () => {
		const other = await seedUnit(db, 'b');
		await db.insert(expenses).values({
			accountId: 'b',
			propertyId: other.propertyId,
			date: '2025-01-01',
			amount: 100_00,
			category: 'other',
			description: 'fremd'
		});
		const page = await loadTaxOverview(
			db,
			'b',
			(await getProperty(db, 'b', other.propertyId))!,
			2025
		);
		expect(page.leases).toEqual([]);
		expect(page.incomeTotal).toBe(0);
		expect(page.costs.map((line) => line.key)).toEqual(['otherCosts']);
	});
});

describe('saveDepreciation and saveLoanInterest', () => {
	it('stores the AfA basis with an audit line, only in the own account', async () => {
		const basis = {
			acquisitionDate: '2020-01-01',
			acquisitionCost: 100_000_00,
			buildingShare: 70,
			depreciationRate: 2
		};
		expect(await saveDepreciation(db, contextA, propertyId, basis)).toBe(true);
		expect(await property()).toMatchObject(basis);
		expect(await saveDepreciation(db, contextB, propertyId, basis)).toBe(false);
		const audit = await db.select().from(auditLog);
		expect(audit.map((row) => row.summary)).toContain('Angaben zur AfA für Objekt Haus geändert');
	});

	it('creates, changes and clears the interest of a year', async () => {
		expect(await saveLoanInterest(db, contextA, propertyId, 2025, 1_000_00)).toBe(true);
		expect(await saveLoanInterest(db, contextA, propertyId, 2025, 1_200_00)).toBe(true);
		expect(await db.select().from(taxYears)).toMatchObject([
			{ year: 2025, loanInterest: 1_200_00 }
		]);
		await saveLoanInterest(db, contextA, propertyId, 2025, null);
		expect(await db.select().from(taxYears)).toMatchObject([{ loanInterest: null }]);
		expect(await saveLoanInterest(db, contextB, propertyId, 2025, 1_00)).toBe(false);
	});
});

describe('exports', () => {
	it('shows the same split, annual instalments and outstanding amount, with no synthetic cash entries', async () => {
		const [other] = await db
			.insert(units)
			.values({ accountId: 'a', propertyId, name: 'OG', kind: 'apartment', floorArea: 64 })
			.returning();
		const period = { id: null, unitId: other.id, startDate: '2025-01-01', endDate: null };
		expect(await saveSelfUse(db, contextB, propertyId, period)).toBe('missing');
		expect(await saveSelfUse(db, contextA, propertyId, period)).toBe('saved');
		await expense('2025-03-01', 10_000_00, 'maintenance', { description: 'Dach; Nord' });
		const [row] = await db.select().from(expenses);
		const treatment = {
			id: row.id,
			kind: 'expense' as const,
			year: 2025,
			rentalShare: null,
			maintenanceYears: 3,
			maintenanceEndYear: null
		};
		expect(await saveTreatment(db, contextB, propertyId, treatment)).toBe('missing');
		expect(await saveTreatment(db, contextA, (await seedUnit(db, 'a')).propertyId, treatment)).toBe(
			'missing'
		);
		expect(await saveTreatment(db, contextA, propertyId, treatment)).toBe('saved');
		const page = await loadTaxOverview(db, 'a', await property(), 2025);
		expect(page.findings.map((row) => row.code)).not.toContain('self-use-overlap');
		expect(page.costsTotal).toBe(1_666_67);
		const csv = taxCsv(await property(), page);
		expect(csv).toContain('Aufteilung;;"01.03.2025 · Dach; Nord";50 % von 10.000,00');
		expect(csv).toContain('Jahresbetrag 2027;1.666,66');
		expect(csv).toContain('Rest nach 2025;3.333,33');
		const report = await taxReport(db, 'a', await property(), page);
		expect(JSON.stringify(report.blocks)).toContain('3.333,33');
		expect(JSON.stringify(report.blocks)).toContain('Eigennutzung');
		expect((await renderReport(report)).length).toBeGreaterThan(0);
		expect(await db.select().from(expenses)).toMatchObject([
			{ amount: 10_000_00, maintenanceYears: 3 }
		]);
		// Moving the original to another category removes the distribution in future years.
		await updateExpense(db, contextA, row.id, {
			date: row.date,
			amount: row.amount,
			category: 'management',
			description: row.description,
			scope: { kind: 'property', id: propertyId }
		});
		expect((await loadTaxOverview(db, 'a', await property(), 2026)).maintenancePlans).toEqual([]);
		expect(await db.select().from(expenses)).toMatchObject([{ maintenanceYears: null }]);
	});

	it('keeps the year selector sparse with an old acquisitionDate while including § 82b spread years', async () => {
		await saveDepreciation(db, contextA, propertyId, {
			acquisitionDate: '1965-01-01',
			acquisitionCost: 100_000_00,
			buildingShare: 80,
			depreciationRate: 2
		});
		const [row] = await db
			.insert(expenses)
			.values({
				accountId: 'a',
				propertyId,
				date: '2021-04-01',
				amount: 10_000_00,
				category: 'maintenance',
				description: 'Fassade',
				maintenanceYears: 3
			})
			.returning();
		const page = await loadTaxOverview(db, 'a', await property(), 2025);
		expect(page.years).toContain(1965);
		expect(page.years).toContain(2021);
		expect(page.years).toContain(2022);
		expect(page.years).toContain(2023);
		expect(page.years).not.toContain(1990);
		expect(page.years).not.toContain(2020);
		expect(page.years.length).toBeLessThan(10);

		// Turning a positive maintenance expense into a refund clears § 82b while keeping rental share.
		await db.update(expenses).set({ taxRentalShare: 75 }).where(eq(expenses.id, row.id));
		await updateExpense(db, contextA, row.id, {
			date: row.date,
			amount: -1_000_00,
			category: 'maintenance',
			description: row.description,
			scope: { kind: 'property', id: propertyId }
		});
		expect(await db.select().from(expenses)).toMatchObject([
			{ taxRentalShare: 75, maintenanceYears: null, maintenanceEndYear: null }
		]);
	});

	it('writes the lines as CSV with semicolons and decimal commas', async () => {
		await expense('2025-06-01', 4_000_00, 'loan_payment');
		const page = await loadTaxOverview(db, 'a', await property(), 2025);
		const csv = taxCsv(await property(), page);
		expect(csv.startsWith('﻿Steuerübersicht 2025;')).toBe(true);
		expect(csv).toContain(
			'Einnahmen;15;Mieteinnahmen für Wohnungen (ohne Umlagen);Kaltmiete Wohnungen;7.200,00'
		);
		expect(csv).toContain('Einnahmen;32;Summe der Einnahmen;;9.600,00');
		expect(csv).toContain('ELSTER-Feld');
		expect(csv).toContain('Anlage V 2025 · Einnahmen · Zeile 15');
		expect(csv).toContain('Anlage V 2025 · Ergebnis · Zeile 32');
		expect(csv).toContain('Ergebnis;85;Überschuss;;9.600,00');
		expect(csv).toContain('Nicht abziehbar;;Darlehensraten;');
		expect(csv).toContain('\r\nDiese Übersicht ist eine Hilfe');
		const quoted = taxCsv({ ...(await property()), name: 'Haus; "Nord"' }, page);
		expect(quoted).toContain('2025;"Haus; ""Nord"", Lindenstraße 4');

		const response = csvResponse(csv, taxFilename({ name: 'Haus Ö' }, 2025, 'csv'));
		expect(response.headers.get('content-type')).toBe('text/csv; charset=utf-8');
		expect(response.headers.get('content-disposition')).toContain(
			'filename="Anlage V Haus _ 2025.csv"'
		);
	});

	it('builds a report with the AfA, the leases and the findings', async () => {
		await saveDepreciation(db, contextA, propertyId, {
			acquisitionDate: '2024-07-01',
			acquisitionCost: 200_000_00,
			buildingShare: 80,
			depreciationRate: 2
		});
		await expense('2025-06-01', 4_000_00, 'loan_payment');
		await createPayment(db, contextA, {
			leaseId,
			date: '2025-12-20',
			amount: 50_00,
			source: 'manual'
		});
		const page = await loadTaxOverview(db, 'a', await property(), 2025);
		const report = await taxReport(db, 'a', await property(), page);
		expect(report.title).toBe('Steuerübersicht 2025: Haus');
		const paragraphs = report.blocks.flatMap((block) =>
			'paragraph' in block ? [block.paragraph] : []
		);
		expect(paragraphs.some((text) => text.startsWith('AfA: Anschaffung am 01.07.2024'))).toBe(true);
		expect(paragraphs.some((text) => text.startsWith('Hinweis:'))).toBe(true);
		expect(paragraphs.some((text) => text.startsWith('* Zahlungen'))).toBe(true);
		const titles = report.blocks.flatMap((block) => ('table' in block ? [block.table.title] : []));
		expect(titles).toEqual([
			'Einnahmen',
			'Werbungskosten',
			'Einnahmen je Mietvertrag',
			'Gebucht, aber nicht sofort abziehbar'
		]);
		const doc = await PDFDocument.load(await renderReport(report));
		expect(doc.getPageCount()).toBeGreaterThan(0);
	});
});
