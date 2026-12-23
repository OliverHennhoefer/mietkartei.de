// Renders the link preview images from the brand assets and the app screenshots: the Open Graph
// image of the websites (website/assets/social.png, 1200×630), the one of the Nebenkostenabrechnung
// pages (website/assets/social-nebenkostenabrechnung.png, 1200×630) and the GitHub social preview
// (assets/social-preview.png, 1280×640, uploaded by hand in the repository settings). Run
// `npm run social-images` after the screenshots or the brand change; PLAYWRIGHT_CHROMIUM_PATH
// names another Chromium.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { chromium } from '@playwright/test';

const root = path.resolve(import.meta.dirname, '../..');
// Keep the template self-contained so Chromium needs no temporary files or file URLs.
function asset(relative, type) {
	const bytes = readFileSync(path.join(root, relative), 'base64');
	return `data:${type};base64,${bytes}`;
}

// The general image says what the homepage says; the Nebenkostenabrechnung pages get their own
// image with a sample statement.
const general = {
	shot: 'auswertung',
	title: 'Die Hausverwaltung<br>für private Vermieter.',
	lead: '<mark>Ohne Excel&#8209;Chaos:</mark> Mietkonto, Bankumsätze, Nebenkostenabrechnung, Belege und Steuer an einem Ort.'
};

const images = [
	{
		...general,
		output: 'website/assets/social.png',
		width: 1200,
		height: 630,
		footer: '<strong>mietkartei.de</strong> · Open Source'
	},
	{
		output: 'website/assets/social-nebenkostenabrechnung.png',
		width: 1200,
		height: 630,
		shot: 'letter',
		title: 'Nebenkosten&shy;abrechnung mit Rechenweg.',
		titleSize: 68,
		lead: '<mark>Mit Muster-PDF.</mark><br>Rechenbeispiele zeigen, wie sich die Kosten auf die Mieter verteilen.',
		footer: '<strong>mietkartei.de</strong> · Open Source'
	},
	{
		...general,
		output: 'assets/social-preview.png',
		width: 1280,
		height: 640,
		footer: '<strong>Open Source</strong> · AGPL-3.0 · app.mietkartei.de'
	}
];

const shots = {
	// The Auswertung without the app's sidebar, so its figures and chart fill the visible part.
	auswertung: `<div class="shot main"><img src="${asset('website/assets/screenshots/auswertung.png', 'image/png')}" alt=""></div>`,
	// The first page of a sample statement, slightly turned like a printed letter.
	letter: `<div class="shot letter"><img src="${asset('website/assets/screenshots/brief-seite-1.png', 'image/png')}" alt=""></div>`
};

const page = ({ width, height, shot, title, titleSize = 60, lead, footer }) => `<!doctype html>
<html lang="de">
<head>
<meta charset="utf-8">
<style>
	@font-face { font-family: Geist; src: url("${asset('assets/brand/fonts/geist/Geist.ttf', 'font/ttf')}"); font-weight: 100 900; }
	* { box-sizing: border-box; }
	html, body { margin: 0; }
	body {
		position: relative; width: ${width}px; height: ${height}px; overflow: hidden;
		background: #fff; color: #202020; font-family: Geist, sans-serif;
		-webkit-font-smoothing: antialiased; font-synthesis: none;
	}
	.copy { position: absolute; left: 72px; top: 64px; bottom: 60px; width: 560px; display: flex; flex-direction: column; }
	.lockup { display: block; height: 58px; width: auto; align-self: flex-start; }
	h1 { margin: auto 0 0; font-size: ${titleSize}px; font-weight: 500; letter-spacing: -.05em; line-height: 1.04; }
	p { margin: 26px 0 auto; font-size: 27px; line-height: 1.42; letter-spacing: -.015em; }
	mark { padding: .02em .12em; margin-inline: -.12em; background: #F5FF00; color: #000; font-weight: 600; -webkit-box-decoration-break: clone; box-decoration-break: clone; }
	.footer { font-size: 20px; color: #6b6b6b; letter-spacing: -.01em; }
	.footer strong { color: #202020; font-weight: 600; }
	.shot { position: absolute; display: block; overflow: hidden; border: 1px solid #e8e8e8; background: #fff; box-shadow: 0 1px 2px rgb(0 0 0 / .04), 0 28px 56px -18px rgb(0 0 0 / .18); }
	.shot img { display: block; }
	.main { left: ${width - 560}px; top: 92px; width: 760px; height: 600px; border-radius: 14px; }
	.main img { width: 957px; margin-left: -197px; }
	.letter { left: ${width - 500}px; top: 70px; width: 440px; height: 640px; border-radius: 6px; transform: rotate(2deg); }
	.letter img { width: 100%; }
</style>
</head>
<body>
	${shots[shot]}
	<div class="copy">
		<img class="lockup" src="${asset('assets/brand/lockup-highlight.svg', 'image/svg+xml')}" alt="">
		<h1>${title}</h1>
		<p>${lead}</p>
		<div class="footer">${footer}</div>
	</div>
</body>
</html>`;

const browser = await chromium.launch(
	process.env.PLAYWRIGHT_CHROMIUM_PATH
		? { executablePath: process.env.PLAYWRIGHT_CHROMIUM_PATH }
		: {}
);
try {
	for (const image of images) {
		const tab = await browser.newPage({ viewport: { width: image.width, height: image.height } });
		await tab.setContent(page(image));
		await tab.evaluate(() => document.fonts.ready);
		await tab.screenshot({ path: path.join(root, image.output) });
		await tab.close();
		console.log(`${image.output} (${image.width}×${image.height})`);
	}
} finally {
	await browser.close();
}
