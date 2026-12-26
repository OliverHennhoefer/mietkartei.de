import { expect, test } from '@playwright/test';
import { unzipSync } from 'fflate';
import { pdfText } from './pdf-text';
import { seedLease, seedRows } from './seed';

test('previews, saves and files a template for two leases, with a separate PDF for each', async ({
	page,
	baseURL
}) => {
	const { request } = page;
	const sender = await request.post('/einstellungen/profil?/landlord', {
		form: {
			landlordName: 'Vera Vermieterin',
			street: 'Gartenweg 1',
			postalCode: '10115',
			city: 'Berlin'
		},
		headers: { origin: baseURL! }
	});
	expect(sender.ok()).toBe(true);
	const { propertyId, leaseId } = await seedLease(request, {
		unit: { name: 'EG links' },
		tenant: { lastName: 'Sommer', salutation: 'Frau' }
	});
	const {
		ids: [unitId]
	} = await seedRows(request, 'units', [{ propertyId, name: 'OG rechts', kind: 'apartment' }]);
	const {
		ids: [tenantId]
	} = await seedRows(request, 'tenants', [
		{ firstName: 'Hans', lastName: 'Winter', salutation: 'Herr' }
	]);
	const {
		ids: [second]
	} = await seedRows(request, 'leases', [{ unitId, startDate: '2025-01-01', baseRent: 65000 }]);
	await seedRows(request, 'leaseTenants', [{ tenantId, leaseId: second }]);
	// A correction made in another tab must never silently reduce a series to one letter.
	async function changeAddress(street: string) {
		const response = await request.post(`/mieter/${tenantId}/bearbeiten?/update`, {
			form: { firstName: 'Hans', lastName: 'Winter', street, postalCode: '10115', city: 'Berlin' },
			headers: { origin: baseURL! }
		});
		expect(response.ok()).toBe(true);
	}
	const changed = page.getByText(/Die Briefdaten haben sich geändert/);

	await page.goto(`/objekte/${propertyId}`);
	await page.getByRole('link', { name: 'Briefe', exact: true }).click();
	await page.getByLabel('Briefvorlage').selectOption({ label: 'Zählerstände anfordern' });
	await expect(page.getByLabel('Betreff')).toHaveValue('Zählerstände für {{Einheit}}');
	await page.getByRole('button', { name: 'Alle auswählen' }).click();
	const preview = page.getByRole('article');
	await expect(preview).toContainText('Guten Tag Frau Sommer,');
	await page.getByLabel('Vorschau für').selectOption({ index: 1 });
	await expect(preview).toContainText('Guten Tag Herr Winter,');
	await expect(preview).not.toContainText('Sommer');
	await page.getByLabel('Betreff').fill('Ablesung für ');
	await page.getByRole('button', { name: 'Einheit', exact: true }).click();
	await expect(preview).toContainText('Ablesung für OG rechts');
	await page.getByText('Als Vorlage speichern', { exact: true }).click();
	const name = `Ablesung ${crypto.randomUUID().slice(0, 6)}`;
	await page.getByLabel('Name der Vorlage').fill(name);
	await changeAddress('Parkweg 1');
	await page.getByRole('button', { name: 'Vorlage speichern', exact: true }).click();
	await expect(page.getByText('Vorlage gespeichert.')).toBeVisible();
	await expect(page.getByRole('button', { name: 'Vorlage aktualisieren' })).toBeVisible();
	await expect(changed).toBeVisible();
	await expect(page.getByRole('button', { name: 'Brief als PDF ablegen' })).toBeDisabled();
	await page.reload();
	await page.getByLabel('Briefvorlage').selectOption({ label: name });
	await expect(page.getByLabel('Betreff')).toHaveValue('Ablesung für {{Einheit}}');
	await page.getByRole('button', { name: 'Alle auswählen' }).click();
	try {
		const fileBoth = page.getByRole('button', { name: '2 Briefe als PDFs ablegen' });
		const draft = '{{Anrede}}\n\nBitte melden Sie die Zählerstände bis Freitag.';
		await page.getByLabel('Brieftext').fill(draft);
		await changeAddress('Parkweg 2');
		await fileBoth.click();
		await expect(changed).toBeVisible();
		await expect(page.getByLabel('Brieftext')).toHaveValue(draft);
		await page.getByLabel(/Hans Winter/).check();
		await expect(changed).toBeHidden();
		await page.getByLabel('Vorschau für').selectOption({ index: 1 });
		await expect(preview).toContainText('Parkweg 2');
		await fileBoth.click();
		const link = page.getByRole('link', { name: '2 Briefe als ZIP' });
		await expect(link).toBeVisible();
		const zip = await request.get((await link.getAttribute('href'))!);
		expect(zip.ok()).toBe(true);
		const pdfs = Object.values(unzipSync(await zip.body()));
		expect(pdfs).toHaveLength(2);
		const [firstText, secondText] = await Promise.all(pdfs.map(pdfText));
		expect(firstText).toContain('Guten Tag Frau Sommer,');
		expect(firstText).not.toContain('Winter');
		expect(secondText).toContain('Ablesung für OG rechts');
		expect(secondText).toContain('Parkweg 2');
		expect(secondText).toContain('bis Freitag.');
		expect(secondText).not.toContain('Sommer');
		await page.goto(`/vertraege/${leaseId}/dokumente`);
		await expect(page.getByRole('table', { name: 'Dokumente' })).toContainText(
			'Ablesung für EG links'
		);
		await page.getByRole('link', { name: 'Brief schreiben' }).click();
		await expect(page.getByLabel(/Erika Sommer/)).toBeChecked();
		await expect(page.getByLabel(/Hans Winter/)).not.toBeChecked();
		await page.setViewportSize({ width: 390, height: 844 });
		await page.getByLabel('Briefvorlage').selectOption({ label: name });
		await page.getByText('Vorlage bearbeiten', { exact: true }).click();
		page.once('dialog', (dialog) => dialog.accept());
		await page.getByRole('button', { name: 'Vorlage löschen' }).click();
		await expect(page.getByText(/Vorlage gelöscht/)).toBeVisible();
		await expect(page.getByLabel('Betreff')).toHaveValue('Ablesung für {{Einheit}}');
		await expect(page.getByLabel(/Erika Sommer/)).toBeChecked();
		await expect(link).toBeVisible();
		await page.getByLabel('Betreff').fill('Rückfrage {{Mieterr}}');
		await expect(page.getByRole('button', { name: 'Brief als PDF ablegen' })).toBeDisabled();
		await page.getByLabel('Betreff').fill('Rückfrage {{Mieter}}');
		await expect(preview).toContainText('Rückfrage Erika Sommer');
		expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
			390
		);
		await page.getByRole('button', { name: 'Brief als PDF ablegen' }).click();
		await expect(page.getByRole('link', { name: 'PDF herunterladen', exact: true })).toBeVisible();
	} finally {
		// The account restore test expects only its own uploaded document. Remove just the
		// letters created on this test's property, even if a preview assertion failed.
		await page.goto(`/objekte/${propertyId}/briefe`);
		const history = page.getByRole('list', { name: 'Abgelegte Briefe' });
		const links = await history.locator('a[href^="/dokumente/"][href$="?inline=1"]').all();
		for (const link of links) {
			const documentId = (await link.getAttribute('href'))!.split('/')[2];
			const removed = await request.post('/dokumente?/delete', {
				form: { documentId },
				headers: { origin: baseURL! }
			});
			expect(removed.ok()).toBe(true);
		}
		await page.reload();
		await expect(history).toHaveCount(0);
	}
});
