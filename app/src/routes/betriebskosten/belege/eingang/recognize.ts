import { emptyFacts, readInvoiceText, readInvoiceXml, type Facts } from '#lib/domain/invoice.ts';
import workerPath from 'tesseract.js/dist/worker.min.js?url';
import corePath from 'tesseract.js-core/tesseract-core-lstm.wasm.js?url';
import languagePath from '@tesseract.js-data/deu/4.0.0_best_int/deu.traineddata.gz?url';
import pdfWorkerPath from 'pdfjs-dist/build/pdf.worker.min.mjs?url';

type Progress = (label: string) => void;

// Use the bundled worker, WebAssembly core and German data. No CDN or remote OCR API.
async function ocr(images: HTMLCanvasElement[], progress: Progress) {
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
		const texts: string[] = [];
		for (const image of images) texts.push((await worker.recognize(image)).data.text);
		return readInvoiceText(texts.join('\n'), 'Scan');
	} finally {
		await worker.terminate();
	}
}

async function photo(file: File, progress: Progress) {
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
	return ocr([canvas], progress);
}

async function pdf(file: File, progress: Progress) {
	const pdfjs = await import('pdfjs-dist');
	pdfjs.GlobalWorkerOptions.workerSrc = pdfWorkerPath;
	const task = pdfjs.getDocument({
		data: await file.arrayBuffer(),
		useWasm: false,
		useWorkerFetch: false,
		disableWorkerRendering: true,
		maxImageSize: 16_000_000
	});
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
		for (let i = 1; i <= Math.min(doc.numPages, 15); i++) {
			const page = await doc.getPage(i);
			const { items } = await page.getTextContent();
			lines.push(items.map((t) => ('str' in t ? t.str + (t.hasEOL ? '\n' : ' ') : '')).join(''));
		}
		const text = lines.join('\n');
		if (text.trim().length > 24) {
			const result = readInvoiceText(text, 'PDF');
			if (doc.numPages > 15) result.warnings.push('Nur die ersten 15 Seiten wurden ausgelesen.');
			return result;
		}
		const scans: HTMLCanvasElement[] = [];
		for (let i = 1; i <= Math.min(doc.numPages, 3); i++) {
			const page = await doc.getPage(i);
			const { width, height } = page.getViewport({ scale: 1 });
			const viewport = page.getViewport({ scale: Math.min(3, 2200 / Math.max(width, height)) });
			const canvas = document.createElement('canvas');
			canvas.width = Math.ceil(viewport.width);
			canvas.height = Math.ceil(viewport.height);
			await page.render({ canvas, viewport }).promise;
			scans.push(canvas);
		}
		const result = await ocr(scans, progress);
		if (doc.numPages > 3)
			result.warnings.push('Nur die ersten drei Seiten wurden per Texterkennung gelesen.');
		return result;
	} finally {
		await task.destroy();
	}
}

export async function recognize(file: File, progress: Progress): Promise<Facts> {
	progress('Datei wird gelesen');
	try {
		if (file.type.startsWith('image/')) return await photo(file, progress);
		if (file.type === 'application/pdf') return await pdf(file, progress);
	} catch {
		const facts = emptyFacts();
		facts.warnings.push(
			'Auslesen nicht möglich. Das Original ist gespeichert. Bitte ergänze die Angaben.'
		);
		return facts;
	}
	return emptyFacts();
}
