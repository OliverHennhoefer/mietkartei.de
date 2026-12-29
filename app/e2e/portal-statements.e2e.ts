import { expect, test } from '@playwright/test';
import { seedLease, seedRows, seedUser, signInAs } from './seed';

test('a tenant objects to one line, receives an answer and can only open a released receipt', async ({
	page,
	browser,
	baseURL
}) => {
	const deliveredOn = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Berlin' }).format(
		new Date()
	);
	const year = Number(deliveredOn.slice(0, 4)) - 1;
	const periodStart = `${year}-01-01`;
	const periodEnd = `${year}-12-31`;
	const { propertyId, leaseId } = await seedLease(page.request, {
		lease: { startDate: periodStart }
	});
	const suffix = crypto.randomUUID().slice(0, 8);
	const {
		ids: [categoryId]
	} = await seedRows(page.request, 'costCategories', [
		{ name: `Reinigung ${suffix}`, allocable: true }
	]);
	const {
		ids: [allocationKeyId]
	} = await seedRows(page.request, 'allocationKeys', [
		{ name: `Wohnfläche ${suffix}`, kind: 'area' }
	]);
	const {
		ids: [itemId]
	} = await seedRows(page.request, 'costItems', [
		{
			propertyId,
			categoryId,
			allocationKeyId,
			description: 'Treppenhausreinigung',
			periodStart,
			periodEnd,
			amount: 42000,
			associationTotal: 420000,
			associationKey: 'MEA',
			associationKeyTotal: 1000,
			associationKeyShare: 100,
			allocable: true
		}
	]);
	const headers = { origin: baseURL!, accept: 'text/html' };
	const buffer = Buffer.from('%PDF-1.4\n% Testrechnung');
	const upload = await page.request.post(`/betriebskosten/belege/${itemId}?/upload`, {
		headers,
		multipart: {
			receipt: { name: 'Treppenhaus.pdf', mimeType: 'application/pdf', buffer }
		}
	});
	expect(upload.ok()).toBe(true);
	const draft = await page.request.post('/betriebskosten?/create', {
		headers,
		form: { propertyId, periodStart, periodEnd }
	});
	expect(draft.url()).toContain('/betriebskosten/abrechnungen/');
	expect(
		(await page.request.post(`${draft.url()}?/approve`, { headers, form: { note: '' } })).ok()
	).toBe(true);
	expect(
		(
			await page.request.post(`${draft.url()}?/deliver`, {
				headers,
				form: { leaseId, deliveredOn }
			})
		).ok()
	).toBe(true);

	const statementId = draft.url().split('/').at(-1)!;
	const details = `#abrechnung-${statementId}`;
	const handoff = `/vertraege/${leaseId}/mieterportal?abrechnung=${statementId}${details}`;
	const portalLink = { name: /^Belege und Anliegen im Mieterportal/ };
	await page.goto(draft.url());
	await expect(page.getByText('Kein Portallink')).toBeVisible();
	await expect(page.getByRole('link', portalLink)).toHaveAttribute('href', handoff);
	await page.getByRole('link', portalLink).press('Enter');
	const card = page.locator(details);
	await expect(card.getByText(/Es gibt keinen Portallink/)).toBeVisible();
	await expect(card.getByRole('button', { name: /Beleg freigeben/ })).toBeVisible();
	await expect(card.getByRole('link', { name: 'Abrechnung öffnen' })).toHaveAttribute(
		'href',
		`/betriebskosten/abrechnungen/${statementId}#vertrag-${leaseId}`
	);
	await card.getByRole('link', { name: 'Portalzugang prüfen' }).click();
	await page.getByRole('button', { name: 'Link erstellen' }).click();
	const link = await page.getByLabel('Link zum Mieterportal').inputValue();
	await expect(page.getByRole('link', { name: /Mieteransicht der Demo/ })).toHaveCount(0);
	await expect(card.getByText(/Alle Personen mit dem Link zu diesem Mietvertrag/)).toBeVisible();
	expect(new URL(page.url()).searchParams.get('abrechnung')).toBe(statementId);
	await page.getByRole('link', { name: 'Mieterportal', exact: true }).click();
	await expect(card.getByText('Belegeinsicht', { exact: true })).toBeHidden();
	const context = await browser.newContext({
		storageState: { cookies: [], origins: [] },
		viewport: { width: 360, height: 800 }
	});
	const tenant = await context.newPage();
	await tenant.goto(link);
	await tenant.getByRole('link', { name: `Betriebskostenabrechnung ${year}` }).click();
	await expect(tenant.getByText(/Gesamtkosten der WEG 4\.200,00\s*€/)).toBeVisible();
	await expect(tenant.getByText(/Anteil 420,00\s*€/)).toBeVisible();
	await expect(tenant.getByText('Treppenhaus.pdf')).toHaveCount(0);
	const write = tenant.getByRole('link', { name: 'Zu dieser Position schreiben' });
	const position = tenant.getByRole('combobox', { name: 'Position', exact: true });
	await write.click();
	await expect(position).toHaveValue(itemId);
	await position.selectOption('');
	await write.click();
	await expect(position).toHaveValue(itemId);
	await tenant.getByLabel('Art des Anliegens').selectOption('objection');
	await tenant.getByLabel('Ihr Name').fill('Erika Muster');
	await tenant
		.getByLabel('Ihre Nachricht')
		.fill('Im März wurde nicht gereinigt. Bitte prüfen Sie die Rechnung.');
	await tenant.getByRole('button', { name: 'Anliegen senden' }).dblclick();
	await expect(tenant.getByText(/Ihr Anliegen ist eingegangen/)).toBeVisible();
	await expect(tenant.getByLabel('Ihre Nachricht')).toHaveValue('');
	await expect(tenant.getByLabel('Art des Anliegens')).toHaveValue('question');
	await tenant.reload();
	await expect(tenant.getByText(/Im März wurde/)).toHaveCount(1);
	// A viewer can follow the same handoff without JavaScript, but cannot reply or share.
	const { id } = await seedUser(page.request, {
		email: `portal-${suffix}@example.org`,
		password: crypto.randomUUID(),
		role: 'viewer'
	});
	const reader = await browser.newContext({
		javaScriptEnabled: false,
		viewport: { width: 360, height: 800 },
		colorScheme: 'dark',
		baseURL
	});
	await signInAs(reader, id, baseURL!);
	const viewer = await reader.newPage();
	await viewer.goto(draft.url());
	await expect(viewer.getByText('1 offenes Anliegen')).toBeVisible();
	await expect(viewer.getByText('Portallink erstellt')).toBeVisible();
	await viewer.getByRole('link', portalLink).click();
	await expect(viewer.locator(details).getByText(/Im März wurde/)).toBeVisible();
	await expect(viewer.locator(details).locator('form')).toHaveCount(0);
	await expect(viewer.getByRole('button', { name: /Link erstellen/ })).toHaveCount(0);
	await expect(viewer.getByLabel('Antwort im Mieterportal')).toHaveCount(0);
	expect(await viewer.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
		360
	);
	await viewer.getByRole('link', { name: 'Abrechnung öffnen' }).click();
	await expect(viewer).toHaveURL(`${draft.url()}#vertrag-${leaseId}`);
	await reader.close();

	await page.goto('/aufgaben');
	await page.getByRole('link', { name: /Einwendung zur Abrechnung prüfen/ }).click();
	await expect(page.getByText(/Im März wurde/)).toBeVisible();
	const line = `1. Reinigung ${suffix} · Treppenhausreinigung`;
	await expect(page.getByText(`Einwendung · ${line}`)).toBeVisible();
	await expect(page.getByText(line, { exact: true })).toBeVisible();
	await page.getByRole('button', { name: 'Beleg freigeben · Treppenhaus.pdf' }).click();
	await expect(
		page.getByRole('button', { name: 'Freigabe aufheben · Treppenhaus.pdf' })
	).toBeVisible();
	await page
		.getByLabel('Antwort im Mieterportal')
		.fill('Der März ist auf der zweiten Seite gutgeschrieben.');
	await page.getByRole('button', { name: 'Antwort veröffentlichen' }).click();
	await expect(page.getByText('beantwortet', { exact: true })).toBeVisible();
	await tenant.reload();
	await expect(tenant.getByText(/Der März ist/)).toBeVisible();
	await expect(tenant.getByText(/Ihr Anliegen ist eingegangen/)).toHaveCount(0);
	const href = await tenant.getByRole('link', { name: 'Treppenhaus.pdf' }).getAttribute('href');
	const receipt = new URL(href!, link).href;
	const response = await tenant.request.get(receipt);
	expect(response.status()).toBe(200);
	expect(await response.body()).toEqual(buffer);
	expect(response.headers()['cache-control']).toBe('private, no-store');
	expect(await tenant.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
		360
	);
	await tenant.goto(link);
	await tenant.getByRole('link', { name: '1 von 1 Anliegen beantwortet' }).click();
	await expect(tenant.getByText(/Der März ist/)).toBeVisible();
	await page.getByRole('button', { name: 'Freigabe aufheben · Treppenhaus.pdf' }).click();
	await expect(
		page.getByRole('button', { name: 'Beleg freigeben · Treppenhaus.pdf' })
	).toBeVisible();
	expect((await tenant.request.get(receipt)).status()).toBe(404);
	await page.goto('/aufgaben');
	await expect(page.getByRole('link', { name: /Einwendung zur Abrechnung prüfen/ })).toHaveCount(0);
	await context.close();

	// The account export test runs last and checks the exact number of restored files.
	const documentId = new URL(receipt).pathname.split('/').at(-1)!;
	const removed = await page.request.post(`/betriebskosten/belege/${itemId}?/deleteReceipt`, {
		headers,
		form: { documentId }
	});
	expect(removed.ok()).toBe(true);
	expect((await page.request.get(`/dokumente/${documentId}/herunterladen`)).status()).toBe(404);
});
