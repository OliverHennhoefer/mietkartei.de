import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import { pdfText } from './pdf-text';
import { seedForeignLease, seedLease, seedRows } from './seed';

/** Today in Germany as YYYY-MM-DD, the same day the server's today() returns. */
function berlinToday(): string {
	return new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Berlin' }).format(new Date());
}

function addDays(day: string, days: number): string {
	const date = new Date(`${day}T00:00:00Z`);
	date.setUTCDate(date.getUTCDate() + days);
	return date.toISOString().slice(0, 10);
}

/** `2027-03-31` → `31.03.2027`. */
function german(day: string): string {
	return day.split('-').reverse().join('.');
}

/** The PDF's text with every run of whitespace (line breaks of wrapped cells, NBSP) as one space. */
async function pdfOf(page: Page, href: string): Promise<string> {
	const response = await page.request.get(href);
	expect(response.status()).toBe(200);
	expect(response.headers()['content-type']).toBe('application/pdf');
	return (await pdfText(await response.body())).replace(/\s+/g, ' ');
}

async function submitPeriod(page: Page, propertyId: string, start: string, end: string) {
	await page.goto('/betriebskosten');
	await expect(page.getByRole('heading', { level: 1 })).toHaveText('Betriebskosten');
	await page.getByRole('link', { name: 'Abrechnung erstellen' }).click();
	await page.getByLabel('Objekt').selectOption({ value: propertyId });
	await page.getByLabel('Zeitraum von').fill(start);
	await page.getByLabel('Zeitraum bis').fill(end);
	await page.getByRole('button', { name: 'Entwurf erstellen' }).click();
}

async function createDraft(page: Page, propertyId: string, start: string, end: string) {
	await submitPeriod(page, propertyId, start, end);
	await expect(page).toHaveURL(/\/betriebskosten\/abrechnungen\/[0-9a-f-]{36}$/);
	await expect(page.getByText('Entwurf', { exact: true })).toBeVisible();
	return page.url().split('/').pop()!;
}

async function approve(page: Page) {
	page.once('dialog', (dialog) => dialog.accept());
	await page.getByRole('button', { name: /^Freigeben: / }).click();
	await expect(page.getByText('auf den Mietkonten gebucht')).toBeVisible();
}

test('keeps the property and period from an overdue statement through receipt and draft', async ({
	page
}) => {
	await page.setViewportSize({ width: 390, height: 844 });
	const year = Number(berlinToday().slice(0, 4)) - 2;
	const start = `${year}-01-01`;
	const end = `${year}-12-31`;
	const name = `Fristenhaus ${crypto.randomUUID().slice(0, 8)}`;
	const { propertyId } = await seedLease(page.request, {
		property: { name },
		lease: { startDate: start }
	});
	const due = page
		.getByRole('list', { name: 'Fällige Abrechnungen' })
		.getByRole('listitem')
		.filter({ hasText: `${name} · ${year}` });
	const expectPeriod = async () => {
		await expect(page.getByRole('combobox', { name: 'Objekt', exact: true })).toHaveValue(
			propertyId
		);
		await expect(page.getByLabel('Zeitraum von')).toHaveValue(start);
		await expect(page.getByLabel('Zeitraum bis')).toHaveValue(end);
	};

	await page.goto(`/betriebskosten/belege?property=${propertyId}`);
	await page.getByRole('link', { name: `Belege für ${year + 1} anzeigen` }).click();
	await expect(page.getByRole('combobox', { name: 'Jahr', exact: true })).toHaveValue(
		String(year + 1)
	);
	await expect(page.getByRole('combobox', { name: 'Objekt', exact: true })).toHaveValue(propertyId);

	await page.goto('/betriebskosten');
	await expect(due).toContainText('Frist abgelaufen');
	expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
	await due.getByRole('link', { name: 'Beleg erfassen' }).click();
	await expectPeriod();
	await page.waitForLoadState('networkidle');
	await page.getByRole('combobox', { name: 'Kostenart' }).selectOption({ label: '1 Grundsteuer' });
	await page.getByLabel('Beschreibung').fill(`Grundsteuer ${year}`);
	await page.getByLabel('Rechnungsdatum').fill(end);
	await page.getByLabel('Betrag in €').fill('1200');
	await page.getByRole('button', { name: 'Speichern', exact: true }).click();
	await expect(page).toHaveURL(/\/betriebskosten\/belege\/[0-9a-f-]+$/);

	await page.goto('/betriebskosten');
	await due.getByRole('link', { name: 'Entwurf erstellen' }).click();
	await expectPeriod();
	await page.getByRole('button', { name: 'Entwurf erstellen' }).click();
	await expect(page).toHaveURL(/\/betriebskosten\/abrechnungen\/[0-9a-f-]+$/);
	await expect(page.getByText(`Frist abgelaufen am 31.12.${year + 1}`)).toBeVisible();
	const draft = new URL(page.url()).pathname;
	await page.goto('/betriebskosten');
	await expect(due.getByRole('link', { name: 'Entwurf öffnen' })).toHaveAttribute('href', draft);
});

test('opens the first receipt at the top after scrolling through overdue statements', async ({
	page
}) => {
	await page.setViewportSize({ width: 390, height: 844 });
	// A long lease puts this period in the middle of the list, away from both scroll limits.
	const year = Number(berlinToday().slice(0, 4)) - 10;
	const name = `Fristenhaus ${crypto.randomUUID().slice(0, 8)}`;
	const { propertyId } = await seedLease(page.request, {
		property: { name },
		lease: { startDate: `${year - 15}-01-01` }
	});
	await page.goto('/betriebskosten');
	await page.waitForLoadState('networkidle');
	const link = page
		.getByRole('listitem')
		.filter({ hasText: `${name} · ${year}` })
		.getByRole('link', { name: 'Beleg erfassen' });
	await link.evaluate((element) => element.scrollIntoView({ block: 'center' }));
	expect(await page.evaluate(() => window.scrollY)).toBeGreaterThan(0);
	await link.click();
	const property = page.getByRole('combobox', { name: 'Objekt', exact: true });
	await expect(property).toHaveValue(propertyId);
	await expect(property).toBeInViewport({ ratio: 1 });
});

test('opens the actual deadline period and keeps its property when the first bill is missing', async ({
	page
}) => {
	const year = Number(berlinToday().slice(0, 4)) - 2;
	const name = `Fristenhaus ${crypto.randomUUID().slice(0, 8)}`;
	const { propertyId } = await seedLease(page.request, {
		property: { name },
		lease: { startDate: `${year}-01-01` }
	});
	await page.goto(`/betriebskosten?objekt=${propertyId}&von=${year}-01-01&bis=${year}-12-31&neu`);
	const dialog = page.getByRole('dialog', { name: 'Neue Abrechnung' });
	await expect(dialog.getByRole('link', { name: 'Beleg erfassen' })).toHaveAttribute(
		'href',
		`/betriebskosten/belege/neu?property=${propertyId}&from=${year}-01-01&to=${year}-12-31`
	);
	await expect(dialog.getByLabel('Objekt')).toHaveCount(0);
});

test('dismissals distinguish two vacant units with the same name', async ({ page }) => {
	const year = Number(berlinToday().slice(0, 4)) - 1;
	const periodStart = `${year}-01-01`;
	const periodEnd = `${year}-12-31`;
	const { propertyId } = await seedLease(page.request, { lease: { startDate: periodStart } });
	const vacant = { propertyId, name: 'Zimmer', kind: 'apartment', floorArea: 16 };
	const { ids } = await seedRows(page.request, 'units', [vacant, vacant]);
	// Only properties with a bill can be selected in the draft dialog.
	const suffix = propertyId.slice(0, 8);
	const {
		ids: [allocationKeyId]
	} = await seedRows(page.request, 'allocationKeys', [{ name: `Fläche ${suffix}`, kind: 'area' }]);
	const {
		ids: [categoryId]
	} = await seedRows(page.request, 'costCategories', [
		{ name: `Grundsteuer ${suffix}`, betrkvItem: 1, allocable: true, allocationKeyId }
	]);
	await seedRows(page.request, 'costItems', [
		{
			propertyId,
			categoryId,
			allocationKeyId,
			periodStart,
			periodEnd,
			description: 'Grundsteuer',
			amount: 9600,
			allocable: true
		}
	]);
	await createDraft(page, propertyId, periodStart, periodEnd);
	const warnings = page
		.getByRole('listitem')
		.filter({ hasText: 'Zimmer hatte im Zeitraum keinen Mietvertrag' });
	await expect(warnings).toHaveCount(2);
	for (const [id, otherId] of [ids, [...ids].reverse()]) {
		const warning = warnings.filter({ has: page.locator(`a[href$="/einheiten/${id}"]`) });
		const saved = page.waitForResponse('**/hinweise');
		await warning.getByRole('button', { name: 'Hinweis ausblenden' }).press('Enter');
		await saved;
		await page.reload();
		await expect(warning).toHaveCount(0);
		await expect(warnings.getByRole('link')).toHaveAttribute(
			'href',
			`/objekte/${propertyId}/einheiten/${otherId}`
		);
		const restored = page.waitForResponse('**/hinweise');
		await page.getByRole('button', { name: 'wieder anzeigen' }).click();
		await restored;
		await page.reload();
		await expect(warnings).toHaveCount(2);
	}
});

// One property with one apartment of 72,5 m² rented all of last year at 600 € rent plus 150 + 50 €
// prepayments, a Grundsteuer of 3.000 € by area and 500 € of non-allocable administration. The
// tenant paid the rent of January to November, not December's: the statement credits the 11 × 200
// = 2.200 € prepayments paid, a Nachzahlung of 800 €. December's 200 € are still open on the rent
// account, so 600 € are posted. The period is the last calendar year, as "Neue Abrechnung"
// suggests, so the approval always falls within the § 556 Abs. 3 BGB deadline.
test('creates, approves, prints and corrects a statement', async ({ page }) => {
	const suffix = crypto.randomUUID().slice(0, 8);
	const today = berlinToday();
	const year = Number(today.slice(0, 4)) - 1;
	const start = `${year}-01-01`;
	const end = `${year}-12-31`;
	const {
		ids: [rentBankAccountId]
	} = await seedRows(page.request, 'bankAccounts', [
		{ name: `Mietkonto ${suffix}`, holder: '', iban: 'NL91ABNA0417164300', fromProfile: true }
	]);
	const { propertyId, leaseId } = await seedLease(page.request, {
		property: { rentBankAccountId },
		unit: { name: `Wohnung EG ${suffix}`, floorArea: 72.5 },
		tenant: { firstName: 'Erika', lastName: `Muster-${suffix}` },
		lease: { startDate: start, persons: 2 }
	});
	const {
		ids: [categoryId]
	} = await seedRows(page.request, 'costCategories', [
		{ name: `Grundsteuer ${suffix}`, betrkvItem: 1, allocable: true, allocationKeyId: null }
	]);
	const {
		ids: [keyId]
	} = await seedRows(page.request, 'allocationKeys', [
		{ name: `Wohnfläche ${suffix}`, kind: 'area' }
	]);
	const costItem = (description: string, amount: number, allocable = true) => ({
		propertyId,
		categoryId,
		allocationKeyId: keyId,
		description: `${description} ${suffix}`,
		periodStart: start,
		periodEnd: end,
		amount,
		allocable
	});
	await seedRows(page.request, 'costItems', [
		costItem(`Grundsteuer ${year}`, 300000),
		costItem('Hausverwaltung', 50000, false)
	]);
	await seedRows(page.request, 'payments', [{ leaseId, date: end, amount: 11 * 80000 }]);

	// A period that cuts a month is refused: it would count both cut months' prepayments in full.
	await submitPeriod(page, propertyId, `${year}-01-15`, `${year + 1}-01-14`);
	await expect(page.getByText('am Ersten eines Monats beginnen')).toBeVisible();

	// The draft.
	const statementId = await createDraft(page, propertyId, start, end);
	await expect(page.locator('.stats')).toContainText('Gesamtkosten');
	const lease = page.getByRole('region', { name: `Mietvertrag Wohnung EG ${suffix}` });
	await expect(lease.getByRole('table', { name: /^Kosten / })).toBeHidden();
	await lease.locator('summary').filter({ hasText: 'Rechenweg' }).press('Enter');
	await expect(lease.getByRole('table', { name: /^Kosten / })).toBeVisible();
	await expect(lease).toContainText('72,5 m² von 72,5 m²');
	await expect(lease).toContainText('3.000,00 €');
	await expect(lease).toContainText('Geleistete Vorauszahlungen 2.200,00 €');
	await expect(lease).toContainText('Nachzahlung 800,00 €');
	await expect(lease).toContainText('Darin 200,00 € nicht geleistete Vorauszahlungen');
	const previewPath = `/betriebskosten/abrechnungen/${statementId}/entwurf/${leaseId}?lateApprovalJustified=0`;
	const previewLink = lease.getByRole('link', { name: /^PDF-Vorschau/ });
	await expect(previewLink).toHaveAttribute('href', previewPath);
	const previewText = await pdfOf(page, previewPath);
	expect(previewText).toContain('ENTWURF');
	expect(previewText).toContain('Nachzahlung 800,00 €');
	const review = page.getByRole('region', { name: 'Zahlungswege im PDF' });
	await expect(review).toContainText('Der Kontoinhaber fehlt.');
	await expect(review).toContainText(`800,00 € · Wohnung EG ${suffix}`);
	await expect(review.getByRole('link', { name: 'Kontoinhaber prüfen' })).toHaveAttribute(
		'href',
		`/bank/konten?bearbeiten=${rentBankAccountId}`
	);
	// The non-allocable item is listed, but not allocated.
	await page.locator('summary').filter({ hasText: 'Gesamtkosten' }).click();
	await expect(page.getByRole('table', { name: 'Belege' })).toContainText('nicht umlagefähig');

	// An overlapping period would settle half of the year twice.
	await submitPeriod(page, propertyId, `${year}-07-01`, `${year + 1}-06-30`);
	await expect(page.getByText(`überschneidet sich mit der Abrechnung ${year}`)).toBeVisible();

	// The approval posts the Nachzahlung; it falls due 30 days after it reached the tenant.
	await page.goto(`/betriebskosten/abrechnungen/${statementId}`);
	await approve(page);
	await expect(lease).toContainText('fällig 30 Tage nach Zustellung');
	await expect(previewLink).toHaveCount(0);
	expect((await page.request.get(previewPath)).status()).toBe(404);
	await expect(page.getByText('Freigegeben', { exact: true })).toBeVisible();
	await expect(page.getByText(`freigegeben am ${german(today)}`)).toBeVisible();
	await expect(lease.getByRole('link', { name: 'PDF' })).toHaveAttribute(
		'href',
		`/betriebskosten/abrechnungen/${statementId}/pdf/${leaseId}`
	);
	// No heating cost in this statement: only the operating cost prepayment, 3.000 / 12.
	await expect(lease.getByRole('link', { name: 'Vorauszahlung anpassen' })).toHaveAttribute(
		'href',
		`/vertraege/${leaseId}/miethoehe?prepayment=25000`
	);

	// The PDF from the frozen result.
	const text = await pdfOf(page, `/betriebskosten/abrechnungen/${statementId}/pdf/${leaseId}`);
	expect(text).not.toContain('ENTWURF');
	expect(text).toContain(`Betriebskostenabrechnung ${year}`);
	expect(text).toContain('Gesamtkosten');
	expect(text).toContain(`Wohnfläche ${suffix}: 72,5 m²`);
	expect(text).toContain('Ihr Anteil');
	expect(text).toContain('72,5 m² von 72,5 m²');
	expect(text).toContain('3.000,00 €');
	expect(text).toContain('Geleistete Vorauszahlungen');
	expect(text).toContain('Summe 2.400,00 € 2.200,00 €');
	expect(text).toContain('haben Sie 200,00 € nicht geleistet');
	expect(text).toContain('geleistete Vorauszahlungen 2.200,00 €: Nachzahlung 800,00 €');
	expect(text).toContain('innerhalb von 30 Tagen nach Zugang dieser Abrechnung');
	expect(text).toContain('Bitte stimmen Sie den Zahlungsweg mit uns ab.');
	expect(text).not.toMatch(/IBAN|überweisen|GiroCode/);
	// The PDF route answers 404 for a lease that is not part of the statement.
	const foreign = await page.request.get(
		`/betriebskosten/abrechnungen/${statementId}/pdf/does-not-exist`
	);
	expect(foreign.status()).toBe(404);

	// The delivery date cannot precede the approval; it starts the Einwendungsfrist, which runs to
	// the end of the twelfth month after it.
	const [deliveredYear, deliveredMonth] = today.split('-').map(Number);
	const objectionEnd = new Date(Date.UTC(deliveredYear + 1, deliveredMonth, 0))
		.toISOString()
		.slice(0, 10);
	// Only a deep link from Aufgaben needs to repeat the recipient beside the controls.
	const delivery = lease.locator(`#zustellung-${leaseId}`);
	const recipient = `Wohnung EG ${suffix} · Erika Muster-${suffix} · ${german(start)} – ${german(end)}`;
	const heading = delivery.getByRole('heading', { name: `Zustellung · ${recipient}` });
	const delivered = delivery.getByLabel(`zugestellt am Wohnung EG ${suffix}`);
	await expect(heading).toBeHidden();
	await expect(delivered).toHaveAccessibleName(`zugestellt am ${recipient}`);
	await page.goto(`/betriebskosten/abrechnungen/${statementId}#zustellung-${leaseId}`);
	await expect(heading).toBeInViewport();
	await expect(delivered).toHaveAccessibleName(`zugestellt am ${recipient}`);
	await page.goBack();
	await expect(heading).toBeHidden();
	await delivered.fill(addDays(today, -1));
	await lease.getByRole('button', { name: 'Speichern' }).click();
	await expect(page.getByText('kann nicht vorher zugestellt worden sein')).toBeVisible();
	await delivered.fill(today);
	const search = page.getByRole('searchbox', { name: 'Name oder Einheit suchen' });
	await search.fill('Kein Treffer');
	await expect(page.getByText('Kein Mietvertrag passt zum Filter.')).toBeVisible();
	// The date is not lost, and remains visible until saved.
	await expect(delivered).toBeVisible();
	await expect(delivered).toHaveValue(today);
	await page.getByRole('link', { name: 'Filter zurücksetzen' }).press('Enter');
	await expect(search).toBeFocused();
	await page.getByRole('checkbox', { name: 'Nur offene Zustellungen (1)' }).press('Space');
	await lease.getByRole('button', { name: 'Speichern' }).click();
	await expect(page.getByText('Alle Zugänge sind erfasst.')).toBeVisible();
	await expect(search).toBeFocused();
	await expect(lease).toBeHidden();
	await page.getByRole('link', { name: '← Alle Abrechnungen' }).click();
	await page.waitForURL(/\/betriebskosten$/);
	await page.goBack();
	await expect(page.getByText('Alle Zugänge sind erfasst.')).toBeVisible();
	await page.getByRole('link', { name: 'Filter zurücksetzen' }).click();
	await expect(lease.getByText('Zugang am ' + german(today))).toBeVisible();
	await lease.locator('summary').filter({ hasText: 'Zugangsdatum berichtigen' }).click();
	await expect(delivered).toHaveValue(today);
	await expect(lease).toContainText(`Einwendungsfrist bis ${german(objectionEnd)}`);
	const due = addDays(today, 30);
	await expect(lease).toContainText(`fällig am ${german(due)}`);

	// A forgotten credit note of 500 €, then the correction: a new draft version.
	await seedRows(page.request, 'costItems', [costItem('Grundsteuer Erstattung', -50000)]);
	await page.getByRole('button', { name: 'Korrektur erstellen' }).click();
	// The action redirects to the new draft; wait until the old id has left the URL.
	await expect(page).not.toHaveURL(`/betriebskosten/abrechnungen/${statementId}`);
	await expect(page).toHaveURL(/\/betriebskosten\/abrechnungen\/[0-9a-f-]{36}$/);
	const correctionId = page.url().split('/').pop()!;
	await expect(page.getByText('Entwurf', { exact: true })).toBeVisible();
	await expect(page.getByText('Version 2')).toBeVisible();
	await expect(page.getByRole('link', { name: 'Version 1' })).toHaveAttribute(
		'href',
		`/betriebskosten/abrechnungen/${statementId}`
	);
	await expect(lease).toContainText('Nachzahlung 300,00 €');

	// A correction takes current bank details. Completing them in another tab invalidates
	// the review, and does not change the first letter.
	const repair = await review
		.getByRole('link', { name: 'Kontoinhaber prüfen' })
		.getAttribute('href');
	const bank = await page.context().newPage();
	await bank.goto(repair!);
	const dialog = bank.getByRole('dialog', { name: `Mietkonto ${suffix}` });
	await dialog.getByLabel('Kontoinhaber').fill('Erika Muster');
	await dialog.getByRole('button', { name: 'Speichern' }).click();
	await expect(dialog).toHaveCount(0);
	await bank.close();
	page.once('dialog', (confirmation) => confirmation.accept());
	await page.getByRole('button', { name: /^Freigeben: / }).click();
	await expect(page.getByText(/Zahlungsangaben haben sich geändert/)).toBeVisible();
	await page.reload();
	await expect(review).toContainText('Überweisung an Erika Muster · IBAN NL91 ABNA 0417 1643 00');
	await expect(review).toContainText('300,00 €');
	// Approving the correction reverses the 600 € and posts 300 − 200 = 100 € in one batch.
	await approve(page);
	const portal = lease.getByRole('link', { name: /^Belege und Anliegen im Mieterportal/ });
	await expect(portal).toHaveCount(0);
	expect(
		await pdfOf(page, `/betriebskosten/abrechnungen/${correctionId}/pdf/${leaseId}`)
	).toContain('an Erika Muster (IBAN NL91 ABNA 0417 1643 00).');
	expect(
		await pdfOf(page, `/betriebskosten/abrechnungen/${statementId}/pdf/${leaseId}`)
	).not.toContain('IBAN');
	await expect(page.getByText('Freigegeben', { exact: true })).toBeVisible();
	await page.goto(
		`/vertraege/${leaseId}/mietkonto?from=${today.slice(0, 7)}&to=${due.slice(0, 7)}`
	);
	const postings = page
		.getByRole('table', { name: 'Buchungen' })
		.getByRole('row')
		.filter({ hasText: `Betriebskostenabrechnung ${year}` });
	// The posting and its reversal are due 30 days after the delivery, the new posting is dated
	// today until its delivery; rows of one batch share their timestamp, so the order is not fixed.
	await expect(postings).toHaveCount(3);
	// The Soll cell alone, so a running balance such as 17.600,00 € cannot match.
	const soll = (amount: string) => ({
		has: page.getByRole('cell', { name: new RegExp(`^${amount}\\s€$`) })
	});
	const reversal = postings.filter({ hasText: 'Storno durch Korrektur' });
	// The reversal is a credit, so it stands in Haben (the fourth cell) without a sign.
	await expect(reversal.getByRole('cell').nth(3)).toHaveText('600,00 €');
	const own = postings.filter({ hasNotText: 'Storno' });
	await expect(own).toHaveCount(2);
	await expect(own.filter(soll('600,00'))).toHaveCount(1);
	await expect(own.filter(soll('100,00'))).toHaveCount(1);

	// The list shows both versions; the first one is superseded.
	await page.goto('/betriebskosten');
	const list = page.getByRole('table', { name: /^Abrechnungen Testhaus/ }).filter({
		hasText: '3.500,00 €'
	});
	await expect(list.getByRole('row')).toHaveCount(3);
	await page.goto(`/betriebskosten/abrechnungen/${statementId}`);
	await expect(page.getByText('Ersetzt', { exact: true })).toBeVisible();
	await expect(lease.getByRole('link', { name: /^PDF für / })).toBeVisible();
	await expect(lease.getByLabel(/zugestellt am/)).toHaveCount(0);
	await expect(page.getByLabel(/Nur offene Zustellungen/)).toHaveCount(0);
	await expect(page.getByRole('link', { name: 'Version 2' })).toHaveAttribute(
		'href',
		`/betriebskosten/abrechnungen/${correctionId}`
	);
	await expect(lease).toContainText('Letzte zugestellte Fassung');
	await page.getByRole('link', { name: 'Version 2' }).click();
	await lease.getByRole('button', { name: 'Speichern' }).click();
	await portal.click();
	const corrected = page.locator(`#abrechnung-${correctionId}`);
	const original = page.locator(`#abrechnung-${statementId}`);
	await expect(corrected.getByText('Belegeinsicht', { exact: true })).toBeVisible();
	await expect(original.getByText('Belegeinsicht', { exact: true })).toBeHidden();
	await expect(original).toContainText('Durch Korrektur ersetzt');
	await page.goto(`/betriebskosten/abrechnungen/${statementId}`);
	await portal.click();
	await expect(original.getByText('Belegeinsicht', { exact: true })).toBeVisible();
	await expect(corrected.getByText('Belegeinsicht', { exact: true })).toBeHidden();
});

/** A lease seeded as raw rows on an existing unit, with its rent history, persons and tenant. */
async function seedRawLease(
	request: APIRequestContext,
	lease: {
		unitId: string;
		tenantId: string;
		startDate: string;
		endDate: string | null;
		persons: number;
		operating: number;
		heating: number;
		/** The rent paid in full up to December 2025: the months of the lease until then. */
		paidMonths: number;
	}
): Promise<string> {
	const amounts = {
		baseRent: 60000,
		operatingCostPrepayment: lease.operating,
		heatingCostPrepayment: lease.heating
	};
	const {
		ids: [leaseId]
	} = await seedRows(request, 'leases', [
		{
			unitId: lease.unitId,
			startDate: lease.startDate,
			endDate: lease.endDate,
			persons: lease.persons,
			...amounts
		}
	]);
	await seedRows(request, 'leaseTenants', [{ leaseId, tenantId: lease.tenantId }]);
	await seedRows(request, 'leasePersons', [
		{ leaseId, validFrom: lease.startDate, persons: lease.persons }
	]);
	await seedRows(request, 'rentChanges', [
		{ leaseId, validFrom: lease.startDate, reason: 'initial', status: 'approved', ...amounts }
	]);
	await seedRows(request, 'payments', [
		{
			leaseId,
			date: '2025-12-31',
			amount: lease.paidMonths * (amounts.baseRent + lease.operating + lease.heating)
		}
	]);
	return leaseId;
}

// The reference scenario hand-computed in src/lib/domain/statement.spec.ts: Lindenstraße 4 with
// EG (72,5 m², 2 persons, all year), OG (64 m², tenant change on 30 June with a heat meter
// reading) and DG (48 m², vacant from 1 September), Grundsteuer 1.200 € by area, Müll 600 € by
// persons, Hausmeister 900 € by units, Heizung 3.000 € 70/30 with 5.025 kg CO₂ and 300 € CO₂
// cost, Verwaltung 500 € not allocable; every rent paid. EG's statement: costs 2.294,33 € against
// 2.400 € prepayments, a Guthaben of 105,67 €. The figures do not depend on today: a Guthaben is posted whether or not the 2025
// deadline has passed.
test('prints the reference scenario with the four elements of a valid statement', async ({
	page
}) => {
	const suffix = crypto.randomUUID().slice(0, 8);
	const request = page.request;
	const {
		propertyId,
		unitId: eg,
		leaseId: egLease
	} = await seedLease(request, {
		property: { name: `Lindenstraße 4 ${suffix}`, vacancyPersons: 1 },
		unit: { name: `EG ${suffix}`, floorArea: 72.5 },
		tenant: { salutation: 'Herr', firstName: 'Max', lastName: `Müller ${suffix}` },
		lease: { startDate: '2024-06-01', ledgerStart: '2025-02-01', persons: 2 }
	});
	// The rent account starts in February; January's prepayments count as paid.
	await seedRows(request, 'payments', [
		{ leaseId: egLease, date: '2025-12-31', amount: 11 * 80000 }
	]);
	const {
		ids: [og, dg]
	} = await seedRows(request, 'units', [
		{ propertyId, name: `Obergeschoss ${suffix}`, kind: 'apartment', floorArea: 64 },
		{ propertyId, name: `DG ${suffix}`, kind: 'apartment', floorArea: 48 }
	]);
	const {
		ids: [alt, neu, dach]
	} = await seedRows(request, 'tenants', [
		{ salutation: 'Frau', firstName: 'Anna', lastName: `Alt ${suffix}` },
		{ salutation: 'Herr', firstName: 'Bernd', lastName: `Neu ${suffix}` },
		{ salutation: 'Frau', firstName: 'Doğa', lastName: `王 ${suffix}` }
	]);
	const oldLease = await seedRawLease(request, {
		unitId: og,
		tenantId: alt,
		startDate: '2023-01-01',
		endDate: '2025-06-30',
		persons: 2,
		operating: 12000,
		heating: 6000,
		paidMonths: 30
	});
	await seedRawLease(request, {
		unitId: og,
		tenantId: neu,
		startDate: '2025-07-01',
		endDate: null,
		persons: 1,
		operating: 10000,
		heating: 5000,
		paidMonths: 6
	});
	const dgLease = await seedRawLease(request, {
		unitId: dg,
		tenantId: dach,
		startDate: '2022-01-01',
		endDate: '2025-08-31',
		persons: 1,
		operating: 8000,
		heating: 4000,
		paidMonths: 44
	});

	const {
		ids: [grundsteuer, muell, hauswart, heizung, verwaltung]
	} = await seedRows(request, 'costCategories', [
		{ name: `Grundsteuer ${suffix}`, betrkvItem: 1 },
		{ name: `Müllbeseitigung ${suffix}`, betrkvItem: 8 },
		{ name: `Hauswart ${suffix}`, betrkvItem: 14 },
		{ name: `Heizung ${suffix}`, betrkvItem: 4, consumptionBased: true },
		{ name: `Verwaltung ${suffix}`, allocable: false }
	]);
	const {
		ids: [area, persons, unitsKey, heat]
	} = await seedRows(request, 'allocationKeys', [
		{ name: `Wohnfläche ${suffix}`, kind: 'area' },
		{ name: `Personen ${suffix}`, kind: 'persons' },
		{ name: `Einheiten ${suffix}`, kind: 'units' },
		{ name: `Heizung 70/30 ${suffix}`, kind: 'mixed', meterKind: 'heat', consumptionPercent: 70 }
	]);
	const item = (
		description: string,
		categoryId: string,
		allocationKeyId: string,
		amount: number,
		extra: Record<string, unknown> = {}
	) => ({
		propertyId,
		categoryId,
		allocationKeyId,
		description,
		periodStart: '2025-01-01',
		periodEnd: '2025-12-31',
		amount,
		...extra
	});
	await seedRows(request, 'costItems', [
		item('Grundsteuer 2025', grundsteuer, area, 120000),
		item('Müllabfuhr', muell, persons, 60000),
		item('Hausmeister', hauswart, unitsKey, 90000),
		item('Gasrechnung', heizung, heat, 300000, {
			fuel: 'gas',
			fuelKwh: 25000,
			co2Kg: 5025,
			co2Cost: 30000
		}),
		item('Hausverwaltung', verwaltung, unitsKey, 50000)
	]);
	const {
		ids: [egMeter, ogMeter, dgMeter]
	} = await seedRows(request, 'meters', [
		{ propertyId, unitId: eg, kind: 'heat', unit: 'kWh' },
		{ propertyId, unitId: og, kind: 'heat', unit: 'kWh' },
		{ propertyId, unitId: dg, kind: 'heat', unit: 'kWh' }
	]);
	await seedRows(request, 'meterReadings', [
		{ meterId: egMeter, readAt: '2025-01-01', value: 0 },
		{ meterId: egMeter, readAt: '2025-12-31', value: 1000 },
		{ meterId: ogMeter, readAt: '2025-01-01', value: 0 },
		{ meterId: ogMeter, readAt: '2025-06-30', value: 600 },
		{ meterId: ogMeter, readAt: '2025-12-31', value: 1000 },
		{ meterId: dgMeter, readAt: '2025-01-01', value: 0 },
		{ meterId: dgMeter, readAt: '2025-12-31', value: 200 }
	]);

	const statementId = await createDraft(page, propertyId, '2025-01-01', '2025-12-31');
	const lease = page.getByRole('region', { name: `Mietvertrag EG ${suffix}` });
	await expect(lease).toContainText('Guthaben 105,67 € (Kosten 2.294,33 €');
	// The landlord's CO₂ share and the vacant DG from September.
	await expect(page.locator('.stats')).toContainText('120,00 €');
	await expect(page.locator('.stats')).toContainText('395,84 €');

	// Both former tenants have no forwarding address. Correct one and explicitly
	// approve the other for delivery by hand. The current tenants need no confirmation.
	const dgResult = page.getByRole('region', { name: `Mietvertrag DG ${suffix}` });
	await expect(dgResult).toContainText(`Frau Doga ? ${suffix}, Lindenstraße 4, 10115 Berlin`);
	await expect(dgResult).toContainText(`„Frau Doğa 王 ${suffix}“`);
	await expect(dgResult).toContainText('Für „王“ steht im PDF ein Fragezeichen.');
	const checks = page.getByRole('checkbox', { name: /Ich bestätige die Anschrift/ });
	await expect(checks).toHaveCount(2);
	await expect(checks.first()).not.toBeChecked();
	const search = page.getByRole('searchbox', { name: 'Name oder Einheit suchen' });
	await search.fill('muller');
	await expect(lease).toBeVisible();
	await expect(dgResult).toBeVisible();
	await page.getByRole('button', { name: /^Freigeben: / }).click();
	await expect(checks.first()).toBeFocused();
	const edit = page.getByRole('link', { name: `Postanschrift von Anna Alt ${suffix} bearbeiten` });
	await expect(edit).toHaveAttribute(
		'href',
		`/mieter/${alt}/bearbeiten?return=/betriebskosten/abrechnungen/${statementId}#anschrift`
	);
	await edit.click();
	await page.getByLabel('Straße und Hausnummer').fill('Am See 2');
	await page.getByLabel('Postleitzahl').fill('01067');
	await page.getByLabel('Ort', { exact: true }).fill('Dresden');
	await page.getByRole('button', { name: 'Speichern', exact: true }).click();
	await expect(page).toHaveURL(new RegExp(`/abrechnungen/${statementId}$`));
	await expect(page.getByText(`Frau Anna Alt ${suffix}, Am See 2, 01067 Dresden`)).toBeVisible();
	await expect(checks).toHaveCount(1);
	await expect(checks).toHaveAccessibleName(
		/Doga \? .*Lindenstraße 4, 10115 Berlin.*Doğa 王 .*Für „王“ steht im PDF ein Fragezeichen/
	);
	await checks.press('Space');
	await page.setViewportSize({ width: 390, height: 844 });
	await approve(page);
	await expect(page.getByText('Anschrift bei Freigabe bestätigt', { exact: false })).toBeVisible();
	expect(
		await pdfOf(page, `/betriebskosten/abrechnungen/${statementId}/pdf/${oldLease}`)
	).toContain(`Frau Anna Alt ${suffix} Am See 2 01067 Dresden`);
	expect(await pdfOf(page, `/betriebskosten/abrechnungen/${statementId}/pdf/${dgLease}`)).toContain(
		`Frau Doga ? ${suffix} Lindenstraße 4 10115 Berlin`
	);

	// Both leases of one unit lead to distinct letters even on a phone.
	await expect(page.locator('.lease h3').first()).toBeInViewport();
	await expect(page.getByRole('link', { name: /^PDF für / }).first()).toBeInViewport();
	await search.fill('Obergeschoss ' + suffix);
	await expect(page.getByRole('link', { name: /^PDF für / })).toHaveCount(2);
	const letter = page.getByRole('link', {
		name: /PDF für Obergeschoss .*Anna Alt .*01.01.2025 – 30.06.2025/
	});
	await expect(letter).toHaveAttribute(
		'href',
		'/betriebskosten/abrechnungen/' + statementId + '/pdf/' + oldLease
	);
	await expect(
		page.getByRole('link', { name: /PDF für Obergeschoss .*Bernd Neu .*01.07.2025 – 31.12.2025/ })
	).toBeVisible();
	await search.fill('Anna Alt');
	await expect(page.getByRole('link', { name: /^PDF für / })).toHaveCount(1);
	await page
		.getByRole('heading', { name: 'Anna Alt ' + suffix })
		.getByRole('link')
		.click();
	await page.waitForURL(/\/vertraege\//);
	await page.goBack();
	await expect(search).toHaveValue('Anna Alt');
	await expect(letter).toBeVisible();

	// A deep link takes priority on arrival, then yields to the next explicit search.
	await page.goto(
		'/betriebskosten/abrechnungen/' + statementId + '?suche=niemand#vertrag-' + oldLease
	);
	await expect(page.locator('#svelte-announcer')).toBeAttached();
	await expect(letter).toBeInViewport();
	await search.fill('Bernd Neu');
	await expect(letter).toBeHidden();
	await expect(page.getByRole('link', { name: /^PDF für / })).toHaveCount(1);
	await page.getByRole('link', { name: 'Filter zurücksetzen' }).click();
	await page.setViewportSize({ width: 1280, height: 840 });

	// § 560 Abs. 4 BGB: operating 1.038,45 / 12 = 86,54 € and heating 1.255,88 / 12 = 104,66 €.
	await expect(lease.getByRole('link', { name: 'Vorauszahlung anpassen' })).toHaveAttribute(
		'href',
		`/vertraege/${egLease}/miethoehe?prepayment=8654&heating=10466`
	);
	// The DG lease has ended: nothing to adjust there.
	await expect(
		page
			.getByRole('region', { name: `Mietvertrag DG ${suffix}` })
			.getByRole('link', { name: 'Vorauszahlung anpassen' })
	).toHaveCount(0);

	const text = await pdfOf(page, `/betriebskosten/abrechnungen/${statementId}/pdf/${egLease}`);
	expect(text).toContain(`Lindenstraße 4 ${suffix}`);
	expect(text).toContain('Herr Max Müller');
	// Gesamtkosten, with the landlord's CO₂ share and the allocated rest apart.
	expect(text).toContain('1.200,00 €');
	expect(text).toContain('3.000,00 € - 120,00 € CO2 = 2.880,00 €');
	// Umlageschlüssel with the key total and the lease's share of it.
	expect(text).toContain(`Wohnfläche ${suffix}: 184,5 m²`);
	expect(text).toContain('72,5 m² von 184,5 m² · 365 von 365 Tagen');
	expect(text).toContain(`Personen ${suffix}: 1.641 Personentage`);
	expect(text).toContain('730 von 1.641 Personentagen');
	expect(text).toContain('1 von 3 Einheiten');
	expect(text).toContain('70 % nach Verbrauch: 1.000 von 2.200 kWh');
	// Ihr Anteil per line and in sum.
	expect(text).toContain('471,54 €');
	expect(text).toContain('266,91 €');
	expect(text).toContain('1.255,88 €');
	expect(text).toContain('Summe 2.294,33 €');
	// The CO₂ disclosure: 5.025 kg over 184,5 m² = 27,24 kg/m², tier 40 %.
	expect(text).toContain('Vermieteranteil 40 %');
	// The paid prepayments (January from the rent history) and the result.
	expect(text).toContain('Summe 2.400,00 € 2.400,00 €');
	expect(text).toContain(
		'Kosten gesamt 2.294,33 €, geleistete Vorauszahlungen 2.400,00 €: Guthaben 105,67 €.'
	);
	expect(text).toContain('Das Guthaben von 105,67 €');

	// The prepayment link fills both fields of the Miethöhe form.
	await lease.getByRole('link', { name: 'Vorauszahlung anpassen' }).click();
	await expect(page.getByLabel('Betriebskostenvorauszahlung')).toHaveValue('86,54');
	await expect(page.getByLabel('Heizkostenvorauszahlung')).toHaveValue('104,66');
});

test('shows every part of a mixed annual bill without asking for a split', async ({ page }) => {
	const suffix = crypto.randomUUID().slice(0, 8);
	const { propertyId, unitId } = await seedLease(page.request, {
		unit: { name: `Jahr ${suffix}` },
		lease: { ledgerStart: '2026-01-01' }
	});
	const { ids: categories } = await seedRows(page.request, 'costCategories', [
		{ name: `Heizung ${suffix}`, betrkvItem: 4, consumptionBased: true },
		{ name: `Warmwasser ${suffix}`, betrkvItem: 5, consumptionBased: true }
	]);
	const {
		ids: [direct]
	} = await seedRows(page.request, 'allocationKeys', [
		{ name: `Messdienst ${suffix}`, kind: 'direct' }
	]);
	const period = { propertyId, periodStart: '2025-01-01', periodEnd: '2025-12-31' };
	const amounts = [90000, 30000];
	const { ids } = await seedRows(
		page.request,
		'costItems',
		categories.map((categoryId, i) => ({
			...period,
			categoryId,
			allocationKeyId: direct,
			description: i ? 'Warmwasser' : 'Heizung',
			amount: amounts[i]
		}))
	);
	await seedRows(
		page.request,
		'costItemUnitAmounts',
		ids.map((costItemId, i) => ({
			costItemId,
			unitId,
			amount: amounts[i]
		}))
	);
	await createDraft(page, propertyId, period.periodStart, period.periodEnd);
	await approve(page);
	const lease = page.getByRole('region', { name: `Mietvertrag Jahr ${suffix}` });
	const details = lease.locator('details').filter({ hasText: 'Heizkostenprognose' });
	await details.locator('summary').click();
	await expect(details).toContainText('Heizkosten ohne Aufteilung 900,00 €');
	await expect(details).toContainText('Warmwasser 300,00 €');
	await expect(details).toContainText('1.200,00 € im Jahr');
	await expect(details).toContainText('100,00 € im Monat');
	await expect(details.getByLabel('Davon Raumwärme nach Verbrauch')).toHaveCount(0);
});

test('keeps an operating credit and skips heating warnings when no heat is due', async ({
	page
}) => {
	const suffix = crypto.randomUUID().slice(0, 8);
	const { propertyId, leaseId } = await seedLease(page.request, {
		unit: { name: `Gutschrift ${suffix}` },
		lease: { heatingCostPrepayment: 0, ledgerStart: '2026-01-01' }
	});
	const {
		ids: [categoryId]
	} = await seedRows(page.request, 'costCategories', [
		{ name: `Grundsteuer ${suffix}`, betrkvItem: 1 }
	]);
	const {
		ids: [allocationKeyId]
	} = await seedRows(page.request, 'allocationKeys', [{ name: `Fläche ${suffix}`, kind: 'area' }]);
	const period = { propertyId, periodStart: '2025-01-01', periodEnd: '2025-12-31' };
	await seedRows(page.request, 'costItems', [
		{ ...period, categoryId, allocationKeyId, description: 'Erstattung', amount: -12000 }
	]);
	await createDraft(page, propertyId, period.periodStart, period.periodEnd);
	await approve(page);
	const lease = page.getByRole('region', { name: `Mietvertrag Gutschrift ${suffix}` });
	await expect(lease.getByRole('link', { name: 'Vorauszahlung anpassen' })).toHaveAttribute(
		'href',
		`/vertraege/${leaseId}/miethoehe?prepayment=0`
	);
	await expect(lease).not.toContainText('Heizkostenprognose');
	await expect(lease).not.toContainText('Nur die Betriebskosten');
	await page.goto(`/auswertung/prognose?objekt=${propertyId}`);
	const row = page
		.getByRole('region', { name: 'Nächste Nebenkostenabrechnung' })
		.getByRole('row')
		.filter({ hasText: `Gutschrift ${suffix}` });
	await expect(row.getByRole('cell').last()).toHaveText('0,00 €');
	await expect(row).toContainText('Guthaben 1.920,00 €');
});

test('previews a partial heating bill without changing the approved statement', async ({
	page
}) => {
	const suffix = crypto.randomUUID().slice(0, 8);
	const { propertyId, unitId, leaseId } = await seedLease(page.request, {
		unit: { name: `Winter ${suffix}` },
		lease: { startDate: '2025-01-01', ledgerStart: '2025-05-01' }
	});
	const {
		ids: [heat, tax]
	} = await seedRows(page.request, 'costCategories', [
		{ name: `Heizung ${suffix}`, betrkvItem: 4, consumptionBased: true },
		{ name: `Grundsteuer ${suffix}`, betrkvItem: 1 }
	]);
	const {
		ids: [direct, area]
	} = await seedRows(page.request, 'allocationKeys', [
		{ name: `Messdienst ${suffix}`, kind: 'direct' },
		{ name: `Fläche ${suffix}`, kind: 'area' }
	]);
	const period = { propertyId, periodStart: '2025-01-01', periodEnd: '2025-04-30' };
	const {
		ids: [costItemId]
	} = await seedRows(page.request, 'costItems', [
		{
			...period,
			categoryId: heat,
			allocationKeyId: direct,
			description: 'Messdienst',
			amount: 63600
		},
		{ ...period, categoryId: tax, allocationKeyId: area, description: 'Grundsteuer', amount: 12000 }
	]);
	await seedRows(page.request, 'costItemUnitAmounts', [{ costItemId, unitId, amount: 63600 }]);

	await createDraft(page, propertyId, period.periodStart, period.periodEnd);
	await approve(page);
	await page.setViewportSize({ width: 390, height: 844 });
	const lease = page.getByRole('region', { name: `Mietvertrag Winter ${suffix}` });
	const adjust = lease.getByRole('link', { name: 'Vorauszahlung anpassen' });
	// 120 calendar days for the operating costs. The heating bill has no breakdown yet.
	const href = `/vertraege/${leaseId}/miethoehe?prepayment=3042`;
	await expect(adjust).toHaveAttribute('href', href);
	await lease.locator('summary').filter({ hasText: 'Heizkostenprognose' }).click();
	// January to April account for 53% of annual heating demand. 636 / 0.53 / 12 = 100.
	await lease.getByLabel('Davon Raumwärme nach Verbrauch').fill('637');
	await expect(adjust).toHaveAttribute('href', href);
	await lease.getByLabel('Davon Raumwärme nach Verbrauch').fill('636');
	await expect(adjust).toHaveAttribute('href', href + '&heating=10000');
	await lease.getByLabel('Bekannte Preisänderung').fill('120');
	await expect(adjust).toHaveAttribute('href', href + '&heating=11000');
	expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
	await adjust.click();
	await expect(page.getByLabel('Heizkostenvorauszahlung')).toHaveValue('110,00');

	// Following the link only filled the rent form. Neither preview value was saved.
	await page.goBack();
	await expect(adjust).toHaveAttribute('href', href);
	await expect(lease).toContainText('Guthaben 44,00 €');

	// The separate forecast uses the same breakdown. Its combined suggestion rounds up to euros.
	await page.goto(`/auswertung/prognose?objekt=${propertyId}`);
	const row = page
		.getByRole('region', { name: 'Nächste Nebenkostenabrechnung' })
		.getByRole('row')
		.filter({ hasText: `Winter ${suffix}` });
	await expect(row).toContainText('Keine Schätzung');
	await row.locator('summary').filter({ hasText: 'Heizkostenprognose' }).click();
	await row.getByLabel('Davon Raumwärme nach Verbrauch').fill('636');
	await expect(row.getByRole('cell').last()).toHaveText('131,00 €');
	await row.getByLabel('Bekannte Preisänderung').fill('-120');
	await expect(row.getByRole('cell').last()).toHaveText('121,00 €');
	await expect(row).toContainText('Guthaben 955,00 €');
	await row.getByLabel('Bekannte Preisänderung').clear();
	await expect(row.getByRole('cell').last()).toHaveText('131,00 €');
	await row.getByLabel('Davon Raumwärme nach Verbrauch').clear();
	await expect(row).toContainText('Keine Schätzung');
	// On narrow screens the table hides empty cells, leaving the current advance visible.
	await expect(row.getByRole('cell', { includeHidden: true }).last()).toHaveText('–');
	await expect(row.getByRole('cell').last()).toHaveText('200,00 €');
});

for (const javaScriptEnabled of [true, false]) {
	test.describe(
		javaScriptEnabled ? 'interactive checklist' : 'checklist without JavaScript',
		() => {
			test.use({ javaScriptEnabled, viewport: { width: 390, height: 844 } });
			test('follows a draft from Aufgaben to the letter and its pending delivery', async ({
				page
			}) => {
				const year = Number(berlinToday().slice(0, 4)) - 1;
				const periodStart = year + '-01-01',
					periodEnd = year + '-12-31';
				const suffix = crypto.randomUUID().slice(0, 8);
				const name = 'Gartenstraße 12 ' + suffix;
				const { propertyId, leaseId } = await seedLease(page.request, {
					property: { name },
					lease: { startDate: periodStart, endDate: periodEnd, ledgerStart: year + 1 + '-01-01' }
				});
				const {
					ids: [categoryId]
				} = await seedRows(page.request, 'costCategories', [
					{ name: 'Grundsteuer ' + suffix, betrkvItem: 1 }
				]);
				const {
					ids: [allocationKeyId]
				} = await seedRows(page.request, 'allocationKeys', [
					{ name: 'Fläche ' + suffix, kind: 'area' }
				]);
				const period = { propertyId, periodStart, periodEnd };
				await seedRows(page.request, 'costItems', [
					{ ...period, categoryId, allocationKeyId, description: 'Grundsteuer', amount: 120000 }
				]);
				await seedRows(page.request, 'units', [
					{ propertyId, name: 'DG', kind: 'apartment', floorArea: 40 }
				]);
				const {
					ids: [id]
				} = await seedRows(page.request, 'operatingCostStatements', [period]);
				const draft = '/betriebskosten/abrechnungen/' + id;
				await page.goto('/aufgaben');
				if (javaScriptEnabled) await expect(page.locator('#svelte-announcer')).toBeAttached();
				const select = page.getByRole('combobox', { name: 'Entwurf für Objekt und Zeitraum' });
				const list = page.getByRole('region', { name: 'Prüfliste zur Abrechnung' });
				await expect(list).toHaveCount(0);
				await select.selectOption(id);
				await page.getByRole('button', { name: 'Entwurf prüfen' }).press('Enter');
				await expect(list).toContainText('Noch 3 Punkte offen');
				await expect(list).toContainText('1 Bestätigung nötig');
				await expect(list.getByRole('link', { name: /^Hilfe · Anschrift/ })).toHaveAttribute(
					'href',
					/nebenkostenabrechnung\/#4-freigeben-und-zustellen$/
				);
				await expect
					.poll(() => page.evaluate(() => document.documentElement.scrollWidth))
					.toBeLessThanOrEqual(390);
				const address = list.getByRole('link', { name: /^Anschrift prüfen/ });
				await address.press('Enter');
				await expect(page).toHaveURL(draft + '#vertrag-' + leaseId);
				await expect(list).toContainText('Noch 3 Punkte offen');
				await expect(page.getByRole('link', { name: /^Postanschrift von/ })).toBeInViewport();
				await page.goBack();
				await expect(select).toHaveValue(id);
				await expect(list).toBeInViewport();
				await address.press('Enter');
				await page.getByRole('button', { name: 'Hinweis ausblenden' }).press('Enter');
				await expect(list).toContainText('Noch 2 Punkte offen');
				await page.getByRole('checkbox', { name: /Ich bestätige die Anschrift/ }).press('Space');
				await approve(page);
				await page.goto('/aufgaben');
				if (javaScriptEnabled) await expect(page.locator('#svelte-announcer')).toBeAttached();
				const panel = page.getByRole('region', { name: 'Betriebskostenabrechnungen' });
				const link = panel.getByRole('link', {
					name: name + ' · 1 offene Zustellung · ' + year + ' · Version 1'
				});
				if (!(await link.isVisible()))
					await panel
						.locator('summary')
						.filter({ hasText: 'mit offenen Zustellungen' })
						.press('Enter');
				const pending = draft + '?zustellung=offen#mietvertraege';
				await expect(link).toHaveAttribute('href', pending);
				await expect(panel).toContainText('Datum allein belegt den Zugang nicht');
				await link.press('Enter');
				await expect(page.getByRole('search', { name: 'Mietverträge' })).toBeFocused();
				await expect(
					page.getByRole('checkbox', { name: 'Nur offene Zustellungen (1)' })
				).toBeChecked();
				await expect(page.getByRole('link', { name: /^PDF für/ })).toBeInViewport();
				await page.getByRole('button', { name: /Speichern.*Zugang/ }).press('Enter');
				await expect(page.getByText('Alle Zugänge sind erfasst.')).toBeVisible();
				await page.goto('/aufgaben');
				await expect(panel.locator('a[href="' + pending + '"]')).toHaveCount(0);
			});
		}
	);
}

test('answers unknown statements with 404 and refuses a property of another account', async ({
	page
}) => {
	const response = await page.goto('/betriebskosten/abrechnungen/does-not-exist');
	expect(response?.status()).toBe(404);
	await expect(page.getByRole('heading', { level: 1 })).toHaveText('Nicht gefunden');
	// The actions too, before they read the form.
	const action = await page.request.post('/betriebskosten/abrechnungen/does-not-exist?/delete', {
		form: { confirm: '1' },
		headers: { origin: new URL(page.url()).origin }
	});
	expect(action.status()).toBe(404);

	// A draft for a property of another account is refused like an unknown one.
	const foreign = await seedForeignLease(page.request);
	const created = await page.request.post('/betriebskosten?/create', {
		form: { propertyId: foreign.propertyId, periodStart: '2025-01-01', periodEnd: '2025-12-31' },
		headers: { origin: new URL(page.url()).origin }
	});
	expect(created.status()).toBe(400);
	expect(await created.text()).toContain('Dieses Objekt gibt es nicht.');
});

async function combinedDraft(
	page: Page,
	bill: { fuel: 'district_heating' | 'other'; fuelKwh: number; amount: number }
) {
	const suffix = crypto.randomUUID().slice(0, 8);
	const year = Number(berlinToday().slice(0, 4)) - 1;
	const start = `${year}-01-01`;
	const end = `${year}-12-31`;
	const { propertyId, unitId, leaseId } = await seedLease(page.request, {
		unit: { floorArea: 80 },
		lease: { startDate: start }
	});
	const {
		ids: [categoryId]
	} = await seedRows(page.request, 'costCategories', [
		{ name: `Heizung und Warmwasser ${suffix}`, betrkvItem: 6, consumptionBased: true }
	]);
	const {
		ids: [allocationKeyId]
	} = await seedRows(page.request, 'allocationKeys', [
		{ name: `Wärme 70/30 ${suffix}`, kind: 'mixed', meterKind: 'heat', consumptionPercent: 70 },
		{
			name: `Warmwasser 70/30 ${suffix}`,
			kind: 'mixed',
			meterKind: 'hot_water',
			consumptionPercent: 70
		}
	]);
	await seedRows(page.request, 'costItems', [
		{
			propertyId,
			categoryId,
			allocationKeyId,
			description: bill.fuel === 'other' ? 'Wärmepumpenstrom' : 'Wärmelieferung',
			periodStart: start,
			periodEnd: end,
			...bill
		}
	]);
	const { ids } = await seedRows(page.request, 'meters', [
		{ propertyId, unitId, kind: 'heat', unit: 'kWh' },
		{ propertyId, unitId, kind: 'hot_water', unit: 'm³' }
	]);
	await seedRows(
		page.request,
		'meterReadings',
		ids.flatMap((meterId, index) => [
			{ meterId, readAt: start, value: 0 },
			{ meterId, readAt: end, value: index ? 24 : 12000 }
		])
	);
	const id = await createDraft(page, propertyId, start, end);
	await expect(
		page.getByText(/blockiert die Freigabe.*enthält Heizung und Warmwasser/)
	).toBeVisible();
	await page.getByRole('link', { name: 'Heizkosten aufteilen' }).click();
	return { id, leaseId };
}

test('keeps thermal output and electricity separate when changing a heat pump method', async ({
	page
}) => {
	await combinedDraft(page, { fuel: 'other', amount: 100000, fuelKwh: 3000 });
	const method = page.getByLabel('Wärme für Warmwasser bestimmen');
	const thermal = page.getByLabel('Abgegebene Wärme (kWh)');
	const electricity = page.getByLabel('Stromverbrauch der Wärmepumpe');
	const submit = page.getByRole('button', { name: 'In den Entwurf übernehmen' });
	await page.getByLabel('Wärmeerzeugung').selectOption('pump');
	await thermal.fill('10000');
	await page.getByLabel('Wärme für Warmwasser (kWh)').fill('2500');
	await submit.click();
	await page.getByRole('link', { name: 'Heizkosten bearbeiten' }).click();
	await method.selectOption('volume');
	await expect(electricity).toHaveValue('');
	await page.getByLabel('Gemessenes Warmwasservolumen').fill('20');
	await page.getByLabel('Mittlere Warmwassertemperatur').fill('60');
	await page
		.getByLabel('Begründung für die Abrechnung')
		.fill('Messung nur mit aufwendigem Umbau möglich.');
	await electricity.fill('3200');
	await method.selectOption('area');
	await expect(electricity).toHaveValue('3200');
	await method.selectOption('meter');
	await expect(thermal).toHaveValue('');
	await expect(submit).toBeDisabled();
	await method.selectOption('volume');
	await expect(page.getByRole('region', { name: 'Vorschau' })).toContainText(
		'750 von 3.000 kWh Strom'
	);
	await submit.click();
	await approve(page);
	await expect(page.getByRole('region', { name: 'Heizkosten' })).toContainText(
		'Heizung 750,00 € · Warmwasser 250,00 €'
	);
});

test('splits a combined bill in the draft and prints the frozen calculation', async ({ page }) => {
	const { id, leaseId } = await combinedDraft(page, {
		fuel: 'district_heating',
		amount: 150000,
		fuelKwh: 15000
	});
	const submit = page.getByRole('button', { name: 'In den Entwurf übernehmen' });
	await page.getByLabel('Wärme für Warmwasser (kWh)').fill('16000');
	await expect(submit).toBeDisabled();
	await page.getByLabel('Wärme für Warmwasser (kWh)').fill('3000');
	await expect(page.getByRole('region', { name: 'Vorschau' })).toContainText(
		'3.000 von 15.000 kWh'
	);
	await page.setViewportSize({ width: 375, height: 812 });
	await expect
		.poll(() => page.evaluate(() => document.documentElement.scrollWidth))
		.toBeLessThanOrEqual(375);
	await submit.click();
	await expect(page.getByRole('region', { name: 'Heizkosten' })).toContainText(
		'Heizung 1.200,00 € · Warmwasser 300,00 €'
	);
	await page.setViewportSize({ width: 1280, height: 840 });
	await approve(page);
	await expect(page.getByRole('link', { name: 'Heizkosten bearbeiten' })).toHaveCount(0);
	const text = await pdfOf(page, `/betriebskosten/abrechnungen/${id}/pdf/${leaseId}`);
	expect(text).toContain('3.000 von 15.000 kWh');
	expect(text).toContain('§ 9 HeizkostenV');
	await page.getByRole('button', { name: 'Korrektur erstellen' }).click();
	await page.getByRole('link', { name: 'Heizkosten bearbeiten' }).click();
	await expect(page.getByLabel('Wärme für Warmwasser (kWh)')).toHaveValue('3000');
});

test('values an oil tank and removes the boiler consumption from shared electricity', async ({
	page
}) => {
	const suffix = crypto.randomUUID().slice(0, 8);
	const year = Number(berlinToday().slice(0, 4)) - 1;
	const start = `${year}-01-01`,
		end = `${year}-12-31`;
	const { propertyId, unitId } = await seedLease(page.request, {
		unit: { floorArea: 80 },
		lease: { startDate: start }
	});
	const {
		ids: [heat, light]
	} = await seedRows(page.request, 'costCategories', [
		{ name: `Heizung ${suffix}`, betrkvItem: 4, consumptionBased: true },
		{ name: `Beleuchtung ${suffix}`, betrkvItem: 11 }
	]);
	const {
		ids: [heatKey, area]
	} = await seedRows(page.request, 'allocationKeys', [
		{ name: `Ölheizung ${suffix}`, kind: 'mixed', meterKind: 'heat', consumptionPercent: 70 },
		{ name: `Fläche ${suffix}`, kind: 'area' }
	]);
	const period = { propertyId, periodStart: start, periodEnd: end };
	const {
		ids: [, electricity]
	} = await seedRows(page.request, 'costItems', [
		{
			...period,
			categoryId: heat,
			allocationKeyId: heatKey,
			description: 'Öllieferung',
			amount: 120000,
			fuel: 'oil'
		},
		{
			...period,
			categoryId: light,
			allocationKeyId: area,
			description: 'Stromrechnung',
			amount: 30000
		}
	]);
	const {
		ids: [meterId]
	} = await seedRows(page.request, 'meters', [{ propertyId, unitId, kind: 'heat', unit: 'kWh' }]);
	await seedRows(page.request, 'meterReadings', [
		{ meterId, readAt: start, value: 0 },
		{ meterId, readAt: end, value: 7500 }
	]);
	await createDraft(page, propertyId, start, end);
	await page.getByRole('link', { name: 'Heizkosten aufteilen' }).click();
	await page.getByLabel('Wärme für Warmwasser bestimmen').selectOption('none');
	await page.getByLabel('Liefermenge (l)').fill('1000');
	await page.getByLabel('Beleg hinzufügen').selectOption(electricity);
	await page.getByLabel('Stromverbrauch laut Rechnung').fill('1000');
	await page.getByLabel('Davon Betriebsstrom').fill('200');
	await page.getByRole('button', { name: 'Anfangsbestand hinzufügen' }).click();
	await page.getByLabel('Menge (l)', { exact: true }).fill('100');
	await page.getByLabel('Wert (€)', { exact: true }).fill('90');
	await page.getByLabel('Endbestand (l)').fill('300');
	await expect(page.getByRole('region', { name: 'Vorschau' })).toContainText('700 von 1.000 l');
	await page.getByRole('button', { name: 'In den Entwurf übernehmen' }).click();
	// 100 l at €0.90 + 700 l at €1.20 + €60 power. Lighting receives the other €240.
	await expect(page.getByRole('region', { name: 'Heizkosten' })).toContainText('Heizung 990,00 €');
	await expect(page.locator('.stats')).toContainText('1.230,00 €');
	await page.locator('summary').filter({ hasText: 'Gesamtkosten' }).click();
	await expect(
		page
			.getByRole('table', { name: 'Belege' })
			.getByRole('link', { name: 'Betriebsstrom · Stromrechnung' })
	).toHaveAttribute('href', `/betriebskosten/belege/${electricity}`);
	await approve(page);
	await createDraft(page, propertyId, `${year + 1}-01-01`, `${year + 1}-12-31`);
	await page.getByRole('link', { name: 'Heizkosten aufteilen' }).click();
	await expect(page.getByLabel('Menge (l)', { exact: true })).toHaveValue('300');
	await expect(page.getByLabel('Wert (€)', { exact: true })).toHaveValue('360,00');
	await page.getByLabel('Wärmeerzeugung').selectOption('pellets');
	await expect(page.getByLabel('Menge (kg)', { exact: true })).toHaveCount(0);
	await page.getByLabel('Wärmeerzeugung').selectOption('oil');
	await expect(page.getByLabel('Menge (l)', { exact: true })).toHaveValue('300');
});

test('reviews a room bill with vacancy before approval and prints only the tenant share', async ({
	page
}) => {
	const year = Number(berlinToday().slice(0, 4)) - 1;
	const start = year + '-01-01',
		end = year + '-12-31';
	const suffix = crypto.randomUUID().slice(0, 8);
	const row = async (table: string, values: Record<string, unknown>) =>
		(await seedRows(page.request, table, [values])).ids[0];
	const propertyId = await row('properties', {
		name: 'WG ' + suffix,
		street: 'Musterweg 1',
		postalCode: '10115',
		city: 'Berlin'
	});
	const unitId = await row('units', {
		name: 'Wohnung ' + suffix,
		propertyId,
		kind: 'apartment',
		floorArea: 60
	});
	const roomId = await row('unitRooms', {
		name: 'Gartenzimmer',
		floorArea: 20,
		unitId,
		startDate: start
	});
	await row('unitRooms', { name: 'Hofzimmer', floorArea: 20, unitId, startDate: start });
	const tenantId = await row('tenants', { firstName: 'Mara', lastName: 'West-' + suffix });
	const leaseId = await row('leases', { unitId, roomId, startDate: start, baseRent: 50000 });
	await row('leaseTenants', { leaseId, tenantId });
	await row('rentChanges', { leaseId, validFrom: start, baseRent: 50000, reason: 'initial' });
	const categoryId = await row('costCategories', {
		name: 'Heizung ' + suffix,
		betrkvItem: 4,
		allocable: true,
		consumptionBased: true
	});
	const allocationKeyId = await row('allocationKeys', {
		name: 'Messdienst ' + suffix,
		kind: 'direct'
	});
	const costItemId = await row('costItems', {
		propertyId,
		categoryId,
		allocationKeyId,
		description: 'Wärme ' + suffix,
		periodStart: start,
		periodEnd: end,
		amount: 15000
	});
	await row('costItemUnitAmounts', { costItemId, unitId, amount: 15000 });
	await page.goto('/objekte/' + propertyId + '/einheiten/' + unitId + '/umlage');
	await page.waitForLoadState('networkidle');
	const plan = page.locator('form').filter({ hasText: 'Verteilung für die Wohnung' });
	await plan.getByLabel('Gültig ab').fill(start);
	await plan.getByLabel('Gemeinschaftsfläche').selectOption('equal');
	await plan.getByLabel('Wohnungskosten').selectOption('area');
	await plan.getByRole('button', { name: 'Verteilung speichern' }).click();
	await expect(page.getByText('Ab ' + german(start), { exact: true })).toBeVisible();
	const statementId = await createDraft(page, propertyId, start, end);
	await expect(page.getByRole('button', { name: /^Freigeben: / })).toHaveCount(0);
	await page.waitForLoadState('networkidle');
	const proof = page.locator('#zimmernachweise form');
	await proof.getByLabel(/Gartenzimmer/).fill('100,00');
	await proof.getByLabel(/Hofzimmer/).fill('50,00');
	await proof.getByLabel(/Nachweis und Begründung/).fill('Interne Referenz 862');
	await proof.getByRole('button', { name: 'Nachweis speichern' }).click();
	await expect(page.locator('#zimmernachweise summary')).toContainText('Nachweis erfasst');
	await expect(page.locator('.stats')).toContainText('50,00 €');
	await page.waitForLoadState('networkidle');
	await approve(page);
	const letter = await pdfOf(
		page,
		'/betriebskosten/abrechnungen/' + statementId + '/pdf/' + leaseId
	);
	expect(letter).toContain('Gartenzimmer');
	expect(letter).toContain('100,00 €');
	expect(letter).not.toContain('Hofzimmer');
	expect(letter).not.toContain('Interne Referenz');
});
