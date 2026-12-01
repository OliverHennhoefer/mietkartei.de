// Takes the screens of the feature film (Funktionsfilm) from a production build of the app with
// the demo data of an empty account, the way scripts/screenshots.js in app/ does for the website:
//   cd app && npm run build && cd ../video && npm run screens
// Every screen is a real page at 1440 CSS pixels and twice the resolution, saved as WebP in
// public/screens/. Next to it, src/screens.json records each screen's size and the boxes (in CSS
// pixels) of the elements the film points at, so the camera, the cursor and the highlights find
// them. The film is told in the order of this script: a click in the film is a click here, and
// what changes in the app (a payment assigned, a meter reading taken over) changes in later screens.
// PLAYWRIGHT_CHROMIUM_PATH names another Chromium; ffmpeg and pdftoppm must be installed.
import { spawn, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const app = path.resolve(root, '../app');
const { chromium } = createRequire(path.join(app, 'package.json'))('@playwright/test');

const port = 4181;
const baseURL = `http://localhost:${port}`;
const output = path.join(root, 'public/screens');
const work = mkdtempSync(path.join(tmpdir(), 'mietkartei-screens-'));
mkdirSync(output, { recursive: true });

const browser = await chromium.launch(
	process.env.PLAYWRIGHT_CHROMIUM_PATH ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM_PATH } : {}
);
const server = spawn('node', ['server.js'], {
	cwd: app,
	env: {
		...process.env,
		DATABASE_PATH: path.join(work, 'app.db'),
		DATA_DIR: path.join(work, 'documents'),
		MAIL_TRANSPORT: 'outbox',
		PORT: String(port)
	},
	stdio: 'inherit'
});

async function waitForServer() {
	for (let attempt = 0; attempt < 50; attempt++) {
		try {
			if ((await fetch(`${baseURL}/health`)).ok) return;
		} catch {
			// not listening yet
		}
		await new Promise((resolve) => setTimeout(resolve, 200));
	}
	throw new Error('The server did not start.');
}

/** @type {Record<string, { width: number, height: number, targets: Record<string, { x: number, y: number, width: number, height: number }> }>} */
const manifest = {};
const WIDTH = 1440;
const SCREEN = 900;

/** Saves a PNG as WebP next to the film and removes the PNG. */
function toWebp(png, name) {
	const webp = path.join(output, `${name}.webp`);
	const result = spawnSync('ffmpeg', ['-v', 'error', '-y', '-i', png, '-c:v', 'libwebp', '-quality', '92', '-compression_level', '6', webp]);
	if (result.status !== 0) throw new Error(`ffmpeg failed for ${name}: ${result.stderr}`);
	rmSync(png);
	console.log(path.relative(root, webp));
}

try {
	await waitForServer();
	const context = await browser.newContext({
		baseURL,
		viewport: { width: WIDTH, height: SCREEN },
		deviceScaleFactor: 2,
		locale: 'de-DE',
		timezoneId: 'Europe/Berlin',
		colorScheme: 'light'
	});
	const page = await context.newPage();
	page.setDefaultTimeout(8000);

	await page.goto('/');
	await page.getByLabel('E-Mail-Adresse').fill('vermieterin@example.org');
	await page.getByLabel('Passwort').fill('ein-sicheres-passwort');
	await page.getByRole('button', { name: 'Konto anlegen' }).click();
	await page.waitForURL(/\/aufgaben$/);
	await page.goto('/einstellungen/konto');
	await page.getByRole('button', { name: 'Demodaten anlegen' }).click();
	await page.getByRole('button', { name: 'Demodaten anlegen' }).waitFor({ state: 'detached' });

	/**
	 * One screen: the page as it is now, at most `max` CSS pixels tall. The window is made as tall
	 * as the screen, so the navigation runs down the whole picture as it would on a tall display.
	 * @param {string} name
	 * @param {Record<string, import('@playwright/test').Locator>} targets
	 * @param {{ max?: number, page?: import('@playwright/test').Page, width?: number }} [options]
	 */
	async function shoot(name, targets = {}, { max = SCREEN, page: target = page, width = WIDTH } = {}) {
		await target.evaluate(() => document.fonts.ready);
		const full = await target.evaluate(() => document.documentElement.scrollHeight);
		const height = Math.min(Math.max(full, SCREEN), max);
		await target.setViewportSize({ width, height });
		await target.evaluate(() => window.scrollTo(0, 0));
		await target.waitForTimeout(150);
		/** @type {Record<string, { x: number, y: number, width: number, height: number }>} */
		const boxes = {};
		for (const [key, locator] of Object.entries(targets)) {
			const box = await locator.first().boundingBox();
			if (!box) throw new Error(`${name}: ${key} is not on the page.`);
			boxes[key] = {
				x: Math.round(box.x),
				y: Math.round(box.y),
				width: Math.round(box.width),
				height: Math.round(box.height)
			};
		}
		const png = path.join(work, `${name}.png`);
		await target.screenshot({ path: png });
		toWebp(png, name);
		manifest[name] = { width, height, targets: boxes };
		await target.setViewportSize({ width, height: target === page ? SCREEN : 844 });
	}
	const main = page.locator('main');
	const text = (/** @type {string} */ value) => main.getByText(value, { exact: true });
	const tab = (/** @type {string} */ label) => main.locator('nav a').filter({ hasText: label });
	const row = (/** @type {string} */ value) => main.locator('tr, li, article, .card').filter({ hasText: value });
	const hrefOf = async (/** @type {import('@playwright/test').Locator} */ link) =>
		/** @type {string} */ (await link.first().getAttribute('href'));

	// 1 · Aufgaben und Fristen
	await page.goto('/aufgaben');
	await shoot(
		'aufgaben',
		{
			frist: main.getByText('Nächste Frist').locator('xpath=..'),
			zaehler: main.locator('li').filter({ hasText: 'Gemeldete Zählerstände prüfen' }),
			rueckstand: main.locator('li').filter({ hasText: 'Rückstände bei 1 Mietvertrag' }),
			bank: main.locator('li').filter({ hasText: 'Bankumsätze zuordnen' }),
			schaden: main.locator('li').filter({ hasText: 'Schaden: Rollladen' }),
			fristen: page.locator('nav a[href="/fristen"]').first()
		},
		{ max: 1500 }
	);
	await page.goto('/fristen');
	await shoot('fristen', {
		abrechnung: main.locator('li, a, article').filter({ hasText: 'Betriebskostenabrechnung 2025' }),
		erhoehung: main.locator('li, a, article').filter({ hasText: 'Zustimmung zur Mieterhöhung' }),
		versicherung: main.locator('li, a, article').filter({ hasText: 'Kündigungsfrist Wohngebäudeversicherung' })
	}, { max: 1100 });

	// 2 · Objekte und Einheiten
	await page.goto('/objekte');
	const lindenstrasse = await hrefOf(main.locator('a').filter({ hasText: 'Lindenstraße 12' }));
	await page.goto(lindenstrasse);
	await shoot('objekt', {
		tabs: main.locator('nav').filter({ hasText: 'Zähler' }),
		einheiten: main.locator('a, li').filter({ hasText: 'Wohnung EG links' }),
		zaehlerTab: tab('Zähler')
	});
	await page.goto(`${lindenstrasse}/zaehler`);
	await shoot('zaehler', {
		zaehler: main.locator('table').nth(1),
		stand: text('81.718 kWh am 31.12.2025')
	});

	// 3 · Mietverträge und Kaution: Murat Yılmaz, Wohnung EG rechts
	await page.goto('/vertraege');
	const yilmaz = await hrefOf(main.locator('a').filter({ hasText: 'Wohnung EG rechts' }));
	await page.goto(yilmaz);
	await shoot(
		'vertrag',
		{
			vertrag: main.getByRole('heading', { name: 'Vertrag', exact: true }).locator('xpath=following-sibling::*[1]'),
			miete: main.getByRole('heading', { name: 'Aktuelle Miete' }).locator('xpath=following-sibling::*[1]'),
			kautionTab: tab('Kaution'),
			tabs: main.locator('nav').filter({ hasText: 'Kaution' })
		},
		{ max: 1300 }
	);
	await page.goto(`${yilmaz}/kaution`);
	await shoot('kaution', {
		kacheln: main.locator('.stats'),
		zinsen: main.locator('table'),
		bestand: main.getByText('Bestand heute').locator('xpath=..')
	});

	// 4 · Index- und Staffelmiete
	await page.goto(`${yilmaz}/miethoehe`);
	await shoot('miethoehe', {
		tabelle: main.locator('table').first(),
		index2023: main.locator('tr').filter({ hasText: '01.12.2023' }),
		index2026: main.locator('tr').filter({ hasText: '01.01.2026' }),
		indexmiete: main.getByRole('heading', { name: 'Indexmiete' })
	});

	// 5 · Neuvermietung
	await page.goto('/vermietung');
	await page.goto(await hrefOf(main.locator('a').filter({ hasText: 'Wohnung 14' })));
	await shoot('vermietung', {
		eckdaten: main.locator('dl, .card, section').filter({ hasText: 'Warmmiete' }),
		tabelle: main.locator('table'),
		belastung: main.locator('th').filter({ hasText: 'Mietbelastung' }),
		krueger: main.locator('tr').filter({ hasText: 'Miriam' }),
		zusage: main.getByText('Zusage', { exact: true }),
		selbstauskunft: main.getByText('Selbstauskunft als PDF zum Ausdrucken')
	}, { max: 1450 });

	// 6 · Bankimport mit Regeln: the rent of Armin Schmidt is assigned with one click
	await page.goto('/bank');
	const schmidt = main.locator('li, article').filter({ hasText: 'Miete 2026-12 Lindenstr. 12 EG links' }).last();
	await shoot(
		'bank',
		{
			gasag: main.locator('li, article').filter({ hasText: 'GASAG AG' }).last(),
			schmidt,
			vorschlag: schmidt.getByText('Vorschlag: gleiche IBAN wie früher'),
			zuordnen: schmidt.getByRole('button', { name: 'Zuordnen' }),
			offen: main.getByText('3 offene Umsätze')
		},
		{ max: 1460 }
	);
	await schmidt.getByRole('button', { name: 'Zuordnen' }).click();
	await main.getByText('2 offene Umsätze').waitFor();
	await shoot('bank-zugeordnet', { offen: main.getByText('2 offene Umsätze') }, { max: 1460 });
	await page.goto('/bank/regeln');
	await shoot('regeln', {
		tabelle: main.locator('table'),
		nowak: main.locator('tr').filter({ hasText: 'Miete Nowak' }),
		vorschlag: main.locator('tr').filter({ hasText: 'Miete Berger' })
	}, { max: 960 });

	// 7 · Mietkonto
	await page.goto('/mietkonto');
	await shoot(
		'mietkonto',
		{
			berger: main.locator('tr').filter({ hasText: 'Lena' }).first(),
			saldo: main.getByText('−3.630,00 €').or(main.getByText('-3.630,00 €')),
			filter: main.getByText('nur Rückstände', { exact: true }),
			mahnen: main.getByRole('button', { name: 'Mahnen' }).or(main.getByRole('link', { name: 'Mahnen' }))
		},
		{ max: 1110 }
	);
	await main.getByText('nur Rückstände', { exact: true }).click();
	await page.waitForURL(/rueckstaende/);
	await shoot('mietkonto-rueckstaende', { berger: main.locator('tr').filter({ hasText: 'Lena' }).first() });

	// 8 · Betriebskostenabrechnung: the released statement 2024 of Lindenstraße 12
	await page.goto('/betriebskosten');
	const statementLink = main.locator('section, div').filter({ has: page.getByRole('heading', { name: 'Lindenstraße 12' }) }).locator('a').filter({ hasText: '2024' });
	await shoot(
		'betriebskosten',
		{
			lindenstrasse2024: main.locator('tr').filter({ hasText: '9.861,05' }),
			faellig: main.locator('ul').filter({ hasText: 'Entwurf erstellen' }).first()
		},
		{ max: 1140 }
	);
	await page.goto(await hrefOf(statementLink.or(main.locator('a').filter({ hasText: /^2024$/ }))));
	// The first tenant's share on the page, with the whole way from receipt to amount.
	const share = main.locator('section.lease').first();
	await shoot(
		'abrechnung',
		{
			kacheln: main.locator('.stats'),
			belege: main.locator('table').first(),
			heizung: main.locator('tr').filter({ hasText: 'Erdgas 2024' }).first(),
			anteil: share,
			wasser: share.locator('tr').filter({ hasText: 'Personentage' }).first(),
			gas: share.locator('tr').filter({ hasText: 'Erdgas 2024' }),
			vergleich: main.getByRole('heading', { name: 'Vergleich mit der Abrechnung 2023' })
		},
		{ max: 4320 }
	);
	// The tenant's PDF: its first page and the Prüfprotokoll at the end, in greyscale.
	const pdfHref = await hrefOf(share.locator('a[href*="/pdf/"]'));
	const pdf = await page.request.get(pdfHref);
	const pdfFile = path.join(work, 'abrechnung.pdf');
	writeFileSync(pdfFile, await pdf.body());
	const info = spawnSync('pdfinfo', [pdfFile], { encoding: 'utf8' }).stdout;
	const pages = Number(info.match(/Pages:\s+(\d+)/)?.[1] ?? 1);
	for (const [number, name] of [
		[1, 'pdf-seite-1'],
		[pages, 'pdf-pruefprotokoll']
	]) {
		const prefix = path.join(work, name);
		spawnSync('pdftoppm', ['-r', '200', '-gray', '-png', '-singlefile', '-f', String(number), '-l', String(number), pdfFile, prefix]);
		toWebp(`${prefix}.png`, name);
	}

	// 9 · Mieterportal: the landlord's side, then the tenant's page on a phone
	await page.goto('/vertraege');
	const schmidtContract = await hrefOf(main.locator('a').filter({ hasText: 'Wohnung EG links' }));
	await page.goto(`${schmidtContract}/mieterportal`);
	const reading = main.locator('tr').filter({ hasText: 'WMZ 4471 0021' });
	await shoot('portal', {
		erklaerung: main.locator('p').filter({ hasText: 'Über einen geheimen Link' }),
		stand: reading,
		uebernehmen: reading.getByRole('button', { name: 'Übernehmen' }),
		schaden: main.getByText('Schaden: Spülkasten im Bad läuft nach')
	});
	// Taking the reported reading over, before a new link changes the page.
	await reading.getByRole('button', { name: 'Übernehmen' }).click();
	await reading.waitFor({ state: 'detached' });
	await shoot('portal-uebernommen', { zaehler: main.getByRole('heading', { name: 'Gemeldete Zählerstände' }) });
	// The tenant's page: it opens with a new link, which the film never shows.
	await main.getByRole('button', { name: 'Neuen Link erstellen' }).click();
	const link = await page.getByLabel('Link zum Mieterportal').inputValue();
	const phone = await browser.newContext({
		viewport: { width: 390, height: 844 },
		deviceScaleFactor: 3,
		isMobile: true,
		hasTouch: true,
		locale: 'de-DE',
		timezoneId: 'Europe/Berlin',
		colorScheme: 'light'
	});
	const tenant = await phone.newPage();
	await tenant.goto(link);
	await shoot(
		'portal-mieter',
		{
			abrechnungen: tenant.getByRole('heading', { name: 'Abrechnungen' }),
			zaehlerstand: tenant.getByRole('heading', { name: 'Zählerstand melden' }),
			schaden: tenant.getByRole('heading', { name: 'Schaden melden' })
		},
		{ page: tenant, width: 390, max: 2000 }
	);
	await phone.close();

	// 10 · Auswertung
	const year = new Date().getFullYear();
	await page.goto(`/auswertung?jahr=${year}`);
	await shoot(
		'auswertung',
		{
			kacheln: main.locator('ul.tiles').first(),
			ueberschuss: main.locator('ul.tiles li').filter({ hasText: 'Überschuss' }).first(),
			verlauf: main.getByRole('heading', { name: `Verlauf ${year}` }),
			renditeTab: tab('Rendite')
		},
		{ max: 1100 }
	);
	await page.goto(`/auswertung/rendite?objekt=${lindenstrasse.split('/').pop()}`);
	await shoot('rendite', { kacheln: main.locator('ul.tiles').first(), grafik: main.locator('svg').first() }, { max: 1100 });

	// 11 · Steuerübersicht: Anlage V of Lindenstraße 12 for the last full year
	await page.goto(`${lindenstrasse}/steuer?jahr=${year - 1}`);
	await shoot(
		'steuer',
		{
			export: main.getByRole('link', { name: 'PDF' }).locator('xpath=..'),
			summen: main.locator('dl, div').filter({ hasText: 'Überschuss (Zeile 85)' }).last(),
			einnahmen: main.locator('table').first(),
			werbungskosten: main.locator('table').nth(1),
			afa: main.locator('tr').filter({ hasText: 'AfA Gebäude' })
		},
		{ max: 1700 }
	);

	// 12 · Dokumente
	await page.goto('/dokumente');
	await shoot(
		'dokumente',
		{
			filter: main.locator('form').first(),
			tabelle: main.locator('table'),
			verknuepft: main.locator('tr').filter({ hasText: 'Erdgas 2024' }).first()
		},
		{ max: 1100 }
	);

	// 13 · Zugänge, 14 · KI-Assistenten, 15 · Export
	await page.goto('/einstellungen/zugaenge');
	await shoot('zugaenge', {
		einladen: page.getByRole('heading', { name: 'Einladen' }).locator('xpath=following-sibling::*').last(),
		rollen: page.getByText('Mitverwalter bearbeiten', { exact: false })
	});
	await page.goto('/einstellungen/ki-assistenten');
	// The page shows the address of the server it runs on; the film shows the hosted one.
	await page.waitForLoadState('networkidle');
	const address = page.locator('code').filter({ hasText: '/mcp' }).first();
	await address.evaluate((code) => {
		code.textContent = 'https://app.mietkartei.de/mcp';
	});
	if ((await address.textContent()) !== 'https://app.mietkartei.de/mcp') throw new Error('The address on the KI page was not replaced.');
	await shoot('ki', {
		verbinden: page.locator('section, div').filter({ has: page.getByRole('heading', { name: /Mit claude\.ai/ }) }).last(),
		beispiele: page.getByText('Danach fragst du etwa', { exact: false })
	});
	await page.goto('/einstellungen/export');
	await shoot('export', {
		export: page.getByRole('button', { name: 'Export herunterladen' }).or(page.getByRole('link', { name: 'Export herunterladen' })),
		erklaerung: page.getByText('Der Export ist eine ZIP-Datei', { exact: false }),
		einspielen: page.getByRole('heading', { name: 'Export einspielen' })
	});
	await page.goto('/einstellungen/datenuebernahme');
	await shoot('datenuebernahme', { titel: page.getByRole('heading', { name: 'Datenübernahme' }).first() });

	writeFileSync(path.join(root, 'src/screens.json'), `${JSON.stringify({ captured: new Date().toISOString().slice(0, 10), screens: manifest }, null, '\t')}\n`);
	console.log('src/screens.json');
} finally {
	await browser.close();
	server.kill();
	rmSync(work, { recursive: true, force: true });
}
