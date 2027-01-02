// PDF letters: the operating cost statement per lease and the index rent increase. Built with
// pdf-lib and the standard Helvetica fonts, which every viewer ships, so nothing is embedded and
// the renderer runs on Node and on Cloudflare Workers alike. The layout follows DIN 5008 form B,
// so the recipient block shows in the window of a DIN lang envelope.

import { PDFDocument, StandardFonts, degrees, rgb, type PDFFont, type PDFPage } from 'pdf-lib';
import { encode } from 'uqr';
import { contentDisposition } from '../domain/documents';
import { giroCodeModules, type GiroCode } from '../domain/girocode';
import { modulesPath } from '../domain/qr';
import { toWinAnsi } from '../domain/win-ansi';
import {
	appendicesOf,
	blocksOf,
	columnWidths as scaledColumnWidths,
	type Letter,
	type LetterBlock,
	type LetterScript,
	type PdfColumn,
	type PdfTable,
	type QrBlock
} from '../domain/letters';

// A4 in PDF points (1 pt = 1/72 inch).
const MM = 72 / 25.4;
const PAGE_WIDTH = 210 * MM;
const PAGE_HEIGHT = 297 * MM;
const MARGIN_LEFT = 20 * MM;
const MARGIN_RIGHT = 20 * MM;
const MARGIN_TOP = 25 * MM;
const MARGIN_BOTTOM = 20 * MM;
const TEXT_WIDTH = PAGE_WIDTH - MARGIN_LEFT - MARGIN_RIGHT;

const BODY_SIZE = 10.5;
const SMALL_SIZE = 7.5;
const LINE_HEIGHT = 14;
// Where the baseline sits in a line box, as a share of the line height.
const BASELINE = 0.75;

// DIN 5008 form B, measured from the top edge: the address field is 45–90 mm, its first 5 mm hold
// the sender line, and the subject starts about 98.5 mm down.
const SENDER_LINE_TOP = 45 * MM;
const RECIPIENT_TOP = 50 * MM;
const SUBJECT_TOP = 98.5 * MM;
const FOOTER_BASELINE = 10 * MM;

// QR codes are 30 mm wide, the text 6 mm beside them. A banking app reads a module of 0.4 mm
// and more; at 30 mm even the largest code a letter makes stays above that.
const QR_SIZE = 30 * MM;
const QR_GAP = 6 * MM;
const QR_FRAME_PADDING = 5 * MM;
const QR_FRAME_SPACING = 1.5 * LINE_HEIGHT;
const GIROCODE_TITLE = 'Bequem überweisen: mit der Banking-App scannen';

const CELL_PADDING_X = 3;
const CELL_PADDING_Y = 2.5;
const RULE_THICKNESS = 0.5;
const BLACK = rgb(0, 0, 0);
const GREY = rgb(0.4, 0.4, 0.4);

type Cursor = {
	page: PDFPage;
	/** Top of the next line box, in points from the bottom edge. */
	y: number;
	/** Where the content of this page started; the cursor is "at the top" while it is still here. */
	top: number;
};

// Keep measurement, line breaking and drawing on the same encoding.
type LetterFont = {
	embedded: PDFFont;
	encode: (text: string) => string;
};

type FontSet = { regular: LetterFont; bold: LetterFont };

async function embedFontSet(doc: PDFDocument, script: LetterScript = 'latin'): Promise<FontSet> {
	if (script !== 'latin') {
		throw new Error(`Unsupported PDF script: ${script}`);
	}
	const [regular, bold] = await Promise.all([
		doc.embedFont(StandardFonts.Helvetica),
		doc.embedFont(StandardFonts.HelveticaBold)
	]);
	return {
		regular: { embedded: regular, encode: toWinAnsi },
		bold: { embedded: bold, encode: toWinAnsi }
	};
}

type Context = FontSet & {
	doc: PDFDocument;
	cursor: Cursor;
};

type TextOptions = {
	x: number;
	/** The baseline. */
	y: number;
	font: LetterFont;
	size?: number;
	/** With `right`, `x` is the right edge of the text. */
	align?: 'left' | 'right';
	color?: ReturnType<typeof rgb>;
};

function textWidth(font: LetterFont, size: number, text: string): number {
	return font.embedded.widthOfTextAtSize(font.encode(text), size);
}

/** Draws one physical line; line breaks in `text` become spaces. */
function drawText(page: PDFPage, text: string, options: TextOptions): void {
	const clean = options.font.encode(text).replaceAll('\n', ' ');
	const size = options.size ?? BODY_SIZE;
	const x =
		options.align === 'right'
			? options.x - options.font.embedded.widthOfTextAtSize(clean, size)
			: options.x;
	page.drawText(clean, {
		x,
		y: options.y,
		font: options.font.embedded,
		size,
		color: options.color ?? BLACK
	});
}

function drawRule(page: PDFPage, y: number): void {
	page.drawLine({
		start: { x: MARGIN_LEFT, y },
		end: { x: MARGIN_LEFT + TEXT_WIDTH, y },
		thickness: RULE_THICKNESS,
		color: GREY
	});
}

/** Splits a word wider than `width` into pieces that fit; the last piece may be short. */
function cutWord(font: LetterFont, size: number, word: string, width: number): string[] {
	const pieces: string[] = [];
	let piece = '';
	for (const char of word) {
		if (piece && textWidth(font, size, piece + char) > width) {
			pieces.push(piece);
			piece = '';
		}
		piece += char;
	}
	pieces.push(piece);
	return pieces;
}

/** Breaks `text` at spaces (and at its own line breaks) into lines no wider than `width`. */
function wrap(font: LetterFont, size: number, text: string, width: number): string[] {
	const lines: string[] = [];
	for (const raw of font.encode(text).split('\n')) {
		let line = '';
		for (const word of raw.split(' ')) {
			const candidate = line ? `${line} ${word}` : word;
			if (textWidth(font, size, candidate) <= width) {
				line = candidate;
				continue;
			}
			if (line) lines.push(line);
			// The word alone does not fit next to the line; it may not even fit on a line of its own.
			const pieces = cutWord(font, size, word, width);
			lines.push(...pieces.slice(0, -1));
			line = pieces[pieces.length - 1];
		}
		lines.push(line);
	}
	return lines;
}

function newPage(ctx: Context): void {
	const page = ctx.doc.addPage([PAGE_WIDTH, PAGE_HEIGHT]);
	ctx.cursor = { page, y: PAGE_HEIGHT - MARGIN_TOP, top: PAGE_HEIGHT - MARGIN_TOP };
}

function fits(ctx: Context, height: number): boolean {
	return ctx.cursor.y - height >= MARGIN_BOTTOM;
}

/** Starts a new page unless `height` still fits, or the page is empty and nothing would fit better. */
function ensureSpace(ctx: Context, height: number): void {
	if (!fits(ctx, height) && ctx.cursor.y < ctx.cursor.top) newPage(ctx);
}

/** Writes one line at the cursor and moves it down; an empty string leaves a blank line. */
function writeLine(ctx: Context, text: string, font: LetterFont): void {
	ensureSpace(ctx, LINE_HEIGHT);
	if (text) {
		drawText(ctx.cursor.page, text, {
			x: MARGIN_LEFT,
			y: ctx.cursor.y - LINE_HEIGHT * BASELINE,
			font
		});
	}
	ctx.cursor.y -= LINE_HEIGHT;
}

function writeParagraph(ctx: Context, text: string, font: LetterFont, keepTogether = false): void {
	const lines = wrap(font, BODY_SIZE, text, TEXT_WIDTH);
	if (keepTogether && lines.length * LINE_HEIGHT <= PAGE_HEIGHT - MARGIN_TOP - MARGIN_BOTTOM)
		ensureSpace(ctx, lines.length * LINE_HEIGHT);
	for (const line of lines) writeLine(ctx, line, font);
	ctx.cursor.y -= LINE_HEIGHT;
}

/** Column widths in points. Fractions that add up to more than 1 are scaled down to the text width. */
function columnWidths(columns: PdfColumn[]): number[] {
	return scaledColumnWidths(columns, TEXT_WIDTH);
}

type Row = {
	/** The wrapped lines of each cell. */
	cells: string[][];
	height: number;
};

function layoutRow(cells: string[], widths: number[], font: LetterFont): Row {
	const wrapped = widths.map((width, index) =>
		wrap(font, BODY_SIZE, cells[index] ?? '', Math.max(1, width - 2 * CELL_PADDING_X))
	);
	const lines = Math.max(1, ...wrapped.map((cell) => cell.length));
	return { cells: wrapped, height: lines * LINE_HEIGHT + 2 * CELL_PADDING_Y };
}

/** Draws a laid-out row at the cursor; the caller has made sure it fits. */
function drawRow(ctx: Context, row: Row, columns: PdfColumn[], widths: number[], font: LetterFont) {
	const { page, y: top } = ctx.cursor;
	let left = MARGIN_LEFT;
	row.cells.forEach((lines, index) => {
		const right = columns[index].align === 'right';
		lines.forEach((line, lineIndex) => {
			drawText(page, line, {
				x: right ? left + widths[index] - CELL_PADDING_X : left + CELL_PADDING_X,
				y: top - CELL_PADDING_Y - lineIndex * LINE_HEIGHT - LINE_HEIGHT * BASELINE,
				font,
				align: right ? 'right' : 'left'
			});
		});
		left += widths[index];
	});
	ctx.cursor.y -= row.height;
}

function writeTable(ctx: Context, table: PdfTable): void {
	const widths = columnWidths(table.columns);
	const labels = table.columns.map((column) => column.label);
	const header = layoutRow(labels, widths, ctx.bold);
	const rows = table.rows.map((cells) => layoutRow(cells, widths, ctx.regular));
	const footer = table.footer ? layoutRow(table.footer, widths, ctx.bold) : undefined;

	const drawHeader = () => {
		drawRow(ctx, header, table.columns, widths, ctx.bold);
		drawRule(ctx.cursor.page, ctx.cursor.y);
	};

	// The title, the header and the first row stay together.
	const titleHeight = table.title ? LINE_HEIGHT : 0;
	ensureSpace(ctx, titleHeight + header.height + (rows[0]?.height ?? footer?.height ?? 0));
	if (table.title) writeLine(ctx, table.title, ctx.bold);
	drawHeader();

	for (const row of rows) {
		if (!fits(ctx, row.height)) {
			newPage(ctx);
			drawHeader();
		}
		drawRow(ctx, row, table.columns, widths, ctx.regular);
	}

	if (footer) {
		if (!fits(ctx, footer.height)) {
			newPage(ctx);
			drawHeader();
		}
		drawRule(ctx.cursor.page, ctx.cursor.y);
		drawRow(ctx, footer, table.columns, widths, ctx.bold);
	}
	ctx.cursor.y -= LINE_HEIGHT;
}

/** A QR code at the left with a bold title and caption lines beside it; kept together on one page. */
function writeQrBlock(
	ctx: Context,
	block: { qrCode: QrBlock } | { giroCode: GiroCode },
	closingHeight: number
): void {
	// Booking notices get a frame with clear space around the code. Bank transfers stay unframed.
	const framed = 'qrCode' in block;
	const code = framed ? block.qrCode : block.giroCode;
	const modules = framed
		? encode(code.payload, { ecc: 'M', border: 0 }).data
		: giroCodeModules(code.payload);
	const title = framed ? block.qrCode.title : GIROCODE_TITLE;
	const padding = framed ? QR_FRAME_PADDING : 0;
	const spacing = framed ? QR_FRAME_SPACING : LINE_HEIGHT;
	const textLeft = MARGIN_LEFT + padding + QR_SIZE + QR_GAP;
	const captionWidth = MARGIN_LEFT + TEXT_WIDTH - padding - textLeft;
	const lines = [
		...wrap(ctx.bold, BODY_SIZE, title, captionWidth).map((text) => ({ text, font: ctx.bold })),
		...code.lines.flatMap((line) =>
			wrap(ctx.regular, BODY_SIZE, line, captionWidth).map((text) => ({ text, font: ctx.regular }))
		)
	];
	const textHeight = lines.length * LINE_HEIGHT;
	const height = Math.max(QR_SIZE, textHeight) + 2 * padding;
	// Keep the last frame and the sign-off together, even after editing the notice.
	ensureSpace(ctx, height + (framed && closingHeight ? spacing + closingHeight : 0));
	const { page, y: top } = ctx.cursor;

	if (framed) {
		page.drawRectangle({
			x: MARGIN_LEFT,
			y: top - height,
			width: TEXT_WIDTH,
			height,
			borderWidth: RULE_THICKNESS,
			borderColor: BLACK
		});
	}
	page.drawSvgPath(modulesPath(modules), {
		x: MARGIN_LEFT + padding,
		y: framed ? top - (height - QR_SIZE) / 2 : top,
		scale: QR_SIZE / modules.length,
		color: BLACK,
		borderWidth: 0
	});

	const textTop = framed ? top - (height - textHeight) / 2 : top;
	lines.forEach((line, index) => {
		drawText(page, line.text, {
			x: textLeft,
			y: textTop - index * LINE_HEIGHT - LINE_HEIGHT * BASELINE,
			font: line.font
		});
	});
	ctx.cursor.y -= height + spacing;
}

function writeBlock(ctx: Context, block: LetterBlock, closingHeight = 0): void {
	if ('paragraph' in block) writeParagraph(ctx, block.paragraph, ctx.regular, block.keepTogether);
	else if ('table' in block) writeTable(ctx, block.table);
	else writeQrBlock(ctx, block, closingHeight);
}

/** Sender, window field, date and subject of the first page; leaves the cursor below the subject. */
function writeLetterhead(ctx: Context, letter: Letter): void {
	const { page } = ctx.cursor;
	const right = MARGIN_LEFT + TEXT_WIDTH;

	// The full sender address at the top right, where a letterhead would be.
	let y = PAGE_HEIGHT - MARGIN_TOP;
	for (const line of letter.sender) {
		drawText(page, line, {
			x: right,
			y: y - LINE_HEIGHT * BASELINE,
			font: ctx.regular,
			align: 'right'
		});
		y -= LINE_HEIGHT;
	}

	// The sender line in the top 5 mm of the window, as on a return address.
	if (letter.sender[0]) {
		drawText(page, letter.sender[0], {
			x: MARGIN_LEFT,
			y: PAGE_HEIGHT - SENDER_LINE_TOP - SMALL_SIZE,
			font: ctx.regular,
			size: SMALL_SIZE,
			color: GREY
		});
	}

	y = PAGE_HEIGHT - RECIPIENT_TOP;
	drawText(page, letter.date, {
		x: right,
		y: y - LINE_HEIGHT * BASELINE,
		font: ctx.regular,
		align: 'right'
	});
	// A shared lease can have up to 50 main tenants. Keep the date clear and use normal
	// page breaks if the names and postal address no longer fit on the first page.
	ctx.cursor.y = y;
	ctx.cursor.top = y;
	for (const line of letter.recipient) {
		for (const part of wrap(ctx.regular, BODY_SIZE, line, 100 * MM)) {
			writeLine(ctx, part, ctx.regular);
		}
	}
	ctx.cursor.y -= LINE_HEIGHT;
	if (ctx.cursor.page === page) {
		ctx.cursor.y = Math.min(PAGE_HEIGHT - SUBJECT_TOP, ctx.cursor.y);
	}
	writeParagraph(ctx, letter.subject, ctx.bold);
}

const WATERMARK_COLOR = rgb(0.65, 0.15, 0.15);
const WATERMARK_HEADER_BASELINE = PAGE_HEIGHT - 12 * MM;

/** Stamps a translucent diagonal watermark and a top-margin label on every page of the PDF. */
function writeWatermarks(ctx: Context, label: string): void {
	const clean = ctx.bold.encode(label).replaceAll('\n', ' ').trim();
	if (!clean) return;
	const maxDiagonalWidth = PAGE_WIDTH * 0.85;
	let size = 68;
	let width = textWidth(ctx.bold, size, clean);
	if (width > maxDiagonalWidth) {
		size = (size * maxDiagonalWidth) / width;
		width = textWidth(ctx.bold, size, clean);
	}
	const capHeight = size * 0.72;
	const angle = Math.PI / 4;
	const cos = Math.cos(angle);
	const sin = Math.sin(angle);
	const x = PAGE_WIDTH / 2 - (width / 2) * cos + (capHeight / 2) * sin;
	const y = PAGE_HEIGHT / 2 - (width / 2) * sin - (capHeight / 2) * cos;
	const headerWidth = textWidth(ctx.bold, SMALL_SIZE, clean);

	for (const page of ctx.doc.getPages()) {
		page.drawText(clean, {
			x,
			y,
			font: ctx.bold.embedded,
			size,
			color: WATERMARK_COLOR,
			opacity: 0.14,
			rotate: degrees(45)
		});
		page.drawText(clean, {
			x: (PAGE_WIDTH - headerWidth) / 2,
			y: WATERMARK_HEADER_BASELINE,
			font: ctx.bold.embedded,
			size: SMALL_SIZE,
			color: WATERMARK_COLOR,
			opacity: 0.75
		});
	}
}

function writeFooters(ctx: Context, style: 'de' | 'numeric' = 'de'): void {
	const pages = ctx.doc.getPages();
	pages.forEach((page, index) => {
		const label =
			style === 'numeric'
				? `${index + 1} / ${pages.length}`
				: `Seite ${index + 1} von ${pages.length}`;
		const width = textWidth(ctx.regular, SMALL_SIZE, label);
		drawText(page, label, {
			x: (PAGE_WIDTH - width) / 2,
			y: FOOTER_BASELINE,
			font: ctx.regular,
			size: SMALL_SIZE,
			color: GREY
		});
	});
}

function writeClosing(ctx: Context, closing: string[] | undefined): void {
	if (!closing?.length) return;
	// The greeting and the signature are not torn apart by a page break.
	ensureSpace(ctx, closing.length * LINE_HEIGHT);
	for (const line of closing) writeLine(ctx, line, ctx.regular);
}

/** Renders the letter as A4 pages and returns the PDF bytes. */
export async function renderLetter(
	letter: Letter,
	options: { date?: Date } = {}
): Promise<Uint8Array> {
	const doc = await PDFDocument.create();
	if (options.date) {
		doc.setCreationDate(options.date);
		doc.setModificationDate(options.date);
	}
	doc.setTitle(letter.subject);
	doc.setLanguage(letter.language ?? 'de-DE');
	doc.setCreator('mietkartei');
	doc.setProducer('mietkartei');
	const fontSets = new Map<LetterScript, FontSet>();
	const loadFonts = async (script: LetterScript = 'latin') => {
		const cached = fontSets.get(script);
		if (cached) return cached;
		const loaded = await embedFontSet(doc, script);
		fontSets.set(script, loaded);
		return loaded;
	};
	const fonts = await loadFonts('latin');

	const page = doc.addPage([PAGE_WIDTH, PAGE_HEIGHT]);
	const ctx: Context = { doc, ...fonts, cursor: { page, y: 0, top: 0 } };
	writeLetterhead(ctx, letter);

	const blocks = blocksOf(letter);
	const closingHeight = (letter.closing?.length ?? 0) * LINE_HEIGHT;
	for (const [index, block] of blocks.entries()) {
		writeBlock(ctx, block, index === blocks.length - 1 ? closingHeight : 0);
	}
	writeClosing(ctx, letter.closing);

	for (const appendix of appendicesOf(letter)) {
		const appendixFonts = await loadFonts(appendix.script);
		ctx.regular = appendixFonts.regular;
		ctx.bold = appendixFonts.bold;
		newPage(ctx);
		writeParagraph(ctx, appendix.title, ctx.bold);
		const appendixClosingHeight = (appendix.closing?.length ?? 0) * LINE_HEIGHT;
		for (const [index, block] of appendix.blocks.entries()) {
			writeBlock(ctx, block, index === appendix.blocks.length - 1 ? appendixClosingHeight : 0);
		}
		writeClosing(ctx, appendix.closing);
	}

	ctx.regular = fonts.regular;
	ctx.bold = fonts.bold;
	writeFooters(ctx, letter.pageFooter);
	if (letter.watermark) writeWatermarks(ctx, letter.watermark);
	return doc.save();
}

export type ReportImageSkipReason = 'format' | 'too-large' | 'limit' | 'total-limit' | 'missing';

export type ReportImage = {
	name: string;
	bytes: Uint8Array;
	mimeType: string;
	/** Formatted upload date shown under the image, e.g. `02.01.2027`. */
	date?: string;
	/** Set when the caller skipped loading image bytes upfront. */
	skipReason?: ReportImageSkipReason;
};

export type ReportSignature = {
	label: string;
	/** Optional PNG bytes drawn above the signature line. */
	bytes?: Uint8Array;
	/** Formatted timestamp shown under the signature line when signed digitally. */
	signedAt?: string;
};

export type Report = {
	/** Bold at the top of the first page. */
	title: string;
	/** Smaller lines under the title, e.g. who and what the report is about. */
	subtitle: string[];
	blocks: LetterBlock[];
	/** Optional signature slots drawn with PNG images (or blank lines for paper signing). */
	signatures?: ReportSignature[];
	/** Optional JPEG/PNG photo appendix rendered in a 2-column grid at the end of the report. */
	images?: ReportImage[];
};

export const MAX_EMBED_IMAGE_BYTES = 4 * 1024 * 1024;
export const MAX_EMBED_IMAGES = 20;
export const MAX_TOTAL_EMBED_BYTES = 16 * 1024 * 1024;
const SIGNATURE_IMG_MAX_HEIGHT = 22 * MM;
const SIGNATURE_LINE_OFFSET = 6 * MM;
const SIGNATURE_GAP = 10 * MM;
const PHOTO_COL_GAP = 6 * MM;
const PHOTO_MAX_HEIGHT = 60 * MM;
const PHOTO_CARD_PADDING = 2.5 * MM;

type ExifOrientation = 1 | 3 | 6 | 8;

/** Reads EXIF Orientation (tag 0x0112) from a JPEG APP1 segment without Node-only dependencies. */
function jpegOrientation(bytes: Uint8Array): ExifOrientation {
	if (bytes.byteLength < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return 1;
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	let offset = 2;
	while (offset + 1 < bytes.byteLength) {
		if (bytes[offset] !== 0xff) return 1;
		while (offset < bytes.byteLength && bytes[offset] === 0xff) offset += 1;
		if (offset >= bytes.byteLength) return 1;
		const marker = bytes[offset++];
		if (marker === 0xda || marker === 0xd9) return 1;
		if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) continue;
		if (offset + 2 > bytes.byteLength) return 1;
		const length = view.getUint16(offset, false);
		if (length < 2 || offset + length > bytes.byteLength) return 1;
		if (
			marker === 0xe1 &&
			length >= 16 &&
			bytes[offset + 2] === 0x45 &&
			bytes[offset + 3] === 0x78 &&
			bytes[offset + 4] === 0x69 &&
			bytes[offset + 5] === 0x66 &&
			bytes[offset + 6] === 0x00 &&
			bytes[offset + 7] === 0x00
		) {
			const tiff = offset + 8;
			const segmentEnd = offset + length;
			const order = view.getUint16(tiff, false);
			const little = order === 0x4949 ? true : order === 0x4d4d ? false : null;
			if (little === null || view.getUint16(tiff + 2, little) !== 0x002a) return 1;
			const ifd0 = tiff + view.getUint32(tiff + 4, little);
			if (ifd0 + 2 > segmentEnd) return 1;
			const entries = view.getUint16(ifd0, little);
			for (let index = 0; index < entries; index += 1) {
				const entry = ifd0 + 2 + index * 12;
				if (entry + 12 > segmentEnd) break;
				if (view.getUint16(entry, little) === 0x0112) {
					const value = view.getUint16(entry + 8, little);
					return value === 3 || value === 6 || value === 8 ? value : 1;
				}
			}
			return 1;
		}
		offset += length;
	}
	return 1;
}

function skipNote(name: string, detail: string): string {
	return `„${name}“ (${detail}) – nicht im PDF eingebettet, separat archiviert.`;
}

function skipReasonNote(image: ReportImage, reason: ReportImageSkipReason): string {
	if (reason === 'format') {
		const format = image.mimeType === 'image/webp' ? 'WebP-Format' : 'nicht unterstütztes Format';
		return skipNote(image.name, format);
	}
	if (reason === 'too-large') return skipNote(image.name, 'größer als 4 MB');
	if (reason === 'limit') {
		return skipNote(
			image.name,
			`über das Limit von ${MAX_EMBED_IMAGES} eingebetteten Fotos hinaus`
		);
	}
	if (reason === 'total-limit') {
		return skipNote(image.name, 'Gesamtgröße von 16 MB für eingebettete Fotos erreicht');
	}
	return skipNote(image.name, 'Bilddatei konnte nicht gelesen werden');
}

async function writeSignatures(ctx: Context, signatures: ReportSignature[]): Promise<void> {
	if (!signatures.length) return;
	const introHeight = 4 * LINE_HEIGHT;
	const slotHeight = SIGNATURE_IMG_MAX_HEIGHT + SIGNATURE_LINE_OFFSET + 2.5 * LINE_HEIGHT;
	const rowCount = Math.ceil(signatures.length / 2);
	const totalHeight = introHeight + rowCount * slotHeight;
	ensureSpace(ctx, Math.min(totalHeight, PAGE_HEIGHT - MARGIN_TOP - MARGIN_BOTTOM));

	writeLine(
		ctx,
		'Die Beteiligten bestätigen den festgehaltenen Zustand mit ihrer Unterschrift.',
		ctx.regular
	);
	writeLine(ctx, '', ctx.regular);
	writeLine(ctx, 'Ort, Datum: ______________________________', ctx.regular);
	ctx.cursor.y -= LINE_HEIGHT;

	const colWidth = (TEXT_WIDTH - SIGNATURE_GAP) / 2;
	for (let rowStart = 0; rowStart < signatures.length; rowStart += 2) {
		ensureSpace(ctx, slotHeight);
		const pair = signatures.slice(rowStart, rowStart + 2);
		const boxTop = ctx.cursor.y;
		const lineY = boxTop - SIGNATURE_IMG_MAX_HEIGHT - SIGNATURE_LINE_OFFSET;
		for (const [col, slot] of pair.entries()) {
			const x = MARGIN_LEFT + col * (colWidth + SIGNATURE_GAP);
			let failed = false;
			if (slot.bytes) {
				try {
					const embedded = await ctx.doc.embedPng(slot.bytes);
					const scale = Math.min(
						colWidth / Math.max(1, embedded.width),
						SIGNATURE_IMG_MAX_HEIGHT / Math.max(1, embedded.height)
					);
					const width = embedded.width * scale;
					const height = embedded.height * scale;
					ctx.cursor.page.drawImage(embedded, {
						x: x + (colWidth - width) / 2,
						y: lineY + 2,
						width,
						height
					});
				} catch {
					failed = true;
				}
			}
			ctx.cursor.page.drawLine({
				start: { x, y: lineY },
				end: { x: x + colWidth, y: lineY },
				thickness: RULE_THICKNESS,
				color: BLACK
			});
			drawText(ctx.cursor.page, slot.label, {
				x,
				y: lineY - LINE_HEIGHT * BASELINE,
				font: ctx.bold,
				size: SMALL_SIZE + 1
			});
			if (failed) {
				drawText(ctx.cursor.page, '(Unterschrift konnte nicht eingebettet werden)', {
					x,
					y: lineY - LINE_HEIGHT * BASELINE - SMALL_SIZE - 3,
					font: ctx.regular,
					size: SMALL_SIZE,
					color: GREY
				});
			} else if (slot.signedAt) {
				drawText(ctx.cursor.page, `Digital unterschrieben: ${slot.signedAt}`, {
					x,
					y: lineY - LINE_HEIGHT * BASELINE - SMALL_SIZE - 3,
					font: ctx.regular,
					size: SMALL_SIZE,
					color: GREY
				});
			}
		}
		ctx.cursor.y -= slotHeight;
	}
}

async function embedReportImage(ctx: Context, image: ReportImage) {
	try {
		const embedded =
			image.mimeType === 'image/jpeg'
				? await ctx.doc.embedJpg(image.bytes)
				: await ctx.doc.embedPng(image.bytes);
		const orientation: ExifOrientation =
			image.mimeType === 'image/jpeg' ? jpegOrientation(image.bytes) : 1;
		return { ok: true as const, embedded, orientation };
	} catch {
		return { ok: false as const, note: skipReasonNote(image, 'missing') };
	}
}

async function writeImageAppendix(ctx: Context, images: ReportImage[]): Promise<void> {
	if (!images.length) return;
	newPage(ctx);
	writeParagraph(ctx, 'Anhang: Fotos zur Übergabe', ctx.bold);

	const colWidth = (TEXT_WIDTH - PHOTO_COL_GAP) / 2;
	const innerWidth = colWidth - 2 * PHOTO_CARD_PADDING;
	// Extra room below the image keeps a 2-line caption cleanly separated from the date line.
	const cardHeight = PHOTO_MAX_HEIGHT + 2 * PHOTO_CARD_PADDING + 3 * LINE_HEIGHT;
	const rowGap = 5 * MM;

	const ready: {
		image: ReportImage;
		embedded: Awaited<ReturnType<PDFDocument['embedPng']>>;
		orientation: ExifOrientation;
	}[] = [];
	const skipped: string[] = [];
	let embeddedBytes = 0;

	for (const image of images) {
		if (image.skipReason) {
			skipped.push(skipReasonNote(image, image.skipReason));
			continue;
		}
		if (ready.length >= MAX_EMBED_IMAGES) {
			skipped.push(skipReasonNote(image, 'limit'));
			continue;
		}
		if (image.mimeType !== 'image/jpeg' && image.mimeType !== 'image/png') {
			skipped.push(skipReasonNote(image, 'format'));
			continue;
		}
		if (image.bytes.byteLength > MAX_EMBED_IMAGE_BYTES) {
			skipped.push(skipReasonNote(image, 'too-large'));
			continue;
		}
		if (embeddedBytes + image.bytes.byteLength > MAX_TOTAL_EMBED_BYTES) {
			skipped.push(skipReasonNote(image, 'total-limit'));
			continue;
		}
		const result = await embedReportImage(ctx, image);
		if (result.ok) {
			ready.push({ image, embedded: result.embedded, orientation: result.orientation });
			embeddedBytes += image.bytes.byteLength;
		} else {
			skipped.push(result.note);
		}
	}

	for (let rowStart = 0; rowStart < ready.length; rowStart += 2) {
		ensureSpace(ctx, cardHeight);
		const pair = ready.slice(rowStart, rowStart + 2);
		const top = ctx.cursor.y;
		for (const [col, entry] of pair.entries()) {
			const x = MARGIN_LEFT + col * (colWidth + PHOTO_COL_GAP);
			ctx.cursor.page.drawRectangle({
				x,
				y: top - cardHeight,
				width: colWidth,
				height: cardHeight,
				borderWidth: RULE_THICKNESS,
				borderColor: GREY
			});
			const { width: imgW, height: imgH } = entry.embedded;
			const rotated = entry.orientation === 6 || entry.orientation === 8;
			const displayW = rotated ? imgH : imgW;
			const displayH = rotated ? imgW : imgH;
			const scale = Math.min(
				innerWidth / Math.max(1, displayW),
				PHOTO_MAX_HEIGHT / Math.max(1, displayH)
			);
			const drawW = imgW * scale;
			const drawH = imgH * scale;
			const boxW = rotated ? drawH : drawW;
			const boxH = rotated ? drawW : drawH;
			const boxX = x + PHOTO_CARD_PADDING + (innerWidth - boxW) / 2;
			const boxY = top - PHOTO_CARD_PADDING - PHOTO_MAX_HEIGHT + (PHOTO_MAX_HEIGHT - boxH) / 2;
			if (entry.orientation === 3) {
				ctx.cursor.page.drawImage(entry.embedded, {
					x: boxX + drawW,
					y: boxY + drawH,
					width: drawW,
					height: drawH,
					rotate: degrees(180)
				});
			} else if (entry.orientation === 6) {
				ctx.cursor.page.drawImage(entry.embedded, {
					x: boxX,
					y: boxY + boxH,
					width: drawW,
					height: drawH,
					rotate: degrees(-90)
				});
			} else if (entry.orientation === 8) {
				ctx.cursor.page.drawImage(entry.embedded, {
					x: boxX + boxW,
					y: boxY,
					width: drawW,
					height: drawH,
					rotate: degrees(90)
				});
			} else {
				ctx.cursor.page.drawImage(entry.embedded, {
					x: boxX,
					y: boxY,
					width: drawW,
					height: drawH
				});
			}
			const captionY = top - PHOTO_CARD_PADDING - PHOTO_MAX_HEIGHT - 1.5 * SMALL_SIZE - 2;
			const titleLines = wrap(ctx.regular, SMALL_SIZE, entry.image.name, innerWidth).slice(0, 2);
			for (const [lineIdx, line] of titleLines.entries()) {
				drawText(ctx.cursor.page, line, {
					x: x + PHOTO_CARD_PADDING,
					y: captionY - lineIdx * (SMALL_SIZE + 2),
					font: ctx.regular,
					size: SMALL_SIZE
				});
			}
			if (entry.image.date) {
				drawText(ctx.cursor.page, entry.image.date, {
					x: x + PHOTO_CARD_PADDING,
					y: top - cardHeight + PHOTO_CARD_PADDING + 1,
					font: ctx.regular,
					size: SMALL_SIZE,
					color: GREY
				});
			}
		}
		ctx.cursor.y -= cardHeight + rowGap;
	}

	if (skipped.length) {
		ensureSpace(ctx, (skipped.length + 2) * LINE_HEIGHT);
		writeLine(ctx, 'Nicht eingebettete Fotos (separat archiviert):', ctx.bold);
		for (const note of skipped) {
			for (const line of wrap(ctx.regular, BODY_SIZE, `– ${note}`, TEXT_WIDTH)) {
				writeLine(ctx, line, ctx.regular);
			}
		}
	}
}

/** Renders a report: like a letter, but with a title in place of the address field. */
export async function renderReport(report: Report): Promise<Uint8Array> {
	const doc = await PDFDocument.create();
	doc.setTitle(report.title);
	doc.setLanguage('de-DE');
	doc.setCreator('mietkartei');
	doc.setProducer('mietkartei');
	const fonts = await embedFontSet(doc, 'latin');

	const page = doc.addPage([PAGE_WIDTH, PAGE_HEIGHT]);
	const top = PAGE_HEIGHT - MARGIN_TOP;
	const ctx: Context = { doc, ...fonts, cursor: { page, y: top, top } };
	writeParagraph(ctx, report.title, ctx.bold);
	for (const line of report.subtitle) writeLine(ctx, line, ctx.regular);
	if (report.subtitle.length) ctx.cursor.y -= LINE_HEIGHT;
	for (const block of report.blocks) writeBlock(ctx, block);
	if (report.signatures?.length) await writeSignatures(ctx, report.signatures);
	if (report.images?.length) await writeImageAppendix(ctx, report.images);
	writeFooters(ctx);
	return doc.save();
}

/** The response of a download route: shown inline by the browser, saved under `filename`. */
export function pdfResponse(bytes: Uint8Array, filename: string): Response {
	return new Response(bytes as Uint8Array<ArrayBuffer>, {
		headers: {
			'Content-Type': 'application/pdf',
			'Content-Disposition': contentDisposition(filename, true),
			'Cache-Control': 'private, no-store',
			// The app shows it in a frame of its preview dialog (PreviewLink).
			'X-Frame-Options': 'SAMEORIGIN'
		}
	});
}
