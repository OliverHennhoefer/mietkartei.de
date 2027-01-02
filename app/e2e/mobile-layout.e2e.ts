import { createHash } from 'node:crypto';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { today } from '../src/lib/dates';
import { seedLease, seedRows } from './seed';

const portrait = { width: 320, height: 568 };
const landscape = { width: 844, height: 390 };
test.use({ viewport: portrait, isMobile: true, hasTouch: true });

async function textScale(page: Page, factor: number) {
	await page.evaluate(async (factor) => {
		await document.fonts.ready;
		const root = document.documentElement;
		root.style.removeProperty('font-size');
		const size = parseFloat(getComputedStyle(root).fontSize);
		root.style.fontSize = `${size * factor}px`;
	}, factor);
}

// A page that fits can still hide parts of a row or form in an inner scroller.
async function expectFits(page: Page, selectors: string) {
	const overflow = await page
		.locator(`html, ${selectors}`)
		.evaluateAll((elements) =>
			elements
				.filter((el) => el.scrollWidth > el.clientWidth)
				.map((el) => [el.tagName, el.className, el.scrollWidth - el.clientWidth])
		);
	expect(overflow).toEqual([]);
}

async function expectTargets(targets: Locator) {
	const sizes = await targets.evaluateAll((elements) =>
		elements.map((el) => {
			const { width, height } = el.getBoundingClientRect();
			return Math.min(width, height);
		})
	);
	expect(sizes.length).toBeGreaterThan(0);
	expect(Math.min(...sizes)).toBeGreaterThanOrEqual(44);
}

test('table cards respond to the row width and fit long values at twice the text size', async ({
	page
}) => {
	const name = 'Wohnungseigentümergemeinschaft Am Mühlenbach';
	const { leaseId } = await seedLease(page.request, {
		property: { name },
		tenant: { lastName: 'Schneider-Wintergartenmeisterin' },
		lease: { baseRent: 123456789 }
	});
	await page.goto('/vertraege');
	const row = page.locator('tr').filter({ has: page.locator(`a[href="/vertraege/${leaseId}"]`) });
	const rent = row.locator('[data-label="Gesamtmiete"]');
	await expect(rent).toContainText('1.234.767,89');
	await page.setViewportSize({ width: 600, height: 800 });
	await textScale(page, 1);
	// The same viewport can contain a wide table or one in a narrow panel.
	const heading = () => rent.evaluate((cell) => getComputedStyle(cell, '::before').float);
	expect(await heading()).toBe('left');
	await row.evaluate((el) => (el.style.inlineSize = '50%'));
	expect(await heading()).toBe('none');
	await row.evaluate((el) => el.style.removeProperty('inline-size'));

	await page.setViewportSize(portrait);
	for (const factor of [1, 1.5, 2]) {
		await textScale(page, factor);
		expect(await heading()).toBe('none');
		await expectFits(page, '.table-wrap, .table tbody tr, .table td');
		await expect(row).toContainText(name);
	}
	for (const path of ['/mieter', '/mietkonto']) {
		await page.goto(path);
		await expect(page.locator('.table td[data-label]').first()).toBeVisible();
		await textScale(page, 2);
		await expectFits(page, '.table-wrap, .table tbody tr, .table td');
	}
});

test('selects compact rent rows by touch and keeps their links separate', async ({ page }) => {
	const suffix = crypto.randomUUID().slice(0, 6);
	const lastName = 'Schneider-Wintergartenmeisterin-' + suffix;
	const { leaseId } = await seedLease(page.request, {
		tenant: { lastName },
		lease: { baseRent: 123456789 }
	});
	const payer = 'Berg-' + suffix;
	await seedLease(page.request, { tenant: { lastName: payer } });
	const {
		ids: [bankAccountId]
	} = await seedRows(page.request, 'bankAccounts', [
		{ name: 'Hauskonto', holder: 'Erika Muster', iban: 'DE02' + suffix }
	]);
	const {
		ids: [transactionId]
	} = await seedRows(page.request, 'bankTransactions', [
		{
			bankAccountId,
			bookingDate: today(),
			amount: 80000,
			counterpartName: payer,
			purpose: 'Miete Wohnung',
			fingerprint: crypto.randomUUID()
		}
	]);
	for (const [path, name, target] of [
		['/mietkonto?filter=offen', lastName, '/vertraege/' + leaseId + '/mietkonto'],
		[
			'/bank?status=vorschlaege&konto=' + bankAccountId,
			payer,
			'/bank?umsatz=' + transactionId + '&buchen=rent'
		]
	]) {
		await page.goto(path);
		await expect(page.getByLabel('Alle auswählen')).toBeVisible();
		const row = page.locator('tbody tr').filter({ hasText: name });
		const checkbox = row.getByRole('checkbox');
		const link = row.getByRole('link');
		await expectTargets(link);
		await row.tap({ position: { x: 5, y: 5 } });
		await expect(checkbox).toBeChecked();
		await expect(page.locator('tbody input:checked')).toHaveCount(1);
		await row.locator('.money').last().tap();
		await expect(checkbox).not.toBeChecked();
		for (const scale of [1, 2]) {
			await textScale(page, scale);
			await expectFits(page, '.table-wrap, .table tbody tr, .table td');
			const box = (await checkbox.boundingBox())!;
			const text = (await link.boundingBox())!;
			expect(box.x + box.width <= text.x || box.y + box.height <= text.y).toBe(true);
		}
		await textScale(page, 1);
		await link.evaluate((el) => el.scrollIntoView({ block: 'center' }));
		const box = (await link.boundingBox())!;
		await page.touchscreen.tap(box.x + box.width + 6, box.y + box.height / 2);
		await expect(checkbox).toBeChecked();
		await expect(page).toHaveURL(path);
		await link.tap();
		await expect(page).toHaveURL(target);
		await page.goBack();
		await expect(checkbox).toBeChecked();
	}
});

test('keeps keyboard focus and the booking result visible in a long list', async ({ page }) => {
	const suffix = crypto.randomUUID().slice(0, 6);
	const lastName = 'Brandt-' + suffix;
	await seedLease(page.request, { tenant: { lastName } });
	const {
		ids: [bankAccountId]
	} = await seedRows(page.request, 'bankAccounts', [
		{ name: 'Hauskonto', holder: 'Erika Muster', iban: 'DE03' + suffix }
	]);
	await seedRows(
		page.request,
		'bankTransactions',
		Array.from({ length: 14 }, () => ({
			bankAccountId,
			bookingDate: today(),
			amount: 80000,
			counterpartName: lastName,
			purpose: 'Miete',
			fingerprint: crypto.randomUUID()
		}))
	);
	await page.goto('/bank?status=vorschlaege&konto=' + bankAccountId);
	const form = page.getByRole('form', { name: 'Mietzahlungen zuordnen' });
	await expect(form.getByLabel('Alle auswählen')).toBeVisible();
	const boxes = form.locator('tbody input');
	for (const viewport of [
		{ width: 1280, height: 670 },
		{ width: 375, height: 760 }
	]) {
		await page.setViewportSize(viewport);
		await boxes.nth(9).evaluate((input) => input.scrollIntoView({ block: 'center' }));
		await boxes.nth(9).focus();
		for (let i = 0; i < 12; i++) {
			await page.keyboard.press('Shift+Tab');
			const focused = form.locator('tbody :focus');
			await expect(focused).toBeInViewport();
			const top = (await focused.boundingBox())!.y;
			const bar = (await form.locator('.selection').boundingBox())!;
			expect(top).toBeGreaterThanOrEqual(bar.y + bar.height);
		}
	}
	await boxes.last().check();
	page.once('dialog', (dialog) => dialog.accept());
	await form.getByRole('button').tap();
	const result = page.getByRole('status').filter({ hasText: 'als Miete zugeordnet' });
	await expect(result).toBeInViewport({ ratio: 1 });
	await expect(result.locator('p')).toBeFocused();
});

test('keeps the deadline filter aligned and long due dates within the page', async ({ page }) => {
	await seedLease(page.request);
	await page.goto('/fristen?zeitraum=12');
	const period = page.getByRole('combobox', { name: 'Zeitraum' });
	const apply = page.getByRole('button', { name: 'Anzeigen', exact: true });
	const card = page
		.getByRole('list', { name: 'Fristen' })
		.getByRole('listitem')
		.filter({ hasText: /überfällig seit/ })
		.first();
	const overdue = card.getByText(/^überfällig seit/);
	const neon = 'rgb(245, 255, 0)';
	await expect(apply).toContainClass('secondary');
	await expect(card.locator('.month')).toHaveCSS('background-color', neon);
	await expectTargets(period.or(apply));
	await expect(overdue).toBeVisible();

	for (const viewport of [{ width: 1280, height: 900 }, portrait]) {
		await page.setViewportSize(viewport);
		await textScale(page, 1);
		const field = (await period.boundingBox())!;
		const button = (await apply.boundingBox())!;
		expect(button.x).toBeGreaterThan(field.x + field.width);
		expect(button.y).toBeCloseTo(field.y, 0);
		expect(button.height).toBeCloseTo(field.height, 0);
		await expectFits(page, '.range, .deadline, .deadline .body, .due');
		await textScale(page, 2);
		await expectFits(page, '.range, .deadline, .deadline .body, .due');
	}

	// With no room for the calendar leaf, the text carries its highlight.
	await expect(overdue).toHaveCSS('background-color', neon);
	await expect(overdue).toHaveCSS('color', 'rgb(0, 0, 0)');
});

test('both public booking forms reflow with the text and keep individual times intact', async ({
	page
}) => {
	const code = crypto.randomUUID();
	const token = crypto.randomUUID();
	const { propertyId, unitId } = await seedLease(page.request, {
		property: { street: 'Bürgermeisterin-Katharina-Schneider-Straße 123' }
	});
	const {
		ids: [appointmentId]
	} = await seedRows(page.request, 'appointments', [
		{ propertyId, title: 'Rauchwarnmelderprüfung', bookingCode: code }
	]);
	const {
		ids: [lettingId]
	} = await seedRows(page.request, 'lettings', [
		{ unitId, bookingTokenHash: createHash('sha256').update(token).digest('hex') }
	]);
	const year = Number(today().slice(0, 4)) + 1;
	const slots = ['10:05', '10:25', '10:45', '11:05'].map((time) => ({
		startsAt: `${year}-05-15T${time}`,
		minutes: 20
	}));
	await seedRows(
		page.request,
		'appointmentSlots',
		slots.map((slot) => ({ ...slot, appointmentId }))
	);
	await seedRows(
		page.request,
		'viewingSlots',
		slots.map((slot) => ({ ...slot, lettingId }))
	);
	await page.context().clearCookies();

	for (const [path, confirmation] of [
		[`/termin/${code}`, /10:05–10:25 Uhr buchen/],
		[`/besichtigung/${token}`, /10:05 Uhr buchen/]
	] as const) {
		await page.goto(path);
		const choices = page.locator('.slots .slot');
		await expect(choices).toHaveCount(slots.length);
		await choices.first().tap();
		await expect(page.getByRole('button', { name: confirmation })).toBeVisible();
		for (const viewport of [portrait, { width: 390, height: 844 }, landscape]) {
			await page.setViewportSize(viewport);
			for (const factor of [1, 2]) {
				await textScale(page, factor);
				await expectFits(page, '.booking, .step, .slots, .slot, .fields, .submit');
				await expectTargets(choices);
				const wrapped = await page
					.locator('.slot-time, .slot-note')
					.evaluateAll((times) =>
						times.some(
							(time) => time.clientHeight > Math.ceil(parseFloat(getComputedStyle(time).lineHeight))
						)
					);
				expect(wrapped).toBe(false);
				await expect(page.getByLabel('Vorname')).toHaveCSS('font-size', `${16 * factor}px`);
			}
		}
	}
});

test('keeps the active property tab in view at twice the text size', async ({ page }) => {
	const { propertyId } = await seedLease(page.request);
	await page.goto(`/objekte/${propertyId}`);
	// Wait for hydration so clicking the tab uses client navigation and preserves textScale.
	await expect(page.locator('#svelte-announcer')).toBeAttached();
	await textScale(page, 2);
	const tabs = page.getByRole('navigation', { name: 'Bereiche' });
	await tabs.getByText('Mehr', { exact: true }).click();
	await tabs.getByRole('link', { name: /^Abrechnungskreise/ }).click();
	const current = tabs.getByRole('link', { name: 'Abrechnungskreise', exact: true });
	await expect(current).toHaveAttribute('aria-current', 'page');
	await expect(async () => {
		const bar = (await tabs.locator('.tabs').boundingBox())!;
		const link = (await current.boundingBox())!;
		expect(link.x).toBeGreaterThanOrEqual(bar.x);
		expect(link.x + link.width).toBeLessThanOrEqual(bar.x + bar.width);
	}).toPass();
});

test('navigation and form controls stay touch sized in both orientations', async ({ page }) => {
	const {
		ids: [id]
	} = await seedRows(page.request, 'appointments', [{ title: 'Wartung' }]);
	await page.goto(`/fristen/termine/${id}`);
	await page.waitForLoadState('networkidle');
	const toggle = page.locator('.nav-toggle');
	for (const viewport of [portrait, landscape]) {
		await page.setViewportSize(viewport);
		await toggle.tap();
		await expect(page.locator('.site-nav')).toBeVisible();
		await expectTargets(page.locator('.nav-toggle, .nav-item, .nav-feedback'));
		await expect(page.locator('.nav-groups')).toHaveCSS('overscroll-behavior-y', 'contain');
		await expect(page.locator('html')).toHaveCSS('overflow-y', 'hidden');
		await page.locator('.account-card').tap();
		await expectTargets(page.locator('.account-menu :is(button, a)'));
		await expect(page.locator('.account-menu')).toBeInViewport({ ratio: 1 });
		await textScale(page, 2);
		await expectFits(page, '.site-nav, .nav-groups, .account-menu');
		const lastAction = page.locator('.account-menu button').last();
		await lastAction.scrollIntoViewIfNeeded();
		await expect(lastAction).toBeInViewport({ ratio: 1 });
		await textScale(page, 1);
		await toggle.tap();
		await expect(page.locator('html')).not.toHaveCSS('overflow-y', 'hidden');
	}
	await page.getByRole('link', { name: 'Termine anlegen' }).tap();
	const dialog = page.getByRole('dialog');
	await expect(dialog.and(page.locator('dialog:modal'))).toBeVisible();
	for (const viewport of [portrait, landscape]) {
		await page.setViewportSize(viewport);
		await expectFits(page, 'dialog, .form-actions, .control');
		await expectTargets(dialog.locator('button:visible, .button:visible, input:visible'));
		await expect(dialog.getByLabel('Von', { exact: true })).toHaveCSS('font-size', '16px');
	}
	await page.goto('/einstellungen/profil');
	await expect(page.locator('.settings-content')).toHaveCSS('overscroll-behavior-y', 'contain');
	await expectTargets(page.locator('.settings-side a, .settings-close'));
});

test('keyboard resize keeps the focused field visible and allows scrolling to submit', async ({
	page
}) => {
	const {
		ids: [id]
	} = await seedRows(page.request, 'appointments', [{ title: 'Wartung' }]);
	await page.goto(`/fristen/termine/${id}?termine`);
	const dialog = page.locator('dialog:modal');
	await expect(dialog).toHaveCSS('overscroll-behavior-y', 'contain');
	const field = dialog.locator('[name=capacity]');
	const save = dialog.getByRole('button', { name: 'Termine anlegen' });
	await field.focus();
	const height = portrait.height / 2;
	await page.setViewportSize({ width: portrait.width, height });
	await expect(field).toBeInViewport({ ratio: 1 });
	await save.scrollIntoViewIfNeeded();
	await expect(save).toBeInViewport({ ratio: 1 });

	// Simulate a keyboard which only resizes and pans the visual viewport.
	await page.setViewportSize(portrait);
	await field.fill('2');
	const top = await page.evaluate((height) => {
		const viewport = window.visualViewport!;
		const top = (window.innerHeight - height) / 2;
		Object.defineProperties(viewport, {
			height: { value: height, configurable: true },
			offsetTop: { value: top, configurable: true }
		});
		viewport.dispatchEvent(new Event('resize'));
		return top;
	}, height);
	await expect(dialog).toHaveCSS('height', `${height}px`);
	const visible = (el: Locator) =>
		el.evaluate(
			(el, { top, height }) => {
				const rect = el.getBoundingClientRect();
				return rect.top >= top && rect.bottom <= top + height;
			},
			{ top, height }
		);
	expect(await visible(field)).toBe(true);
	await save.scrollIntoViewIfNeeded();
	expect(await visible(save)).toBe(true);
	expect(await page.evaluate(() => window.scrollY)).toBe(0);
	await page.evaluate(() => {
		const viewport = window.visualViewport!;
		Reflect.deleteProperty(viewport, 'height');
		Reflect.deleteProperty(viewport, 'offsetTop');
		viewport.dispatchEvent(new Event('resize'));
	});
	await expect(dialog).toHaveCSS('height', `${portrait.height}px`);
});

test('desktop keeps its layout after changing size and on a touch-capable display', async ({
	page,
	browser,
	baseURL
}) => {
	const {
		ids: [appointment]
	} = await seedRows(page.request, 'appointments', [{ title: 'Rauchwarnmelderprüfung' }]);
	const viewport = { width: 1280, height: 900 };
	const desktop = await browser.newPage({
		baseURL,
		viewport,
		isMobile: false,
		hasTouch: false,
		storageState: await page.context().storageState()
	});
	const path = `/fristen/termine/${appointment}?termine`;
	const layout = async (target: Page) => {
		const dialog = target.locator('dialog:modal');
		await expect(dialog).toBeVisible();
		await target.evaluate(() => document.fonts.ready);
		await expect(dialog.getByLabel('Von', { exact: true })).toHaveCSS('font-size', '16px');
		const box = (await dialog.boundingBox())!;
		expect(box.width).toBeLessThan(viewport.width);
		expect(box.x + box.width / 2).toBeCloseTo(viewport.width / 2, 0);
		// Chromium can rasterize a shadow differently after a resize. Compare the
		// actual layout, including each line of a wrapping inline element.
		return dialog.evaluate((root) =>
			[root, ...root.querySelectorAll('*')].flatMap((element) =>
				Array.from(element.getClientRects(), ({ x, y, width, height }) => ({
					tag: element.localName,
					x,
					y,
					width,
					height
				}))
			)
		);
	};
	try {
		await desktop.goto(path);
		const reference = await layout(desktop);
		await desktop.setViewportSize(portrait);
		await expect(desktop.locator('dialog:modal')).toHaveCSS('height', `${portrait.height}px`);
		await desktop.setViewportSize(viewport);
		expect(await layout(desktop)).toEqual(reference);
		await page.setViewportSize(viewport);
		await page.goto(path);
		expect(await layout(page)).toEqual(reference);
	} finally {
		await desktop.close();
	}
});
