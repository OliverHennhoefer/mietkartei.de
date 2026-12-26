import { expect, test } from '@playwright/test';
import { concatTransformationMatrix, drawObject, PDFDocument } from 'pdf-lib';
import { statementLetter } from '../src/lib/domain/statement-letter';
import { computeTool, newToolState } from '../src/lib/domain/statement-tool';
import { renderLetter } from '../src/lib/server/pdf';
import { watchCspViolations } from './csp';

async function pdf(name: string, ...pages: string[][]) {
	const document = await PDFDocument.create();
	for (const lines of pages) {
		const page = document.addPage();
		lines.forEach((text, i) => page.drawText(text, { x: 40, y: 765 - i * 32, size: 15 }));
	}
	return { name, mimeType: 'application/pdf', buffer: Buffer.from(await document.save()) };
}

test('reads two documents locally, shows the source and commits the checked fields only', async ({
	page
}) => {
	const violations = watchCspViolations(page);
	await page.goto('/einstellungen/datenuebernahme');
	await page.getByRole('link', { name: 'Bestand aus Dokumenten übernehmen' }).click();
	const posts: string[] = [];
	page.on('request', (request) => {
		if (request.method() === 'POST') posts.push(request.postData() ?? '');
	});
	await page
		.getByLabel('Mietvertrag', { exact: true })
		.setInputFiles(
			await pdf(
				'privat.pdf',
				[
					'Mietobjekt: Quellenweg 67, 24103 Kiel',
					'Wohnung: DG links',
					'Wohnfläche: 71,5 m²',
					'Mieter: Anna Quellenbach',
					'Mietbeginn: 01.04.2022',
					'Vertraulicher Anhang'
				],
				[
					'Nettokaltmiete: 800,00 €',
					'Betriebskostenvorauszahlung: 100 €',
					'Heizkostenvorauszahlung: 70 €',
					'Kaution: 2.400,00 €'
				]
			)
		);
	await page
		.getByLabel('Vorjahresabrechnung', { exact: true })
		.setInputFiles(
			await pdf('vorjahr.pdf', [
				'Betriebskostenabrechnung 2025',
				'Wohnfläche: 72 m²',
				'Ihr Kostenanteil: 2.173,00 €',
				'Geleistete Vorauszahlungen: 2.040,00 €',
				'Nachzahlung: 133,00 €'
			])
		);
	await page.getByRole('button', { name: 'Vorschläge prüfen' }).click();
	await expect(page.getByText('Abweichende Angaben bei', { exact: false })).toBeVisible();
	await expect(page.getByLabel('Straße und Hausnummer', { exact: true })).toHaveValue(
		'Quellenweg 67'
	);
	await expect(page.locator('[name=floorArea]')).toHaveValue('');
	await expect(page.locator('[name=baseRent]')).toHaveValue('800,00');
	await expect(page.getByText(/monatlichen Beträge bei Vertragsbeginn/)).toBeVisible();
	await expect(page.locator('[name=notes]')).toHaveValue(/Nachzahlung: 133,00/);
	await expect(page.getByText('Die Beträge stimmen überein.', { exact: false })).toBeVisible();
	await page.getByRole('button', { name: /Kaltmiete im Original/ }).click();
	const dialog = page.getByRole('dialog', { name: 'Original ansehen' });
	await expect(dialog.getByText('Seite 2 von 2')).toBeVisible();
	await expect(dialog.locator('canvas')).toBeVisible();
	await dialog.getByRole('button', { name: 'Schließen' }).click();
	await page.getByRole('button', { name: '71,5 verwenden' }).click();
	await expect(page.locator('[name=floorArea]')).toHaveValue('71,5');
	await page.locator('[name=baseRent]').fill('850,00');
	await expect(page.getByText(/Monatlich 1\.020,00/)).toBeVisible();
	await expect(page.getByText('Anna Quellenbach (neu)')).toBeVisible();
	expect(posts).toHaveLength(0);
	await page.getByLabel('Ich habe die Angaben').check();
	await page.getByRole('button', { name: 'Mietvertrag übernehmen' }).click();
	await expect(page).toHaveURL(/\/vertraege\/[\w-]+$/);
	expect(posts).toHaveLength(1);
	expect(posts[0]).not.toMatch(/privat\.pdf|vorjahr\.pdf|Vertraulicher|%PDF/);
	await expect(page.getByText('Anna Quellenbach').first()).toBeVisible();
	await page.goto('/objekte/uebernehmen');
	await page
		.getByLabel('Mietvertrag', { exact: true })
		.setInputFiles(
			await pdf('erneut.pdf', [
				'Mietobjekt: Quellenweg 67, 24103 Kiel',
				'Wohnung: DG links',
				'Mieter: Anna Quellenbach',
				'Mietbeginn: 01.04.2022',
				'Kaltmiete: 850 €'
			])
		);
	await page.getByRole('button', { name: 'Vorschläge prüfen' }).click();
	await page.getByRole('button', { name: 'Quellenweg 67 verwenden' }).click();
	await page.getByRole('button', { name: 'DG links verwenden' }).click();
	await expect(page.getByText('Anna Quellenbach (neu)')).toHaveCount(0);
	await page.getByRole('combobox', { name: 'Mieter', exact: true }).fill('Quellenbach');
	await page.getByRole('option', { name: 'Anna Quellenbach' }).click();
	await page.getByLabel('Ich habe die Angaben').check();
	await page.getByRole('button', { name: 'Mietvertrag übernehmen' }).click();
	await expect(page.getByRole('alert')).toContainText('schon einen Mietvertrag');
	await expect(page.locator('[name=baseRent]')).toHaveValue('850,00');
	expect(violations).toEqual([]);
});

test('reads a scanned statement on a phone and allows discarding the draft', async ({ page }) => {
	test.setTimeout(60_000);
	const violations = watchCspViolations(page);
	await page.setViewportSize({ width: 375, height: 800 });
	await page.goto('/objekte/uebernehmen');
	const data = await page.evaluate(() => {
		const canvas = document.createElement('canvas');
		canvas.width = 1200;
		canvas.height = 520;
		const ctx = canvas.getContext('2d')!;
		ctx.fillStyle = 'white';
		ctx.fillRect(0, 0, 1200, 520);
		ctx.fillStyle = 'black';
		ctx.font = '44px Arial';
		[
			'Betriebskostenabrechnung 2025',
			'Objekt: Finkenweg 8, 24103 Kiel',
			'Wohnung: Erdgeschoss',
			'Wohnfläche: 66 qm',
			'Mieter: Max Winter'
		].forEach((line, i) => ctx.fillText(line, 60, 90 + 100 * i));
		return canvas.toDataURL().split(',')[1];
	});
	await page.getByLabel('Vorjahresabrechnung', { exact: true }).setInputFiles({
		name: 'seite.png',
		mimeType: 'image/png',
		buffer: Buffer.from(data, 'base64')
	});
	await page.getByRole('button', { name: 'Vorschläge prüfen' }).click();
	await expect(page.locator('[name=street]')).toHaveValue('Finkenweg 8', { timeout: 35000 });
	await expect(page.locator('[name=baseRent]')).toHaveCount(0);
	await page.getByLabel('Mieter und Mietvertrag übernehmen').check();
	await expect(page.locator('[name=tenantIds]')).toHaveCount(0);
	await expect(page.getByText('Max Winter · Vorjahresabrechnung', { exact: false })).toBeVisible();
	expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);
	await page.getByRole('button', { name: 'Entwurf verwerfen' }).click();
	await expect(page.getByRole('button', { name: 'Vorschläge prüfen' })).toBeDisabled();
	expect(violations).toEqual([]);
});

test('renders a monochrome scanner PDF instead of a blank page', async ({ page }) => {
	test.setTimeout(60_000);
	const doc = await PDFDocument.create();
	const scan = doc.addPage([256, 256]);
	// Each CCITT Group 3 code pair represents eight white and eight black pixels.
	const bits = '10011000101'.repeat(16 * 256);
	const image = doc.context.stream(
		Uint8Array.from(bits.match(/.{8}/g)!, (byte) => parseInt(byte, 2)),
		{
			Type: 'XObject',
			Subtype: 'Image',
			Width: 256,
			Height: 256,
			ColorSpace: 'DeviceGray',
			BitsPerComponent: 1,
			Filter: 'CCITTFaxDecode',
			DecodeParms: { K: 0, Columns: 256, Rows: 256, EndOfBlock: false }
		}
	);
	const name = scan.node.newXObject('scan', doc.context.register(image));
	scan.pushOperators(concatTransformationMatrix(256, 0, 0, 256, 0, 0), drawObject(name));
	await page.goto('/objekte/uebernehmen');
	await page.getByLabel('Vorjahresabrechnung', { exact: true }).setInputFiles({
		name: 'scan.pdf',
		mimeType: 'application/pdf',
		buffer: Buffer.from(await doc.save())
	});
	await page.getByRole('button', { name: 'Vorschläge prüfen' }).click();
	await page.getByRole('button', { name: 'Vorjahresabrechnung ansehen' }).click({ timeout: 35000 });
	const canvas = page.getByRole('dialog').locator('canvas');
	await expect(canvas).toBeVisible();
	const hasBlackAndWhite = await canvas.evaluate((el: HTMLCanvasElement) => {
		const row = el.getContext('2d')!.getImageData(0, 0, el.width, 1).data;
		const red = row.filter((_, index) => index % 4 === 0);
		return red.includes(0) && red.includes(255);
	});
	expect(hasBlackAndWhite).toBe(true);
});

test('prepares a flat from a previous mietkartei statement, without booking its balance', async ({
	page
}) => {
	const now = '2026-03-01';
	const state = newToolState(now);
	state.property = {
		street: 'Ulmenweg 22',
		city: 'Frankfurt am Main',
		postalCode: '60311',
		name: 'Haus am Bach'
	};
	state.landlord.name = 'Manfred Beispiel';
	state.units[0].area = '74,3';
	Object.assign(state.units[0].tenancies[0], {
		firstName: 'Marla',
		lastName: 'Eckstein',
		persons: '1',
		operatingCostPrepayment: '100'
	});
	state.items[0].amount = '1100';
	const statement = computeTool(state, now).statement!.leases[0];
	const bytes = await renderLetter(statementLetter(statement));
	await page.goto('/objekte/uebernehmen');
	await page.getByLabel('Vorjahresabrechnung', { exact: true }).setInputFiles({
		name: 'abrechnung.pdf',
		mimeType: 'application/pdf',
		buffer: Buffer.from(bytes)
	});
	await page.getByRole('button', { name: 'Vorschläge prüfen' }).click();
	await expect(page.locator('[name=street]')).toHaveValue('Ulmenweg 22');
	await expect(page.locator('[name=unitName]')).toHaveValue('Wohnung 1');
	await expect(page.locator('[name=floorArea]')).toHaveValue('74,3');
	await expect(page.locator('[name=notes]')).toHaveValue(/Guthaben 100,00/);
	await page.getByLabel('Ich habe die Angaben').check();
	await page.getByRole('button', { name: 'Wohnung übernehmen' }).click();
	await expect(page).toHaveURL(/\/objekte\/[\w-]+\/einheiten\/[\w-]+$/);
});
