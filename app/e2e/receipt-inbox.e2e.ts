import { test, expect, type Page } from '@playwright/test';
import { PDFDocument } from 'pdf-lib';
import { invoiceFixture } from '../src/lib/domain/invoice-fixture';
import { seedLease, seedRows } from './seed';

// The account export test later in the suite starts with an empty document store.
async function removeOriginals(page: Page, names: string[]) {
	await page.goto('/dokumente');
	for (const name of names) {
		const row = page.getByRole('row').filter({ hasText: name });
		await row.getByRole('link', { name, exact: true }).click();
		page.once('dialog', (dialog) => dialog.accept());
		await page.getByRole('dialog', { name }).getByRole('button', { name: 'Löschen' }).click();
		await expect(row).toHaveCount(0);
	}
}

const inbox = '/betriebskosten/belege/eingang';
test('reviews a stored receipt, links an expense and accepts only the next matching XML', async ({
	page
}) => {
	const tag = crypto.randomUUID().slice(0, 8);
	const supplier = `Grün ${tag} GmbH`;
	const street = `Waldweg ${tag}`;
	const { propertyId } = await seedLease(page.request, {
		property: { street, postalCode: '10115' }
	});
	await seedRows(page.request, 'expenses', [
		{
			propertyId,
			description: supplier,
			amount: 11900,
			date: '2025-01-30',
			category: 'operating_costs'
		}
	]);
	const invoice = (month: string) => ({
		name: `${tag}-${month}.xml`,
		mimeType: 'application/xml',
		buffer: Buffer.from(invoiceFixture(month, supplier, street))
	});
	await page.goto('/betriebskosten/belege');
	await page.getByRole('link', { name: /Belegeingang/ }).click();
	await page.waitForLoadState('networkidle');
	const input = page.getByLabel('Rechnungen auswählen');
	await input.setInputFiles([invoice('01'), { ...invoice('01'), name: 'kopie.xml' }]);
	await expect(page.getByText(/Diese Datei liegt bereits/)).toBeVisible();
	await expect(page.getByLabel('Lieferant', { exact: true })).toHaveValue(supplier);
	await expect(page.getByRole('combobox', { name: 'Objekt', exact: true })).toHaveValue(propertyId);
	await expect(page.getByLabel('Bruttobetrag in €')).toHaveValue('119,00');
	await page.getByRole('button', { name: 'Entwurf speichern' }).click();
	await expect(page.getByText('Entwurf gespeichert.')).toBeVisible();
	await page.reload();
	await page.getByRole('checkbox', { name: /30\.01\.2025/ }).check();
	await page.getByLabel('Folgerechnungen automatisch übernehmen').check();
	await page.getByRole('button', { name: 'Beleg übernehmen' }).click();
	await expect(page.getByText('Aktive Folgeregeln (1)')).toBeVisible();
	await page.getByRole('link', { name: 'Zum Beleg' }).click();
	await expect(page.getByText('Rechnung RE-2025-01')).toBeVisible();
	await page.goto(inbox);
	await page.waitForLoadState('networkidle');
	await input.setInputFiles(invoice('02'));
	await expect(page.getByText(/Automatisch übernommen\./)).toBeVisible();
	await page.getByText('Aktive Folgeregeln (1)').click();
	await page.getByRole('button', { name: 'Deaktivieren' }).click();
	await expect(page.getByText('Regel deaktiviert.')).toBeVisible();
	await removeOriginals(page, [invoice('01').name, invoice('02').name]);
});

test('extracts PDF text, embedded XML and a photo locally in one batch', async ({ page }) => {
	test.setTimeout(65000);
	const tag = crypto.randomUUID().slice(0, 8);
	const doc = await PDFDocument.create();
	doc
		.addPage()
		.drawText(`Rechnungsnummer: PDF-${tag}\nGesamtbetrag: 333,55 EUR`, { x: 60, y: 700 });
	const pdf = Buffer.from(await doc.save());
	await doc.attach(Buffer.from(invoiceFixture('01', `Natur ${tag} GmbH`)), 'factur-x.xml', {
		mimeType: 'application/xml'
	});
	const embedded = Buffer.from(await doc.save());
	await page.goto(inbox);
	await page.waitForLoadState('networkidle');
	const external: string[] = [];
	page.on('request', (req) => {
		if (/^https?:/.test(req.url()) && new URL(req.url()).origin !== new URL(page.url()).origin)
			external.push(req.url());
	});
	const data = await page.evaluate((tag) => {
		const canvas = window.document.createElement('canvas');
		canvas.width = 1200;
		canvas.height = 420;
		const ctx = canvas.getContext('2d')!;
		ctx.fillStyle = 'white';
		ctx.fillRect(0, 0, 1200, 420);
		ctx.fillStyle = 'black';
		ctx.font = '48px sans-serif';
		ctx.fillText('Gartenpflege GmbH', 70, 100);
		ctx.fillText('Rechnungsnummer: ' + tag, 70, 200);
		ctx.fillText('Gesamtbetrag: 345,67 EUR', 70, 300);
		return canvas.toDataURL('image/png').split(',')[1];
	}, tag);
	await page.getByLabel('Rechnungen auswählen').setInputFiles([
		{ name: `${tag}.pdf`, mimeType: 'application/pdf', buffer: pdf },
		{ name: `${tag}-hybrid.pdf`, mimeType: 'application/pdf', buffer: embedded },
		{ name: `${tag}.png`, mimeType: 'image/png', buffer: Buffer.from(data, 'base64') }
	]);
	await expect(page.getByText('3 neue Entwürfe warten auf Prüfung.')).toBeVisible({
		timeout: 45000
	});
	const queue = page.getByRole('navigation', { name: 'Offene Belege' });
	await expect(queue.getByText(/PDF · 333,55/)).toBeVisible();
	await expect(queue.getByText(/ZUGFeRD · 119,00/)).toBeVisible();
	await expect(queue.getByText(/Scan · 345,67/)).toBeVisible();
	expect(external).toEqual([]);
	await page.setViewportSize({ width: 375, height: 812 });
	expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);
	await page.setViewportSize({ width: 1280, height: 800 });
	await removeOriginals(page, [tag + '.pdf', tag + '-hybrid.pdf', tag + '.png']);
});

test('keeps split positions across a reload and accepts only a balanced invoice', async ({
	page
}) => {
	const tag = crypto.randomUUID().slice(0, 8);
	const street = 'Auenweg ' + tag;
	const supplier = 'Teich ' + tag + ' GmbH';
	await seedLease(page.request, { property: { street, postalCode: '10115' } });
	await page.goto(inbox);
	await page.waitForLoadState('networkidle');
	await page.getByLabel('Rechnungen auswählen').setInputFiles({
		name: tag + '.xml',
		mimeType: 'application/xml',
		buffer: Buffer.from(invoiceFixture('01', supplier, street))
	});
	await expect(page.getByLabel('Lieferant', { exact: true })).toHaveValue(supplier);
	await page.getByRole('button', { name: 'Betrag aufteilen' }).click();
	const amount = page.getByLabel('Betrag in €', { exact: true });
	await amount.nth(0).fill('100,00');
	await amount.nth(1).fill('18,99');
	await expect(page.getByText(/Differenz zur Rechnung/)).toBeVisible();
	const accept = page.getByRole('button', { name: 'Positionen übernehmen' });
	await expect(accept).toBeDisabled();
	await page.getByLabel('Beschreibung', { exact: true }).nth(1).fill('Reinigung Treppenhaus');
	await page
		.getByRole('combobox', { name: 'Kostenart' })
		.nth(1)
		.selectOption({ label: 'Gebäudereinigung und Ungezieferbekämpfung' });
	await page.getByRole('button', { name: 'Entwurf speichern' }).click();
	await expect(page.getByText('Entwurf gespeichert.')).toBeVisible();
	await page.reload();
	await expect(amount.nth(1)).toHaveValue('18,99');
	await amount.nth(1).fill('19,00');
	await accept.click();
	await expect(page.getByText('Positionen übernommen.')).toBeVisible();
	await page.getByRole('link', { name: 'Position 2', exact: true }).click();
	await expect(page.getByText('Gemeinsame Datei aller Positionen')).toBeVisible();
	await expect(page.getByRole('link', { name: tag + '.xml' })).toBeVisible();
	await removeOriginals(page, [tag + '.xml']);
});
