import { test, expect } from '@playwright/test';
import {
	addDays,
	addMonthsToMonth,
	firstOfMonth,
	lastOfMonth,
	monthOf,
	today
} from '../src/lib/dates';
import { seedLease, seedRows } from './seed';

for (const javaScriptEnabled of [true, false]) {
	test.describe(javaScriptEnabled ? 'enhanced instalments' : 'native instalment forms', () => {
		test.use({ javaScriptEnabled, viewport: { width: 390, height: 844 } });
		test('records an agreed schedule, displays only the due rate, then keeps history', async ({
			page
		}) => {
			const date = today();
			const month = addMonthsToMonth(monthOf(date), -1);
			const { leaseId, tenantId } = await seedLease(page.request, {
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
			await page.goto(`/mieter/${tenantId}`);
			const contracts = page.getByRole('list', { name: 'Mietverträge' });
			const finances = page.getByLabel('Finanzen');
			for (const section of [contracts, finances]) {
				await expect(section).toContainText('−800,00 € offen · Rückstand 320,01 €');
			}
			await page.goto(`/vertraege/${leaseId}/mietkonto`);
			await page.getByText('Vereinbarung beenden', { exact: true }).click();
			await page.getByLabel(/Die Vereinbarung ist erfüllt/).check();
			await page.getByRole('button', { name: 'Ende bestätigen' }).click();
			await expect(page.getByText('Ratenvereinbarung beendet.', { exact: true })).toBeVisible();
			await expect(open).toContainText('479,99 €');
			await expect(page.locator('summary').filter({ hasText: 'beendet am' })).toBeVisible();
			expect(
				await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)
			).toBe(true);
			await page.goto(`/mieter/${tenantId}`);
			for (const section of [contracts, finances]) {
				await expect(section).toContainText('−800,00 € Rückstand');
			}
		});
	});
}

test('links provisional zero arrears to the affected ledger from every summary', async ({
	page
}) => {
	const date = today();
	const month = addMonthsToMonth(monthOf(date), -1);
	const name = `Ratenhaus ${crypto.randomUUID().slice(0, 6)}`;
	const { leaseId, tenantId, propertyId } = await seedLease(page.request, {
		property: {
			name,
			latitude: 52.5321,
			longitude: 13.3849,
			geocodedAddress: 'Lindenstraße 4, 10115 Berlin'
		},
		lease: { startDate: firstOfMonth(month), endDate: lastOfMonth(month) }
	});
	// The original rent was replaced after the agreement. Its disputed amount is absent
	// from today's arrears, while the booked balance still contains the full rent.
	await seedRows(page.request, 'instalmentAgreements', [
		{
			leaseId,
			chargeId: crypto.randomUUID(),
			rentMonth: month,
			chargeDueDate: addDays(firstOfMonth(month), 4),
			chargeAmount: 80000,
			designatedAtStart: 0,
			amount: 80000,
			startDate: date,
			terms: [
				{ dueDate: date, amount: 30000 },
				{ dueDate: addDays(date, 15), amount: 50000 }
			]
		}
	]);
	const href = `/vertraege/${leaseId}/mietkonto#ratenvereinbarung`;
	const review = page.locator(`a[href="${href}"]`);
	await page.goto('/aufgaben');
	await expect(review).toContainText('Ratenvereinbarung prüfen');
	await expect(page.getByRole('listitem').filter({ has: review })).toContainText(
		'Vorläufiger Rückstand 0,00 €'
	);
	await page.goto('/mieter');
	const row = page.getByRole('row').filter({ has: review });
	await expect(row).toContainText('Rückstand vorläufig');
	await expect(row).not.toContainText('ausgeglichen');
	await page.goto(`/mieter/${tenantId}`);
	await expect(page.getByLabel('Auf einen Blick')).toContainText('Vorläufiger Rückstand');
	await expect(page.getByLabel('Finanzen')).toContainText('Rückstand vorläufig');
	await expect(page.locator('main')).not.toContainText(/ausgeglichen|noch nicht fällig/);
	await expect(
		page.getByRole('list', { name: 'Mietverträge' }).locator(`a[href="${href}"]`)
	).toBeVisible();
	await page.goto(`/vertraege/${leaseId}`);
	await expect(page.getByLabel('Saldo')).toContainText('vorläufig');
	await expect(review).toBeVisible();
	await page.goto(`/vertraege/${leaseId}/mieterwechsel`);
	await expect(page.getByRole('list', { name: 'Schlussabrechnung' })).toContainText('vorläufig');
	await expect(review).toBeVisible();
	await page.goto(`/auswertung?objekt=${propertyId}`);
	await expect(review).toContainText('Vorläufige Rückstände heute');
	await expect(review.locator('.value')).toHaveText(/0,00\s€/);
	await expect(review).not.toContainText('ausgeglichen');
	await page.goto(`/auswertung/mieteinnahmen?objekt=${propertyId}`);
	await expect(review).toContainText('Vorläufiger Rückstand 0,00 €');

	await page.goto('/objekte');
	await page.locator('#svelte-announcer').waitFor({ state: 'attached' });
	await page.getByRole('button', { name: `${name} auf der Karte zeigen` }).click();
	await page.locator('.street-map-dot.selected.attention').press('Enter');
	await expect(page.locator('.street-map-popup section').filter({ has: review })).toContainText(
		'Vorläufiger Rückstand 0,00 €'
	);
	await review.click();
	await expect(page.locator('#ratenvereinbarung')).toContainText('Ratenvereinbarung prüfen');
	await page.getByText('Vereinbarung beenden', { exact: true }).click();
	await page.getByLabel(/Die Vereinbarung ist erfüllt/).check();
	await page.getByRole('button', { name: 'Ende bestätigen' }).click();
	await expect(page.getByText('Ratenvereinbarung beendet.', { exact: true })).toBeVisible();
	await page.goto('/aufgaben');
	await expect(review).toHaveCount(0);
	await page.goto(`/auswertung?objekt=${propertyId}`);
	await expect(review).toHaveCount(0);
});
