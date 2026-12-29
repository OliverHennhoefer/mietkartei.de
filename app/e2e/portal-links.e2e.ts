import { expect, test } from '@playwright/test';
import { seedLease, seedRows } from './seed';

test('an expired portal keeps the old link revocable and offers no new link', async ({
	page,
	baseURL
}) => {
	const { leaseId } = await seedLease(page.request, {
		lease: { startDate: '2020-01-01', endDate: '2021-07-15' }
	});
	await seedRows(page.request, 'tenantPortals', [
		{ leaseId, tokenHash: crypto.randomUUID(), createdAt: '2021-04-12T10:00:00Z' }
	]);
	const path = `/vertraege/${leaseId}/mieterportal`;
	await page.setViewportSize({ width: 360, height: 800 });
	await page.goto(path);
	await expect(
		page.getByText(/Zugangsfrist für das Mieterportal endete am 15\.07\.2022/)
	).toBeVisible();
	await expect(page.getByText(/Termin zur Belegeinsicht/)).toBeVisible();
	await expect(page.getByText(/Änderst du das Vertragsende, können deine Antworten/)).toBeVisible();
	await expect(page.getByText('Der Link vom 12.04.2021 ist abgelaufen.')).toBeVisible();
	await expect(page.getByText(/Mit „Link sperren“ verhinderst du das/)).toBeVisible();
	const create = page.getByRole('button', { name: /Link erstellen/ });
	await expect(create).toHaveCount(0);
	const stale = await page.request.post(`${path}?/link`, {
		headers: { origin: baseURL!, accept: 'text/html' },
		form: {}
	});
	expect(stale.status()).toBe(409);
	expect(await stale.text()).not.toContain('QR-Code des Links');
	await page.getByRole('button', { name: 'Link sperren' }).click();
	await expect(page.getByText('Der Link ist gesperrt.')).toBeVisible();
	await expect(create).toHaveCount(0);
	await expect(page.getByRole('button', { name: 'Link sperren' })).toHaveCount(0);
	await expect(page.getByLabel('Link zum Mieterportal')).toHaveCount(0);
});

test('only the link actually copied gets a confirmation, even when a write completes late', async ({
	page
}) => {
	const { leaseId } = await seedLease(page.request);
	await page.goto(`/vertraege/${leaseId}/mieterportal`);
	await page.locator('#svelte-announcer').waitFor({ state: 'attached' });
	// Keep the secret in the page. Only the comparison result reaches the test runner.
	await page.evaluate(() => {
		let text = '';
		Object.defineProperty(navigator, 'clipboard', {
			value: {
				writeText: async (url: string) => {
					text = url;
				},
				readText: async () => text
			}
		});
	});
	const matchesClipboard = () =>
		page
			.getByLabel('Link zum Mieterportal')
			.evaluate(
				async (field: HTMLInputElement) => field.value === (await navigator.clipboard.readText())
			);
	const create = page.getByRole('button', { name: 'Link erstellen', exact: true });
	const replace = page.getByRole('button', { name: 'Neuen Link erstellen' });
	const copy = page.getByRole('button', { name: 'Link kopieren' });
	const copied = page.getByRole('button', { name: 'Kopiert' });
	const revoke = page.getByRole('button', { name: 'Link sperren' });
	await create.click();
	await copy.click();
	await expect(copied).toBeVisible();
	expect(await matchesClipboard()).toBe(true);
	await replace.click();
	await expect(copy).toBeEnabled();
	expect(await matchesClipboard()).toBe(false);

	await page.evaluate(() => {
		navigator.clipboard.writeText = () =>
			new Promise<void>((resolve) => {
				document.addEventListener('finish-copy', () => resolve(), { once: true });
			});
	});
	await copy.click();
	await expect(copy).toBeDisabled();
	await replace.click();
	await expect(copy).toBeEnabled();
	await page.evaluate(() => document.dispatchEvent(new Event('finish-copy')));
	await expect(copy).toBeEnabled();
	await expect(copied).toHaveCount(0);
	await revoke.click();
	await expect(create).toBeVisible();
});

test('a missing clipboard selects the link for manual copying and revocation clears the hint', async ({
	page
}) => {
	const { leaseId } = await seedLease(page.request);
	await page.goto(`/vertraege/${leaseId}/mieterportal`);
	await page.locator('#svelte-announcer').waitFor({ state: 'attached' });
	await page.evaluate(() => {
		Object.defineProperty(navigator, 'clipboard', { value: undefined });
	});
	const create = page.getByRole('button', { name: 'Link erstellen', exact: true });
	const revoke = page.getByRole('button', { name: 'Link sperren' });
	const copy = page.getByRole('button', { name: 'Link kopieren' });
	const help = page.getByRole('alert').filter({ hasText: 'Kopiere den markierten Link' });
	await create.click();
	await copy.click();
	await expect(help).toBeVisible();
	expect(
		await page
			.getByLabel('Link zum Mieterportal')
			.evaluate(
				(field: HTMLInputElement) =>
					document.activeElement === field &&
					field.selectionStart === 0 &&
					field.selectionEnd === field.value.length
			)
	).toBe(true);
	await revoke.click();
	await create.click();
	await expect(copy).toBeEnabled();
	await expect(help).toHaveCount(0);
	await revoke.click();
	await expect(create).toBeVisible();
});
