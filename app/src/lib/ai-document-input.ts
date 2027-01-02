import { extractPageLines, renderImageToCanvas, renderPdfPage, withPdf } from './pdf-reader';

// Browser-only helper that gathers bounded text and up to three rendered page images for the
// opt-in "Mit KI auslesen" endpoint (/assistent/auslesen). Always dynamically imported inside
// browser event handlers so pdfjs-dist is never bundled for Cloudflare Workers.

export type AiAttachment =
	| {
			kind: 'image';
			name: string;
			mimeType: 'image/jpeg' | 'image/png' | 'image/webp';
			data: string;
	  }
	| { kind: 'pdf'; name: string; text: string };

export type AiDocumentInput = {
	text: string;
	attachments: AiAttachment[];
	warnings: string[];
	pages: number[];
};

export type AiDocumentSource = {
	file: File;
	label?: string;
	fromPage?: number;
	toPage?: number;
};

const MAX_TEXT_CHARS = 40_000;
const MAX_TEXT_PAGES = 15;
const MAX_ATTACHMENTS = 3;
const MAX_TOTAL_BYTES = 2.5 * 1024 * 1024; // Leave headroom under the server's 3 MB cap.

function canvasToBase64Jpeg(
	canvas: HTMLCanvasElement,
	quality: number
): {
	base64: string;
	bytes: number;
} {
	const url = canvas.toDataURL('image/jpeg', quality);
	const base64 = url.slice(url.indexOf(',') + 1);
	const padding = base64.endsWith('==') ? 2 : base64.endsWith('=') ? 1 : 0;
	return { base64, bytes: Math.floor((base64.length * 3) / 4) - padding };
}

function appendText(current: string, chunk: string): string {
	if (!chunk.trim()) return current;
	const next = current ? `${current}\n${chunk}` : chunk;
	return next.length > MAX_TEXT_CHARS ? next.slice(0, MAX_TEXT_CHARS) : next;
}

/** Collects selectable text and, for scans/images, compressed JPEG page renderings. */
export async function prepareAiInput(
	sources: readonly AiDocumentSource[],
	progress: (message: string) => void = () => {}
): Promise<AiDocumentInput> {
	let text = '';
	const attachments: AiAttachment[] = [];
	const warnings: string[] = [];
	const pages: number[] = [];
	let totalBytes = 0;

	const pushCanvas = (canvas: HTMLCanvasElement, name: string): boolean => {
		if (attachments.length >= MAX_ATTACHMENTS) return false;
		let encoded = canvasToBase64Jpeg(canvas, 0.8);
		if (totalBytes + encoded.bytes > MAX_TOTAL_BYTES) {
			encoded = canvasToBase64Jpeg(canvas, 0.55);
		}
		if (totalBytes + encoded.bytes > MAX_TOTAL_BYTES) {
			warnings.push('Ein Seitenbild war zu groß und wurde ausgelassen.');
			return false;
		}
		totalBytes += encoded.bytes;
		attachments.push({ kind: 'image', name, mimeType: 'image/jpeg', data: encoded.base64 });
		return true;
	};

	for (const source of sources) {
		const { file, label } = source;
		const isPdf = file.type === 'application/pdf' || /\.pdf$/i.test(file.name);
		const isImage =
			['image/jpeg', 'image/png', 'image/webp'].includes(file.type) ||
			/\.(jpe?g|png|webp)$/i.test(file.name);

		if (isImage) {
			pages.push(1);
			progress(`${label ?? file.name}: Bild wird vorbereitet …`);
			if (attachments.length >= MAX_ATTACHMENTS) {
				warnings.push(`Es können höchstens ${MAX_ATTACHMENTS} Seitenbilder mitgeschickt werden.`);
				continue;
			}
			const canvas = await renderImageToCanvas(file, { maxSide: 1600 });
			pushCanvas(canvas, file.name.slice(0, 120));
			continue;
		}

		if (!isPdf) {
			pages.push(0);
			warnings.push(`${file.name}: Dateityp wird für das KI-Auslesen nicht unterstützt.`);
			continue;
		}

		let pageCount = 0;
		await withPdf(file, async (doc) => {
			pageCount = doc.numPages;
			const start = Math.max(1, source.fromPage ?? 1);
			const end = Math.min(doc.numPages, source.toPage ?? doc.numPages);
			const last = Math.min(end, start + MAX_TEXT_PAGES - 1);
			const scanPages: number[] = [];
			const sectionLines: string[] = [];

			for (let pageNo = start; pageNo <= last; pageNo++) {
				if (text.length >= MAX_TEXT_CHARS) break;
				progress(`${label ?? file.name}: Seite ${pageNo} von ${end} wird vorbereitet …`);
				const page = await doc.getPage(pageNo);
				let pageText: string;
				try {
					const extracted = await extractPageLines(page, pageNo);
					pageText = extracted.lines.map((line) => line.text).join('\n');
				} finally {
					page.cleanup();
				}
				if (pageText.trim().length >= 12) {
					sectionLines.push(`--- Seite ${pageNo} ---\n${pageText}`);
				} else {
					scanPages.push(pageNo);
				}
			}

			if (end > last) {
				warnings.push(
					`${label ?? file.name}: Es wurden nur die ersten ${MAX_TEXT_PAGES} ausgewählten Seiten an die KI übergeben.`
				);
			}
			if (sectionLines.length) {
				const header = label ? `=== ${label} ===` : '';
				const block = [header, ...sectionLines].filter(Boolean).join('\n');
				if (text.length + block.length > MAX_TEXT_CHARS) {
					warnings.push('Der Dokumenttext war sehr lang und wurde für die KI gekürzt.');
				}
				text = appendText(text, block);
			}

			const remainingSlots = MAX_ATTACHMENTS - attachments.length;
			for (const pageNo of scanPages.slice(0, remainingSlots)) {
				progress(`${label ?? file.name}: Scan-Seite ${pageNo} wird gerendert …`);
				const canvas = await renderPdfPage(doc, pageNo, { maxSide: 1600, maxScale: 2 });
				pushCanvas(canvas, `${file.name} (Seite ${pageNo})`.slice(0, 120));
			}
			if (scanPages.length > remainingSlots) {
				warnings.push(
					`${label ?? file.name}: Nur bis zu ${MAX_ATTACHMENTS} gescannte Seiten wurden als Bild übergeben.`
				);
			}
		});
		pages.push(pageCount);
	}

	return { text, attachments, warnings, pages };
}

export async function callAiExtraction<T>(
	mode: 'receipt' | 'association' | 'portfolio' | 'bank_statement',
	input: Pick<AiDocumentInput, 'text' | 'attachments'>
): Promise<{ ok: true; data: T } | { ok: false; error: string; consentNeeded?: boolean }> {
	const response = await fetch('/assistent/auslesen', {
		method: 'POST',
		headers: { 'content-type': 'application/json' },
		body: JSON.stringify({
			mode,
			text: input.text,
			attachments: input.attachments
		})
	});
	const body = (await response.json().catch(() => null)) as {
		ok?: boolean;
		data?: T;
		error?: string;
		consentNeeded?: boolean;
	} | null;
	if (!response.ok || !body?.ok) {
		return {
			ok: false,
			error: body?.error || 'Die KI-Auswertung ist fehlgeschlagen.',
			...(body?.consentNeeded ? { consentNeeded: true } : {})
		};
	}
	return { ok: true, data: body.data as T };
}
