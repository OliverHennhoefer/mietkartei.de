import { expect, test } from '@playwright/test';
import { seedLease, seedRows } from './seed';

test('inherits a property recipient and lets a lease override it', async ({ page }) => {
	const { propertyId, leaseId } = await seedLease(page.request);
	const suffix = crypto.randomUUID().slice(0, 6);
	const {
		ids: [primary, other]
	} = await seedRows(page.request, 'bankAccounts', [
		{ name: 'Hausbank', holder: 'Vermieter', iban: `DE01${suffix}` },
		{ name: 'Sonderkonto', holder: 'Erika Muster', iban: `DE02${suffix}` }
	]);
	const choose = async (id: string, name: string) => {
		const section = page.locator('details#mietkonto');
		await section.locator('summary').click();
		await section.getByLabel('Mietkonto für Briefe').selectOption(id);
		await section.getByRole('button', { name: 'Mietkonto speichern' }).click();
		await expect(section.locator('summary')).toContainText(name);
	};
	await page.goto(`/objekte/${propertyId}`);
	await choose(primary, 'Hausbank');
	await page.goto(`/vertraege/${leaseId}`);
	await expect(page.locator('details#mietkonto summary')).toContainText('Hausbank');
	await choose(other, 'Sonderkonto');
	await page.reload();
	await expect(page.locator('details#mietkonto summary')).toContainText('Sonderkonto');
});
