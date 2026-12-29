import { expect, test, type Route } from '@playwright/test';
import { seedLease, seedRows, seedUser, signInAs } from './seed';

const triggerName = 'Suche im Bestand';
const name = 'Bestand durchsuchen';

test('search stays out of the URL and jumps to a lease by keyboard', async ({ page }) => {
	const suffix = crypto.randomUUID().slice(0, 8);
	const { leaseId, tenantId } = await seedLease(page.request, {
		property: { name: 'Finkenhof' },
		unit: { name: '1. OG links' },
		tenant: { lastName: `Müller-${suffix}` }
	});
	await page.goto('/objekte');
	await expect(page.getByRole('link', { name: triggerName })).toHaveAttribute(
		'aria-haspopup',
		'dialog'
	);
	const local = page.getByRole('searchbox', { name: 'Objekte durchsuchen' });
	await local.fill('Finkenhof');
	await page.keyboard.press('Control+k');
	const dialog = page.getByRole('dialog', { name });
	const field = dialog.getByRole('searchbox', { name: 'Suchbegriff' });
	await expect(field).toBeFocused();
	// Exercise all sources at D1's parameter and expression depth boundaries.
	const posted = () =>
		page.waitForResponse(
			(response) => response.url().endsWith('/suche') && response.request().method() === 'POST'
		);
	for (const query of [
		'123456 345678 567891 789123 891234 912345',
		Array(6).fill('aeioucgsnyrz').join(' ')
	]) {
		const response = posted();
		await field.fill(query);
		expect((await response).ok()).toBe(true);
		await expect(dialog.getByRole('status')).toContainText('Keine Treffer');
	}
	await page.keyboard.press('Escape');
	await expect(dialog).toBeHidden();
	await expect(local).toBeFocused();
	await expect(local).toHaveValue('Finkenhof');

	await page.keyboard.press('Meta+k');
	await expect(field).toHaveValue('');
	const response = posted();
	await field.fill(`muller-${suffix}`);
	expect((await response).headers()['cache-control']).toContain('no-store');
	const results = dialog.getByRole('link');
	await expect(results).toHaveCount(2);
	await expect(results.first()).toHaveAttribute('href', `/mieter/${tenantId}`);
	await expect(results.last()).toContainText('ab 01.01.2025 · Finkenhof · 1. OG links');
	await expect(page).toHaveURL(/\/objekte$/);
	await page.keyboard.press('ArrowDown');
	await expect(results.first()).toBeFocused();
	await page.keyboard.press('ArrowUp');
	await expect(field).toBeFocused();
	await page.keyboard.press('ArrowUp');
	await expect(results.last()).toBeFocused();
	await page.keyboard.press('Enter');
	await expect(page).toHaveURL(`/vertraege/${leaseId}`);
	await expect(dialog).toBeHidden();
	await page.goBack();
	await expect(page).toHaveURL(/\/objekte$/);
});

test('reopening before the native close event aborts the previous search and starts empty', async ({
	page
}) => {
	await page.goto('/mieter');
	await expect(page.getByRole('link', { name: triggerName })).toHaveAttribute(
		'aria-haspopup',
		'dialog'
	);
	await page.keyboard.press('Control+k');
	const dialog = page.getByRole('dialog', { name });
	const field = dialog.getByRole('searchbox');
	const pending = Promise.withResolvers<Route>();
	await page.route('**/suche', (route) => pending.resolve(route), { times: 1 });
	await field.fill('Müller');
	const route = await pending.promise;

	// Dispatch both shortcuts in one task so the browser cannot deliver close in between.
	await dialog.evaluate(async (element) => {
		const closed = new Promise((resolve) =>
			element.addEventListener('close', resolve, { once: true })
		);
		window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
		window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', metaKey: true }));
		await closed;
	});
	await route.continue();
	expect(await route.request().response()).toBeNull();
	await expect(field).toBeFocused();
	await expect(field).toHaveValue('');
	await expect(dialog.getByRole('status')).toContainText('Gib mindestens');
	await page.keyboard.press('Escape');
	await expect(page.locator('dialog input[name="query"]')).toHaveCount(0);
});

test('the mobile header finds a payment and keeps the menu usable for a viewer', async ({
	page,
	context,
	baseURL
}) => {
	const suffix = crypto.randomUUID().slice(0, 8);
	const { leaseId } = await seedLease(page.request);
	const {
		ids: [payment, secondPayment]
	} = await seedRows(page.request, 'payments', [
		{ leaseId, date: '2025-03-20', amount: 7327, note: `Restmiete-${suffix}` },
		{ leaseId, date: '2025-03-25', amount: 5000, note: `Nachzahlung-${suffix}` }
	]);
	const viewer = await seedUser(page.request, {
		email: `search-${suffix}@example.org`,
		password: 'viewer-test-password',
		role: 'viewer'
	});
	await signInAs(context, viewer.id, baseURL!);
	await page.setViewportSize({ width: 390, height: 844 });
	await page.emulateMedia({ colorScheme: 'dark' });
	await page.goto('/mieter');
	await expect(page.getByRole('link', { name: triggerName })).toHaveAttribute(
		'aria-haspopup',
		'dialog'
	);
	const header = page.getByRole('banner');
	const trigger = header.getByRole('link', { name: triggerName });
	await expect(trigger).toBeVisible();
	await trigger.click();
	const dialog = page.getByRole('dialog', { name });
	await dialog.getByRole('button', { name: 'Suche schließen' }).click();
	await expect(trigger).toBeFocused();
	await header.getByRole('button', { name: 'Menü öffnen' }).click();
	await expect(page.getByRole('navigation', { name: 'Hauptnavigation' })).toBeVisible();
	await trigger.click();
	await dialog.getByRole('searchbox').fill(`73,27 ${suffix}`);
	const link = dialog.getByRole('link', { name: /Mietkonto/ });
	await expect(link).toBeInViewport({ ratio: 1 });
	expect(await dialog.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true);
	await link.click();
	await expect(page).toHaveURL(
		`/vertraege/${leaseId}/mietkonto?from=2025-03&to=2025-03#zahlung-${payment}`
	);
	const row = page.locator('tr[aria-current="location"]');
	await expect(row).toContainText(`Restmiete-${suffix}`);
	await expect(row).toBeInViewport();
	// Jumping to another payment on the same ledger month updates only the hash and still closes the modal.
	await trigger.click();
	await dialog.getByRole('searchbox').fill(`Nachzahlung-${suffix}`);
	await dialog.getByRole('link', { name: /Mietkonto/ }).click();
	await expect(dialog).toBeHidden();
	await expect(page).toHaveURL(
		`/vertraege/${leaseId}/mietkonto?from=2025-03&to=2025-03#zahlung-${secondPayment}`
	);
	await expect(page.locator('tr[aria-current="location"]')).toContainText(`Nachzahlung-${suffix}`);
	await expect(page.getByRole('button', { name: 'Menü öffnen' })).toBeVisible();
});

test('a guest page never offers search and a portal link cannot replace a session', async ({
	page,
	baseURL
}) => {
	await page.goto('/mieterportal/ungueltig');
	await expect(page.getByRole('link', { name: triggerName })).toHaveCount(0);
	await page.keyboard.press('Control+k');
	await expect(page.getByRole('dialog', { name })).toHaveCount(0);
	await page.context().clearCookies();
	const response = await page.request.post('/suche', {
		headers: { origin: baseURL!, accept: 'text/html' },
		form: { query: 'Müller' },
		maxRedirects: 0
	});
	expect(response.status()).toBe(303);
	expect(response.headers().location).toContain('/anmelden');
});

test.describe('without JavaScript', () => {
	test.use({ javaScriptEnabled: false });
	test('the search link opens the same form and direct links', async ({ page }) => {
		const suffix = crypto.randomUUID().slice(0, 8);
		const { propertyId } = await seedLease(page.request, {
			property: { name: `Sonnenhof-${suffix}` }
		});
		await page.goto('/mieter');
		await page.getByRole('link', { name: triggerName }).click();
		await page.getByRole('searchbox').fill(`Sonnenhof-${suffix}`);
		await page.getByRole('button', { name: 'Suchen' }).click();
		await expect(page).toHaveURL(/\/suche$/);
		await page
			.getByRole('list', { name: 'Suchtreffer' })
			.getByRole('link', { name: /^Objekt/ })
			.click();
		await expect(page).toHaveURL(`/objekte/${propertyId}`);
	});
});

test('a filename opens document details and leaves the download to the user', async ({
	page,
	baseURL
}) => {
	const suffix = crypto.randomUUID().slice(0, 8);
	const file = `Büro-${suffix}.txt`;
	const upload = await page.request.post('/dokumente?/upload', {
		headers: { origin: baseURL!, accept: 'application/json' },
		multipart: { file: { name: file, mimeType: 'text/plain', buffer: Buffer.from('Beispiel') } }
	});
	expect(upload.ok()).toBe(true);
	await page.goto('/mieter');
	await expect(page.getByRole('link', { name: triggerName })).toHaveAttribute(
		'aria-haspopup',
		'dialog'
	);
	let downloaded = false;
	page.on('download', () => {
		downloaded = true;
	});
	await page.getByRole('link', { name: triggerName }).click();
	const dialog = page.getByRole('dialog', { name });
	await dialog.getByRole('searchbox').fill(`buro-${suffix}`);
	await dialog.getByRole('link', { name: /Dokument/ }).click();
	await expect(page).toHaveURL(/\/dokumente\?bearbeiten=[\w-]+$/);
	const details = page.getByRole('dialog', { name: file });
	await expect(details).toBeVisible();
	expect(downloaded).toBe(false);
	// Leave no document in the shared fixture.
	page.once('dialog', (question) => question.accept());
	await details.getByRole('button', { name: 'Löschen' }).click();
	await expect(details).toBeHidden();
});
