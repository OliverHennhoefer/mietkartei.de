import type { PDFDocumentProxy, PDFPageProxy } from 'pdfjs-dist';
import type { Worker } from 'tesseract.js';
import { storedMimeType } from './domain/documents';
import type { Source, SourceLine } from './domain/portfolio-import';
import pdfWorker from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import workerPath from 'tesseract.js/dist/worker.min.js?url';
import corePath from 'tesseract.js-core/tesseract-core-lstm.wasm.js?url';
import languagePath from '@tesseract.js-data/deu/4.0.0_best_int/deu.traineddata.gz?url';

type Progress = (message: string) => void;

export const maxBytes = 10 * 1024 * 1024;
const maxPages = 40;
const maxScans = 10;
const maxCharacters = 500_000;

async function pdfFile(file: File) {
	if (file.size > maxBytes) throw new Error('Eine Datei darf höchstens 10 MB groß sein.');
	const header = new Uint8Array(await file.slice(0, 16).arrayBuffer());
	for (const type of ['application/pdf', 'image/jpeg', 'image/png']) {
		if (storedMimeType(type, header) === type) return type === 'application/pdf';
	}
	throw new Error('Bitte wähle eine PDF-, JPEG- oder PNG-Datei aus.');
}

async function withPdf<T>(file: File, read: (doc: PDFDocumentProxy) => Promise<T>) {
	const pdf = await import('pdfjs-dist');
	pdf.GlobalWorkerOptions.workerSrc = pdfWorker;
	const task = pdf.getDocument({
		data: await file.arrayBuffer(),
		useWasm: false,
		// PDF.js also uses wasmUrl for its JavaScript decoders for CCITT, JBIG2 and JPEG 2000.
		wasmUrl: import.meta.env.DEV ? '/node_modules/pdfjs-dist/wasm/' : '/pdfjs/',
		useWorkerFetch: false,
		disableWorkerRendering: true,
		maxImageSize: 16_000_000
	});
	try {
		const doc = await task.promise;
		if (doc.numPages > maxPages) throw new Error('Bitte wähle eine PDF mit höchstens 40 Seiten.');
		return await read(doc);
	} catch (error) {
		if (error instanceof Error && error.name === 'PasswordException')
			throw new Error('Bitte wähle eine PDF ohne Passwortschutz.', { cause: error });
		throw error;
	} finally {
		await task.destroy();
	}
}

async function pageImage(page: PDFPageProxy) {
	const { width, height } = page.getViewport({ scale: 1 });
	const viewport = page.getViewport({ scale: Math.min(3, 2200 / Math.max(width, height)) });
	const canvas = document.createElement('canvas');
	canvas.width = Math.ceil(viewport.width);
	canvas.height = Math.ceil(viewport.height);
	await page.render({ canvas, viewport }).promise;
	return canvas;
}

async function photo(file: File) {
	const bitmap = await createImageBitmap(file);
	try {
		const canvas = document.createElement('canvas');
		const scale = Math.min(1, 2400 / Math.max(bitmap.width, bitmap.height));
		canvas.width = Math.round(bitmap.width * scale);
		canvas.height = Math.round(bitmap.height * scale);
		const context = canvas.getContext('2d')!;
		context.fillStyle = '#fff';
		context.fillRect(0, 0, canvas.width, canvas.height);
		context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
		return canvas;
	} finally {
		bitmap.close();
	}
}

export async function originalPage(file: File, number: number) {
	return (await pdfFile(file))
		? withPdf(file, async (doc) => pageImage(await doc.getPage(number)))
		: photo(file);
}

// PDF labels and amounts can be separate drawing commands, even in column order.
// Sort visually before matching a value with its label.
export async function pageText(page: PDFPageProxy) {
	const viewport = page.getViewport({ scale: 1 });
	const { items } = await page.getTextContent();
	const parts = items.flatMap((item) => {
		if (!('str' in item) || !item.str.trim()) return [];
		const [x, y] = viewport.convertToViewportPoint(item.transform[4], item.transform[5]);
		return [{ x, y, width: item.width, height: item.height, text: item.str }];
	});
	const rows: (typeof parts)[] = [];
	for (const part of parts.sort((a, b) => a.y - b.y)) {
		const last = rows.at(-1);
		if (last && part.y - last[0].y <= Math.max(1, part.height * 0.3)) last.push(part);
		else rows.push([part]);
	}
	return rows
		.map((row) => {
			let text = '';
			let right = 0;
			for (const part of row.sort((a, b) => a.x - b.x)) {
				if (text && part.x - right > part.height * 0.15) text += ' ';
				text += part.text;
				right = part.x + part.width;
			}
			return text;
		})
		.join('\n');
}

// Bundled worker, WebAssembly and German data. Tesseract appends a language path,
// so put that suffix in a fragment after Vite's complete, hashed asset URL.
async function startWorker() {
	const { createWorker } = await import('tesseract.js');
	return new Promise<Worker>((resolve, reject) => {
		const timer = setTimeout(() => reject(new Error('Texterkennung nicht verfügbar.')), 30_000);
		createWorker('deu', 1, {
			workerPath,
			corePath,
			langPath: languagePath + '#language=',
			workerBlobURL: false,
			cacheMethod: 'none',
			errorHandler: reject
		})
			.then(resolve, reject)
			.finally(() => clearTimeout(timer));
	});
}

export async function readPortfolioFile(file: File, source: Source, progress: Progress) {
	const lines: SourceLine[] = [];
	let worker: Worker | undefined;
	let characters = 0;
	let pages = 1;
	let scans = 0;
	const append = (page: number, text: string, scan = false) => {
		characters += text.length;
		if (characters > maxCharacters)
			throw new Error('Die Datei enthält zu viel Text. Bitte teile sie auf.');
		for (const row of text.split(/\r?\n/)) {
			if (row.trim()) lines.push({ source, page, text: row, scan });
		}
	};
	async function recognize(page: number, canvas: HTMLCanvasElement) {
		progress('Texterkennung auf Seite ' + page + ' von ' + pages);
		worker ??= await startWorker();
		const result = await worker.recognize(canvas, { rotateAuto: true });
		append(page, result.data.text, true);
	}
	try {
		if (await pdfFile(file)) {
			await withPdf(file, async (pdf) => {
				pages = pdf.numPages;
				for (let n = 1; n <= pages; n++) {
					progress('Seite ' + n + ' von ' + pages);
					const page = await pdf.getPage(n);
					const text = await pageText(page);
					if (text.trim().length >= 12) append(n, text);
					else if (++scans <= maxScans) await recognize(n, await pageImage(page));
					page.cleanup();
				}
			});
		} else await recognize(1, await photo(file));
		return { lines, pages, skipped: Math.max(0, scans - maxScans) };
	} finally {
		await worker?.terminate();
	}
}
