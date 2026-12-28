import { expect, test, type Locator, type Page } from '@playwright/test';
import { seedLease, seedRows } from './seed';

// Headless Chromium hides scrollbars by default. Keep them so a page taller than
// the screen can leave less room for a modal than the viewport's full width.
test.use({
	viewport: { width: 390, height: 844 },
	launchOptions: async ({ launchOptions }, use) => {
		await use({ ...launchOptions, ignoreDefaultArgs: ['--hide-scrollbars'] });
	}
});

// A modal is in the top layer. The page itself need not scroll sideways
// even when the dialog extends past its right edge.
function measure(menu: Locator) {
	return menu.evaluate((element) => {
		const box = element.getBoundingClientRect();
		// Check the panels that scroll independently too. The settings tabs
		// deliberately scroll sideways, but the settings themselves must fit.
		const panels = element.querySelectorAll(
			'.settings-content, .preview-body, .control, .form-actions'
		);
		return {
			left: box.left,
			right: document.documentElement.clientWidth - box.right,
			top: box.top,
			bottom: window.innerHeight - box.bottom,
			overflow: [element, ...panels].some((panel) => panel.scrollWidth > panel.clientWidth)
		};
	});
}

async function expectDialogFits(page: Page, name: string) {
	const dialog = page.getByRole('dialog', { name, exact: true });
	// A server-rendered dialog is visible before showModal() centres it in the top layer.
	await expect(dialog.and(page.locator('dialog:modal'))).toBeVisible();
	await page.evaluate(async () => {
		await document.fonts.ready;
		document.body.style.minHeight = '101vh';
	});

	for (const [width, height] of [
		[320, 568],
		[390, 844],
		[480, 320],
		[640, 800]
	]) {
		await page.setViewportSize({ width, height });
		await expect
			.poll(() => measure(dialog), { message: `${name} at ${width} × ${height}` })
			.toEqual({
				left: 0,
				right: 0,
				bottom: 0,
				top: 0,
				overflow: false
			});
	}

	// On desktop the dialog is still centred with space around it.
	await page.setViewportSize({ width: 1280, height: 900 });
	const { left, right, top, bottom } = await measure(dialog);
	expect(left).toBeGreaterThan(0);
	expect(top).toBeGreaterThan(0);
	expect(left).toBeCloseTo(right, 0);
	expect(top).toBeCloseTo(bottom, 0);
}

test('the appointment planner and native viewing slot fields fit', async ({ page }) => {
	const { unitId } = await seedLease(page.request);
	const {
		ids: [appointment]
	} = await seedRows(page.request, 'appointments', [{ title: 'Wartung' }]);
	const {
		ids: [letting]
	} = await seedRows(page.request, 'lettings', [{ unitId }]);
	await page.goto(`/fristen/termine/${appointment}?termine`);
	await expectDialogFits(page, 'Zeitfenster anlegen');
	await page.goto(`/vermietung/${letting}?termine`);
	await expectDialogFits(page, 'Besichtigungstermine anlegen');
});

test.describe('touch screens', () => {
	test.use({ isMobile: true, hasTouch: true });

	test('a long title behind the slot dialog does not widen the layout viewport', async ({
		page
	}) => {
		const {
			ids: [id]
		} = await seedRows(page.request, 'appointments', [{ title: 'Rauchwarnmelderprüfung' }]);
		await page.setViewportSize({ width: 320, height: 568 });
		await page.goto(`/fristen/termine/${id}`);
		await page.getByRole('link', { name: 'Termine anlegen' }).tap();
		const dialog = page.getByRole('dialog', { name: 'Zeitfenster anlegen' });
		await expect(dialog.and(page.locator('dialog:modal'))).toBeVisible();
		await dialog.getByRole('button', { name: 'Nächster Monat' }).tap();
		await dialog.getByRole('button', { name: /^10\..*hinzufügen/ }).tap();
		const pageOverflow = await page.evaluate(async () => {
			await document.fonts.ready;
			const root = document.documentElement;
			return root.scrollWidth - root.clientWidth;
		});
		expect(pageOverflow).toBe(0);
		expect(await measure(dialog)).toMatchObject({ left: 0, right: 0, overflow: false });
		const submit = dialog.getByRole('button', { name: 'Termine anlegen' });
		await submit.scrollIntoViewIfNeeded();
		await expect(submit).toBeInViewport({ ratio: 1 });
	});
});

test('nested grids fit when the text is enlarged', async ({ page }) => {
	for (const [path, name] of [
		['/auswertung/ausgaben?neu', 'Ausgabe erfassen'],
		['/einstellungen/benachrichtigungen', 'Einstellungen']
	]) {
		await page.goto(path);
		await page.evaluate(() => {
			document.documentElement.style.fontSize = '125%';
		});
		await expectDialogFits(page, name);
	}
});

test('settings and feedback fit when opened from the mobile menu', async ({ page }) => {
	await page.setViewportSize({ width: 320, height: 568 });
	await page.goto('/aufgaben');
	await page.waitForLoadState('networkidle');
	const toggle = page.getByRole('button', { name: 'Menü öffnen' });
	await toggle.click();
	await page.getByRole('button', { name: /^Konto:/ }).click();
	const nav = page.getByRole('navigation', { name: 'Hauptnavigation' });
	for (const menu of [nav, nav.locator('.account-menu')]) {
		const { left, right, overflow } = await measure(menu);
		expect(left).toBeGreaterThanOrEqual(0);
		expect(right).toBeGreaterThanOrEqual(0);
		expect(overflow).toBe(false);
	}
	await page.getByRole('link', { name: 'Einstellungen', exact: true }).click();
	await expectDialogFits(page, 'Einstellungen');
	await page.keyboard.press('Escape');
	await page.setViewportSize({ width: 390, height: 844 });
	await toggle.click();
	await page.getByRole('button', { name: 'Feedback' }).click();
	await expectDialogFits(page, 'Feedback');
});

test('the property map and the editable notice preview fit the screen', async ({ page }) => {
	const name = `Lindenhof ${crypto.randomUUID().slice(0, 6)}`;
	await seedLease(page.request, { property: { name } });
	await page.goto('/objekte');
	await page.waitForLoadState('networkidle');
	await page.getByRole('button', { name: `${name} auf der Karte zeigen` }).click();
	await expectDialogFits(page, 'Deine Objekte auf der Karte');

	const {
		ids: [appointment]
	} = await seedRows(page.request, 'appointments', [
		{ title: name, bookingCode: crypto.randomUUID() }
	]);
	await page.goto(`/fristen/termine/${appointment}`);
	await page.getByRole('link', { name: 'Aushang als PDF' }).click();
	await expect(page.getByRole('article')).toBeVisible();
	await expectDialogFits(page, `Aushang ${name}`);
});
