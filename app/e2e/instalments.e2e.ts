import { test, expect } from '@playwright/test';
import {
	addDays,
	addMonthsToMonth,
	firstOfMonth,
	lastOfMonth,
	monthOf,
	today
} from '../src/lib/dates';
import { seedLease } from './seed';

for (const javaScriptEnabled of [true, false]) {
	test.describe(javaScriptEnabled ? 'enhanced instalments' : 'native instalment forms', () => {
		test.use({ javaScriptEnabled, viewport: { width: 390, height: 844 } });
		test('records an agreed schedule, displays only the due rate, then keeps history', async ({
			page
		}) => {
			const date = today();
			const month = addMonthsToMonth(monthOf(date), -1);
			const { leaseId } = await seedLease(page.request, {
				lease: { startDate: firstOfMonth(month), endDate: lastOfMonth(month) }
			});
			await page.goto(`/vertraege/${leaseId}/mietkonto`);
			if (javaScriptEnabled) await page.locator('#svelte-announcer').waitFor({ state: 'attached' });
			const open = page.getByRole('table', { name: 'Offene Posten' });
			await expect(open).toContainText('800,00 €');
			await page.getByText('Ratenvereinbarung erfassen', { exact: true }).click();
			const form = page.getByRole('form', { name: 'Ratenvereinbarung erfassen' });
			await form.getByLabel('1. Rate fällig am').fill(date);
			await form.getByLabel('1. Rate in €').fill('320,01');
			await form.getByLabel('2. Rate fällig am').fill(addDays(date, 21));
			await form.getByLabel('2. Rate in €').fill('480,00');
			await form.getByRole('checkbox').check();
			await form.getByRole('button', { name: 'Vereinbarung speichern' }).click();
			await expect(page.getByText(/Die Raten ergeben/)).toBeVisible();
			await expect(form.getByLabel('1. Rate in €')).toHaveValue('320,01');
			await form.getByLabel('2. Rate in €').fill('479,99');
			await form.getByRole('checkbox').check();
			await form.getByRole('button', { name: 'Vereinbarung speichern' }).click();
			await expect(page.getByText('Ratenvereinbarung erfasst.', { exact: true })).toBeVisible();
			await expect(open).toContainText('Rate 1/2');
			await expect(open).toContainText('320,01 €');
			await expect(open).not.toContainText('479,99 €');
			await expect(page.locator('.balance strong')).toContainText('800,00 €');
			await page.getByText('Vereinbarung beenden', { exact: true }).click();
			await page.getByLabel(/Die Vereinbarung ist erfüllt/).check();
			await page.getByRole('button', { name: 'Ende bestätigen' }).click();
			await expect(page.getByText('Ratenvereinbarung beendet.', { exact: true })).toBeVisible();
			await expect(open).toContainText('479,99 €');
			await expect(page.locator('summary').filter({ hasText: 'beendet am' })).toBeVisible();
			expect(
				await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)
			).toBe(true);
		});
	});
}
