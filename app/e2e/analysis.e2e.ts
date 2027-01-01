import { expect, test } from '@playwright/test';
import { today } from '../src/lib/dates';
import { seedLease, seedRows } from './seed';

// The Auswertung end to end: an expense entered by hand on the seeded unit shows up in the
// year's list, in the property's figures and in the unit comparison. The lease is seeded; only
// the /auswertung pages are driven. The property filter keeps other tests' rows out.

const suffix = crypto.randomUUID().slice(0, 6);
const propertyName = `Auswertungshaus ${suffix}`;
const unitName = `Wohnung ${suffix}`;
const year = today().slice(0, 4);

test('enters an expense and finds it in the analysis of its property', async ({ page }) => {
	const { propertyId } = await seedLease(page.request, {
		property: { name: propertyName },
		unit: { name: unitName }
	});

	await page.goto('/auswertung/ausgaben');
	await expect(page.getByRole('heading', { level: 1, name: 'Ausgaben' })).toBeVisible();
	await page.getByRole('link', { name: 'Ausgabe erfassen' }).click();
	const create = page.getByRole('dialog', { name: 'Ausgabe erfassen' });
	await create.getByLabel('Datum').fill(`${year}-01-01`);
	await create.getByLabel('Betrag').fill('1.234,50');
	await create.getByLabel('Kategorie').selectOption({ label: 'Instandhaltung und Reparaturen' });
	await create.getByLabel('Betrifft').selectOption({ label: unitName });
	await create.getByLabel('Beschreibung').fill(`Therme ${suffix}`);
	await create.getByRole('button', { name: 'Ausgabe erfassen' }).click();
	await expect(create).toBeHidden();
	await expect(page.getByRole('status')).toHaveText('Die Ausgabe wurde erfasst.');
	await expect(
		page.getByRole('table', { name: `Ausgaben ${year}` }).getByRole('row', {
			name: new RegExp(`Therme ${suffix}`)
		})
	).toContainText(`${unitName} · ${propertyName}`);

	// The description again brings its category and scope along.
	await page.goto('/auswertung/ausgaben?neu');
	await page.waitForLoadState('networkidle');
	await create.getByLabel('Beschreibung').fill(`Therme ${suffix}`);
	await create.getByLabel('Beschreibung').blur();
	await expect(create.getByLabel('Kategorie').locator('option:checked')).toHaveText(
		'Instandhaltung und Reparaturen'
	);
	await expect(create.getByLabel('Betrifft').locator('option:checked')).toHaveText(unitName);

	await page.goto(`/auswertung?jahr=${year}&objekt=${propertyId}`);
	const tiles = page.getByRole('list', { name: `Kennzahlen ${year}` });
	await expect(tiles.getByRole('listitem').filter({ hasText: `Ausgaben ${year}` })).toContainText(
		'1.234,50 €'
	);
	await expect(page.getByRole('list', { name: 'Ausgaben nach Kategorie' })).toContainText(
		'Instandhaltung und Reparaturen'
	);
	await expect(page.getByRole('group', { name: /Einnahmen und Ausgaben je Monat/ })).toBeVisible();
	await page.getByRole('link', { name: 'Einheiten im Vergleich' }).click();
	await expect(page.getByRole('heading', { level: 1, name: 'Objekte im Vergleich' })).toBeVisible();
	await expect(page.getByRole('row', { name: new RegExp(unitName) })).toContainText('1.234,50 €');

	await page.goto(`/auswertung/mieteinnahmen?objekt=${propertyId}`);
	await expect(
		page.getByRole('group', { name: 'Verlangte und eingegangene Miete je Jahr' })
	).toBeVisible();

	await page.goto(`/auswertung?jahr=${year}&objekt=${propertyId}`);

	await page.getByLabel('Zeitraum').selectOption('gesamt');
	await expect(page).toHaveURL(/jahr=gesamt/);
	await expect(page.getByRole('heading', { name: 'Verlauf nach Jahren' })).toBeVisible();

	// The sidebar links the Auswertung once; its pages are tabs below the heading.
	await page
		.getByRole('navigation', { name: 'Auswertung' })
		.getByRole('link', { name: 'Rendite' })
		.click();
	await expect(page.getByRole('heading', { level: 1, name: 'Rendite und Cashflow' })).toBeVisible();
	await expect(
		page
			.getByRole('navigation', { name: 'Hauptnavigation' })
			.getByRole('link', { name: 'Auswertung' })
	).toHaveAttribute('aria-current', 'page');
	await page.goto(`/auswertung/rendite?objekt=${propertyId}`);
	await page.getByLabel('Anschaffungskosten').fill('300000');
	await page.getByLabel('Darlehenssumme').fill('240000');
	await page.getByRole('button', { name: 'Speichern' }).click();
	await expect(page.getByRole('status')).toHaveText('Gespeichert.');
	await expect(page.getByText('Eigenkapital 60.000,00 €')).toBeVisible();
	await expect(page.getByRole('img', { name: /Vom Mieteingang zum Cashflow/ })).toBeVisible();

	// The comparison loads with whatever cost items the other tests booked.
	await page.goto('/auswertung/nebenkosten');
	await expect(
		page.getByRole('heading', { level: 1, name: 'Nebenkosten-Vergleich' })
	).toBeVisible();

	await page.goto(`/auswertung/prognose?objekt=${propertyId}`);
	await expect(page.getByRole('heading', { level: 1, name: 'Prognose' })).toBeVisible();
	await expect(
		page.getByRole('group', { name: 'Erwartete Einnahmen und Ausgaben je Monat' })
	).toBeVisible();
});

test('fits long expense descriptions and the category chart to their cards', async ({ page }) => {
	const { propertyId } = await seedLease(page.request);
	const description = `Verwaltungskosten für das erste Quartal, Referenz ${'1234567890'.repeat(10)}`;
	await seedRows(
		page.request,
		'expenses',
		[description, 'Hausgeld', 'Wasser', 'Heizung', 'Strom'].map((name, index) => ({
			propertyId,
			date: `${year}-01-01`,
			description: name,
			category: index === 0 ? 'management' : 'operating_costs',
			amount: 123450 - index
		}))
	);

	await page.setViewportSize({ width: 1440, height: 900 });
	await page.goto(`/auswertung?jahr=${year}&objekt=${propertyId}`);
	const section = page.getByRole('region', { name: 'Ausgaben nach Kategorie' });
	const expense = section.getByRole('listitem').filter({ hasText: description });
	const name = expense.getByText(description, { exact: true });
	await expect(expense).toContainText('1.234,50 €');
	await expect(name).toHaveAttribute('title', description);
	await expect(name).toHaveCSS('text-overflow', 'ellipsis');
	expect(await name.evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(true);

	const ring = section.locator('circle').first();
	const wide = await ring.boundingBox();
	for (const width of [1024, 390]) {
		await page.setViewportSize({ width, height: 844 });
		const narrow = await ring.boundingBox();
		expect(narrow!.width).toBeLessThan(wide!.width);
		const cards = section.locator('.card');
		expect(
			await cards.evaluateAll((items) => items.every((el) => el.scrollWidth <= el.clientWidth))
		).toBe(true);
	}
});
