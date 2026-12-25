import type { PDFDocumentProxy } from 'pdfjs-dist';
import { maxPdfPages, type SourceLine } from './domain/association-import';
import { storedMimeType } from './domain/documents';

type Fragment = { x: number; y: number; width: number; height: number; text: string };

/** A PDF table often draws each column separately, in column order. Group by baseline first. */
export function pageLines(page: number, height: number, fragments: Fragment[]): SourceLine[] {
	const rows: Fragment[][] = [];
	for (const part of fragments.sort((a, b) => a.y - b.y)) {
		const last = rows.at(-1);
		if (last && part.y - last[0].y <= Math.max(1, part.height * 0.3)) last.push(part);
		else rows.push([part]);
	}
	return rows.map((row) => {
		row.sort((a, b) => a.x - b.x);
		let text = '';
		let right = 0;
		for (const part of row) {
			if (text && part.x - right > part.height * 0.15) text += ' ';
			text += part.text;
			right = part.x + part.width;
		}
		const first = row[0];
		return {
			page,
			text: text.replace(/\s+/g, ' ').trim(),
			top: Math.max(0, (first.y - first.height) / height),
			height: (1.3 * first.height) / height
		};
	});
}

export async function readAssociationPdf(
	file: File,
	progress: (page: number, count: number) => void
) {
	const bytes = new Uint8Array(await file.arrayBuffer());
	if (storedMimeType('application/pdf', bytes) !== 'application/pdf')
		throw new Error('Bitte wähle eine PDF-Datei aus.');
	const pdf = await import('pdfjs-dist');
	pdf.GlobalWorkerOptions.workerSrc = (
		await import('pdfjs-dist/build/pdf.worker.min.mjs?url')
	).default;
	const task = pdf.getDocument({ data: bytes, useWasm: false, maxImageSize: 16_000_000 });
	try {
		const document = await task.promise;
		if (document.numPages > maxPdfPages)
			throw new RangeError('Bitte wähle eine Abrechnung mit höchstens ' + maxPdfPages + ' Seiten.');
		const lines: SourceLine[] = [];
		let characters = 0;
		for (let n = 1; n <= document.numPages; n++) {
			progress(n, document.numPages);
			const page = await document.getPage(n);
			const viewport = page.getViewport({ scale: 1 });
			const content = await page.getTextContent();
			const parts: Fragment[] = [];
			for (const item of content.items) {
				if (!('str' in item) || !item.str.trim()) continue;
				characters += item.str.length;
				if (characters > 1_000_000)
					throw new RangeError(
						'Die PDF enthält zu viel Text. Wähle nur die Seiten der Einzelabrechnung.'
					);
				const [x, y] = viewport.convertToViewportPoint(item.transform[4], item.transform[5]);
				parts.push({ x, y, width: item.width, height: item.height, text: item.str });
			}
			lines.push(...pageLines(n, viewport.height, parts));
			page.cleanup();
		}
		return { document, lines };
	} catch (error) {
		await task.destroy();
		if (error instanceof RangeError) throw error;
		if (error instanceof Error && error.name === 'PasswordException')
			throw new Error('Bitte wähle eine PDF ohne Passwortschutz.', { cause: error });
		throw new Error('Die PDF konnte nicht gelesen werden. Prüfe, ob du sie öffnen kannst.', {
			cause: error
		});
	}
}

/** Render only the requested page. Bound the canvas even for unusual page sizes. */
export async function showPdfPage(
	document: PDFDocumentProxy,
	number: number,
	canvas: HTMLCanvasElement
) {
	const page = await document.getPage(number);
	const { width, height } = page.getViewport({ scale: 1 });
	const viewport = page.getViewport({ scale: Math.min(1600 / width, 2400 / height) });
	canvas.width = Math.ceil(viewport.width);
	canvas.height = Math.ceil(viewport.height);
	await page.render({ canvas, viewport }).promise;
}
