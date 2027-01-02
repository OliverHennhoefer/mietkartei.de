import { describe, expect, it } from 'vitest';
import { giroCode } from '../domain/girocode';
import { PDFArray, PDFDocument, PDFRawStream, decodePDFRawStream, type PDFPage } from 'pdf-lib';
import { toWinAnsi } from '../domain/win-ansi';
import { pdfResponse, renderLetter, renderReport } from './pdf';
import type { Letter, PdfTable } from '../domain/letters';

const letter: Letter = {
	sender: ['Erika Vermieter', 'Musterstraße 1', '10115 Berlin'],
	recipient: ['Herrn', 'Max Müller', 'Beispielweg 2', '10117 Berlin'],
	date: 'Berlin, 15.03.2026',
	subject: 'Betriebskostenabrechnung 2025',
	paragraphs: [
		'Sehr geehrter Herr Müller,',
		'anbei erhältst du die Abrechnung für das Jahr 2025.\nDer Betrag ist bis zum 15.04.2026 fällig.'
	],
	closing: ['Mit freundlichen Grüßen', '', 'Erika Vermieter']
};

const costTable: PdfTable = {
	title: 'Kostenaufstellung',
	columns: [
		{ label: 'Kostenart' },
		{ label: 'Schlüssel', width: 0.2 },
		{ label: 'Gesamt', align: 'right', width: 0.15 },
		{ label: 'Ihr Anteil', align: 'right', width: 0.15 }
	],
	rows: [
		['Grundsteuer', 'Wohnfläche', '1.200,00 €', '393,00 €'],
		['Wasser und Abwasser', 'Personen', '2.400,50 €', '800,17 €']
	],
	footer: ['Summe', '', '3.600,50 €', '1.193,17 €']
};

// The WinAnsi block 0x80–0x9F (`?` where the encoding has no character); all other bytes are Latin-1.
const WIN_ANSI_HIGH = '€?‚ƒ„…†‡ˆ‰Š‹Œ?Ž??‘’“”•–—˜™š›œ?žŸ';

function decodeWinAnsi(bytes: Uint8Array): string {
	return Array.from(bytes, (byte) =>
		byte >= 0x80 && byte <= 0x9f ? WIN_ANSI_HIGH[byte - 0x80] : String.fromCharCode(byte)
	).join('');
}

/** The text of a page as pdf-lib wrote it: the strings shown by its content streams, one per line. */
function pageText(page: PDFPage): string {
	const contents = page.node.Contents();
	const refs = contents instanceof PDFArray ? contents.asArray() : [contents];
	let text = '';
	for (const ref of refs) {
		const stream = page.doc.context.lookup(ref);
		if (!(stream instanceof PDFRawStream)) continue;
		const operators = decodeWinAnsi(decodePDFRawStream(stream).decode());
		for (const [, hex] of operators.matchAll(/<([0-9A-Fa-f]*)>\s*Tj/g)) {
			const bytes = Uint8Array.from(hex.match(/../g) ?? [], (pair) => parseInt(pair, 16));
			text += decodeWinAnsi(bytes) + '\n';
		}
	}
	return text;
}

async function renderAndLoad(input: Letter) {
	const bytes = await renderLetter(input);
	const doc = await PDFDocument.load(bytes);
	return { bytes, doc, pages: doc.getPages().map(pageText) };
}

describe('renderReport', () => {
	it('puts the title at the top and the blocks below it', async () => {
		const bytes = await renderReport({
			title: 'Steuerübersicht 2025: Haus',
			subtitle: ['Lindenstraße 4, 10115 Berlin'],
			blocks: [{ paragraph: 'Überschuss: 1.000,00 €' }, { table: costTable }]
		});
		const doc = await PDFDocument.load(bytes);
		expect(doc.getTitle()).toBe('Steuerübersicht 2025: Haus');
		const text = pageText(doc.getPage(0));
		expect(text.indexOf('Steuerübersicht 2025: Haus')).toBeLessThan(text.indexOf('Überschuss'));
		expect(text).toContain('Lindenstraße 4, 10115 Berlin');
		expect(text).toContain('1.193,17 €');
		expect(text).toContain('Seite 1 von 1');
	});

	it('embeds PNG signatures and a 2-column photo appendix while safely skipping invalid images', async () => {
		const tinyPng = Uint8Array.from(
			atob(
				'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='
			),
			(char) => char.charCodeAt(0)
		);
		const bytes = await renderReport({
			title: 'Übergabeprotokoll Einzug',
			subtitle: ['Wohnung 1'],
			blocks: [{ paragraph: 'Alles in Ordnung.' }],
			signatures: [
				{ label: 'Vermieter', bytes: tinyPng, signedAt: '02.01.2027, 10:15 Uhr' },
				{ label: 'Mieter', bytes: new Uint8Array([1, 2, 3]) },
				{ label: 'Zeuge' }
			],
			images: [
				{ name: 'Küche.png', bytes: tinyPng, mimeType: 'image/png', date: '02.01.2027' },
				{ name: 'Bad.png', bytes: tinyPng, mimeType: 'image/png', date: '02.01.2027' },
				{ name: 'Flur.webp', bytes: new Uint8Array([1, 2, 3]), mimeType: 'image/webp' },
				{ name: 'Defekt.jpg', bytes: new Uint8Array([0xff, 0xd8]), mimeType: 'image/jpeg' },
				{
					name: 'Gross.png',
					bytes: new Uint8Array(4 * 1024 * 1024 + 1),
					mimeType: 'image/png'
				},
				{ name: 'Sonstige.gif', bytes: new Uint8Array([1, 2]), mimeType: 'image/gif' }
			]
		});
		const doc = await PDFDocument.load(bytes);
		expect(doc.getPageCount()).toBe(2);
		const mainText = pageText(doc.getPage(0));
		expect(mainText).toContain('Digital unterschrieben: 02.01.2027, 10:15 Uhr');
		expect(mainText).toContain('Unterschrift konnte nicht eingebettet werden');
		expect(mainText).toContain('Zeuge');
		const appendixText = pageText(doc.getPage(1));
		expect(appendixText).toContain('Anhang: Fotos zur Übergabe');
		expect(appendixText).toContain('Küche.png');
		expect(appendixText).toContain('Bad.png');
		expect(appendixText).toContain('WebP-Format');
		expect(appendixText).toContain('konnte nicht gelesen werden');
		expect(appendixText).toContain('größer als 4 MB');
		expect(appendixText).toContain('nicht unterstütztes Format');
		expect(appendixText).toContain('separat archiviert');
		expect(appendixText).not.toContain('unter Dokumente');
	});

	it('counts embedded photos instead of raw index, honors skipReason and cumulative size, and rotates EXIF JPEGs', async () => {
		const tinyPng = Uint8Array.from(
			atob(
				'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='
			),
			(char) => char.charCodeAt(0)
		);
		// Minimal valid 1x1 JPEG with an APP1 Exif Orientation tag.
		const baseJpeg = Uint8Array.from(
			atob(
				'/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA='
			),
			(char) => char.charCodeAt(0)
		);
		const withExifOrientation = (orientation: number, littleEndian = false) => {
			const tiff = new Uint8Array(26);
			const view = new DataView(tiff.buffer);
			view.setUint16(0, littleEndian ? 0x4949 : 0x4d4d, false);
			view.setUint16(2, 42, littleEndian);
			view.setUint32(4, 8, littleEndian);
			view.setUint16(8, 1, littleEndian);
			view.setUint16(10, 0x0112, littleEndian);
			view.setUint16(12, 3, littleEndian);
			view.setUint32(14, 1, littleEndian);
			view.setUint16(18, orientation, littleEndian);
			const segLen = 2 + 6 + tiff.length;
			const out = new Uint8Array(2 + 2 + segLen + baseJpeg.length - 2);
			out[0] = 0xff;
			out[1] = 0xd8;
			out[2] = 0xff;
			out[3] = 0xe1;
			out[4] = (segLen >> 8) & 0xff;
			out[5] = segLen & 0xff;
			out.set([0x45, 0x78, 0x69, 0x66, 0x00, 0x00], 6);
			out.set(tiff, 12);
			out.set(baseJpeg.subarray(2), 12 + tiff.length);
			return out;
		};
		const paddedPng = (size: number) => {
			const out = new Uint8Array(size);
			out.set(tinyPng);
			return out;
		};

		const skippedAndLimitImages = [
			{
				name: 'Skipped-Format.webp',
				bytes: new Uint8Array(0),
				mimeType: 'image/webp',
				skipReason: 'format' as const
			},
			{
				name: 'Skipped-Total.png',
				bytes: new Uint8Array(0),
				mimeType: 'image/png',
				skipReason: 'total-limit' as const
			},
			{
				name: 'Orient-3.jpg',
				bytes: withExifOrientation(3, true),
				mimeType: 'image/jpeg',
				date: '02.01.2027'
			},
			{
				name: 'Orient-6.jpg',
				bytes: withExifOrientation(6, false),
				mimeType: 'image/jpeg',
				date: '02.01.2027'
			},
			{
				name: 'Orient-8.jpg',
				bytes: withExifOrientation(8, true),
				mimeType: 'image/jpeg',
				date: '02.01.2027'
			},
			{
				name: 'Orient-Default.jpg',
				bytes: baseJpeg,
				mimeType: 'image/jpeg',
				date: '02.01.2027'
			},
			...Array.from({ length: 17 }, (_, index) => ({
				name: `Foto-${index + 5}.png`,
				bytes: tinyPng,
				mimeType: 'image/png',
				date: '02.01.2027'
			}))
		];
		const doc = await PDFDocument.load(
			await renderReport({
				title: 'Protokoll',
				subtitle: [],
				blocks: [],
				images: skippedAndLimitImages
			})
		);
		const appendix = doc.getPages().slice(1).map(pageText).join('\n');
		// 2 skipped metadata photos do NOT count against the 20-image limit: Foto-20 embeds, Foto-21 skips!
		expect(appendix).toContain('Skipped-Format.webp');
		expect(appendix).toContain('Gesamtgröße von 16 MB');
		expect(appendix).toContain('Orient-3.jpg');
		expect(appendix).toContain('Orient-6.jpg');
		expect(appendix).toContain('Orient-8.jpg');
		expect(appendix).toContain('Foto-20.png');
		expect(appendix).toContain('Foto-21.png');
		expect(appendix).toContain('Limit von 20 eingebetteten Fotos');

		const totalLimitDoc = await PDFDocument.load(
			await renderReport({
				title: 'Total Limit',
				subtitle: [],
				blocks: [],
				images: Array.from({ length: 5 }, (_, index) => ({
					name: `Big-${index + 1}.png`,
					bytes: paddedPng(4 * 1024 * 1024),
					mimeType: 'image/png'
				}))
			})
		);
		const totalText = totalLimitDoc.getPages().slice(1).map(pageText).join('\n');
		expect(totalText).toContain('Big-5.png');
		expect(totalText).toContain('Gesamtgröße von 16 MB');
	});
});

describe('renderLetter', () => {
	it('keeps the subject after all recipients even for a very large joint lease', async () => {
		const names = Array.from({ length: 50 }, (_, i) => `Person ${i + 1} Muster`);
		const { pages } = await renderAndLoad({
			...letter,
			recipient: [...names, 'Beispielweg 2', '10117 Berlin']
		});
		expect(pages.length).toBeGreaterThan(1);
		expect(pages[0]).toContain(names[0]);
		expect(pages[0]).not.toContain(letter.subject);
		expect(pages[1]).toContain('Person 50 Muster\nBeispielweg 2\n10117 Berlin\n' + letter.subject);
	});

	it('renders a one-page letter with the DIN blocks and a footer', async () => {
		const { bytes, doc, pages } = await renderAndLoad({ ...letter, tables: [costTable] });
		expect(new TextDecoder().decode(bytes.subarray(0, 5))).toBe('%PDF-');
		expect(doc.getPageCount()).toBe(1);
		expect(doc.getTitle()).toBe('Betriebskostenabrechnung 2025');
		expect(pages[0]).toContain('Max Müller');
		expect(pages[0]).toContain('Berlin, 15.03.2026');
		expect(pages[0]).toContain('Betriebskostenabrechnung 2025');
		expect(pages[0]).toContain('Der Betrag ist bis zum 15.04.2026 fällig.');
		expect(pages[0]).toContain('Kostenaufstellung');
		expect(pages[0]).toContain('1.193,17 €');
		expect(pages[0]).toContain('Mit freundlichen Grüßen');
		expect(pages[0]).toContain('Seite 1 von 1');
	});

	it('breaks a long table over pages and repeats the header', async () => {
		const rows = Array.from({ length: 90 }, (_, index) => [
			`Position ${index + 1}`,
			'Wohnfläche',
			'10,00 €',
			'1,00 €'
		]);
		const { doc, pages } = await renderAndLoad({ ...letter, tables: [{ ...costTable, rows }] });
		expect(doc.getPageCount()).toBeGreaterThanOrEqual(2);
		pages.forEach((page, index) => {
			expect(page).toContain(`Seite ${index + 1} von ${pages.length}`);
		});
		// Every page with rows starts them under a header; the closing may sit alone on the last page.
		const withRows = pages.filter((page) => page.includes('Position '));
		expect(withRows.length).toBeGreaterThanOrEqual(2);
		for (const page of withRows) {
			expect(page).toContain('Kostenart');
			expect(page.indexOf('Kostenart')).toBeLessThan(page.indexOf('Position '));
		}
		// Every row is on exactly one page, in order, and the sum row closes the table.
		const all = pages.join('');
		expect(all.match(/Position \d+\n/g)).toHaveLength(90);
		expect(all.indexOf('Position 90')).toBeLessThan(all.indexOf('Summe'));
		expect(all).toContain('Mit freundlichen Grüßen');
	});

	it('moves a sum row that no longer fits to the next page, under the header', async () => {
		// 19 rows fill the first page exactly.
		const rows = Array.from({ length: 19 }, (_, i) => [`Position ${i + 1}`, 'W', '1', '1']);
		const { pages } = await renderAndLoad({
			...letter,
			closing: undefined,
			tables: [{ ...costTable, rows }]
		});
		expect(pages).toHaveLength(2);
		expect(pages[0]).toContain('Position 19');
		expect(pages[0]).not.toContain('Summe');
		expect(pages[1].indexOf('Kostenart')).toBeLessThan(pages[1].indexOf('Summe'));
	});

	it('keeps blocks in the given order', async () => {
		const { pages } = await renderAndLoad({
			...letter,
			paragraphs: ['Dieser Absatz wird ignoriert.'],
			blocks: [
				{ paragraph: 'Erster Absatz.' },
				{ table: { ...costTable, title: 'Tabelle A' } },
				{ paragraph: 'Text zwischen den Tabellen.' },
				{ table: { ...costTable, title: 'Tabelle B' } }
			]
		});
		const text = pages.join('');
		expect(text).not.toContain('ignoriert');
		expect(text.indexOf('Erster Absatz.')).toBeLessThan(text.indexOf('Tabelle A'));
		expect(text.indexOf('Tabelle A')).toBeLessThan(text.indexOf('Text zwischen den Tabellen.'));
		expect(text.indexOf('Text zwischen den Tabellen.')).toBeLessThan(text.indexOf('Tabelle B'));
	});

	it('draws a GiroCode with the transfer in words beside it', async () => {
		const code = giroCode({
			name: 'Erika Vermieter',
			iban: 'DE02120300000000202051',
			amount: 10599,
			purpose: 'Nachzahlung Betriebskostenabrechnung 2025'
		})!;
		const { doc, pages } = await renderAndLoad({
			...letter,
			paragraphs: [],
			blocks: [{ paragraph: 'Bitte überweisen Sie die Nachzahlung.' }, { giroCode: code }]
		});
		expect(doc.getPageCount()).toBe(1);
		expect(pages[0]).toContain('Bequem überweisen: mit der Banking-App scannen');
		expect(pages[0]).toContain('IBAN: DE02 1203 0000 0000 2020 51');
		expect(pages[0]).toContain('Betrag: 105,99\u00a0€');
	});

	it('moves the booking box with the closing when only the box would fit', async () => {
		const url = 'https://haus.example.org/t/abcd-efgh-2345';
		const { pages } = await renderAndLoad({
			...letter,
			blocks: [
				...Array.from({ length: 12 }, (_, i) => ({ paragraph: `Absatz ${i + 1}` })),
				{
					qrCode: {
						payload: url,
						title: 'Termin vereinbaren',
						lines: [url, 'Bei Rückfragen: haus@example.org']
					}
				}
			]
		});
		expect(pages).toHaveLength(2);
		expect(pages[0]).toContain('Absatz 12');
		expect(pages[0]).not.toContain('Termin vereinbaren');
		expect(pages[1]).toContain(
			`Termin vereinbaren\n${url}\nBei Rückfragen: haus@example.org\nMit freundlichen Grüßen\nErika Vermieter`
		);
	});

	it('wraps long paragraphs and words without throwing', async () => {
		const sentence = 'Die Abrechnung folgt den Vorschriften der Betriebskostenverordnung. ';
		const { doc, pages } = await renderAndLoad({
			...letter,
			paragraphs: [sentence.repeat(40), 'x'.repeat(400)]
		});
		expect(doc.getPageCount()).toBeGreaterThanOrEqual(1);
		expect(pages.join('').match(/x+/g)?.length).toBeGreaterThan(1);
	});

	it('renders text WinAnsi cannot encode by its ASCII form', async () => {
		const { pages } = await renderAndLoad({
			...letter,
			subject: 'CO₂-Kostenaufteilung 2025 – Fläche 72 m² · 5 kg/m³',
			paragraphs: ['Anteil … – — ‒ ₂ ₃ 😀 ŒœŠšŸŽžƒˆ˜–‘’‚“”„†‡•‰‹›€™'],
			tables: [{ columns: [{ label: 'CO₂' }], rows: [['₃']] }]
		});
		expect(pages[0]).toContain('CO2-Kostenaufteilung 2025 – Fläche 72 m² · 5 kg/m³');
		expect(pages[0]).toContain('Anteil ... – - - 2 3 ? ŒœŠšŸŽžƒˆ˜–‘’‚“”„†‡•‰‹›€™');
		expect(pages[0]).toContain('CO2\n3\n');
	});

	it('stamps a watermark on every page including appendices', async () => {
		const { pages } = await renderAndLoad({
			...letter,
			watermark: 'ENTWURF',
			appendix: {
				title: 'Anlage: Prüfprotokoll',
				blocks: [{ paragraph: 'Alle Punkte geprüft.' }]
			}
		});
		expect(pages).toHaveLength(2);
		for (const text of pages) {
			expect(text).toContain('ENTWURF');
		}
	});
});

describe('toWinAnsi', () => {
	it('keeps what Helvetica can show', () => {
		const text = 'Äöü ß € 72 m² 5 m³ 2025–2026 „Zitat“ • 50 % § 556 BGB\nZeile 2';
		expect(toWinAnsi(text)).toBe(text);
	});

	it('replaces the rest by a close ASCII form', () => {
		expect(toWinAnsi('CO₂')).toBe('CO2');
		expect(toWinAnsi('H₂O₃')).toBe('H2O3');
		expect(toWinAnsi('a‒b—c−d')).toBe('a-b-c-d');
		expect(toWinAnsi('und so weiter…')).toBe('und so weiter...');
		expect(toWinAnsi('x⁴')).toBe('x4');
		expect(toWinAnsi('Tab\tund\r\nZeile')).toBe('Tab und\nZeile');
		expect(toWinAnsi('Danke 😀 Привет')).toBe('Danke ? ??????');
		expect(toWinAnsi('Yılmaz, Doğan, Șerban, Łukasz Wójcik')).toBe(
			'Yilmaz, Dogan, Serban, Lukasz Wójcik'
		);
		expect(toWinAnsi('')).toBe('');
	});
});

describe('pdfResponse', () => {
	it('serves the bytes inline with an encoded and a plain file name', async () => {
		const bytes = new TextEncoder().encode('%PDF-1.7');
		const response = pdfResponse(bytes, 'Abrechnung 2025 Müller & Söhne.pdf');
		expect(response.status).toBe(200);
		expect(response.headers.get('Content-Type')).toBe('application/pdf');
		expect(response.headers.get('Content-Disposition')).toBe(
			`inline; filename="Abrechnung 2025 Mueller _ Soehne.pdf"; filename*=UTF-8''Abrechnung%202025%20M%C3%BCller%20%26%20S%C3%B6hne.pdf`
		);
		expect(response.headers.get('X-Frame-Options')).toBe('SAMEORIGIN');
		expect(new Uint8Array(await response.arrayBuffer())).toEqual(bytes);
	});
});
