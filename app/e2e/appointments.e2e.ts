import { expect, test } from '@playwright/test';
import { pdfText } from './pdf-text';
import { seedRows } from './seed';

test('a guest can type the short link from the notice and book without an account', async ({
	page,
	browser
}) => {
	await page.goto('/fristen/termine?neu');
	await page.getByLabel('Titel', { exact: true }).fill('Wartung Heizung');
	await page.getByRole('button', { name: 'Terminvergabe anlegen' }).click();
	await expect(page).toHaveURL(/\/fristen\/termine\/[\w-]+$/);
	const url = page.url();
	await page.getByRole('link', { name: 'Termine anlegen' }).click();
	await page.getByLabel('Tag', { exact: true }).fill(`${new Date().getFullYear() + 1}-02-01`);
	await page.getByRole('button', { name: 'Termine anlegen' }).click();
	await expect(page.getByText('12 Termine am', { exact: false })).toBeVisible();

	const link = await page.getByLabel('Link zur Terminbuchung').inputValue();
	const localHint = page.getByRole('note').filter({ hasText: 'nur in deinem Netzwerk' });
	// Both runs use localhost, but the Cloudflare fixture represents the hosted app.
	await expect(localHint).toBeVisible({ visible: process.env.DEPLOY_TARGET !== 'cloudflare' });
	expect(link).toMatch(/\/t\/[a-z2-9]{4}(-[a-z2-9]{4}){2}$/);
	const notice = await page.request.get(`${url}/aushang`);
	const printed = await pdfText(await notice.body());
	expect(printed).toContain(`Termin vereinbaren\n${link}`);
	expect(printed).not.toContain('nur in deinem Netzwerk');

	await page.getByRole('link', { name: 'Aushang als PDF' }).click();
	const preview = page.getByRole('dialog', { name: 'Aushang Wartung Heizung' });
	const box = preview.locator('.framed');
	await expect(box.getByText('Termin vereinbaren', { exact: true })).toBeVisible();
	await expect(box.getByRole('img', { name: 'QR-Code' })).toBeVisible();
	await expect(box).toContainText(link);
	await expect(box).toContainText('Bei Rückfragen:');
	await expect(box).toHaveCSS('border-top-style', 'solid');
	const bodySize = await preview
		.getByLabel('Absatz 1')
		.evaluate((p) => getComputedStyle(p).fontSize);
	const closing = preview.getByText(/Mit freundlichen Grüßen/);
	await expect(closing).toHaveCSS('font-size', bodySize);
	const frame = (await box.boundingBox())!;
	expect((await closing.boundingBox())!.y).toBeGreaterThan(frame.y + frame.height);
	await preview.getByRole('button', { name: 'Vorschau schließen' }).click();

	const guest = await browser.newContext({ storageState: { cookies: [], origins: [] } });
	const form = await guest.newPage();
	const typed = link.replace(/[^/]+$/, (code) => code.toUpperCase().replaceAll('-', ''));
	await form.goto(typed);
	await expect(form.getByRole('heading', { name: 'Wartung Heizung' })).toBeVisible();
	const original = form.url();
	await form.getByText('09:00', { exact: true }).click();
	await form.getByLabel('Vorname').fill('Anna');
	await form.getByLabel('Nachname').fill('Weber');
	await form.getByLabel('E-Mail').fill('anna@example.org');
	await form.getByRole('button', { name: /buchen$/ }).click();
	await expect(form.getByRole('heading', { name: 'Termin gebucht' })).toBeVisible();
	await expect(form).toHaveURL(/\/termin\/buchung\/[\w-]{43}\?gebucht$/);

	await page.getByRole('button', { name: 'Link sperren' }).click();
	await expect(page.getByRole('button', { name: 'Link wieder aktivieren' })).toBeVisible();
	await expect(localHint).toHaveCount(0);
	for (const address of [link, original]) {
		await form.goto(address);
		await expect(form.getByText(/Dieser Link ist ungültig/)).toBeVisible();
	}
	await guest.close();
});

test('existing notices work until the last slot ends and expired links stay inactive', async ({
	page,
	browser
}) => {
	// Full codes as stored in 0086, with the corresponding paths from the previous build.
	const code = 'e5q52PcWNVRzkrHQ7w4tTGuKqcjnBiVEY4KhwN_-HTw';
	const pastCode = 'A'.repeat(43);
	const {
		ids: [active, expired]
	} = await seedRows(page.request, 'appointments', [
		{ title: 'Wartung Bestand', bookingCode: code },
		{ title: 'Wartung Vorjahr', bookingCode: pastCode, noticeText: 'Bitte im Hof warten.' }
	]);
	const future = `${new Date().getFullYear() + 1}-03-01`;
	const {
		ids: [, slotId]
	} = await seedRows(page.request, 'appointmentSlots', [
		{ appointmentId: active, startsAt: `${future}T10:00`, minutes: 30 },
		{ appointmentId: expired, startsAt: '2021-01-10T09:00', minutes: 15 }
	]);
	await seedRows(page.request, 'appointmentBookings', [
		{
			appointmentId: expired,
			slotId,
			startsAt: '2021-01-10T09:00',
			firstName: 'Lena',
			lastName: 'Berg',
			phone: '01234'
		}
	]);

	const guest = await browser.newContext({ storageState: { cookies: [], origins: [] } });
	const form = await guest.newPage();
	for (const url of [`/termin/${code}`, '/t/hgfdmq-9r4sup-awwkq9', '/t/hgfd-mq9r-4sup']) {
		await form.goto(url);
		await expect(form.getByRole('heading', { name: 'Wartung Bestand' })).toBeVisible();
	}
	const expiredPaths = [`/termin/${pastCode}`, '/t/222222-222222-222222', '/t/2222-2222-2222'];
	for (const url of expiredPaths) {
		await form.goto(url);
		await expect(form.getByText(/Dieser Link ist ungültig/)).toBeVisible();
		await expect(form.getByText('Wartung Vorjahr')).toHaveCount(0);
	}

	await page.goto('/fristen/termine');
	const row = page.getByRole('row').filter({ hasText: 'Wartung Vorjahr' });
	await expect(row).toContainText('Abgelaufen');
	await row.getByRole('link').click();
	await expect(page.getByText(/Lena Berg/)).toBeVisible();
	await expect(page.getByLabel('Link zur Terminbuchung')).toHaveCount(0);
	await page.getByRole('link', { name: 'Termine anlegen' }).click();
	await page.getByLabel('Tag', { exact: true }).fill(future);
	await page.getByRole('button', { name: 'Termine anlegen' }).click();
	const fresh = await page.getByLabel('Link zur Terminbuchung').inputValue();
	await expect(page.getByText(/Lena Berg/)).toBeVisible();
	for (const url of expiredPaths) {
		await form.goto(url);
		await expect(form.getByText(/Dieser Link ist ungültig/)).toBeVisible();
	}
	await form.goto(fresh);
	await expect(form.getByRole('heading', { name: 'Wartung Vorjahr' })).toBeVisible();
	await guest.close();
});
