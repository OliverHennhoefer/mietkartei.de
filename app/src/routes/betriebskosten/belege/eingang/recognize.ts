import { fromLayout, word, type Word, type Template } from './text-layout';
import type { Region } from '#lib/domain/receipt-rules.ts';
import { emptyFacts, readInvoiceXml, type Facts } from '#lib/domain/invoice.ts';
import workerPath from 'tesseract.js/dist/worker.min.js?url';
import corePath from 'tesseract.js-core/tesseract-core-lstm.wasm.js?url';
import languagePath from '@tesseract.js-data/deu/4.0.0_best_int/deu.traineddata.gz?url';
import pdfWorkerPath from 'pdfjs-dist/build/pdf.worker.min.mjs?url';

type Progress = (label: string) => void;

// Use the bundled worker, WebAssembly core and German data. No CDN or remote OCR API.
async function withWorker<T>(
	progress: Progress,
	run: (worker: import('tesseract.js').Worker) => Promise<T>
) {
	progress('Texterkennung wird geladen');
	const { createWorker } = await import('tesseract.js');
	// Tesseract appends /deu.traineddata.gz. Vite already provides the full fingerprinted
	// filename, so keep that suffix in the fragment, outside the actual request path.
	const worker = await new Promise<Awaited<ReturnType<typeof createWorker>>>((resolve, reject) => {
		const timeout = setTimeout(() => reject(new Error('Texterkennung nicht verfügbar')), 30000);
		createWorker('deu', 1, {
			corePath,
			workerPath,
			langPath: languagePath + '#language=',
			workerBlobURL: false,
			cacheMethod: 'none',
			errorHandler: reject,
			logger: (event) => {
				if (event.status === 'recognizing text')
					progress(`Texterkennung · ${Math.round(100 * event.progress)} %`);
			}
		})
			.then(resolve, reject)
			.finally(() => clearTimeout(timeout));
	});
	try {
		return await run(worker);
	} finally {
		await worker.terminate();
	}
}

function contrast(image: HTMLCanvasElement) {
	const processed = document.createElement('canvas');
	processed.width = image.width;
	processed.height = image.height;
	const ctx = processed.getContext('2d')!;
	ctx.filter = 'grayscale(1) contrast(1.2)';
	ctx.drawImage(image, 0, 0);
	return processed;
}
async function ocr(images: HTMLCanvasElement[], progress: Progress, templates: Template[]) {
	return withWorker(progress, async (worker) => {
		const words: Word[] = [];
		const text: string[] = [];
		for (const [index, image] of images.entries()) {
			const { data } = await worker.recognize(
				contrast(image),
				{ rotateAuto: true },
				{ text: true, blocks: true }
			);
			text.push(data.text);
			const { width: w, height: h } = image;
			const angle = -(data.rotateRadians ?? 0);
			for (const block of data.blocks ?? [])
				for (const p of block.paragraphs)
					for (const l of p.lines)
						for (const token of l.words) {
							const { x0, y0, x1, y1 } = token.bbox;
							const x = (x0 + x1 - w) / 2,
								y = (y0 + y1 - h) / 2;
							const left = (w - (x1 - x0)) / 2 + x * Math.cos(angle) - y * Math.sin(angle);
							const top = (h - (y1 - y0)) / 2 + y * Math.cos(angle) + x * Math.sin(angle);
							if (words.length < 16000)
								words.push(
									word(
										index + 1,
										token.text,
										left / w,
										top / h,
										(x1 - x0) / w,
										(y1 - y0) / h,
										token.confidence
									)
								);
						}
		}
		return fromLayout(text.join('\n'), 'Scan', words, templates);
	});
}
async function photoCanvas(file: Blob) {
	const image = await createImageBitmap(file);
	const canvas = document.createElement('canvas');
	try {
		const scale = Math.min(1, 2400 / Math.max(image.width, image.height));
		canvas.width = Math.round(image.width * scale);
		canvas.height = Math.round(image.height * scale);
		const context = canvas.getContext('2d')!;
		context.fillStyle = '#fff';
		context.fillRect(0, 0, canvas.width, canvas.height);
		context.drawImage(image, 0, 0, canvas.width, canvas.height);
	} finally {
		image.close();
	}
	return canvas;
}

async function openPdf(file: Blob) {
	const pdfjs = await import('pdfjs-dist');
	pdfjs.GlobalWorkerOptions.workerSrc = pdfWorkerPath;
	return pdfjs.getDocument({
		data: await file.arrayBuffer(),
		useWasm: false,
		useWorkerFetch: false,
		disableWorkerRendering: true,
		maxImageSize: 16_000_000
	});
}
async function renderPage(page: import('pdfjs-dist').PDFPageProxy) {
	const { width, height } = page.getViewport({ scale: 1 });
	const viewport = page.getViewport({ scale: Math.min(3, 2200 / Math.max(width, height)) });
	const canvas = document.createElement('canvas');
	canvas.width = Math.ceil(viewport.width);
	canvas.height = Math.ceil(viewport.height);
	await page.render({ canvas, viewport }).promise;
	return canvas;
}
export async function previewPage(file: Blob, pdf: boolean, index: number) {
	if (!pdf) return { image: await photoCanvas(file), pages: 1 };
	const task = await openPdf(file);
	try {
		const doc = await task.promise;
		const image = await renderPage(await doc.getPage(index));
		return { image, pages: Math.min(doc.numPages, 15) };
	} finally {
		await task.destroy();
	}
}
export async function refine(image: HTMLCanvasElement, r: Region, progress: Progress) {
	const w = r.w * image.width,
		h = r.h * image.height;
	const scale = Math.min(3, 2000 / Math.max(w, h));
	const crop = document.createElement('canvas');
	crop.width = Math.ceil(w * scale) + 32;
	crop.height = Math.ceil(h * scale) + 32;
	const ctx = crop.getContext('2d')!;
	ctx.fillStyle = 'white';
	ctx.fillRect(0, 0, crop.width, crop.height);
	ctx.drawImage(image, image.width * r.x, image.height * r.y, w, h, 16, 16, w * scale, h * scale);
	return withWorker(progress, async (worker) => {
		const { PSM } = await import('tesseract.js');
		await worker.setParameters({ tessedit_pageseg_mode: PSM.SINGLE_LINE });
		const result = await worker.recognize(contrast(crop));
		return result.data.text.trim();
	});
}
async function pdf(file: File, progress: Progress, templates: Template[]) {
	const task = await openPdf(file);
	try {
		const doc = await task.promise;
		const attachments = await doc.getAttachments();
		for (const [id, item] of attachments ?? []) {
			if (!/\.xml$/i.test(item.filename)) continue;
			try {
				const bytes = item.content ?? (await doc.getAttachmentContent(id));
				if (bytes && bytes.length <= 2_000_000) {
					const facts = readInvoiceXml(new TextDecoder().decode(bytes));
					return { ...facts, source: 'ZUGFeRD' as const, identity: '' };
				}
			} catch {
				/* Other XML attachments are not invoices. */
			}
		}
		const lines: string[] = [];
		const words: Word[] = [];
		for (let i = 1; i <= Math.min(doc.numPages, 15); i++) {
			const page = await doc.getPage(i);
			const { items } = await page.getTextContent();
			const viewport = page.getViewport({ scale: 1 });
			for (const t of items) {
				if (!('str' in t) || !t.transform || !t.width || !t.height || words.length >= 16000)
					continue;
				const [x, y] = viewport.convertToViewportPoint(t.transform[4], t.transform[5]);
				const parts = Array.from(t.str.matchAll(/\S+/g));
				for (const part of parts) {
					if (words.length >= 16000) break;
					const unit = t.width / t.str.length;
					words.push(
						word(
							i,
							part[0],
							(x + part.index * unit) / viewport.width,
							(y - t.height * 0.85) / viewport.height,
							(unit * part[0].length) / viewport.width,
							t.height / viewport.height
						)
					);
				}
			}
			lines.push(items.map((t) => ('str' in t ? t.str + (t.hasEOL ? '\n' : ' ') : '')).join(''));
		}
		const text = lines.join('\n');
		const extracted = fromLayout(text, 'PDF', words, templates);
		if (text.trim().length > 24 && extracted.evidence.length) {
			const result = extracted;
			if (doc.numPages > 15) result.warnings.push('Nur die ersten 15 Seiten wurden ausgelesen.');
			return result;
		}
		const scans: HTMLCanvasElement[] = [];
		for (let i = 1; i <= Math.min(doc.numPages, 3); i++) {
			const page = await doc.getPage(i);
			scans.push(await renderPage(page));
		}
		const result = await ocr(scans, progress, templates);
		if (doc.numPages > 3)
			result.warnings.push('Nur die ersten drei Seiten wurden per Texterkennung gelesen.');
		return result;
	} finally {
		await task.destroy();
	}
}

export async function recognize(
	file: File,
	progress: Progress,
	templates: Template[] = []
): Promise<Facts> {
	progress('Datei wird gelesen');
	try {
		if (file.type.startsWith('image/'))
			return await ocr([await photoCanvas(file)], progress, templates);
		if (file.type === 'application/pdf') return await pdf(file, progress, templates);
	} catch {
		const facts = emptyFacts();
		facts.warnings.push(
			'Auslesen nicht möglich. Das Original ist gespeichert. Bitte ergänze die Angaben.'
		);
		return facts;
	}
	return emptyFacts();
}
