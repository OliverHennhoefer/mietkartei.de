import { expect, test } from '@playwright/test';
import { pdfText } from './pdf-text';
import { seedLease, seedRows } from './seed';

test('splits a shared flat by year and gives each owner a private tax sheet', async ({ page }) => {
	const year = new Date().getFullYear() - 1;
	const { propertyId, leaseId } = await seedLease(page.request, {
		property: { kind: 'condominium', ownershipShare: 85, ownershipShareTotal: 1000 },
		lease: { startDate: `${year}-01-01` }
	});
	await seedRows(page.request, 'payments', [{ leaseId, date: `${year}-01-03`, amount: 80000 }]);
	await seedRows(page.request, 'expenses', [
		{
			propertyId,
			date: `${year - 1}-12-01`,
			amount: 7500,
			category: 'management',
			description: 'Verwaltung vor der ersten Aufteilung'
		},
		{
			propertyId,
			date: `${year}-01-04`,
			amount: 10001,
			category: 'management',
			description: 'Verwaltung'
		}
	]);
	const url = `/objekte/${propertyId}`;
	// Reproduce the cosmetic filters from Fanboy's Social list without an extension.
	const filter = '/social-filter.css';
	await page.route(filter, (route) =>
		route.fulfill({
			contentType: 'text/css',
			body: '.share-row, .share-label { display: none !important; }'
		})
	);
	await page.goto(`${url}/steuer?jahr=${year}`);
	await page.getByRole('link', { name: `Eigentumsanteile ab ${year} hinterlegen` }).click();
	await expect(page.getByText(/Miteigentumsanteil 85/)).toBeVisible();
	await page.addStyleTag({ url: filter });
	await page.getByLabel('Eigentümer 1', { exact: true }).fill('Anna');
	await page.getByLabel('Eigentümer 2', { exact: true }).fill('Jan Beispiel');
	const parts = page.getByLabel('Anteil in %');
	await parts.first().fill('60');
	await parts.last().fill('40,005');
	await expect(page.getByText(/höchstens zwei Nachkommastellen/)).toBeVisible();
	await parts.last().fill('35');
	const save = page.getByRole('button', { name: `Anteile ab ${year} speichern` });
	await save.click();
	await expect(page.getByRole('alert')).toContainText('95 %');
	await parts.last().fill('40');
	await save.click();
	await expect(page.getByText(`Die Anteile ab ${year} sind gespeichert.`)).toBeVisible();
	await page.setViewportSize({ width: 390, height: 844 });
	await page.getByRole('button', { name: 'Eigentümer hinzufügen' }).click();
	await expect(parts.nth(2)).toBeVisible();
	await page.getByRole('button', { name: 'Gleich verteilen' }).click();
	await expect(parts.first()).toHaveValue('33,34');
	await expect(parts.last()).toHaveValue('33,33');
	await page.locator('summary').filter({ hasText: 'Anna' }).click();
	const profile = page.locator('details[open]').filter({ hasText: 'Anna' });
	await profile.getByLabel('Name', { exact: true }).fill('Anna Beispiel');
	await profile.getByLabel('Steuernummer').fill('12/345/67890');
	await profile.getByRole('button', { name: 'Profil speichern' }).click();
	await expect(page.getByText('Profil gespeichert.')).toBeVisible();
	await expect(parts.first()).toHaveValue('33,34');
	await page.getByRole('button', { name: 'Eigentümer 3 entfernen' }).click();
	await expect(parts).toHaveCount(2);
	expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
	await page.getByRole('link', { name: 'Steuerübersicht', exact: true }).click();
	const anna = page.getByRole('row').filter({ hasText: 'Anna Beispiel' });
	await expect(anna).toContainText('480,00 €');
	await expect(anna).toContainText('60,01 €');
	await expect(anna).toContainText('419,99 €');
	const pdf = await page.request.get((await anna.getByRole('link').getAttribute('href'))!);
	const text = await pdfText(await pdf.body());
	expect(text).toContain('Anna Beispiel');
	expect(text).toContain('12/345/67890');
	expect(text).not.toContain('Jan Beispiel');
	await page.goto(`/auswertung?objekt=${propertyId}&jahr=${year}`);
	await page.addStyleTag({ url: filter });
	await expect(page.getByText('größter Posten', { exact: true })).toBeVisible();
	await expect(page.getByRole('row').filter({ hasText: 'Jan Beispiel' })).toContainText('280,00 €');
	await page.goto(`/auswertung?objekt=${propertyId}&jahr=${year - 1}`);
	await expect(page.getByRole('row').filter({ hasText: 'Ohne Aufteilung' })).toContainText(
		'75,00 €'
	);
	await page.goto(`${url}/eigentum?jahr=${year}`);
	await page.waitForLoadState('networkidle');
	await page.getByText(`Verteilung ab ${year} entfernen`).click();
	await page.getByRole('spinbutton', { name: 'Jahr' }).fill(String(year + 1));
	await expect(save).toBeDisabled();
	await expect(page.getByRole('button', { name: 'Verteilung entfernen' })).toBeDisabled();
	await page.getByRole('button', { name: 'Anzeigen' }).click();
	await expect(
		page.getByRole('button', { name: `Anteile ab ${year + 1} speichern` })
	).toBeEnabled();
	await page.getByRole('button', { name: 'Gleich verteilen' }).click();
	await page.getByRole('button', { name: `Anteile ab ${year + 1} speichern` }).click();
	await expect(page.getByText('Anna Beispiel 50 % · Jan Beispiel 50 %')).toBeVisible();
	await expect(page.getByText('Anna Beispiel 60 % · Jan Beispiel 40 %')).toBeVisible();
});
