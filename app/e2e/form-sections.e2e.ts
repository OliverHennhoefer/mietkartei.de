import { expect, test, type Locator, type Page } from '@playwright/test';
import { seedLease, seedRows } from './seed';

// The titled sections of a longer form (FormSection) stack one below the other, in a dialog as on
// a page, and a long section title stays in its column instead of running into the fields. Full-width
// dialog blocks (such as a task's linked expenses or an explanatory note) span the whole form grid
// instead of collapsing into one column.

/** The sections of the open form, each filling its width and starting below the one before. */
async function expectStackedSections(page: Page) {
	const form = page.locator('dialog form');
	const sections = form.locator('.form-section');
	await expect(sections.nth(1)).toBeVisible();
	const formBox = await form.boundingBox();
	expect(formBox).not.toBeNull();
	const boxes = await sections.evaluateAll((elements) =>
		elements.map((element) => element.getBoundingClientRect().toJSON() as DOMRect)
	);
	for (let i = 0; i < boxes.length; i++) {
		expect(boxes[i].width).toBeGreaterThanOrEqual(formBox!.width - 2);
		expect(boxes[i].left).toBeCloseTo(boxes[0].left, 0);
		if (i > 0) expect(boxes[i].top).toBeGreaterThanOrEqual(boxes[i - 1].bottom - 1);
	}
}

/** A block inside a dialog form spans the full width of the form grid. */
async function expectFullDialogWidth(form: Locator, block: Locator) {
	await expect(block).toBeVisible();
	const [formBox, blockBox] = await Promise.all([form.boundingBox(), block.boundingBox()]);
	expect(formBox).not.toBeNull();
	expect(blockBox).not.toBeNull();
	expect(blockBox!.width).toBeGreaterThanOrEqual(formBox!.width - 2);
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

	// On a narrow screen the container query puts each section's title above its fields.
	await page.setViewportSize({ width: 390, height: 844 });
	await page.goto(`/objekte/${propertyId}?neu`);
	const firstSection = page.locator('dialog form .form-section').first();
	await expect(firstSection).toBeVisible();
	const [headBox, bodyBox] = await Promise.all([
		firstSection.locator('.form-section-head').boundingBox(),
		firstSection.locator(':scope > .form').boundingBox()
	]);
	expect(headBox).not.toBeNull();
	expect(bodyBox).not.toBeNull();
	expect(bodyBox!.y).toBeGreaterThanOrEqual(headBox!.y + headBox!.height - 1);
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

test('spans full-width blocks across the dialog grid', async ({ page }) => {
	await page.setViewportSize({ width: 1280, height: 900 });
	const { leaseId, tenantId } = await seedLease(page.request);
	const {
		ids: [taskId]
	} = await seedRows(page.request, 'tasks', [
		{ title: `Dachrinne ${crypto.randomUUID().slice(0, 6)}`, leaseId }
	]);

	await page.goto(`/aufgaben?bearbeiten=${taskId}`);
	const taskForm = page.locator('dialog form');
	await expectFullDialogWidth(taskForm, taskForm.locator('fieldset.costs'));

	await page.goto(`/vertraege/${leaseId}?mieter=${tenantId}`);
	const partyForm = page.locator('dialog form');
	await expectFullDialogWidth(partyForm, partyForm.locator('p.muted.small'));
});
