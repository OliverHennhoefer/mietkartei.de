import { expect, test } from '@playwright/test';
import { authenticatorCode } from './authenticator';
import { seedUser, signInAs } from './seed';
import { closeLaunchNotice } from './launch-notice';

test('a manager enables an authenticator and signs in with a single recovery code', async ({
	browser,
	baseURL
}) => {
	const context = await browser.newContext({
		storageState: { cookies: [], origins: [] },
		extraHTTPHeaders: { 'cf-connecting-ip': '192.0.2.7' }
	});
	try {
		const email = `mfa-${crypto.randomUUID()}@example.org`;
		const password = 'authenticator-test-123';
		const { id } = await seedUser(context.request, { email, password, role: 'manager' });
		await signInAs(context, id, baseURL!);
		const page = await context.newPage();
		await closeLaunchNotice(page);
		await page.goto('/einstellungen/sicherheit');
		await page.getByLabel('Aktuelles Passwort').fill(password);
		await page.getByRole('button', { name: 'Authenticator-App einrichten' }).click();
		await expect(
			page.getByRole('img', { name: 'QR-Code für die Authenticator-App' })
		).toBeVisible();
		await page.getByText('Schlüssel von Hand eingeben').click();
		const manual = await page.locator('details code').innerText();
		const code = authenticatorCode(manual);
		await page.getByLabel('Sechsstelliger Code').fill(`${code.slice(0, 3)} ${code.slice(3)}`);
		let activations = 0;
		page.on('request', (request) => {
			if (request.method() === 'POST' && request.url().endsWith('?/enable')) activations++;
		});
		await page.getByRole('button', { name: 'Zweiten Faktor aktivieren' }).dblclick();
		const codes = page.locator('ul.codes code');
		await expect(codes).toHaveCount(10);
		expect(activations).toBe(1);
		const recovery = await codes.first().innerText();
		await page.reload();
		await expect(codes).toHaveCount(0);
		await context.clearCookies();
		await page.goto('/anmelden?weiter=%2Feinstellungen%2Fsicherheit');
		await page.getByLabel('E-Mail-Adresse').fill(email);
		await page.locator('input[name=password]').fill(password);
		await page.getByRole('button', { name: 'Anmelden' }).click();
		await expect(page.getByLabel('Code aus der Authenticator-App')).toBeVisible();
		// Reloading during the second step keeps the challenge active (e.g. after switching apps on a phone).
		await page.reload();
		await expect(page.getByLabel('Code aus der Authenticator-App')).toBeVisible();
		await expect(page.getByRole('link', { name: 'Von vorn beginnen' })).toHaveAttribute(
			'href',
			'/anmelden?weiter=%2Feinstellungen%2Fsicherheit&neu=1'
		);
		await page.getByRole('link', { name: 'Von vorn beginnen' }).click();
		await expect(page).toHaveURL(/\/anmelden\?weiter=%2Feinstellungen%2Fsicherheit$/);
		await expect(page.getByLabel('E-Mail-Adresse')).toBeVisible();
		await page.getByLabel('E-Mail-Adresse').fill(email);
		await page.locator('input[name=password]').fill(password);
		await page.getByRole('button', { name: 'Anmelden' }).click();
		await page.getByLabel('Code aus der Authenticator-App').fill(recovery.replaceAll('-', ' '));
		expect((await context.cookies()).some((c) => c.name === 'session')).toBe(false);
		await page.getByRole('button', { name: 'Anmeldung bestätigen' }).click();
		await expect(page).toHaveURL(/\/einstellungen\/sicherheit$/);
		await expect(page.getByText('Noch 9 von 10 Wiederherstellungscodes verfügbar.')).toBeVisible();
	} finally {
		await context.close();
	}
});
