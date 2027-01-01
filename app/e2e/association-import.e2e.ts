import { expect, test } from '@playwright/test';
import { PDFDocument } from 'pdf-lib';
import { seedLease, seedRows } from './seed';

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
	await expect(page.locator('input[type=file]')).toBeEnabled();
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
		'Verwaltervergütung 360,00 EUR\nErhaltungsrücklage 900,00 EUR\nHeizkosten 1.240,00 EUR\nSumme umlagefähige Kosten 2.017,00 EUR\nHausgeld laut Wirtschaftsplan 3.500,00 EUR\nWaschmarkenverkäufe 20,00-\nGuthabenzinsen 5,00\nVermietung von Gemeinschaftseigentum 75,00\nSumme Erträge 100,00\nGuthaben 323,00 EUR',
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
	await expect(page.locator('dl.details')).toContainText('Abzüglich Erträge 100,00 €');
	await expect(page.locator('dl.details')).toContainText(
		'Kosten nach Abzug der Erträge 3.177,00 €'
	);
	await expect(page.locator('dl.details')).toContainText('Guthaben 323,00 €');
	const income = page.getByRole('group', { name: 'Position 8', exact: true });
	await expect(income.getByLabel('Zuordnung')).toHaveValue('associationIncome');
	await expect(income.getByLabel('Dein Anteil in €')).toHaveValue('20,00');
	await expect(income.getByLabel('Beleg anlegen')).toHaveCount(0);
	await income.getByLabel('Zuordnung').selectOption('ignore');
	await expect(page.getByText(/Kontrollsumme Erträge weicht um 20,00/)).toBeVisible();
	await income.getByLabel('Zuordnung').selectOption('associationIncome');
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
	await page.getByRole('button', { name: 'Position 1 auf Seite 1 prüfen' }).click();
	await expect(preview.locator('mark')).toHaveText('357,00');
	const canvas = preview.locator('canvas');
	const width = () => canvas.evaluate((el) => el.getBoundingClientRect().width);
	await expect(preview.getByRole('button', { name: 'Vergrößern' })).toBeVisible();
	expect(await width()).toBeLessThan(375);
	await preview.getByRole('button', { name: 'Vergrößern' }).click();
	await expect.poll(width).toBeGreaterThan(375);
	await preview.getByRole('button', { name: 'Seitenbreite' }).click();
	await expect.poll(width).toBeLessThan(375);
	await page.keyboard.press('Escape');
	await page.setViewportSize({ width: 1280, height: 820 });
	await cost.getByLabel('Dein Anteil in €').fill('350,00');
	await expect(page.getByText(/Kontrollsumme umlagefähig weicht um 7,00/)).toBeVisible();
	await page.getByLabel('Ich habe Zeitraum').check();
	await expect(page.getByRole('button', { name: 'Abrechnung übernehmen' })).toBeDisabled();
	await cost.getByLabel('Dein Anteil in €').fill('357,00');
	const submit = page.getByRole('button', { name: 'Abrechnung übernehmen' });
	await expect(submit).toBeDisabled();
	await page.getByLabel('Ich habe Zeitraum').check();
	await submit.click();
	await expect(page).toHaveURL(new RegExp(base + '/[a-f0-9-]{36}$'));
	const lines = page.getByRole('table', { name: 'Importierte Positionen' });
	await expect(lines.getByRole('link', { name: 'Zum Beleg' })).toHaveCount(1);
	await expect(lines).toContainText('Verwaltervergütung');
	await expect(lines).toContainText('Guthabenzinsen');
	await expect(page.getByLabel('Erträge in €')).toHaveValue('100,00');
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
	await expect(lease).not.toContainText('Waschmarkenverkäufe');
	await page.goto(base);
	const statement = page.getByRole('list', { name: 'Hausgeldabrechnungen' });
	await expect(statement).toContainText('als Belege erfasst 357,00 €');
	await expect(statement).toContainText('Abzüglich Erträge 100,00 €');
	await expect(statement).toContainText('Guthaben 323,00 € (laut Verwalter)');
});

// Entirely invented. Table cells are separate PDF text items, deliberately drawn out of order.
async function example(variant: 'original' | 'correction' | 'scan' | 'multiple') {
	const pdf = await PDFDocument.create();
	const corrected = variant === 'correction';
	const pages = [
		[
			'Hausgeldabrechnung',
			'Wohnung Nr. 12',
			'Wirtschaftsjahr 01.01.2025 – 31.12.2025',
			`Umlagefähige Kosten|${corrected ? '2.027,00' : '2.017,00'} €`,
			'Nicht umlagefähige Kosten|360,00 €',
			'Soll-Hausgeld|3.200,00 €',
			`Abrechnungsspitze Nachzahlung|${corrected ? '87,00' : '77,00'} €`
		],
		[
			'Kostenart|Gesamt|Schlüssel|Ihr Anteil',
			'Gebäudeversicherung|4.200,00 €|MEA 85 / 1.000|357,00 €',
			'Hausreinigung|5.040,00 €|1 von 12 Einheiten|420,00 €',
			'Zwischensumme|777,00 €'
		],
		[
			'Zwischensumme|777,00 €',
			'Verwaltervergütung|360,00 €',
			'Zuführung zur Erhaltungsrücklage|900,00 €'
		],
		[
			'Heizkostenabrechnung Abrechnungszeitraum 01.07.2024 - 30.06.2025',
			corrected ? 'Heizkosten|1.250,00 €' : 'Heizkosten|1.240,00 €'
		],
		['§ 35a EStG', 'Hausreinigung Arbeitskosten|300,00 €']
	];
	if (variant === 'multiple') pages.push(['Wohnung Nr. 13', 'Heizkosten|2.500,00 €']);
	for (let n = 0; n < 25; n++) {
		const page = pdf.addPage([595, 842]);
		if (variant === 'scan') {
			page.drawRectangle({ x: 30, y: 600, width: 250, height: 45 });
			break;
		}
		page.drawText(`Fiktive Musterabrechnung – Seite ${n + 1}`, { x: 36, y: 40, size: 10 });
		for (const [i, row] of (pages[n] ?? []).entries()) {
			const cells = row.split('|');
			for (let j = cells.length - 1; j >= 0; j--) {
				const x = cells.length === 2 && j === 1 ? 480 : [35, 222, 320, 480][j];
				page.drawText(cells[j], { x, y: 764 - i * 32, size: 12 });
			}
		}
	}
	return {
		name: `muster-${variant}.pdf`,
		mimeType: 'application/pdf',
		buffer: Buffer.from(await pdf.save())
	};
}

test('imports an alternative column layout with a credit and a separate reserve withdrawal', async ({
	page
}) => {
	const { propertyId } = await seedLease(page.request, { property: { kind: 'condominium' } });
	await seedRows(page.request, 'associationKeys', [
		{ propertyId, name: 'MEA', nameKey: 'mea', fromYear: 2024, share: 83, total: 1000 },
		{
			propertyId,
			name: 'Wohnfläche',
			nameKey: 'wohnfläche',
			fromYear: 2025,
			share: 72.3,
			total: 900
		},
		{ propertyId, name: 'Wohnfläche', nameKey: 'wohnfläche', fromYear: 2026, share: 73, total: 910 }
	]);
	const url = `/objekte/${propertyId}/hausgeld`;
	await page.goto(url + '/importieren');
	await expect(page.locator('input[type=file]')).toBeEnabled();
	const pdf = await PDFDocument.create();
	const sheet = pdf.addPage([595, 842]);
	const rows = [
		'Einheit A-07',
		'Jahresabrechnung 2025',
		'01.07.2025 - 30.06.2026',
		'Umlegbare Kosten 125,25 EUR',
		'Nicht umlegbare Kosten 60,00 EUR',
		'Verwaltervergütung 60,00 EUR',
		'Erhaltungsrücklage 30,00 EUR',
		'Entnahme aus der Rücklage 10,00 EUR',
		'Vorauszahlungen laut Wirtschaftsplan 250,00 EUR',
		'Ihr Guthaben 34,75 EUR',
		'Kostenart Gesamtkosten Schlüssel Gesamtanteile Ihr Anteil Ihre Kosten',
		'Gartenpflege 1.500,00 € MEA 1.000,00 83,50 125,25 €'
	];
	rows.forEach((text, i) => sheet.drawText(text, { x: 40, y: 760 - i * 24, size: 11 }));
	await page.locator('input[type=file]').setInputFiles({
		name: 'guthaben.pdf',
		mimeType: 'application/pdf',
		buffer: Buffer.from(await pdf.save())
	});
	await page.getByLabel('Beleg anlegen').check();
	await expect(page.getByLabel('Wirtschaftsjahr von')).toHaveValue('2025-07-01');
	await expect(page.getByLabel('Wirtschaftsjahr bis')).toHaveValue('2026-06-30');
	await expect(page.getByLabel('Anteil der Wohnung')).toHaveValue('83,5');
	await expect(page.getByLabel('Summe des Schlüssels')).toHaveValue('1000');
	// The extracted value wins until the owner explicitly picks a template.
	await page.getByLabel('Vorlage der WEG').selectOption('mea');
	await expect(page.getByLabel('Anteil der Wohnung')).toHaveValue('83');
	await page.getByLabel('Anteil der Wohnung').fill('83,5');
	await page.getByText(/^Abweichender Schlüssel laut Mietvertrag/).click();
	await page.getByLabel('Vorlage für den Mietvertrag').selectOption('wohnfläche');
	await expect(page.getByLabel('Wohnungsanteil laut Mietvertrag')).toHaveValue('72,3');
	await page.getByLabel('Summe des vereinbarten Schlüssels').fill('920');
	await expect(page.locator('dl.details')).toContainText('Guthaben 34,75');
	await page.getByLabel('Ich habe Zeitraum').check();
	await page.getByRole('button', { name: 'Abrechnung übernehmen' }).click();
	await expect(page).toHaveURL(new RegExp(url + '/[a-f0-9-]{36}$'));
	await page.getByRole('link', { name: 'Zum Beleg' }).click();
	await expect(page.getByLabel('Anteil der Wohnung')).toHaveValue('83,5');
	await expect(page.getByLabel('Vereinbarter Schlüssel')).toHaveValue('Wohnfläche');
	await expect(page.getByLabel('Summe des vereinbarten Schlüssels')).toHaveValue('920');
	await page.goto(url);
	await expect(page.getByText(/als Belege erfasst.*125,25/)).toBeVisible();
});

test('checks the 25-page pilot with actual fees, labor and an open Messdienst bill, then compares a correction', async ({
	page
}) => {
	const { propertyId } = await seedLease(page.request, { property: { kind: 'condominium' } });
	await seedRows(page.request, 'expenses', [
		{
			propertyId,
			category: 'association_fee',
			amount: 310000,
			date: '2025-11-30',
			description: 'Hausgeld'
		}
	]);
	const url = '/objekte/' + propertyId + '/hausgeld';
	await page.goto(url + '/importieren');
	await expect(page.locator('input[type=file]')).toBeEnabled();
	const upload = page.locator('input[type=file]');
	await upload.setInputFiles(await example('scan'));
	await expect(page.getByText(/keinen lesbaren Text/)).toBeVisible();
	await upload.setInputFiles(await example('multiple'));
	await expect(page.getByText(/Mehrere Wohnungen/)).toBeVisible();
	await expect(page.getByRole('button', { name: 'Abrechnung übernehmen' })).toBeDisabled();
	await page.getByLabel('Bis Seite').selectOption({ label: '5' });
	await page.getByRole('button', { name: 'Seiten auswerten' }).click();
	await expect(page.getByText(/Mehrere Wohnungen/)).toHaveCount(0);
	await expect(page.getByLabel('Wirtschaftsjahr von')).toHaveValue('2025-01-01');
	await page.getByRole('link', { name: 'Abbrechen' }).click();
	await expect(page.getByText(/noch keine Hausgeldabrechnung erfasst/)).toBeVisible();
	await page.goto(url + '/importieren');
	await expect(page.locator('input[type=file]')).toBeEnabled();
	await upload.setInputFiles(await example('original'));
	const add = page.getByLabel('Beleg anlegen');
	await expect(add).toHaveCount(3);
	await add.nth(0).check();
	await add.nth(1).check();
	await page.getByRole('button', { name: 'Arbeitskosten auf Seite 5 prüfen' }).click();
	const preview = page.getByRole('dialog', { name: 'Fundstelle im Original' });
	await expect(preview).toContainText('Seite 5 von 25');
	await expect(preview).toContainText('Hausreinigung Arbeitskosten');
	await page.keyboard.press('Escape');
	await page.getByRole('button', { name: /als Arbeitskosten einsetzen/ }).click();
	await expect(page.getByLabel('Arbeitskosten in €')).toHaveValue('300,00');
	const totals = page.locator('dl.details');
	await expect(totals).toContainText('Kosten gesamt 3.277,00');
	await expect(totals).toContainText('Nachzahlung 77,00');
	await expect(totals).toContainText('Nachzahlung 177,00');
	await expect(totals).toContainText('Offen für die Nebenkosten 1.240,00');
	await page.getByLabel('Ich habe Zeitraum').check();
	await page.getByRole('button', { name: 'Abrechnung übernehmen' }).click();
	await expect(page).toHaveURL(new RegExp(url + '/[a-f0-9-]{36}$'));
	await expect(page.getByRole('link', { name: 'Zum Beleg' })).toHaveCount(2);
	await page.goto(url + '/importieren');
	await expect(page.locator('input[type=file]')).toBeEnabled();
	await upload.setInputFiles(await example('correction'));
	await expect(page.getByText(/Bisher umlagefähig/)).toContainText(/2\.017,00.*2\.027,00/);
	await page.getByLabel('Ich habe Zeitraum').check();
	await expect(page.getByRole('button', { name: 'Abrechnung übernehmen' })).toBeDisabled();
});

test('links an existing Messdienst bill, counting it once in the preview and the saved statement', async ({
	page
}) => {
	const { propertyId } = await seedLease(page.request, { property: { kind: 'condominium' } });
	// Reuse the tenant billing defaults. Adding another heating category would
	// change the first option of every subsequent Beleg form in this account.
	await page.goto('/betriebskosten/belege/neu?property=' + propertyId + '&year=2025');
	const categoryId = await page
		.getByRole('option', { name: '4 Heizung', exact: true })
		.getAttribute('value');
	const allocationKeyId = await page
		.getByRole('option', { name: /^Heizung 70\/30/ })
		.getAttribute('value');
	const {
		ids: [id]
	} = await seedRows(page.request, 'costItems', [
		{
			propertyId,
			categoryId,
			allocationKeyId,
			periodStart: '2025-01-01',
			periodEnd: '2025-12-31',
			amount: 124000,
			description: 'Messdienst 2025',
			allocable: true
		}
	]);
	const url = '/objekte/' + propertyId + '/hausgeld';
	await page.goto(url + '/importieren');
	await expect(page.locator('input[type=file]')).toBeEnabled();
	await page.locator('input[type=file]').setInputFiles(await example('original'));
	const add = page.getByLabel('Beleg anlegen', { exact: true });
	await expect(add).toHaveCount(2);
	await expect(page.getByLabel('Trotzdem neuen Beleg anlegen')).toHaveCount(1);
	await add.nth(0).check();
	await add.nth(1).check();
	const totals = page.locator('dl.details');
	await expect(totals).toContainText('Offen für die Nebenkosten 1.240,00');
	// A missing or unreadable line can also be added by hand.
	await page.getByRole('button', { name: 'Position ergänzen' }).click();
	const manual = page.getByRole('group', { name: /^Position \d+$/ }).last();
	const description = manual.getByRole('textbox', { name: /^Position \d+$/ });
	await manual.getByLabel('Dein Anteil in €').fill('1.240,00');
	await description.fill('Heizkosten');
	const existing = manual.getByLabel('Passenden Heizkostenbeleg zuordnen');
	await expect(existing).toBeVisible();
	await description.fill('Wärmelieferung');
	await manual.getByLabel('Beleg anlegen', { exact: true }).check();
	await manual.getByLabel('Kostenart').selectOption({ label: 'Heizung' });
	await existing.selectOption(id);
	await expect(totals).toContainText('Als Belege berücksichtigt 2.017,00');
	await existing.selectOption('');
	await manual.getByLabel('Trotzdem neuen Beleg anlegen').check();
	await manual.getByLabel('Kostenart').selectOption({ label: 'Grundsteuer' });
	await expect(existing).toHaveCount(0);
	await manual.getByLabel('Zuordnung').selectOption('ignore');
	await page.getByLabel('Passenden Heizkostenbeleg zuordnen').selectOption(id);
	await expect(totals).toContainText('Offen für die Nebenkosten 0,00');
	await expect(totals).toContainText('Davon als neue Belege 777,00');
	await page.getByLabel('Ich habe Zeitraum').check();
	await page.getByRole('button', { name: 'Abrechnung übernehmen' }).click();
	await expect(page).toHaveURL(new RegExp(url + '/[a-f0-9-]{36}$'));
	await expect(page.getByRole('link', { name: 'Zum Beleg' })).toHaveCount(3);
	await expect(page.locator('a[href="/betriebskosten/belege/' + id + '"]')).toHaveCount(1);
	await page.goto(url);
	await expect(page.getByText(/als Belege erfasst.*2\.017,00/)).toBeVisible();
});

test('drops the previous lease key when a PDF position is reassigned', async ({ page }) => {
	const { propertyId } = await seedLease(page.request, {
		property: { kind: 'condominium', associationManager: 'Verwaltung' }
	});
	await page.goto('/betriebskosten/belege/neu?property=' + propertyId + '&year=2024');
	const categoryId = await page
		.getByRole('option', { name: /^9 Gebäudereinigung/ })
		.getAttribute('value');
	const allocationKeyId = await page
		.getByRole('option', { name: /^Wohnfläche/ })
		.first()
		.getAttribute('value');
	await seedRows(page.request, 'costItems', [
		{
			propertyId,
			categoryId,
			allocationKeyId,
			supplier: 'Verwaltung',
			periodStart: '2024-01-01',
			periodEnd: '2024-12-31',
			description: 'Hausreinigung',
			allocable: true,
			amount: 42000,
			associationTotal: 420000,
			associationKey: 'MEA',
			associationKeyShare: 100,
			associationKeyTotal: 1000,
			agreedKey: 'Wohnfläche',
			agreedKeyShare: 200,
			agreedKeyTotal: 1000
		}
	]);
	await page.goto('/objekte/' + propertyId + '/hausgeld/importieren');
	const upload = page.locator('input[type=file]');
	await expect(upload).toBeEnabled();
	await upload.setInputFiles(await example('original'));
	const cleaning = page
		.getByRole('group', { name: /^Position \d+$/ })
		.filter({ has: page.getByLabel('Beleg anlegen', { exact: true }) })
		.nth(1);
	await expect(cleaning.getByRole('textbox', { name: /^Position \d+$/ })).toHaveValue(
		'Hausreinigung'
	);
	await cleaning.getByLabel('Beleg anlegen').check();
	const agreed = cleaning.getByLabel('Wohnungsanteil laut Mietvertrag');
	await expect(agreed).toHaveValue('200');
	await cleaning.getByRole('textbox', { name: /^Position \d+$/ }).fill('Schädlingsbekämpfung');
	await expect(agreed).toHaveValue('');
	await expect(cleaning.getByLabel('Vereinbarter Schlüssel')).toHaveValue('');
	await expect(cleaning.getByLabel('Summe des vereinbarten Schlüssels')).toHaveValue('');
});
