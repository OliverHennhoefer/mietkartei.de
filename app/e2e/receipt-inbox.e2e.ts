import { expect, test, type Route } from '@playwright/test';
import { PDFDocument } from 'pdf-lib';
import { invoiceFixture } from '../src/lib/domain/invoice-fixture';
import { seedRows } from './seed';

function xmlFile(supplier: string) {
	return {
		name: `${supplier}.xml`,
		mimeType: 'application/xml',
		buffer: Buffer.from(invoiceFixture('02', supplier))
	};
}

test('requires a new allocation when the last billing circle of an XML draft was removed', async ({
	page,
	baseURL
}) => {
	const {
		ids: [propertyId]
	} = await seedRows(page.request, 'properties', [
		{ name: 'Testhaus', street: 'Weg 1', postalCode: '10115', city: 'Berlin' }
	]);
	const {
		ids: [circleId]
	} = await seedRows(page.request, 'billingCircles', [{ propertyId, name: 'Hof' }]);
	await page.goto('/betriebskosten/belege/eingang');
	await expect(page.getByRole('heading', { name: 'Belegeingang' })).toBeVisible();

	const fileInput = page.locator('input[type="file"][multiple]');
	await expect(fileInput).toBeEnabled();
	await fileInput.setInputFiles({
		name: 'garten.xml',
		mimeType: 'application/xml',
		buffer: Buffer.from(invoiceFixture('03', 'Gartenbau Test GmbH'))
	});

	await expect(page.getByRole('status')).toContainText('1 Datei zur Prüfung gespeichert');
	await expect(page.getByLabel('Lieferant')).toHaveValue('Gartenbau Test GmbH');
	await page.getByLabel('Objekt').selectOption(propertyId);
	const circle = page.getByLabel('Abrechnungskreis');
	await circle.selectOption(circleId);
	const saved = page.waitForResponse((response) => response.url().endsWith('?/review'));
	await page.getByRole('button', { name: 'Entwurf speichern' }).click();
	expect((await saved).ok()).toBe(true);

	const deleted = await page.request.post(
		`/objekte/${propertyId}/abrechnungskreise/${circleId}?/delete`,
		{
			headers: { origin: baseURL! },
			form: {}
		}
	);
	expect(deleted.ok()).toBe(true);
	await page.reload();
	await expect(fileInput).toBeEnabled();
	await expect(circle).toHaveValue(circleId);
	await expect(page.getByRole('button', { name: 'Als Beleg übernehmen' })).toBeDisabled();
	await circle.selectOption({ label: 'Alle Einheiten' });
	await page.getByRole('button', { name: 'Als Beleg übernehmen' }).click();

	await expect(page.getByText('Keine offenen Rechnungen')).toBeVisible();
});

test('requires a new confirmation after an edit changes the warnings', async ({ page }) => {
	const address = 'Gartenweg 27';
	const {
		ids: [propertyId]
	} = await seedRows(page.request, 'properties', [
		{ name: 'Gartenhaus', street: address, postalCode: '10115', city: 'Berlin' }
	]);
	await page.goto('/betriebskosten/belege/eingang');
	const upload = page.locator('input[type="file"][multiple]');
	const input = invoiceFixture('01', 'Park GmbH', address);
	const send = async (invoice: string) => {
		await expect(upload).toBeEnabled();
		await upload.setInputFiles({
			name: 'park.xml',
			mimeType: 'application/xml',
			buffer: Buffer.from(invoice)
		});
		await expect(page.getByLabel('Lieferant')).toHaveValue('Park GmbH');
		await expect(page.getByLabel('Objekt')).toHaveValue(propertyId);
	};
	await send(input);
	await page.getByRole('button', { name: 'Als Beleg übernehmen' }).click();
	await expect(page.getByLabel('Lieferant')).toHaveCount(0);
	await send(input.replace('RE-2025-01', 'RE-2025-02'));
	await expect(page.getByText(/Mögliche Dublette/)).toBeVisible();
	const confirmed = page.getByLabel('Hinweise geprüft, trotzdem übernehmen');
	await confirmed.check();
	await page.getByLabel('Bruttobetrag in €').fill('199,00');
	await expect(page.getByText(/Der Betrag weicht um mehr als 20/)).toBeVisible();
	await expect(page.getByText(/Mögliche Dublette/)).toHaveCount(0);
	await expect(confirmed).not.toBeChecked();
	await confirmed.check();
	await page.getByRole('button', { name: 'Als Beleg übernehmen' }).click();
	await expect(page.getByText('Keine offenen Rechnungen')).toBeVisible();
});

test('recognizes a PDF again after filing it and taking it back from documents', async ({
	page
}) => {
	const pdf = await PDFDocument.create();
	const sheet = pdf.addPage();
	for (const [i, text] of [
		'Lieferant: Elbe GmbH',
		'Rechnungsnummer: EL-319',
		'Rechnungsdatum: 31.03.2025',
		'Leistungszeitraum: März 2025',
		'Leistung: Gartenpflege',
		'Bruttobetrag: 119,00 EUR'
	].entries()) {
		sheet.drawText(text, { x: 40, y: 740 - i * 25, size: 12 });
	}
	await page.goto('/betriebskosten/belege/eingang');
	const upload = page.locator('input[type="file"][multiple]');
	await expect(upload).toBeEnabled();
	await upload.setInputFiles({
		name: 'elbe-319.pdf',
		mimeType: 'application/pdf',
		buffer: Buffer.from(await pdf.save())
	});
	await expect(page.getByText('1 Datei zur Prüfung gespeichert.')).toBeVisible();
	await expect(page.getByLabel('Lieferant')).toHaveValue('Elbe GmbH');
	await expect(page.getByLabel('Rechnungsnummer')).toHaveValue('EL-319');
	await expect(page.getByLabel('Bruttobetrag in €')).toHaveValue('119,00');
	const preview = page.getByTitle('elbe-319.pdf');
	const original = await preview.getAttribute('src');
	await page.getByRole('button', { name: 'Nur ablegen' }).click();
	const loose = page.locator('details.loose');
	await expect(loose).toBeVisible();
	await loose.locator('summary').click();
	await loose
		.getByRole('listitem')
		.filter({ hasText: 'elbe-319.pdf' })
		.getByRole('button', { name: 'Übernehmen', exact: true })
		.click();
	await expect(page.getByText('Dokument in den Belegeingang übernommen.')).toBeVisible();
	await expect(preview).toHaveAttribute('src', original!);
	await expect(page.getByLabel('Lieferant')).toHaveValue('Elbe GmbH');
	await expect(page.getByLabel('Rechnungsnummer')).toHaveValue('EL-319');
	await expect(page.getByLabel('Bruttobetrag in €')).toHaveValue('119,00');
	await page.getByRole('button', { name: 'Nur ablegen' }).click();
	await expect(page.getByText('Keine offenen Rechnungen')).toBeVisible();
});

test('refreshes once when filing a receipt and immediately uploading the next', async ({
	page
}) => {
	await page.goto('/betriebskosten/belege/eingang');
	const upload = page.locator('input[type="file"][multiple]');
	const supplier = page.getByLabel('Lieferant');
	const file = page.getByRole('button', { name: 'Nur ablegen' });
	await expect(upload).toBeEnabled();
	await upload.setInputFiles(xmlFile('Aue GmbH'));
	await expect(supplier).toHaveValue('Aue GmbH');

	// Hold the refresh after the server has committed the review. The previous
	// revision must stay locked until the queue has actually been replaced.
	const data = /\/betriebskosten\/belege\/eingang\/__data\.json/;
	const requests: string[] = [];
	page.on('request', (request) => {
		const url = new URL(request.url());
		if (data.test(url.pathname)) requests.push('refresh');
		if (url.search === '?/review' || url.search === '?/upload') requests.push(url.search);
	});
	const refresh = Promise.withResolvers<Route>();
	await page.route(data, (route) => refresh.resolve(route), { times: 1 });
	await file.click();
	const route = await refresh.promise;
	try {
		await expect(file).toBeDisabled();
		await expect(supplier).toBeDisabled();
		await expect(upload).toBeDisabled();
		await page
			.locator('form[action="?/review"]')
			.evaluate((form: HTMLFormElement) => form.requestSubmit());
	} finally {
		await route.continue();
	}
	await expect(page.getByText('Keine offenen Rechnungen')).toBeVisible();
	await expect(upload).toBeEnabled();
	await upload.setInputFiles(xmlFile('Erle GmbH'));
	await expect(page.getByText('1 Datei zur Prüfung gespeichert.')).toBeVisible();
	await expect(supplier).toHaveValue('Erle GmbH');
	expect(requests).toEqual(['?/review', 'refresh', '?/upload', 'refresh']);
	await file.click();
	await expect(page.getByText('Keine offenen Rechnungen')).toBeVisible();
	await page.reload();
	await expect(page.getByText('Keine offenen Rechnungen')).toBeVisible();
});

test('keeps unsaved edits across uploads and uses each saved revision for the next save', async ({
	page
}) => {
	await page.goto('/betriebskosten/belege/eingang');
	const upload = page.locator('input[type="file"][multiple]');
	const supplier = page.getByLabel('Lieferant');
	const queue = page.getByRole('navigation', { name: 'Offene Rechnungen' });
	await expect(upload).toBeEnabled();
	await upload.setInputFiles(xmlFile('Birke GmbH'));
	await expect(supplier).toHaveValue('Birke GmbH');
	await supplier.fill('Birke Nord GmbH');
	await upload.setInputFiles(xmlFile('Eiche GmbH'));
	await expect(queue.getByRole('link')).toHaveCount(2);
	await expect(supplier).toHaveValue('Birke Nord GmbH');
	const selected = await queue.getByRole('link', { name: /Birke GmbH/ }).getAttribute('href');
	await expect(page).toHaveURL(selected!);

	const save = page.getByRole('button', { name: 'Entwurf speichern' });
	await save.click();
	await expect(queue).toContainText('Birke Nord GmbH');
	await supplier.fill('Birke Süd GmbH');
	await save.click();
	await expect(queue).toContainText('Birke Süd GmbH');
	await page.reload();
	await expect(supplier).toHaveValue('Birke Süd GmbH');
	await expect(upload).toBeEnabled();
	await queue.getByRole('link', { name: /Eiche GmbH/ }).click();
	await expect(supplier).toHaveValue('Eiche GmbH');
	const file = page.getByRole('button', { name: 'Nur ablegen' });
	await file.click();
	await expect(page).toHaveURL('/betriebskosten/belege/eingang');
	await expect(supplier).toHaveValue('Birke Süd GmbH');
	await file.click();
	await expect(page.getByText('Keine offenen Rechnungen')).toBeVisible();
});
