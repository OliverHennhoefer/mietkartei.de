import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { maxBytes, originalPage, readPortfolioFile } from './portfolio-reader';

const { getDocument, createWorker } = vi.hoisted(() => ({
	getDocument: vi.fn(),
	createWorker: vi.fn()
}));
vi.mock('pdfjs-dist', () => ({ getDocument, GlobalWorkerOptions: {} }));
vi.mock('tesseract.js', () => ({ createWorker }));

const pdf = new File(['%PDF-1.7'], 'scan.pdf');
const photo = new File([new Uint8Array([0xff, 0xd8, 0xff])], 'wohnung.jpg');
const progress = vi.fn();
const terminate = vi.fn();
const recognize = vi.fn();
const destroy = vi.fn();
const close = vi.fn();
const context = { drawImage: vi.fn(), fillRect: vi.fn() };
const render = vi.fn(() => ({ promise: Promise.resolve() }));

function part(str: string, x: number, y: number) {
	return { str, transform: [1, 0, 0, 1, x, y], width: str.length * 5, height: 10 };
}

function documentWith(pages: number, items: unknown[] = []) {
	const page = {
		getViewport: () => ({
			width: 700,
			height: 900,
			convertToViewportPoint: (x: number, y: number) => [x, y]
		}),
		getTextContent: async () => ({ items }),
		render,
		cleanup: vi.fn()
	};
	getDocument.mockReturnValue({
		promise: Promise.resolve({ numPages: pages, getPage: async () => page }),
		destroy
	});
	return page;
}

beforeEach(() => {
	vi.clearAllMocks();
	vi.stubGlobal('document', { createElement: () => ({ getContext: () => context }) });
	vi.stubGlobal('createImageBitmap', async () => ({ width: 4800, height: 3200, close }));
	createWorker.mockResolvedValue({ recognize, terminate });
	recognize.mockResolvedValue({ data: { text: 'Mieter: Kai Sand\n\nWohnung: EG' } });
});

afterEach(() => vi.unstubAllGlobals());

describe('local document reader', () => {
	it('groups separate drawing commands by row and column before matching amounts', async () => {
		const page = documentWith(1, [
			{},
			part('650,00 €', 220, 20.5),
			part(' ', 0, 0),
			part('miete:', 40, 20),
			part('Mietbeginn: 1.1.2025', 10, 10),
			part('Kalt', 20, 20)
		]);
		expect(await readPortfolioFile(pdf, 'lease', progress)).toEqual({
			pages: 1,
			skipped: 0,
			lines: [
				{ source: 'lease', page: 1, text: 'Mietbeginn: 1.1.2025', scan: false },
				{ source: 'lease', page: 1, text: 'Kaltmiete: 650,00 €', scan: false }
			]
		});
		expect(page.cleanup).toHaveBeenCalledOnce();
		expect(destroy).toHaveBeenCalledOnce();
		expect(createWorker).not.toHaveBeenCalled();
		expect(await originalPage(pdf, 1)).toMatchObject({ width: 700, height: 900 });
		expect(render).toHaveBeenCalledOnce();
	});

	it('shares a local worker across scan pages, limits OCR and releases both workers', async () => {
		const page = documentWith(12);
		const result = await readPortfolioFile(pdf, 'statement', progress);
		expect(result.skipped).toBe(2);
		expect(result.lines.at(-1)).toEqual({
			source: 'statement',
			page: 10,
			text: 'Wohnung: EG',
			scan: true
		});
		expect(createWorker).toHaveBeenCalledExactlyOnceWith(
			'deu',
			1,
			expect.objectContaining({ cacheMethod: 'none', workerBlobURL: false })
		);
		expect(page.cleanup).toHaveBeenCalledTimes(12);
		expect(render).toHaveBeenCalledTimes(10);
		expect(terminate).toHaveBeenCalledOnce();
		expect(destroy).toHaveBeenCalledOnce();
	});
	it('bounds an image, cleans it up and keeps the original available', async () => {
		expect(await originalPage(photo, 1)).toMatchObject({ width: 2400, height: 1600 });
		expect(context.drawImage).toHaveBeenCalledOnce();
		expect(close).toHaveBeenCalledOnce();
		expect(await readPortfolioFile(photo, 'lease', progress)).toMatchObject({
			pages: 1,
			lines: [
				{ page: 1, scan: true },
				{ page: 1, scan: true }
			]
		});
		expect(terminate).toHaveBeenCalledOnce();
	});
	it('checks the byte signature and limits before invoking decoders', async () => {
		await expect(
			readPortfolioFile(
				new File(['bad'], 'wrong.pdf', { type: 'application/pdf' }),
				'lease',
				progress
			)
		).rejects.toThrow('PNG');
		await expect(
			readPortfolioFile(new File([new Uint8Array(maxBytes + 1)], 'big.pdf'), 'lease', progress)
		).rejects.toThrow('10 MB');
		expect(getDocument).not.toHaveBeenCalled();
		documentWith(41);
		await expect(readPortfolioFile(pdf, 'lease', progress)).rejects.toThrow('40 Seiten');
		documentWith(1, [part('x'.repeat(500001), 1, 1)]);
		await expect(readPortfolioFile(pdf, 'lease', progress)).rejects.toThrow('viel Text');
		expect(destroy).toHaveBeenCalledTimes(2);
	});
	it('handles encrypted files and releases resources after an OCR failure', async () => {
		getDocument.mockReturnValue({
			promise: Promise.reject(Object.assign(new Error(), { name: 'PasswordException' })),
			destroy
		});
		await expect(readPortfolioFile(pdf, 'statement', progress)).rejects.toThrow('Passwortschutz');
		documentWith(1);
		recognize.mockRejectedValueOnce(new Error('OCR failed'));
		await expect(readPortfolioFile(pdf, 'statement', progress)).rejects.toThrow('OCR failed');
		expect(terminate).toHaveBeenCalledOnce();
		expect(destroy).toHaveBeenCalledTimes(2);
	});
});
