import { expect, test } from '@playwright/test';
import { today } from '../src/lib/dates';
import { seedLease, seedRows } from './seed';

test('a visit is filed against one device and only the plan repeats', async ({ page }) => {
	const { propertyId, unitId } = await seedLease(page.request, { property: { state: 'BE' } });
	const {
		ids: [provider]
	} = await seedRows(page.request, 'serviceProviders', [{ name: 'Prüfdienst Fichte' }]);
	const path = '/objekte/' + propertyId + '/wartung';
	const year = Number(today().slice(0, 4)) + 1;
	await page.goto('/objekte/' + propertyId);
	const tabs = page.getByRole('navigation', { name: 'Bereiche' });
	await tabs.getByText('Mehr', { exact: true }).click();
	await tabs.getByRole('link', { name: /^Wartung/ }).click();
	await page.getByRole('link', { name: 'Gerät anlegen' }).click();
	const dialog = page.getByRole('dialog', { name: 'Gerät anlegen' });
	await dialog.getByLabel('Geräteart').selectOption('smoke_alarm');
	await expect(dialog).toContainText('Berlin (§ 48 BauO Bln)');
	await dialog.getByLabel('Bezeichnung').fill('Melder Flur');
	await dialog.getByLabel('Einheit').selectOption(unitId);
	await dialog.getByLabel('Seriennummer').fill('F-127');
	await dialog.getByLabel('Fällig am').fill(year + '-01-31');
	await dialog.getByLabel('Wiederholen').selectOption('12');
	await dialog.getByLabel('Dienstleister').selectOption(provider);
	await dialog.getByRole('button', { name: 'Gerät anlegen' }).click();
	const list = page.getByRole('list', { name: 'Geräte und Anlagen' });
	await expect(list).toContainText('31.01.' + year);
	await list.getByRole('link', { name: 'Auftrag & Protokoll' }).click();
	const report = page.getByRole('dialog', { name: 'Auftrag & Protokoll' });
	await expect(report.getByLabel('Dienstleister')).toHaveValue(provider);
	await report.getByText('Auftragstext zum Kopieren').click();
	await expect(report.getByLabel('Auftragstext')).toHaveValue(/F-127/);
	await report.getByLabel('Beauftragt am').fill('2025-01-03');
	await report.getByLabel('Ausgeführt am').fill('2025-01-08');
	await report.getByLabel('Ergebnis').fill('Funktion geprüft');
	await report.getByRole('button', { name: 'Speichern' }).click();
	await expect(list).toContainText('Funktion geprüft');
	await list.getByRole('link', { name: 'Nachweis hochladen' }).click();
	await page.getByLabel('Datei', { exact: true }).setInputFiles({
		name: 'Prüfbericht.pdf',
		mimeType: 'application/pdf',
		buffer: Buffer.from('%PDF-1.4 Test')
	});
	await page.getByRole('button', { name: 'Hochladen' }).click();
	await expect(list.getByRole('link', { name: 'Prüfbericht.pdf' })).toBeVisible();
	await list.getByRole('button', { name: 'Erledigen' }).click();
	await expect(list).toContainText('31.01.' + (year + 1));
	await expect(list.getByText('Funktion geprüft')).toBeHidden();
	await list.getByText('Verlauf (1)').click();
	await expect(list.getByText('Funktion geprüft')).toBeVisible();
	await expect(list.getByRole('link', { name: 'Prüfbericht.pdf' })).toHaveCount(1);
	await list.getByRole('link', { name: 'Terminvergabe' }).click();
	await expect(page.getByLabel('Titel', { exact: true })).toHaveValue('Wartung');
	await expect(page.getByLabel('Objekt (optional)')).toHaveValue(propertyId);
	await page.setViewportSize({ width: 360, height: 800 });
	await page.goto(path);
	await list.getByText('Verlauf (1)').click();
	await expect(list.getByText('Funktion geprüft')).toBeVisible();
	expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);
	await list.getByRole('button', { name: 'Wieder öffnen' }).click();
	await expect(list.getByText('Verlauf (1)')).toHaveCount(0);
	await expect(list.getByText('Funktion geprüft')).toBeVisible();

	// Removing a replaced device must leave its inspection record readable in the task.
	const task = await list.getByRole('link', { name: 'Aufgabe & Kosten' }).getAttribute('href');
	await list.getByRole('link', { name: 'Gerät bearbeiten' }).click();
	page.once('dialog', (confirm) => confirm.accept());
	await page
		.getByRole('dialog', { name: 'Gerät bearbeiten' })
		.getByRole('button', { name: 'Löschen' })
		.click();
	await expect(page.getByText('Noch keine Geräte erfasst')).toBeVisible();
	await page.goto(task!);
	const archived = page.getByRole('dialog', { name: 'Aufgabe bearbeiten' });
	await expect(archived).toContainText('Ausgeführt am 08.01.2025');
	await expect(archived).toContainText('Funktion geprüft');

	// Verify the property link in the document archive and leave the shared account clean
	// for the export and restore tests, which upload a single document of their own.
	await page.setViewportSize({ width: 1280, height: 800 });
	await page.goto('/dokumente');
	const name = 'Prüfbericht.pdf';
	const row = page.getByRole('row').filter({ hasText: name });
	await expect(row.getByRole('link', { name: /Testhaus/ })).toHaveAttribute(
		'href',
		'/objekte/' + propertyId
	);
	await row.getByRole('link', { name, exact: true }).click();
	page.once('dialog', (confirm) => confirm.accept());
	await page.getByRole('dialog', { name }).getByRole('button', { name: 'Löschen' }).click();
	await expect(row).toHaveCount(0);
});
