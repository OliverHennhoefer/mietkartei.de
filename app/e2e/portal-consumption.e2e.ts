import { expect, test } from '@playwright/test';
import { seedLease, seedRows } from './seed';

test('a guest sees the consumption of the unit once the landlord accepts a reading', async ({
	page,
	browser
}) => {
	const { propertyId, unitId, leaseId } = await seedLease(page.request);
	const {
		ids: [meterId]
	} = await seedRows(page.request, 'meters', [
		{ propertyId, unitId, kind: 'cold_water', unit: 'm³', serialNumber: 'KW-17' }
	]);
	await seedRows(page.request, 'meterReadings', [
		{ meterId, readAt: '2024-12-31', value: 100 },
		{ meterId, readAt: '2025-01-01', value: 102, estimated: true }
	]);
	await page.goto(`/vertraege/${leaseId}/mieterportal`);
	await page.getByRole('button', { name: 'Link erstellen' }).click();
	const url = await page.getByLabel('Link zum Mieterportal').inputValue();
	const context = await browser.newContext({
		storageState: { cookies: [], origins: [] },
		viewport: { width: 360, height: 800 }
	});
	const guest = await context.newPage();
	await guest.goto(url);
	await expect(
		guest.getByText('Der Verbrauch erscheint nach der nächsten Ablesung.')
	).toBeVisible();
	await guest.getByLabel('Abgelesen am').fill('2025-02-01');
	await guest.getByLabel('Zählerstand', { exact: true }).fill('106,5');
	await guest.getByRole('button', { name: 'Zählerstand senden' }).click();
	await expect(guest.getByText(/Vielen Dank!/)).toBeVisible();
	await expect(guest.getByText('Zählerstände und Verlauf')).toHaveCount(0);
	await page.reload();
	await page.getByRole('button', { name: 'Übernehmen', exact: true }).click();
	await expect(page.getByText('Keine offenen Meldungen.')).toBeVisible();
	await guest.reload();
	await expect(guest.getByText('4,5 m³ (geschätzt)', { exact: true }).first()).toBeVisible();
	await guest.getByText('Zählerstände und Verlauf').click();
	await expect(guest.getByText('102 (geschätzt) → 106,5 m³')).toBeVisible();
	expect(await guest.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);
	await context.close();
});
