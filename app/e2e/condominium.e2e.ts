import { expect, test } from '@playwright/test';
import { today } from '../src/lib/dates';
import { pdfText } from './pdf-text';
import { seedLease, seedRows } from './seed';

// An Eigentumswohnung in a WEG: the property carries the Verwalter and the MEA, a Beleg the
// figures of the Hausgeldabrechnung, and the statement prints how the share came about.

test('creates an Eigentumswohnung with Verwalter and MEA', async ({ page }) => {
	const name = `ETW Lindenstraße ${crypto.randomUUID().slice(0, 6)}`;
	await page.goto('/objekte/neu');
	await page.waitForLoadState('networkidle');
	await page.getByLabel('Bezeichnung').fill(name);
	await page.getByLabel('Straße und Hausnummer').fill('Lindenstraße 4');
	await page.getByLabel('Postleitzahl').fill('10115');
	await page.getByLabel('Ort').fill('Berlin');
	await expect(page.getByLabel(/^Verwalter/)).toHaveCount(0);
	await page.getByLabel('Objektart').selectOption({ label: 'Eigentumswohnung in einer WEG' });
	await page.getByLabel(/^Verwalter/).fill('Hausverwaltung Meier');
	// A single flat has no other tenants a vacancy could shift costs to.
	await expect(page.getByLabel('Personen bei Leerstand')).toHaveCount(0);
	await page.getByLabel('MEA dieser Wohnung').fill('85');
	await page.getByLabel('MEA der ganzen WEG').fill('1000');
	await page.getByRole('button', { name: 'Objekt anlegen' }).click();

	await expect(page.getByRole('heading', { level: 1 })).toHaveText(name);
	await expect(
		page.getByText('Eigentumswohnung in einer WEG, Miteigentumsanteil 85/1.000 (8,5 %)')
	).toBeVisible();
	await expect(page.getByText('Verwalter Hausverwaltung Meier')).toBeVisible();
});

test('versions WEG keys, copies either previous receipt and clears absent fields', async ({
	page
}) => {
	const { propertyId } = await seedLease(page.request, {
		property: { kind: 'condominium', ownershipShare: 85, ownershipShareTotal: 1000 }
	});
	await page.goto('/objekte/' + propertyId + '/hausgeld');
	await page.getByRole('link', { name: 'Schlüssel der WEG' }).click();
	await page.getByRole('link', { name: 'Schlüssel anlegen' }).click();
	const dialog = page.getByRole('dialog');
	await dialog.getByLabel('Name').fill('Rauchmelder');
	await dialog.getByLabel('Gültig ab Jahr').fill('2024');
	await dialog.getByLabel('Anteil der Wohnung').fill('3');
	await dialog.getByLabel('Summe des Schlüssels').fill('240');
	await dialog.getByRole('button', { name: 'Speichern' }).click();
	await page.getByRole('link', { name: 'Neue Fassung' }).click();
	await expect(dialog.getByLabel('Gültig ab Jahr')).toHaveValue('2025');
	await dialog.getByLabel('Summe des Schlüssels').fill('250');
	await dialog.getByRole('button', { name: 'Speichern' }).click();
	await expect(page.getByRole('list', { name: 'Schlüssel der WEG' })).toContainText('3 von 250');

	const start = async (year: number) => {
		await page.goto('/betriebskosten/belege/neu?property=' + propertyId + '&year=' + year);
		await page.waitForLoadState('networkidle');
		await page
			.getByRole('combobox', { name: 'Kostenart' })
			.selectOption({ label: '17 Sonstige Betriebskosten' });
	};
	const next = page.getByRole('button', { name: 'Speichern und nächsten Beleg' });
	await start(2024);
	await page.getByLabel('Beschreibung').fill('Wartung 2024');
	await page.getByLabel('Betrag in €').fill('22,50');
	await page.getByLabel('Gesamtkosten der WEG in €').fill('1.800,00');
	await page.getByLabel('Vorlage der WEG').selectOption('rauchmelder');
	await expect(page.getByLabel('Summe des Schlüssels in der WEG')).toHaveValue('240');
	await page.getByText(/^Abweichender Schlüssel laut Mietvertrag/).click();
	await page.getByLabel('Vorlage für den Mietvertrag').selectOption('mea');
	await page.getByLabel('Wohnungsanteil laut Mietvertrag').fill('84,5');
	await next.click();
	await expect(page.getByLabel('Beschreibung')).toHaveValue('');
	await page
		.getByRole('combobox', { name: 'Kostenart' })
		.selectOption({ label: '17 Sonstige Betriebskosten' });
	await page.getByLabel('Beschreibung').fill('Miete 2024');
	await page.getByLabel('Betrag in €').fill('20,00');
	await page.getByRole('button', { name: 'Speichern', exact: true }).click();
	await expect(page.getByRole('heading', { name: 'Miete 2024' })).toBeVisible();

	await start(2025);
	const previous = page.getByLabel('Beleg aus 2024');
	const copy = page.getByRole('button', { name: 'Vom Vorjahr übernehmen' });
	await expect(previous.locator('option')).toHaveCount(2);
	await previous.selectOption({ index: 1 });
	await copy.click();
	await expect(page.getByLabel('Beschreibung')).toHaveValue('Wartung 2025');
	await expect(page.getByLabel('Gesamtkosten der WEG in €')).toHaveValue('1.800,00');
	await expect(page.getByLabel('Summe des Schlüssels in der WEG')).toHaveValue('240');
	await expect(page.getByLabel('Wohnungsanteil laut Mietvertrag')).toHaveValue('84,5');
	await previous.selectOption({ index: 0 });
	await copy.click();
	await expect(page.getByLabel('Beschreibung')).toHaveValue('Miete 2025');
	await expect(page.getByLabel('Gesamtkosten der WEG in €')).toHaveValue('');
	await expect(page.getByLabel('Schlüssel der WEG')).toHaveValue('');
	await expect(page.getByLabel('Wohnungsanteil laut Mietvertrag')).toHaveValue('');
	await previous.selectOption({ index: 1 });
	await copy.click();
	await page.getByLabel('Vorlage der WEG').selectOption('rauchmelder');
	await expect(page.getByLabel('Summe des Schlüssels in der WEG')).toHaveValue('250');
	await page.getByLabel('Betrag in €').fill('21,60');
	await next.click();
	await expect(page.getByLabel('Beschreibung')).toHaveValue('');
	await page
		.getByRole('combobox', { name: 'Kostenart' })
		.selectOption({ label: '17 Sonstige Betriebskosten' });
	await expect(previous.locator('option')).toHaveCount(2);
	await page.getByLabel('Zeitraum von').fill('2024-01-01');
	await expect(previous).toHaveCount(0);
});

for (const agreed of [false, true]) {
	const key = agreed ? 'Wohnfläche: 900' : 'MEA der WEG: 1.000';
	const share = agreed
		? 'Gesamt 4.200,00 € · Wohnfläche 72,3 von 900 · Anteil 337,40 €'
		: 'Gesamt 4.200,00 € · MEA 85 von 1.000 · Anteil 357,00 €';
	test(`prints the WEG cost and the ${agreed ? 'lease-agreed' : 'manager’s'} share on the statement`, async ({
		page
	}) => {
		const suffix = crypto.randomUUID().slice(0, 8);
		const year = Number(today().slice(0, 4)) - 1;
		const { propertyId, leaseId } = await seedLease(page.request, {
			property: { kind: 'condominium', ownershipShare: 85, ownershipShareTotal: 1000 },
			unit: { name: `Wohnung 3 ${suffix}`, floorArea: 72.3 },
			lease: { startDate: `${year}-01-01` }
		});

		if (agreed) {
			await page.goto(`/vertraege/${leaseId}/bearbeiten`);
			await page.waitForLoadState('networkidle');
			const language = page.getByLabel('Sprache für Schreiben');
			await expect(language).toHaveValue('de');
			await language.selectOption('en');
			await page.getByRole('button', { name: 'Speichern', exact: true }).click();
			await expect(page.getByText('Deutsch + Englisch', { exact: true })).toBeVisible();
		}

		// The form offers the WEG fields with the MEA of the property.
		await page.goto(`/betriebskosten/belege/neu?property=${propertyId}&year=${year}`);
		await page.waitForLoadState('networkidle');
		await page.getByRole('combobox', { name: 'Kostenart' }).selectOption({ label: '14 Hauswart' });
		await page.getByLabel('Beschreibung').fill(`Hauswart laut Hausgeldabrechnung ${suffix}`);
		await page.getByLabel('Lieferant (optional)').fill('Hausverwaltung Meier');
		await expect(page.getByLabel('Schlüssel der WEG')).toHaveValue('MEA');
		await expect(page.getByLabel('Summe des Schlüssels in der WEG')).toHaveValue('1000');
		await expect(page.getByLabel('Anteil der Wohnung')).toHaveValue('85');
		await page.getByLabel('Betrag in €').fill('357,00');
		await page.getByLabel('Gesamtkosten der WEG in €').fill('4.200,00');
		await expect(page.getByText('85/1.000 (8,5 %) von 4.200,00 € sind 357,00 €.')).toBeVisible();
		if (agreed) {
			await page.getByText(/^Abweichender Schlüssel laut Mietvertrag/).click();
			await page.getByLabel('Vereinbarter Schlüssel').fill('Wohnfläche');
			await page.getByLabel('Wohnungsanteil laut Mietvertrag').fill('72,3');
			await page.getByLabel('Summe des vereinbarten Schlüssels').fill('900');
			await expect(page.getByText('337,40 € für die Nebenkostenabrechnung')).toBeVisible();
		}
		await page.getByRole('button', { name: 'Speichern', exact: true }).click();
		await expect(page).toHaveURL(/\/betriebskosten\/belege\/[0-9a-f-]+$/);
		await expect(page.locator('dl.details')).toContainText(
			'Gesamtkosten 4.200,00 €, verteilt nach MEA; Anteil der Wohnung 85/1.000 (8,5 %)'
		);

		await page.goto('/betriebskosten?neu');
		await page.getByLabel('Objekt').selectOption({ value: propertyId });
		await page.getByLabel('Zeitraum von').fill(`${year}-01-01`);
		await page.getByLabel('Zeitraum bis').fill(`${year}-12-31`);
		await page.getByRole('button', { name: 'Entwurf erstellen' }).click();
		await expect(page).toHaveURL(/\/betriebskosten\/abrechnungen\/[0-9a-f-]{36}$/);
		const statementUrl = page.url();
		const lease = page.getByRole('region', { name: `Mietvertrag Wohnung 3 ${suffix}` });
		await expect(lease).toContainText(key);
		await expect(lease).toContainText(share);
		await expect(lease).not.toContainText('72,3 m² von 72,3 m²');

		page.once('dialog', (dialog) => dialog.accept());
		await page.getByRole('button', { name: /^Freigeben: / }).click();
		await expect(page.getByText('auf den Mietkonten gebucht')).toBeVisible();
		const response = await page.request.get(`${statementUrl}/pdf/${leaseId}`);
		expect(response.status()).toBe(200);
		const text = (await pdfText(await response.body())).replace(/\s+/g, ' ');
		expect(text).toContain('4.200,00 € WEG');
		expect(text).toContain(share);
		if (agreed) {
			expect(text).toContain('Rechtlich maßgeblich ist ausschließlich diese deutsche Fassung.');
			expect(text).toContain('Only the German version is legally binding.');
			expect(text).toContain('Total €4,200.00 · Floor area 72.3 of 900 · Share €337.40');
		} else {
			expect(text).not.toContain('English Translation');
		}
	});
}

test('reconciles a Hausgeldabrechnung against the Hausgeld paid', async ({ page }) => {
	const { propertyId } = await seedLease(page.request, {
		property: { kind: 'condominium', ownershipShare: 85, ownershipShareTotal: 1000 }
	});
	await seedRows(
		page.request,
		'expenses',
		Array.from({ length: 11 }, (_, i) => ({
			propertyId,
			date: `2025-${String(i + 1).padStart(2, '0')}-01`,
			amount: 25000,
			category: 'association_fee',
			description: 'Hausgeld'
		}))
	);

	await page.goto(`/objekte/${propertyId}`);
	await page.getByRole('link', { name: 'Hausgeld' }).click();
	await expect(page).toHaveURL(`/objekte/${propertyId}/hausgeld`);
	await page.waitForLoadState('networkidle');
	await page.getByRole('link', { name: 'Hausgeldabrechnung erfassen' }).click();
	await page.getByLabel('Wirtschaftsjahr von').fill('2025-01-01');
	await page.getByLabel('Wirtschaftsjahr bis').fill('2025-12-31');
	await page.getByLabel(/^Umlagefähige Kosten/).fill('1.800,00');
	await page.getByLabel('Nicht umlagefähige Kosten in €').fill('600,00');
	await page.getByLabel('Zuführung zur Erhaltungsrücklage in €').fill('400,00');
	await page.getByLabel('Hausgeld laut Wirtschaftsplan in €').fill('3.000,00');
	await page.getByLabel('Ergebnis laut Verwalter in € (optional)').fill('200,00');
	await page.getByLabel('Ergebnis ist').selectOption({ label: 'Guthaben' });
	await page.getByRole('button', { name: 'Hausgeldabrechnung erfassen' }).click();

	const statement = page.getByRole('list', { name: 'Hausgeldabrechnungen' }).locator(':scope > li');
	await expect(statement).toContainText('Wirtschaftsjahr 01.01.2025 – 31.12.2025');
	await expect(statement).toContainText('Kosten gesamt 2.800,00 €');
	await expect(statement).toContainText('Guthaben 200,00 € (laut Verwalter)');
	await expect(statement).toContainText('Hausgeld gezahlt 2.750,00 €');
	await expect(statement).toContainText('Nachzahlung 50,00 €');
	await expect(statement).toContainText('es fehlen 250,00 €');
	await expect(statement).toContainText('1.800,00 € fehlen noch in der Nebenkostenabrechnung');

	// A checked Hinweis is closed with its x and stays closed; "wieder anzeigen" brings it back.
	const missing = statement.getByRole('listitem').filter({ hasText: 'fehlen noch' });
	await missing.getByRole('button', { name: 'Hinweis ausblenden' }).click();
	await expect(missing).toHaveCount(0);
	await expect(statement).toContainText('Ein Hinweis ausgeblendet');
	await page.reload();
	await expect(statement).toContainText('es fehlen 250,00 €');
	await expect(missing).toHaveCount(0);
	await statement.getByRole('button', { name: 'wieder anzeigen' }).click();
	await expect(missing).toHaveCount(1);

	// A second statement for the same year is refused.
	await page.getByRole('link', { name: 'Hausgeldabrechnung erfassen' }).click();
	await page.getByLabel('Wirtschaftsjahr von').fill('2025-01-01');
	await page.getByLabel('Wirtschaftsjahr bis').fill('2025-12-31');
	await page.getByRole('button', { name: 'Hausgeldabrechnung erfassen' }).click();
	await expect(
		page.getByText('Für dieses Wirtschaftsjahr gibt es schon eine Hausgeldabrechnung.')
	).toBeVisible();
	await page.getByRole('dialog').getByRole('link', { name: 'Abbrechen' }).click();

	// Edit, then delete.
	await statement.getByRole('link', { name: /^Wirtschaftsjahr/ }).click();
	await expect(
		page.getByRole('heading', { level: 2, name: /^Hausgeldabrechnung 01/ })
	).toBeVisible();
	await page.waitForLoadState('networkidle');
	await page.getByLabel('Hausgeld laut Wirtschaftsplan in €').fill('2.750,00');
	await page.getByRole('button', { name: 'Speichern' }).click();
	await expect(page).toHaveURL(`/objekte/${propertyId}/hausgeld`);
	await expect(statement).not.toContainText('es fehlen');
	await statement.getByRole('link', { name: /^Wirtschaftsjahr/ }).click();
	await expect(page.getByRole('button', { name: 'Hausgeldabrechnung löschen' })).toBeVisible();
	page.once('dialog', (dialog) => void dialog.accept());
	await page.getByRole('button', { name: 'Hausgeldabrechnung löschen' }).click();
	await expect(
		page.getByText('Für dieses Objekt ist noch keine Hausgeldabrechnung erfasst.')
	).toBeVisible();
});
