import { expect, test } from '@playwright/test';
import { PDFDocument } from 'pdf-lib';
import { seedLease } from './seed';

test('reviews a WEG PDF in the browser, then saves one original and only the selected Beleg', async ({
	page
}) => {
	const { propertyId } = await seedLease(page.request, {
		property: { kind: 'condominium', ownershipShare: 85, ownershipShareTotal: 1000 },
		lease: { startDate: '2025-01-01' }
	});
	const base = '/objekte/' + propertyId + '/hausgeld';
	await page.goto(base);
	await page.getByRole('link', { name: 'WEG-Abrechnung importieren' }).click();
	await page.waitForLoadState('networkidle');
	const input = page.locator('input[type=file]');
	const doc = await PDFDocument.create();
	const first = doc.addPage();
	const upload = async () =>
		input.setInputFiles({
			name: 'Abrechnung.pdf',
			mimeType: 'application/pdf',
			buffer: Buffer.from(await doc.save())
		});
	await upload();
	await expect(page.getByRole('alert')).toContainText('Texterkennung');
	first.drawText('Abrechnungszeitraum 01.01.2025 - 31.12.2025', { x: 40, y: 740, size: 12 });
	first.drawText('Gebäudeversicherung', { x: 40, y: 690, size: 12 });
	first.drawText('4.200,00', { x: 230, y: 690, size: 12 });
	first.drawText('357,00', { x: 440, y: 690, size: 12 });
	first.drawText('Hausreinigung 420,00 EUR', { x: 40, y: 660, size: 12 });
	const second = doc.addPage();
	second.drawText(
		'Verwaltervergütung 360,00 EUR\nErhaltungsrücklage 900,00 EUR\nHeizkosten 1.240,00 EUR\nSumme umlagefähige Kosten 2.017,00 EUR\nHausgeld laut Wirtschaftsplan 3.500,00 EUR\nGuthaben 223,00 EUR',
		{ x: 40, y: 720, size: 12, lineHeight: 20 }
	);
	doc
		.addPage()
		.drawText('Einzelabrechnung Stellplatz · Hauswart 57,00 EUR', { x: 40, y: 720, size: 12 });
	await upload();
	await expect(page.getByLabel('Wirtschaftsjahr von')).toHaveValue('2025-01-01');
	await page.getByLabel('Bis Seite').selectOption({ label: '2' });
	await page.getByRole('button', { name: 'Seiten auswerten' }).click();
	await expect(page.getByLabel('Wirtschaftsjahr bis')).toHaveValue('2025-12-31');
	await expect(page.locator('dl.details')).toContainText('Kosten gesamt 3.277,00 €');
	await expect(page.locator('dl.details')).toContainText('Guthaben 223,00 €');
	await expect(page.getByText(/Mit der Messdienstabrechnung/)).toBeVisible();
	await page.getByRole('button', { name: 'Position 3 auf Seite 2 prüfen' }).click();
	const preview = page.getByRole('dialog', { name: 'Fundstelle im Original' });
	await expect(preview).toContainText('Verwaltervergütung');
	await expect(preview.locator('canvas')).toBeVisible();
	await expect(preview.getByRole('status')).toHaveCount(0);
	await page.keyboard.press('Escape');
	const cost = page.getByRole('group', { name: 'Position 1', exact: true });
	await cost.getByLabel('Beleg anlegen').check();
	await expect(cost.getByLabel('Gesamtkosten der WEG in €')).toHaveValue('4.200,00');
	await expect(cost.getByLabel('Anteil der Wohnung')).toHaveValue('85');
	await expect(cost.getByText('Der Schlüssel ergibt 357,00 € für die Wohnung.')).toBeVisible();
	await page.setViewportSize({ width: 375, height: 812 });
	await expect(cost.getByLabel('Kostenart')).toBeVisible();
	expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);
	await page.setViewportSize({ width: 1280, height: 820 });
	await cost.getByLabel('Dein Anteil in €').fill('350,00');
	await expect(page.getByText(/Kontrollsumme umlagefähig weicht um 7,00/)).toBeVisible();
	await cost.getByLabel('Dein Anteil in €').fill('357,00');
	const submit = page.getByRole('button', { name: 'Abrechnung übernehmen' });
	await expect(submit).toBeDisabled();
	await page.getByLabel('Ich habe Zeitraum').check();
	await submit.click();
	await expect(page).toHaveURL(new RegExp(base + '/[a-f0-9-]{36}$'));
	const lines = page.getByRole('table', { name: 'Importierte Positionen' });
	await expect(lines.getByRole('link', { name: 'Zum Beleg' })).toHaveCount(1);
	await expect(lines).toContainText('Verwaltervergütung');
	const url = await page.getByRole('link', { name: 'Original-PDF' }).getAttribute('href');
	expect((await page.request.get(url!)).headers()['content-type']).toBe('application/pdf');
	await lines.getByRole('link', { name: 'Zum Beleg' }).click();
	await expect(page.getByRole('link', { name: 'Original-PDF, Seite 1' })).toHaveAttribute(
		'href',
		/#page=1$/
	);
	await page.getByRole('link', { name: 'Hausgeldabrechnung', exact: true }).click();
	await page.getByRole('link', { name: 'Nebenkostenabrechnung vorbereiten' }).click();
	await expect(page.getByLabel('Objekt')).toHaveValue(propertyId);
	await expect(page.getByLabel('Zeitraum von')).toHaveValue('2025-01-01');
	await expect(page.getByLabel('Zeitraum bis')).toHaveValue('2025-12-31');
	await page.getByRole('button', { name: 'Entwurf erstellen' }).click();
	await expect(page).toHaveURL(/\/betriebskosten\/abrechnungen\/[a-f0-9-]{36}$/);
	const lease = page.getByRole('region', { name: /^Mietvertrag / });
	await expect(lease).toContainText('Gesamt 4.200,00 € · MEA 85 von 1.000 · Anteil 357,00 €');
	await expect(lease).not.toContainText('Verwaltervergütung');
	await page.goto(base);
	const statement = page.getByRole('list', { name: 'Hausgeldabrechnungen' });
	await expect(statement).toContainText('als Belege erfasst 357,00 €');
	await expect(statement).toContainText('Guthaben 223,00 € (laut Verwalter)');
});
