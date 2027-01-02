import { expect, test } from '@playwright/test';
import { addDays, today } from '../src/lib/dates';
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
	await page.getByRole('button', { name: 'Nächster Monat' }).click();
	await page.getByRole('button', { name: /^10\..*hinzufügen/ }).click();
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
	await expect(form.getByLabel('E-Mail (optional)', { exact: true })).toBeVisible();
	await expect(form.getByLabel('Telefon (optional)', { exact: true })).toBeVisible();
	await form.getByRole('button', { name: /buchen$/ }).click();
	await expect(form.getByRole('heading', { name: 'Termin gebucht' })).toBeVisible();
	await expect(form).toHaveURL(/\/termin\/buchung\/[\w-]{43}\?gebucht$/);

	await page.reload();
	const day = page.locator('.slot-day');
	await expect(day.locator(':scope > summary')).toContainText('1 Buchung · 11 Plätze frei');
	await expect(day.getByText('Anna Weber')).toBeHidden();
	await day.locator(':scope > summary').press('Enter');
	await expect(day.getByText('Anna Weber')).toBeVisible();
	const booking = day.locator('details').filter({ hasText: 'Anna Weber' });
	await expect(booking.getByRole('button', { name: 'Stornieren' })).toBeHidden();
	await booking.locator('summary').press('Enter');
	await expect(booking.getByRole('button', { name: 'Stornieren' })).toBeVisible();
	await expect(booking.locator('a, .info')).toHaveCount(0);

	await page.getByRole('button', { name: 'Link sperren' }).click();
	await expect(page.getByRole('button', { name: 'Link wieder aktivieren' })).toBeVisible();
	await expect(localHint).toHaveCount(0);
	for (const address of [link, original]) {
		await form.goto(address);
		await expect(form.getByText(/Dieser Link ist ungültig/)).toBeVisible();
	}
	await guest.close();
});

test('a guest sees a slot conflict on a phone and can retry without retyping', async ({
	page,
	browser
}) => {
	const {
		ids: [appointmentId]
	} = await seedRows(page.request, 'appointments', [
		{ title: 'Rauchmelderprüfung', bookingCode: 'B'.repeat(43) }
	]);
	const day = addDays(today(), 7);
	await seedRows(page.request, 'appointmentSlots', [
		{ appointmentId, startsAt: `${day}T09:00`, minutes: 15 },
		{ appointmentId, startsAt: `${day}T09:15`, minutes: 15 }
	]);
	await page.goto(`/fristen/termine/${appointmentId}`);
	const link = await page.getByLabel('Link zur Terminbuchung').inputValue();

	const guest = await browser.newPage({
		storageState: { cookies: [], origins: [] },
		viewport: { width: 375, height: 720 }
	});
	await guest.goto(link);
	await guest.getByText('09:00', { exact: true }).click();
	await guest.getByLabel('Vorname').fill('Anna');
	await guest.getByLabel('Nachname').fill('Weber');
	await guest.getByLabel('E-Mail').fill('anna@example.org');
	const slotId = await guest.getByRole('radio', { name: /09:00–09:15/ }).inputValue();

	// Another household takes the selected slot while the form is open.
	const other = await guest.request.post(guest.url(), {
		headers: { origin: new URL(link).origin, accept: 'text/html' },
		form: { slotId, firstName: 'Ben', lastName: 'Klein', phone: '0170 12345' },
		maxRedirects: 0
	});
	expect(other.status()).toBe(303);
	await guest.getByRole('button', { name: /09:00.*buchen$/ }).click();
	await expect(guest.getByRole('alert')).toContainText('inzwischen vergeben');
	await expect(guest.getByRole('alert')).toBeInViewport({ ratio: 1 });
	await expect(guest.getByRole('radio', { name: /09:00–09:15/ })).toBeDisabled();
	await expect(guest.getByLabel('E-Mail')).toHaveValue('anna@example.org');
	await guest.getByText('09:15', { exact: true }).click();
	await guest.getByRole('button', { name: /09:15.*buchen$/ }).click();
	await expect(guest.getByRole('heading', { name: 'Termin gebucht' })).toBeVisible();
	await guest.close();

	await page.reload();
	await expect(page.getByLabel('Link zur Terminbuchung')).toHaveValue(link);
	await expect(page.locator('.slot-day > summary')).toContainText('2 Buchungen');
	await expect(page.getByText('Ben Klein')).toBeVisible();
	await expect(page.getByText('Anna Weber')).toBeVisible();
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
	const future = `${Number(today().slice(0, 4)) + 1}-03-01`;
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
	await page.getByRole('button', { name: 'Nächster Monat' }).click();
	await page.getByRole('button', { name: /^10\..*hinzufügen/ }).click();
	await page.getByRole('button', { name: 'Termine anlegen' }).click();
	// The link appears during invalidation, before the planner has finished navigating back.
	await expect(page).toHaveURL(`/fristen/termine/${expired}`);
	const fresh = await page.getByLabel('Link zur Terminbuchung').inputValue();
	await page.reload();
	const previous = page.locator('.slot-day').first().locator(':scope > summary');
	await expect(previous).toContainText('1 Buchung');
	await expect(previous).not.toContainText('frei');
	await previous.click();
	await expect(page.getByText(/Lena Berg/)).toBeVisible();
	for (const url of expiredPaths) {
		await form.goto(url);
		await expect(form.getByText(/Dieser Link ist ungültig/)).toBeVisible();
	}
	await form.goto(fresh);
	await expect(form.getByRole('heading', { name: 'Wartung Vorjahr' })).toBeVisible();
	await guest.close();
});

test('plans linked and individual windows, previews breaks and saves only the remaining days', async ({
	page
}) => {
	const {
		ids: [id]
	} = await seedRows(page.request, 'appointments', [{ title: 'Zählerablesung' }]);
	await page.goto(`/fristen/termine/${id}?termine`);
	const dialog = page.getByRole('dialog', { name: 'Zeitfenster anlegen' });
	const button = (name: string | RegExp) => dialog.getByRole('button', { name });
	await button('Nächster Monat').click();
	for (const n of [10, 11, 12]) await button(new RegExp('^' + n + '[.].*hinzufügen')).click();
	await button(/^12\..*verknüpft bearbeiten/).click();
	const rows = dialog.locator('.line:not(.axis)');
	await expect(rows).toHaveCount(3);
	await button('Nur dieser Tag').click();
	const day = rows.nth(2);
	await expect(day).toContainText('Einzeln');
	await button(/^10\..*verknüpft bearbeiten/).click();
	await button(/Von · Uhrzeit auswählen/).click();
	const numbers = dialog.locator('.numbers');
	await numbers.getByRole('button', { name: '08', exact: true }).click();
	await numbers.getByRole('button', { name: '30', exact: true }).click();
	for (const i of [0, 1]) await expect(rows.nth(i)).toContainText('08:30–12:00');
	await expect(day).toContainText('09:00–12:00');
	await button('Zeitraum hinzufügen').click();
	await expect(rows.first()).toContainText('13:00–14:00');
	await dialog.getByLabel('Dauer je Termin').fill('30');
	await expect(button('24 Termine anlegen')).toBeEnabled();
	await button(/^12\..*mit der Gruppe verknüpfen/).click();
	const confirm = dialog.getByRole('group', { name: 'Änderung bestätigen' });
	await confirm.getByRole('button', { name: 'Abbrechen' }).click();
	await expect(day).toContainText('09:00–12:00');
	await button('Alle verknüpfen').click();
	await confirm.getByRole('button', { name: 'Alle verknüpfen' }).click();
	await expect(button('27 Termine anlegen')).toBeEnabled();
	await button('Rückgängig').click();
	await expect(day).toContainText('09:00–12:00');
	await button('Einzeltermine').click();
	await expect(dialog.locator('li')).toHaveCount(24);
	await button('Übersicht').click();
	await button(/^11\..*aus der Planung entfernen/).click();
	await expect(confirm.getByRole('button', { name: 'Abbrechen' })).toBeFocused();
	await page.keyboard.press('Escape');
	await expect(rows).toHaveCount(3);
	await button(/^11\..*aus der Planung entfernen/).click();
	await button(/^Entfernen$/).click();
	await expect(rows).toHaveCount(2);
	await button('Rückgängig').click();
	await expect(rows).toHaveCount(3);
	await button(/^11\..*aus der Planung entfernen/).click();
	await button(/^Entfernen$/).click();
	await button('15 Termine anlegen').click();
	await expect(page.getByText('15 Termine an 2 Tagen angelegt.')).toBeVisible();
	await page.reload();
	await expect(page.locator('.slot-day')).toHaveCount(2);
	await expect(page.locator('.slot-list > li')).toHaveCount(15);
	const days = page.locator('.slot-day');
	await expect(page.locator('.slot-day[open]')).toHaveCount(0);
	await days.last().locator(':scope > summary').click();
	await expect(days.first().locator('.slot-list')).toBeHidden();
	await expect(days.last().locator('.slot-list')).toBeVisible();
	await days.last().locator(':scope > summary').click();
	await expect(days.last().locator('.slot-list')).toBeHidden();
	await page.getByRole('link', { name: 'Termine anlegen' }).click();
	await button('Nächster Monat').click();
	await button(/^10\..*hinzufügen/).click();
	await expect(dialog.getByText(/überschneiden sich/)).toContainText('12 Termine');
	await expect(button('Termine anlegen')).toBeDisabled();
});

test('draws, resizes and moves ranges on a linked 24 hour track', async ({ page }) => {
	const {
		ids: [id]
	} = await seedRows(page.request, 'appointments', [{ title: 'Hauswartung' }]);
	await page.goto(`/fristen/termine/${id}?termine`);
	const dialog = page.getByRole('dialog', { name: 'Zeitfenster anlegen' });
	await dialog.getByRole('button', { name: 'Nächster Monat' }).click();
	for (const n of [10, 11])
		await dialog.getByRole('button', { name: new RegExp('^' + n + '[.].*hinzufügen') }).click();
	const track = dialog.locator('.track').first();
	const rows = dialog.locator('.line:not(.axis)');
	async function drag(from: number, to: number) {
		await track.scrollIntoViewIfNeeded();
		const box = (await track.boundingBox())!;
		const at = (hour: number) => box.x + (hour * box.width) / 24;
		const y = box.y + box.height / 2;
		await page.mouse.move(at(from), y);
		await page.mouse.down();
		await page.mouse.move(at(to), y, { steps: 6 });
		await page.mouse.up();
	}
	await drag(15, 18);
	await expect(rows.last()).toContainText('15:00–18:00');
	await drag(10.5, 11.5);
	await expect(rows.last()).toContainText('10:00–13:00');
	await drag(12.8, 13.3);
	await expect(rows.last()).toContainText('10:00–13:30');
	await track.locator('button').first().press('ArrowLeft');
	await expect(rows.first()).toContainText('09:55–13:25');
	await dialog.getByRole('button', { name: 'Rückgängig' }).click();
	await expect(rows.first()).toContainText('10:00–13:30');
	await dialog.getByLabel('Dauer je Termin').fill('1440');
	await dialog.getByRole('button', { name: /00:00–24:00 Uhr verwenden/ }).click();
	await dialog.getByRole('button', { name: '2 Termine anlegen' }).click();
	await expect(page.locator('.slot-time').first()).toHaveText('00:00–24:00 Uhr');
});

test('one task reminder opens the right day and group bookings expand together', async ({
	page
}) => {
	const {
		ids: [appointmentId]
	} = await seedRows(page.request, 'appointments', [{ title: 'Zählerablesung' }]);
	const tomorrow = addDays(today(), 1);
	const { ids } = await seedRows(
		page.request,
		'appointmentSlots',
		Array.from({ length: 7 }, (_, i) => ({
			appointmentId,
			startsAt: `${addDays(tomorrow, i === 6 ? 1 : 0)}T1${i}:00`,
			minutes: 30,
			capacity: 2
		}))
	);
	await seedRows(
		page.request,
		'appointmentBookings',
		['Lea', 'Ben', 'Eva'].map((firstName, i) => ({
			appointmentId,
			slotId: ids[i === 2 ? 1 : 0],
			startsAt: `${tomorrow}T1${i === 2 ? 1 : 0}:00`,
			firstName,
			lastName: 'Haas'
		}))
	);
	await page.setViewportSize({ width: 390, height: 820 });
	await page.goto('/aufgaben');
	const reminder = page.locator('.reminder').filter({ hasText: 'Morgen · Zählerablesung' });
	await expect(reminder).toContainText('10:00–11:30 Uhr · 3 Buchungen');
	await expect(reminder).not.toContainText('Haas');
	await reminder.getByRole('link').click();
	const group = page.locator('.slot-day[open]');
	await expect(group).toHaveAttribute('id', `tag-${tomorrow}`);
	const slot = group.locator('details').first();
	await expect(slot.locator('summary')).toContainText('2 Buchungen');
	await slot.locator('summary').click();
	await expect(slot.getByText('Lea Haas')).toBeVisible();
	await expect(slot.getByText('Ben Haas')).toBeVisible();
	await expect(slot.getByRole('button', { name: 'Stornieren' })).toHaveCount(2);
	page.once('dialog', (dialog) => dialog.accept());
	await slot
		.locator('li')
		.filter({ hasText: 'Ben Haas' })
		.getByRole('button', { name: 'Stornieren' })
		.click();
	await expect(group.locator(':scope > summary')).toContainText('2 Buchungen');
	await expect(slot.getByText('Ben Haas')).toHaveCount(0);
	await expect(slot.getByText('Lea Haas')).toBeVisible();
	await page.goto('/aufgaben');
	await expect(reminder).toContainText('10:00–11:30 Uhr · 2 Buchungen');
});

test.describe('without JavaScript', () => {
	test.use({ javaScriptEnabled: false });

	test('counts remaining places across group slots and expands on a narrow screen', async ({
		page
	}) => {
		const {
			ids: [appointmentId]
		} = await seedRows(page.request, 'appointments', [{ title: 'Gruppentermine' }]);
		const day = `${Number(today().slice(0, 4)) + 1}-03-01`;
		const {
			ids: [slotId]
		} = await seedRows(
			page.request,
			'appointmentSlots',
			Array.from({ length: 6 }, (_, i) => ({
				appointmentId,
				startsAt: `${day}T1${i}:00`,
				minutes: 30,
				capacity: 2
			}))
		);
		await seedRows(page.request, 'appointmentBookings', [
			{
				appointmentId,
				slotId,
				startsAt: `${day}T10:00`,
				firstName: 'Lena',
				lastName: 'Berg',
				email: 'lena.berg.lange.kontaktadresse@example.org',
				phone: '030 123456',
				note: '2. OG links. Bitte am Hintereingang klingeln und einen Moment warten.'
			}
		]);
		await page.setViewportSize({ width: 360, height: 800 });
		await page.goto(`/fristen/termine/${appointmentId}`);
		const group = page.locator('.slot-day');
		await expect(group.locator(':scope > summary')).toContainText('6 Termine');
		await expect(group.locator(':scope > summary')).toContainText('1 Buchung · 11 Plätze frei');
		await group.locator(':scope > summary').click();
		await expect(group.getByText('Lena Berg')).toBeVisible();
		await expect(group.getByText(/2\. OG links/)).toBeHidden();
		await group.getByText('Lena Berg').click();
		await expect(group.getByText(/2\. OG links/)).toBeVisible();
		await expect(group.getByRole('link', { name: '030 123456' })).toHaveAttribute(
			'href',
			'tel:030 123456'
		);
		await expect(group.getByRole('link', { name: /lena.berg/ })).toHaveAttribute(
			'href',
			'mailto:lena.berg.lange.kontaktadresse@example.org'
		);
		await expect(group.getByRole('button', { name: 'Stornieren' })).toBeVisible();
		await group.locator('details').nth(1).locator('summary').click();
		await expect(group.getByRole('button', { name: /löschen/ })).toBeVisible();
		expect(await group.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
	});

	test('keeps the single window after a validation error and accepts 24:00', async ({ page }) => {
		const {
			ids: [id]
		} = await seedRows(page.request, 'appointments', [{ title: 'Schlüsselübergabe' }]);
		await page.goto(`/fristen/termine/${id}?termine`);
		const dialog = page.getByRole('dialog', { name: 'Zeitfenster anlegen' });
		const day = `${Number(today().slice(0, 4)) + 1}-02-01`;
		await dialog.getByLabel('Tag', { exact: true }).fill(day);
		await dialog.getByLabel('Von').fill('23:30');
		await dialog.getByRole('button', { name: 'Termine anlegen' }).click();
		await expect(dialog.getByRole('alert')).toContainText('Das Ende muss nach dem Beginn liegen.');
		await expect(dialog.getByLabel('Tag', { exact: true })).toHaveValue(day);
		await expect(dialog.getByLabel('Von')).toHaveValue('23:30');
		await dialog.getByLabel('Bis').fill('24:00');
		await dialog.getByRole('button', { name: 'Termine anlegen' }).click();
		await expect(page.locator('.slot-time').last()).toBeVisible();
		await expect(page.locator('.slot-time').last()).toHaveText('23:45–24:00 Uhr');
	});
});
