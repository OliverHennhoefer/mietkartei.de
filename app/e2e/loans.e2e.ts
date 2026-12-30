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

test('creates a linked Anschlussfinanzierung without double-counting in returns', async ({
	page
}) => {
	const {
		ids: [id]
	} = await seedRows(page.request, 'properties', [
		{ name: 'Anschlusshaus', street: 'Allee 2', postalCode: '10115', city: 'Berlin' }
	]);
	await page.goto(`/objekte/${id}/finanzierung`);

	await page.getByRole('link', { name: 'Darlehen anlegen' }).click();
	const createDialog = page.getByRole('dialog', { name: 'Darlehen anlegen' });
	await createDialog.getByLabel('Bank', { exact: true }).fill('Sparkasse');
	await createDialog.getByLabel('Darlehenssumme').fill('150000');
	await createDialog.getByLabel('Auszahlungsdatum').fill('2016-01-01');
	await createDialog.getByLabel('Sollzins').fill('1,55');
	await createDialog.getByLabel('Monatliche Rate').fill('463');
	await createDialog.getByLabel('Ende der Zinsbindung').fill('2026-01-01');
	await createDialog.getByRole('button', { name: 'Speichern' }).click();

	const table = page.getByRole('table', { name: 'Darlehen' });
	await expect(table).toContainText('Zinsbindung beendet');

	await table.getByRole('link', { name: 'Anschlussfinanzierung' }).click();
	const refinanceDialog = page.getByRole('dialog', { name: 'Anschlussfinanzierung anlegen' });
	await expect(refinanceDialog.getByLabel('Bank', { exact: true })).toHaveValue('Sparkasse');
	await expect(refinanceDialog.getByLabel('Auszahlungsdatum')).toHaveValue('2026-01-01');
	await refinanceDialog.getByLabel('Darlehenssumme').fill('115000');
	await refinanceDialog.getByLabel('Sollzins').fill('3,26');
	await refinanceDialog.getByLabel('Monatliche Rate').fill('600');
	await refinanceDialog.getByLabel('Ende der Zinsbindung').fill('2031-01-01');
	await refinanceDialog.getByRole('button', { name: 'Speichern' }).click();

	await expect(table).toContainText('Abgelöst');
	await expect(table).toContainText('Aktiv');
	await expect(table).not.toContainText('Zinsbindung beendet');
	const summary = page.getByRole('list', { name: 'Finanzierung gesamt' });
	await expect(summary).toContainText('150.000,00');
	await expect(summary).toContainText('115.000,00');

	await page.getByRole('link', { name: 'Cashflow', exact: true }).click();
	const financing = page.getByRole('region', { name: 'Kaufpreis und Darlehen' });
	await expect(financing).toContainText('Urspr. Darlehenssumme');
	await expect(financing).toContainText('150.000,00');
	await expect(financing).toContainText('Anschlussfinanzierung');
	await expect(financing).toContainText('115.000,00');
	await expect(financing).not.toContainText('265.000,00');
	await expect(financing).toContainText('Restschuld am');
	await expect(financing).toContainText('Getilgt');
});

test('shows an equal-principal refinancing separately from a parallel loan', async ({ page }) => {
	const {
		ids: [propertyId]
	} = await seedRows(page.request, 'properties', [
		{ name: 'Zweibankenhaus', street: 'Weg 3', postalCode: '10115', city: 'Berlin' }
	]);
	const loan = {
		propertyId,
		bank: 'Hausbank',
		principal: 10000000,
		annualRate: 3,
		payment: 25000,
		disbursementDate: '2014-01-01',
		fixedUntilDate: '2024-01-01',
		leadMonths: 6
	};
	const {
		ids: [replacesLoanId]
	} = await seedRows(page.request, 'loans', [loan]);
	await seedRows(page.request, 'loans', [
		{ ...loan, replacesLoanId, disbursementDate: '2024-01-01', fixedUntilDate: '2054-01-01' },
		{ ...loan, bank: 'KfW', principal: 5000000, payment: 12500, fixedUntilDate: '2044-01-01' }
	]);
	await page.goto(`/objekte/${propertyId}/finanzierung`);
	const summary = page.getByRole('list', { name: 'Finanzierung gesamt' });
	await expect(summary).toContainText('laufende Perioden: 150.000,00');
	await page.getByRole('link', { name: 'Cashflow', exact: true }).click();
	const financing = page.getByRole('region', { name: 'Kaufpreis und Darlehen' });
	await expect(financing).toContainText('Anschlussfinanzierung 100.000,00');
});
