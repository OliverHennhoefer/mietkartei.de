import { afterEach, describe, expect, it, vi } from 'vitest';

const pdfReader = vi.hoisted(() => ({
	extractPageLines: vi.fn(),
	renderImageToCanvas: vi.fn(),
	renderPdfPage: vi.fn(),
	withPdf: vi.fn()
}));

vi.mock('./pdf-reader', () => pdfReader);

import { callAiExtraction, prepareAiInput } from './ai-document-input';

function fakeCanvas(base64ByQuality: Record<number, string> = {}) {
	return {
		toDataURL: (_mime: string, quality: number) =>
			`data:image/jpeg;base64,${base64ByQuality[quality] ?? 'YWJj'}`
	} as unknown as HTMLCanvasElement;
}

afterEach(() => {
	vi.resetAllMocks();
	vi.unstubAllGlobals();
});

describe('ai-document-input', () => {
	it('prepares image files, enforces attachment cap, handles unsupported types and oversized images', async () => {
		const progress: string[] = [];
		const big = 'A'.repeat(3_600_000);
		pdfReader.renderImageToCanvas
			.mockResolvedValueOnce(fakeCanvas({ 0.8: 'YWJj' }))
			.mockResolvedValueOnce(fakeCanvas({ 0.8: big, 0.55: 'YQ==' }))
			.mockResolvedValueOnce(fakeCanvas({ 0.8: big, 0.55: big }))
			.mockResolvedValueOnce(fakeCanvas({ 0.8: 'YWI=' }))
			.mockResolvedValueOnce(fakeCanvas({ 0.8: 'YWJj' }));

		const files = [
			{ file: new File(['x'], 'page1.jpg', { type: 'image/jpeg' }), label: 'Seite 1' },
			{ file: new File(['x'], 'page2.png', { type: 'image/png' }) },
			{ file: new File(['x'], 'oversized.webp', { type: 'image/webp' }) },
			{ file: new File(['x'], 'page3.jpeg', { type: '' }) },
			{ file: new File(['x'], 'page4.png', { type: 'image/png' }) },
			{ file: new File(['x'], 'page5.png', { type: 'image/png' }) },
			{ file: new File(['x'], 'notes.txt', { type: 'text/plain' }) }
		];

		const result = await prepareAiInput(files, (msg) => progress.push(msg));
		expect(result.text).toBe('');
		expect(result.pages).toEqual([1, 1, 1, 1, 1, 1, 0]);
		expect(result.attachments).toHaveLength(3);
		expect(result.attachments[0]).toEqual({
			kind: 'image',
			name: 'page1.jpg',
			mimeType: 'image/jpeg',
			data: 'YWJj'
		});
		expect(result.warnings).toEqual([
			'Ein Seitenbild war zu groß und wurde ausgelassen.',
			'Es können höchstens 3 Seitenbilder mitgeschickt werden.',
			'Es können höchstens 3 Seitenbilder mitgeschickt werden.',
			'notes.txt: Dateityp wird für das KI-Auslesen nicht unterstützt.'
		]);
		expect(progress.length).toBeGreaterThanOrEqual(5);
	});

	it('extracts PDF text, renders scan pages, and warns when page or character limits are hit', async () => {
		const cleanup = vi.fn();
		const fakeDoc = {
			numPages: 20,
			getPage: vi.fn(async () => ({ cleanup }))
		};
		pdfReader.withPdf.mockImplementation(
			async (_file: File, fn: (doc: typeof fakeDoc) => Promise<void>) => fn(fakeDoc)
		);
		pdfReader.extractPageLines.mockImplementation(async (_page: unknown, pageNo: number) => {
			if (pageNo <= 2) {
				return { lines: [{ text: `Selectable text on page ${pageNo}` }] };
			}
			return { lines: [{ text: 'short' }] };
		});
		pdfReader.renderPdfPage.mockResolvedValue(fakeCanvas({ 0.8: 'YWJj' }));

		const result = await prepareAiInput([
			{ file: new File(['%PDF'], 'auszug.pdf', { type: 'application/pdf' }), label: 'Auszug' }
		]);
		expect(result.pages).toEqual([20]);
		expect(result.text).toContain('=== Auszug ===');
		expect(result.text).toContain('--- Seite 1 ---');
		expect(result.attachments).toHaveLength(3);
		expect(cleanup).toHaveBeenCalledTimes(15);
		expect(result.warnings).toEqual([
			'Auszug: Es wurden nur die ersten 15 ausgewählten Seiten an die KI übergeben.',
			'Auszug: Nur bis zu 3 gescannte Seiten wurden als Bild übergeben.'
		]);
	});

	it('handles long text truncation across PDFs and default progress callback', async () => {
		const cleanup = vi.fn();
		const fakeDoc = {
			numPages: 3,
			getPage: vi.fn(async () => ({ cleanup }))
		};
		pdfReader.withPdf.mockImplementation(
			async (_file: File, fn: (doc: typeof fakeDoc) => Promise<void>) => fn(fakeDoc)
		);
		pdfReader.extractPageLines.mockResolvedValue({
			lines: [{ text: 'x'.repeat(25_000) }]
		});

		const result = await prepareAiInput([
			{ file: new File(['%PDF'], 'first.pdf', { type: '' }), fromPage: 1, toPage: 2 },
			{ file: new File(['%PDF'], 'second.pdf', { type: 'application/pdf' }) }
		]);
		expect(result.pages).toEqual([3, 3]);
		expect(result.text.length).toBe(40_000);
		expect(result.warnings).toContain(
			'Der Dokumenttext war sehr lang und wurde für die KI gekürzt.'
		);
	});

	it('calls /assistent/auslesen and handles success, errors, consentNeeded, and invalid JSON', async () => {
		const okFetch = vi.fn(async () =>
			Response.json({ ok: true, data: { supplier: 'Stadtwerke' } })
		);
		vi.stubGlobal('fetch', okFetch);
		expect(await callAiExtraction('receipt', { text: 'Rechnung', attachments: [] })).toEqual({
			ok: true,
			data: { supplier: 'Stadtwerke' }
		});

		vi.stubGlobal(
			'fetch',
			vi.fn(async () =>
				Response.json({ error: 'Zustimmung fehlt.', consentNeeded: true }, { status: 403 })
			)
		);
		expect(await callAiExtraction('receipt', { text: 'Rechnung', attachments: [] })).toEqual({
			ok: false,
			error: 'Zustimmung fehlt.',
			consentNeeded: true
		});

		vi.stubGlobal(
			'fetch',
			vi.fn(async () => new Response('not-json', { status: 502 }))
		);
		expect(await callAiExtraction('receipt', { text: 'Rechnung', attachments: [] })).toEqual({
			ok: false,
			error: 'Die KI-Auswertung ist fehlgeschlagen.'
		});
	});
});
