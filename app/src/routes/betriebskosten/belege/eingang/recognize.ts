import type { Worker } from 'tesseract.js';
import { storedMimeType } from '#lib/domain/documents.ts';
import { emptyFacts, readInvoiceText, readInvoiceXml, type Facts } from '#lib/domain/invoice.ts';
import { createGermanOcrWorker } from '#lib/ocr-reader.ts';
import {
	extractPageLines,
	extractPdfAttachments,
	renderImageToCanvas,
	renderPdfPage,
	withPdf
} from '#lib/pdf-reader.ts';

type Progress = (message: string) => void;

type StoredDocument = { id: string; name: string; mimeType: string };

/** Read the same bytes locally for either source. Existing originals stay in storage. */
export async function receiptForm(
	source: File | StoredDocument,
	progress: Progress,
	session?: OcrSession
) {
	const form = new FormData();
	const stored = 'id' in source;
	if (stored) form.set('documentId', source.id);
	else form.set('file', source);

	const type = stored ? source.mimeType : source.type;
	if (/\.xml$/i.test(source.name) || type === 'application/xml' || type === 'text/xml') {
		// The server reads XML directly, including files already in Dokumente.
		progress('E-Rechnung wird übernommen');
		return form;
	}

	let file: File;
	if (stored) {
		progress('Original wird geladen');
		const response = await fetch(`/dokumente/${encodeURIComponent(source.id)}/herunterladen`, {
			redirect: 'error'
		});
		if (!response.ok) throw new Error('Document download failed');
		file = new File([await response.blob()], source.name, { type });
	} else {
		file = source;
	}
	form.set('suggestion', JSON.stringify(await recognize(file, progress, session)));
	return form;
}

const maxTextPages = 15;
const maxScanPages = 3;
const maxXmlBytes = 2_000_000;

export interface OcrSession {
	recognize: (canvas: HTMLCanvasElement) => Promise<string>;
	dispose: () => Promise<void>;
}

/** Lazily creates one German Tesseract worker that can be reused across pages and a batch of files. */
export function createOcrSession(): OcrSession {
	let worker: Worker | undefined;
	return {
		async recognize(canvas) {
			worker ??= await createGermanOcrWorker();
			const result = await worker.recognize(canvas, { rotateAuto: true });
			return result.data.text;
		},
		async dispose() {
			const current = worker;
			worker = undefined;
			await current?.terminate();
		}
	};
}

async function sniffMime(file: File) {
	const header = new Uint8Array(await file.slice(0, 16).arrayBuffer());
	for (const type of ['application/pdf', 'image/jpeg', 'image/png', 'image/webp']) {
		if (storedMimeType(type, header) === type) return type;
	}
	return undefined;
}

async function readPdf(file: File, progress: Progress, session: OcrSession): Promise<Facts> {
	return withPdf(file, async (doc) => {
		const attachments = await extractPdfAttachments(doc, { maxBytes: maxXmlBytes, xmlOnly: true });
		for (const item of attachments) {
			try {
				const facts = readInvoiceXml(new TextDecoder().decode(item.content));
				return { ...facts, source: 'ZUGFeRD' };
			} catch {
				/* Other XML attachments are not invoices. */
			}
		}

		const textChunks: string[] = [];
		const scanPages: number[] = [];
		const limit = Math.min(doc.numPages, maxTextPages);
		for (let n = 1; n <= limit; n++) {
			progress(`Seite ${n} von ${doc.numPages} wird gelesen`);
			const page = await doc.getPage(n);
			let text: string;
			try {
				const extracted = await extractPageLines(page, n);
				text = extracted.lines.map((line) => line.text).join('\n');
			} finally {
				page.cleanup();
			}
			// Decide OCR strictly per page on whether selectable text exists.
			if (text.trim().length >= 12) textChunks.push(text);
			else scanPages.push(n);
		}

		const ocrChunks: string[] = [];
		const scansToRun = scanPages.slice(0, maxScanPages);
		for (const [index, pageNumber] of scansToRun.entries()) {
			progress(`Texterkennung auf Seite ${pageNumber} (${index + 1} von ${scansToRun.length})`);
			const canvas = await renderPdfPage(doc, pageNumber, { maxSide: 2200, maxScale: 3 });
			ocrChunks.push(await session.recognize(canvas));
		}

		const combined = [...textChunks, ...ocrChunks].join('\n');
		const source = ocrChunks.length && !textChunks.length ? 'Scan' : 'PDF';
		const facts = readInvoiceText(combined, source);
		if (doc.numPages > maxTextPages) {
			facts.warnings.push(`Nur die ersten ${maxTextPages} Seiten wurden ausgelesen.`);
		}
		if (scanPages.length > maxScanPages) {
			facts.warnings.push(
				'Nur die ersten drei gescannten Seiten wurden per Texterkennung gelesen.'
			);
		}
		return facts;
	});
}

export async function recognize(
	file: File,
	progress: Progress,
	sharedSession?: OcrSession
): Promise<Facts> {
	progress('Datei wird gelesen');
	const ownSession = sharedSession ? undefined : createOcrSession();
	const session = sharedSession ?? ownSession!;
	try {
		const mime = await sniffMime(file);
		if (mime === 'application/pdf') {
			return await readPdf(file, progress, session);
		}
		if (mime === 'image/jpeg' || mime === 'image/png' || mime === 'image/webp') {
			const canvas = await renderImageToCanvas(file, { maxSide: 2400 });
			progress('Texterkennung läuft');
			return readInvoiceText(await session.recognize(canvas), 'Scan');
		}
		return emptyFacts();
	} catch {
		const facts = emptyFacts();
		facts.warnings.push(
			'Auslesen nicht möglich. Das Original ist gespeichert. Bitte ergänze die Angaben.'
		);
		return facts;
	} finally {
		await ownSession?.dispose();
	}
}
