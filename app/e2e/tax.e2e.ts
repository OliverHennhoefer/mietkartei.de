import { readFile } from 'node:fs/promises';
import { expect, test } from '@playwright/test';
import { strFromU8, unzipSync } from 'fflate';
import { pdfText } from './pdf-text';
import { seedLease, seedRows } from './seed';

test('reviews an early rent from either tax year and undoes the transfer', async ({ page }) => {
	const year =
		Number(
			new Intl.DateTimeFormat('de-DE', { year: 'numeric', timeZone: 'Europe/Berlin' }).format(
				new Date()
			)
		) - 1;
	const { propertyId, leaseId } = await seedLease(page.request, {
		lease: { startDate: `${year}-01-01` }
	});
	await seedRows(page.request, 'payments', [
		{ leaseId, date: `${year}-12-30`, amount: 80000, note: `Miete Januar ${year + 1}` }
	]);
	const visit = (y: number) => page.goto(`/objekte/${propertyId}/steuer?jahr=${y}`);
	const total = (y: number) => page.getByLabel(`Ergebnis ${y}`).locator('dd').first();
	await visit(year);
	await expect(total(year)).toContainText('800,00 €');
	await page.getByRole('button', { name: `Als Januarmiete für ${year + 1} bestätigen` }).click();
	await expect(page.getByText(/Zehntagesregel im Steuerjahr/)).toBeVisible();
	await expect(page.getByLabel(`Ergebnis ${year}`)).not.toContainText('800,00 €');
	await visit(year + 1);
	await expect(total(year + 1)).toContainText('800,00 €');
	await page.getByRole('button', { name: 'Zuordnung zurücknehmen' }).click();
	await expect(page.getByLabel(`Ergebnis ${year + 1}`)).not.toContainText('800,00 €');
});

// The Steuerübersicht of an Eigentumswohnung: the rent received, the Hausgeld without the
// Zuführung zur Rücklage, the interest from the Zinsbescheinigung and the AfA, by Anlage V line.

test('sorts a year of an Eigentumswohnung into the lines of the Anlage V', async ({ page }) => {
	const suffix = crypto.randomUUID().slice(0, 8);
	const year = new Date().getFullYear() - 1;
	const { propertyId, leaseId } = await seedLease(page.request, {
		property: { kind: 'condominium', ownershipShare: 85, ownershipShareTotal: 1000 },
		unit: { name: `Wohnung 5 ${suffix}`, floorArea: 60 },
		lease: { startDate: `${year}-01-01` }
	});
	const months = Array.from({ length: 12 }, (_, i) => `${year}-${String(i + 1).padStart(2, '0')}`);
	// The seeded lease charges 600 € + 150 € + 50 € a month.
	await seedRows(
		page.request,
		'payments',
		months.map((month) => ({ leaseId, date: `${month}-03`, amount: 80000 }))
	);
	const { ids } = await seedRows(page.request, 'expenses', [
		...months.map((month) => ({
			propertyId,
			date: `${month}-01`,
			amount: 25000,
			category: 'association_fee',
			description: 'Hausgeld'
		})),
		...months.map((month) => ({
			propertyId,
			date: `${month}-15`,
			amount: 50000,
			category: 'loan_payment',
			description: 'Darlehensrate'
		}))
	]);
	await seedRows(page.request, 'associationStatements', [
		{
			propertyId,
			periodStart: `${year}-01-01`,
			periodEnd: `${year}-12-31`,
			allocableCosts: 180000,
			nonAllocableCosts: 60000,
			reserveContribution: 60000,
			reserveWithdrawal: 20000,
			feesDue: 300000
		}
	]);

	await page.goto(`/objekte/${propertyId}/steuer?jahr=${year}`);
	await page.waitForLoadState('networkidle');
	await expect(page.getByText('Sie ist keine Steuerberatung')).toBeVisible();
	await expect(page.getByText(/Ohne Kaufdatum/)).toBeVisible();
	await expect(page.getByText(/Darlehensraten über 6\.000,00\s€/)).toBeVisible();
	// The figures fit a phone without scrolling sideways.
	await page.setViewportSize({ width: 390, height: 844 });
	expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
	await page.setViewportSize({ width: 1280, height: 720 });

	const income = page.getByRole('region', { name: 'Einnahmen', exact: true });
	await expect(income.getByRole('row', { name: /^15 Mieteinnahmen für Wohnungen/ })).toContainText(
		'7.200,00 €'
	);
	await expect(income.getByRole('row', { name: /^20 Umlagen/ })).toContainText('2.400,00 €');

	await page.getByLabel('Kaufdatum').fill(`${year - 5}-01-01`);
	await page.getByLabel('Anschaffungskosten in €').fill('250.000,00');
	await page.getByLabel('Gebäudeanteil in %').fill('80');
	await page.getByLabel('AfA-Satz in % im Jahr').fill('2');
	await page.getByRole('button', { name: 'AfA speichern' }).click();
	await page.getByLabel(`Zinsen ${year} laut Zinsbescheinigung in €`).fill('2.100,00');
	await page.getByRole('button', { name: 'Zinsen speichern' }).click();
	await expect(page.getByText(/Darlehensraten über/)).toHaveCount(0);

	const costs = page.getByRole('region', { name: 'Werbungskosten', exact: true });
	await expect(costs.getByRole('row', { name: /^33 AfA Gebäude/ })).toContainText('4.000,00 €');
	await expect(costs.getByRole('row', { name: /^46 Schuldzinsen/ })).toContainText('2.100,00 €');
	// 3.000 € Hausgeld less 600 € Zuführung, three quarters allocable; the Entnahme is Erhaltung.
	await expect(costs.getByRole('row', { name: /^73 Umgelegte Kosten/ })).toContainText(
		'1.800,00 €'
	);
	await expect(costs.getByRole('row', { name: /^76 Nicht umgelegte Kosten/ })).toContainText(
		'600,00 €'
	);
	await expect(costs.getByRole('row', { name: /^55 Erhaltungsaufwendungen/ })).toContainText(
		'200,00 €'
	);
	await expect(page.getByText('Tilgung in den Darlehensraten')).toBeVisible();

	const pdf = await page.request.get(`/objekte/${propertyId}/steuer/pdf?jahr=${year}`);
	expect(pdf.headers()['content-type']).toBe('application/pdf');
	const text = await pdfText(await pdf.body());
	expect(text).toContain(`Steuerübersicht ${year}`);
	expect(text).toContain('keine Steuerberatung');

	const csv = await page.request.get(`/objekte/${propertyId}/steuer/csv?jahr=${year}`);
	expect(await csv.text()).toContain(
		'Werbungskosten;46;Schuldzinsen;Zinsen laut Zinsbescheinigung;2.100,00'
	);

	await page.getByRole('link', { name: 'Steuerberaterpaket für alle Objekte' }).click();
	await expect(page.getByRole('heading', { name: `Steuerberaterpaket ${year}` })).toBeVisible();
	await expect(page.getByText('Belegjournal', { exact: true })).toBeVisible();
	await expect(page.getByRole('heading', { name: /Offene Punkte/ })).toBeVisible();
	await page.setViewportSize({ width: 390, height: 844 });
	await page
		.locator('summary')
		.filter({ hasText: /^Belege \(/ })
		.click();
	const upload = page.locator(`a[href*="&beleg=${ids[0]}"]`);
	await upload.click();
	const dialog = page.getByRole('dialog', { name: 'Beleg hochladen' });
	const fileName = `Hausgeld-${suffix}.pdf`;
	await dialog.locator('input[type="file"]').setInputFiles({
		name: fileName,
		mimeType: 'application/pdf',
		buffer: Buffer.from('%PDF-1.4 Hausgeld')
	});
	await dialog.getByRole('button', { name: 'Hochladen' }).click();
	await expect(dialog).toBeHidden();
	try {
		await expect(upload).toHaveCount(0);
		expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
			390
		);
		const [download] = await Promise.all([
			page.waitForEvent('download'),
			page.getByRole('link', { name: `Paket ${year} herunterladen` }).click()
		]);
		expect(download.suggestedFilename()).toBe(`Steuerberaterpaket-${year}.zip`);
		const archive = unzipSync(await readFile(await download.path()));
		expect(await pdfText(archive['00 Übersicht.pdf'])).toContain('Offene Punkte');
		expect(strFromU8(archive['Belegjournal.csv'])).toContain('Darlehensrate');
		expect(strFromU8(archive['Belegjournal.csv'])).toContain(fileName);
		expect(
			Object.keys(archive).some(
				(name) => name.startsWith('Originale/') && strFromU8(archive[name]) === '%PDF-1.4 Hausgeld'
			)
		).toBe(true);
		expect(
			Object.keys(archive)
				.filter((name) => name.startsWith('Anlage V/') && name.endsWith('.csv'))
				.some((name) => strFromU8(archive[name]).includes('Zinsen laut Zinsbescheinigung;2.100,00'))
		).toBe(true);
	} finally {
		// The later account restore test expects only its own document in the shared account.
		await page.goto(`/dokumente?expenseId=${ids[0]}`);
		const receipt = page.getByRole('link', { name: fileName, exact: true });
		await receipt.click();
		page.once('dialog', (confirm) => confirm.accept());
		await page
			.getByRole('dialog', { name: fileName })
			.getByRole('button', { name: 'Löschen' })
			.click();
		await expect(receipt).toHaveCount(0);
	}
});

test('splits a shared repair once, carries the rental part forward and can undo the election', async ({
	page
}) => {
	const year = new Date().getFullYear() - 2;
	const { propertyId } = await seedLease(page.request, {
		unit: { name: 'OG vermietet', floorArea: 60 },
		lease: { startDate: `${year}-01-01` }
	});
	const {
		ids: [unitId]
	} = await seedRows(page.request, 'units', [
		{ propertyId, name: 'EG privat', kind: 'apartment', floorArea: 40 }
	]);
	await seedRows(page.request, 'expenses', [
		{
			propertyId,
			date: `${year}-04-01`,
			category: 'maintenance',
			description: 'Dachreparatur',
			amount: 1_000_000
		},
		{
			propertyId,
			unitId,
			date: `${year}-10-10`,
			category: 'other',
			description: 'Briefkasten',
			amount: 3000
		}
	]);
	const path = `/objekte/${propertyId}/steuer`;
	await page.goto(`${path}?jahr=${year}`);
	await page.waitForLoadState('networkidle');
	await page.setViewportSize({ width: 390, height: 844 });
	await page.getByText('Eigennutzung und Vermietungsanteil').click();
	await page.getByLabel('Selbst genutzte Einheit').selectOption(unitId);
	await page.getByRole('button', { name: 'Eigennutzung speichern' }).click();
	await expect(page.getByText(/60 % für gemeinsame Kosten/)).toBeVisible();
	await expect(page.getByText(/Eigennutzung und Mietvertrag überschneiden/)).toHaveCount(0);
	const costs = page.getByRole('region', { name: 'Werbungskosten', exact: true });
	await expect(costs).toContainText('6.000,00 €');
	await expect(costs).not.toContainText('Sonstige Kosten');
	await page.getByText('Ausgaben aufteilen', { exact: false }).first().click();
	await page.locator('summary').filter({ hasText: 'Dachreparatur' }).click();
	await page.getByLabel(`Erhaltungsaufwand ab ${year}`).selectOption('3');
	await expect(page.getByLabel('Vorzeitiger Restabzug')).toBeVisible();
	expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
	await page.getByRole('button', { name: 'Aufteilung speichern' }).click();
	const plan = page.getByRole('region', { name: /Verteilter Erhaltungsaufwand/ });
	await expect(plan).toContainText('4.000,00 €');
	await expect(costs).toContainText('2.000,00 €');
	await expect(costs).not.toContainText('voll abzuziehen');
	await page.getByRole('combobox', { name: 'Jahr', exact: true }).selectOption(String(year + 1));
	await expect(plan).toContainText(`Rest nach ${year + 1} 2.000,00 €`);
	await expect(costs).toContainText('2.000,00 €');
	expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
	const pdf = await page.request.get(`${path}/pdf?jahr=${year + 1}`);
	expect(await pdfText(await pdf.body())).toContain('Dachreparatur');
	const csv = await page.request.get(`${path}/csv?jahr=${year + 1}`);
	expect(await csv.text()).toContain(`Jahresbetrag ${year + 1};2.000,00`);
	await page.getByRole('link', { name: /Im Zahlungsjahr/ }).click();
	await expect(page.getByLabel(`Erhaltungsaufwand ab ${year}`)).toHaveValue('3');
	await page.getByLabel(`Erhaltungsaufwand ab ${year}`).selectOption('');
	await page.getByRole('button', { name: 'Aufteilung speichern' }).click();
	await expect(costs).toContainText('6.000,00 €');
	await expect(plan).toHaveCount(0);
});

test('distinguishes the selected tax year from the form behind the line numbers', async ({
	page
}) => {
	const { propertyId } = await seedLease(page.request);
	await page.goto(`/objekte/${propertyId}/steuer?jahr=2026`);
	await expect(page.getByText('Die Zeilennummern folgen dem Vordruck 2025.')).toBeVisible();
	await expect(
		page.getByText('Gleiche sie beim Übertragen mit der Anlage V 2026 ab.')
	).toBeVisible();
	await page.goto(`/objekte/${propertyId}/steuer?jahr=2025`);
	await expect(page.getByText('Gleiche sie beim Übertragen')).toHaveCount(0);
});
