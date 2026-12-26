import { expect, test } from '@playwright/test';
import {
	addDays,
	addMonthsToMonth,
	firstOfMonth,
	lastOfMonth,
	monthOf,
	today
} from '../src/lib/dates';
import { seedLease, seedRows } from './seed';

test('previews partial rent payments, discards the draft and opens just one transfer for booking', async ({
	page
}) => {
	const name = `Banktest-${crypto.randomUUID().slice(0, 8)}`;
	const month = addMonthsToMonth(monthOf(today()), -1);
	const { leaseId } = await seedLease(page.request, {
		tenant: { lastName: name },
		lease: { startDate: firstOfMonth(month), endDate: lastOfMonth(month) }
	});
	const {
		ids: [bankAccountId]
	} = await seedRows(page.request, 'bankAccounts', [
		{ name, iban: 'DE91100000001234567895', holder: 'Vermieter' }
	]);
	const {
		ids: [first]
	} = await seedRows(
		page.request,
		'bankTransactions',
		[50000, 30000].map((amount) => ({
			bankAccountId,
			amount,
			bookingDate: today(),
			counterpartName: name,
			purpose: 'Teilzahlung',
			fingerprint: name + amount
		}))
	);

	await page.goto(`/vertraege/${leaseId}/mietkonto#zahlungserinnerung`);
	await page.getByRole('note').getByRole('link', { name: 'Bankeingänge prüfen' }).click();
	const dialog = page.getByRole('dialog', { name: 'Bankeingänge prüfen' });
	await expect(dialog).toContainText(name);
	// This lease has ended, but its outstanding balance can still be paid.
	await expect(dialog.getByRole('link', { name: 'Zahlung von Hand buchen' })).toHaveAttribute(
		'href',
		`/vertraege/${leaseId}/mietkonto?neu=zahlung`
	);
	await dialog.getByRole('link', { name: 'Schließen' }).click();
	await expect(page).toHaveURL(/\/mietkonto\?filter=rueckstaende$/);

	await page.goto('/mietkonto?filter=alle');
	const row = page.getByRole('row').filter({ hasText: name });
	const check = row.getByRole('link', { name: /2\sBankeingänge prüfen/ });
	await check.click();
	await expect(dialog).toContainText('Vorschlag: Name des Mieters im Text');
	const draft = dialog.locator('dt').filter({ hasText: 'Saldo im Entwurf' }).locator('+ dd');
	await dialog.getByRole('checkbox', { name: /500,00/ }).check();
	await expect(draft).toContainText('−300,00');
	await expect(dialog.locator('dt:has-text("Heute noch fällig") + dd')).toContainText('300,00');
	await dialog.getByRole('checkbox', { name: /300,00/ }).check();
	await expect(draft).toContainText('ausgeglichen');
	await dialog.getByRole('button', { name: 'Entwurf verwerfen' }).click();
	await expect(dialog.getByRole('checkbox', { checked: true })).toHaveCount(0);
	await expect(draft).toHaveCount(0);
	await dialog.getByRole('link', { name: 'Schließen' }).click();
	await expect(page).toHaveURL(/\/mietkonto\?filter=alle$/);
	await expect(row).toContainText('−800,00');

	await page.setViewportSize({ width: 360, height: 720 });
	await check.click();
	await expect(dialog.getByRole('checkbox', { checked: true })).toHaveCount(0);
	const transfer = dialog.locator(`a[href="/bank?umsatz=${first}"]`);
	await expect(transfer).toHaveAttribute('data-sveltekit-preload-data', 'false');
	await transfer.click();
	await expect(page.locator('select[name="leaseId"]')).toHaveValue(leaseId);
	await page.getByRole('button', { name: 'Zuordnen' }).click();
	await expect(page.getByRole('button', { name: 'Zuordnung aufheben' })).toBeVisible();
	await page.goto('/mietkonto?filter=alle');
	await expect(row).toContainText('−300,00');
	await expect(row.getByRole('link', { name: /1\sBankeingang prüfen/ })).toBeVisible();
});

test('offers a manual payment after checking an unrelated bank suggestion', async ({ page }) => {
	const name = `Prüfen-${crypto.randomUUID().slice(0, 8)}`;
	const { leaseId } = await seedLease(page.request, {
		tenant: { lastName: name },
		lease: { startDate: firstOfMonth(monthOf(today())) }
	});
	const {
		ids: [bankAccountId]
	} = await seedRows(page.request, 'bankAccounts', [
		{ name, iban: 'DE91100000001234567896', holder: 'Vermieter' }
	]);
	await seedRows(page.request, 'bankTransactions', [
		{ bankAccountId, bookingDate: today(), amount: 5400, counterpartName: name, fingerprint: name }
	]);
	await page.goto('/mietkonto');
	const row = page.getByRole('row').filter({ hasText: name });
	await expect(row.getByRole('button', { name: /Miete ist da/ })).toHaveCount(0);
	await row.getByRole('link', { name: /Bankeingang prüfen/ }).click();
	await page.getByRole('link', { name: 'Zahlung von Hand buchen' }).click();
	await expect(page).toHaveURL(`/vertraege/${leaseId}/mietkonto?neu=zahlung`);
	await expect(page.getByRole('dialog', { name: 'Zahlung buchen' })).toBeVisible();
});

test('flags a balanced ledger with an early refund before writing a reminder', async ({ page }) => {
	const month = addMonthsToMonth(monthOf(today()), -1);
	const { leaseId } = await seedLease(page.request, {
		lease: { startDate: firstOfMonth(month), endDate: lastOfMonth(month) }
	});
	await seedRows(page.request, 'payments', [
		{ leaseId, date: lastOfMonth(month), amount: 80000 },
		{ leaseId, date: today(), amount: -654, note: 'Ausgezahltes Guthaben' }
	]);
	await seedRows(page.request, 'rentCharges', [
		{
			leaseId,
			period: month,
			kind: 'statement_balance',
			dueDate: addDays(today(), 10),
			amount: -654
		}
	]);

	await page.goto(`/vertraege/${leaseId}/mietkonto#zahlungserinnerung`);
	const note = page.getByRole('note').filter({ hasText: 'Vor dem Schreiben prüfen' });
	await expect(note).toContainText('Der Gesamtsaldo ist ausgeglichen');
	await expect(note).toContainText('vor der Fälligkeit ausgezahlt');
	await expect(note.getByRole('link')).toHaveCount(0);
	await expect(page.getByRole('table', { name: 'Offene Posten' })).toContainText('6,54');
});
