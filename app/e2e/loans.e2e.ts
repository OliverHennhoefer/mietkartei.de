import { expect, test } from '@playwright/test';
import { seedRows } from './seed';

test('plans a loan from the property and follows its balance into returns', async ({ page }) => {
	const {
		ids: [id]
	} = await seedRows(page.request, 'properties', [
		{ name: 'Finanzierungshaus', street: 'Weg 1', postalCode: '10115', city: 'Berlin' }
	]);
	await page.goto(`/objekte/${id}`);
	const tabs = page.getByRole('navigation', { name: 'Bereiche' });
	await tabs.getByText('Mehr', { exact: true }).click();
	await tabs.getByRole('link', { name: /^Finanzierung/ }).click();
	await page.getByRole('link', { name: 'Darlehen anlegen' }).click();
	const dialog = page.getByRole('dialog', { name: 'Darlehen anlegen' });
	await dialog.getByLabel('Bank', { exact: true }).fill('Regionalbank');
	await dialog.getByLabel('Darlehenssumme').fill('100000');
	await dialog.getByLabel('Auszahlungsdatum').fill('2025-01-01');
	await dialog.getByLabel('Sollzins').fill('3,0');
	await dialog.getByLabel('Monatliche Rate').fill('600');
	await dialog.getByLabel('Ende der Zinsbindung').fill('2035-01-01');
	await dialog.getByRole('button', { name: 'Speichern' }).click();
	await expect(page.getByRole('table', { name: 'Darlehen' })).toContainText('Regionalbank');
	await page.getByRole('link', { name: 'Cashflow', exact: true }).click();
	await expect(page.getByText(/Restschuld am/)).toContainText('Getilgt');

	await page.goBack();
	await page.locator(`a[href="/objekte/${id}/bearbeiten"]`).click();
	await expect(page.getByRole('list', { name: 'Was mitgelöscht wird' })).toContainText(
		'1 Darlehen'
	);
	const warning = page.waitForEvent('dialog').then(async (confirmation) => {
		await confirmation.dismiss();
		return confirmation.message();
	});
	await page.getByRole('button', { name: 'Objekt löschen' }).click();
	expect(await warning).toMatch(/1\sDarlehen/);
});
