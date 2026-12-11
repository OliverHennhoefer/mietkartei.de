import { expect, test, type Page } from '@playwright/test';
import { seedRows } from './seed';

// The titled sections of a longer form (FormSection) stack one below the other, in a dialog as on
// a page, and a long section title stays in its column instead of running into the fields.

/** The sections of the open form, each starting below the end of the one before. */
async function expectStackedSections(page: Page) {
	const sections = page.locator('form .form-section');
	await expect(sections.nth(1)).toBeVisible();
	const boxes = await sections.evaluateAll((elements) =>
		elements.map((element) => element.getBoundingClientRect().toJSON() as DOMRect)
	);
	for (let i = 1; i < boxes.length; i++) {
		expect(boxes[i].top).toBeGreaterThanOrEqual(boxes[i - 1].bottom - 1);
		expect(boxes[i].left).toBe(boxes[0].left);
	}
}

test('stacks the sections of the dialogs that create a unit, a policy or a Hausgeldabrechnung', async ({
	page
}) => {
	await page.setViewportSize({ width: 1280, height: 900 });
	const {
		ids: [propertyId]
	} = await seedRows(page.request, 'properties', [
		{
			name: `Abschnittshaus ${crypto.randomUUID().slice(0, 6)}`,
			street: 'Abschnittweg 1',
			postalCode: '10115',
			city: 'Berlin',
			kind: 'condominium',
			ownershipShare: 85,
			ownershipShareTotal: 1000
		}
	]);

	for (const path of ['', '/versicherungen', '/hausgeld']) {
		await page.goto(`/objekte/${propertyId}${path}?neu`);
		await expect(page.getByRole('dialog')).toBeVisible();
		await expectStackedSections(page);
	}
});

test('keeps a long section title inside its column', async ({ page }) => {
	await page.setViewportSize({ width: 1280, height: 900 });
	const {
		ids: [propertyId]
	} = await seedRows(page.request, 'properties', [
		{
			name: `WEG-Haus ${crypto.randomUUID().slice(0, 6)}`,
			street: 'Lindenstraße 4',
			postalCode: '10115',
			city: 'Berlin',
			kind: 'condominium',
			ownershipShare: 85,
			ownershipShareTotal: 1000
		}
	]);

	await page.goto(`/objekte/${propertyId}/bearbeiten`);
	const title = page.getByRole('heading', { name: 'Wohnungseigentümergemeinschaft' });
	await expect(title).toBeVisible();
	const overflow = await title.evaluate((element) => element.scrollWidth - element.clientWidth);
	expect(overflow).toBeLessThanOrEqual(0);
});
