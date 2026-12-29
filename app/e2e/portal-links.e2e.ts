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
	await expect(page.getByText('Der Link vom 12.04.2021 ist abgelaufen.')).toBeVisible();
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
