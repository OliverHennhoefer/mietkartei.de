import { readFileSync } from 'node:fs';
import { expect, test, type Locator, type Page } from '@playwright/test';
import axe from 'axe-core';
import { today } from '../src/lib/dates';
import { demoURL, ownerFile } from './journeys.config';
import { seedLease, signInAs } from './seed';

async function ready(page: Page) {
	await page.locator('#svelte-announcer').waitFor({ state: 'attached' });
	await page.evaluate(() => document.fonts.ready);
}

// Check the whole document, including navigation. A clipped field can fit inside a
// horizontally scrolling container even when the document itself has no overflow.
async function audit(page: Page, ...controls: Locator[]) {
	await ready(page);
	const { width, content } = await page.evaluate(() => ({
		width: document.documentElement.clientWidth,
		content: document.documentElement.scrollWidth
	}));
	expect(content).toBeLessThanOrEqual(width);
	for (const control of controls) {
		await expect(control).toBeVisible();
		await expect(control).toBeEnabled();
		const box = await control.boundingBox();
		expect(box!.x).toBeGreaterThanOrEqual(0);
		expect(box!.x + box!.width).toBeLessThanOrEqual(width);
		await control.click({ trial: true });
	}

	await page.evaluate(axe.source);
	const violations = await page.evaluate(async () => {
		const engine = (window as unknown as { axe: typeof axe }).axe;
		const result = await engine.run({
			runOnly: {
				type: 'tag',
				values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22a', 'wcag22aa']
			}
		});
		return result.violations.map(({ id, help, nodes }) => ({
			id,
			help,
			nodes: nodes.map(({ target, failureSummary }) => ({ target, failureSummary }))
		}));
	});
	expect(violations).toEqual([]);
}

// Start at the preceding field (or the top of the page). Native month inputs have
// several tab stops in some engines. Never focus the button or dispatch a synthetic click.
async function submit(button: Locator) {
	const { keyboard } = button.page();
	for (let i = 0; i < 10; i++) {
		await keyboard.press('Tab');
		if (await button.evaluate((element) => element.matches(':focus-visible'))) break;
	}
	await expect(button).toBeFocused();
	await expect(button).toBeInViewport();
	const hasFocusIndicator = await button.evaluate((element) => {
		const style = getComputedStyle(element);
		const outline = style.outlineStyle !== 'none' && style.outlineWidth !== '0px';
		const shadow = style.boxShadow !== 'none';
		return outline || shadow;
	});
	expect(hasFocusIndicator).toBe(true);
	await keyboard.press('Enter');
}

test.describe('demo', () => {
	test.use({ baseURL: demoURL });

	test('approves the tenant turnover example', async ({ page }) => {
		await page.goto('/demo?beispiel=mieterwechsel');
		const start = page.getByRole('button', { name: 'Demo starten' });
		await audit(page, start);
		// Trial-clicking moves Blink/WebKit's sequential focus starting point past the button.
		await page.locator('#main-content').focus();
		await submit(start);
		await expect(page).toHaveURL(/\/betriebskosten\/abrechnungen\/[^/]+$/);
		const lease = page
			.getByRole('region', { name: /Mietvertrag/ })
			.filter({ hasText: 'Petra Schulz' });
		await expect(lease).toContainText(/73,27\s*€/);
		const approve = page.getByRole('button', { name: /^Freigeben: 4 Mietverträge/ });
		await audit(page, approve);
		const address = page.getByRole('checkbox', {
			name: /Ich bestätige die Anschrift.*Petra Schulz/
		});
		if (await address.isVisible()) await address.check();
		page.once('dialog', (dialog) => dialog.accept());
		await approve.click();
		await expect(lease.getByRole('link', { name: /PDF/ })).toBeVisible();
		await expect(page.getByRole('button', { name: 'Korrektur erstellen' })).toBeVisible();
	});

	test('matches the suggested rent to the correct lease', async ({ page }) => {
		const demo = await page.request.post('/demo', {
			headers: { origin: demoURL, accept: 'text/html' },
			form: {}
		});
		expect(demo.ok()).toBe(true);
		await page.goto('/bank');
		await ready(page);
		const row = page
			.getByRole('list', { name: 'Umsätze' })
			.getByRole('listitem')
			.filter({ hasText: /Miete \d{4}-\d{2} Lindenstr\. 12 EG links/ });
		const purpose = await row.getByText(/^Miete \d{4}-\d{2}/).innerText();
		const review = row.getByText(/^Zuordnung prüfen/);
		if (await review.isVisible()) await review.click();
		const lease = row.getByRole('combobox', { name: 'Mietvertrag', exact: true });
		await expect(lease.locator('option:checked')).toContainText('Schmidt (Vorschlag)');
		const assign = row.getByRole('button', { name: 'Zuordnen', exact: true });
		await audit(page, page.getByRole('combobox', { name: 'Konto', exact: true }), lease, assign);
		await lease.focus();
		await submit(assign);
		await expect(row).toHaveCount(0);
		await page.getByRole('link', { name: 'Zugeordnet', exact: true }).click();
		const matched = page
			.getByRole('list', { name: 'Umsätze' })
			.getByRole('listitem')
			.filter({ hasText: purpose });
		await expect(matched.getByRole('list')).toContainText('Wohnung EG links');
	});
});

test('a signed-out tenant receives the reply to their statement question', async ({
	page,
	browser,
	baseURL
}, testInfo) => {
	const { id } = JSON.parse(readFileSync(ownerFile, 'utf8')) as { id: string };
	await signInAs(page.context(), id, baseURL!);
	const deliveredOn = today();
	const year = Number(deliveredOn.slice(0, 4)) - 1;
	const periodStart = `${year}-01-01`;
	const { propertyId, leaseId } = await seedLease(page.request, {
		lease: { startDate: periodStart }
	});
	const headers = { origin: baseURL!, accept: 'text/html' };
	const draft = await page.request.post('/betriebskosten?/create', {
		headers,
		form: { propertyId, periodStart, periodEnd: `${year}-12-31` }
	});
	expect(draft.url()).toContain('/betriebskosten/abrechnungen/');
	const approved = await page.request.post(`${draft.url()}?/approve`, {
		headers,
		form: { emptyConfirmed: 'on', note: 'Keine Kosten im Abrechnungszeitraum.' }
	});
	expect(approved.ok()).toBe(true);
	const delivered = await page.request.post(`${draft.url()}?/deliver`, {
		headers,
		form: { leaseId, deliveredOn }
	});
	expect(delivered.ok()).toBe(true);

	await page.goto(`/vertraege/${leaseId}/mieterportal`);
	await ready(page);
	await page.getByRole('button', { name: 'Link erstellen' }).click();
	const { viewport, colorScheme, hasTouch, isMobile, locale, timezoneId, extraHTTPHeaders } =
		testInfo.project.use;
	const tenantContext = await browser.newContext({
		viewport,
		colorScheme,
		hasTouch,
		isMobile,
		locale,
		timezoneId,
		extraHTTPHeaders
	});
	try {
		const tenant = await tenantContext.newPage();
		await tenant.goto(await page.getByLabel('Link zum Mieterportal').inputValue());
		await tenant.getByRole('link', { name: `Betriebskostenabrechnung ${year}` }).click();
		const question = 'Fielen in diesem Jahr keine Kosten an?';
		const reply = 'Für dieses Jahr hat der Eigentümer alle Kosten übernommen.';
		const message = tenant.getByLabel('Ihre Nachricht');
		const send = tenant.getByRole('button', { name: 'Anliegen senden' });
		await audit(tenant, message, send);
		await tenant.getByLabel('Ihr Name').fill('Erika Muster');
		await message.fill(question);
		await submit(send);
		await expect(tenant.getByText(/Ihr Anliegen ist eingegangen/)).toBeVisible();

		await page.reload();
		await expect(page.getByText(question)).toBeVisible();
		const answer = page.getByLabel('Antwort im Mieterportal');
		const publish = page.getByRole('button', { name: 'Antwort veröffentlichen' });
		await audit(page, answer, publish);
		await answer.fill(reply);
		await submit(publish);
		await expect(page.getByText('beantwortet', { exact: true })).toBeVisible();
		await tenant.reload();
		await expect(tenant.getByText(reply)).toBeVisible();
	} finally {
		await tenantContext.close();
	}
});
