import type { PDFDocumentProxy } from 'pdfjs-dist';
import { describe, expect, it, vi } from 'vitest';
import { readAssociationPdf, showPdfPage } from './association-pdf';

const getDocument = vi.hoisted(() => vi.fn());
vi.mock('pdfjs-dist', () => ({ GlobalWorkerOptions: {}, getDocument }));

const file = new File(['%PDF-1.7'], 'WEG.pdf');

describe('browser PDF adapter', () => {
	it('reads all pages, releases their text resources, and paints only a requested preview', async () => {
		const cleanup = vi.fn();
		const render = vi.fn(() => ({ promise: Promise.resolve() }));
		const getPage = async () => ({
			getViewport: ({ scale }: { scale: number }) => ({
				width: 800 * scale,
				height: 1000 * scale,
				convertToViewportPoint: (x: number, y: number) => [x, 1000 - y]
			}),
			getTextContent: async () => ({
				items: [
					{},
					{ str: ' ' },
					{ str: 'Hauswart 420,00', height: 10, width: 100, transform: [1, 0, 0, 1, 10, 940] }
				]
			}),
			cleanup,
			render
		});
		const document = { numPages: 2, getPage } as unknown as PDFDocumentProxy;
		getDocument.mockReturnValueOnce({ promise: Promise.resolve(document) });
		const progress = vi.fn();
		const { lines } = await readAssociationPdf(file, progress);
		expect(progress).toHaveBeenLastCalledWith(2, 2);
		expect(lines).toMatchObject([
			{ page: 1, top: 0.05, text: 'Hauswart 420,00' },
			{ page: 2, top: 0.05 }
		]);
		expect(cleanup).toHaveBeenCalledTimes(2);
		expect(render).not.toHaveBeenCalled();
		const canvas = {} as HTMLCanvasElement;
		await showPdfPage(document, 2, canvas);
		expect(canvas).toEqual({ width: 1600, height: 2000 });
		expect(render).toHaveBeenCalledTimes(1);
	});

	it('rejects invalid files and cleans up on encrypted, oversized or unreadable PDFs', async () => {
		await expect(readAssociationPdf(new File(['x'], 'x.pdf'), vi.fn())).rejects.toThrow(
			'PDF-Datei'
		);
		const destroy = vi.fn();
		for (const [reason, expected] of [
			[Object.assign(new Error(), { name: 'PasswordException' }), 'Passwortschutz'],
			[new Error(), 'nicht gelesen']
		] as const) {
			getDocument.mockImplementationOnce(() => ({ promise: Promise.reject(reason), destroy }));
			await expect(readAssociationPdf(file, vi.fn())).rejects.toThrow(expected);
		}
		getDocument.mockReturnValueOnce({ promise: Promise.resolve({ numPages: 101 }), destroy });
		await expect(readAssociationPdf(file, vi.fn())).rejects.toThrow('100 Seiten');
		expect(destroy).toHaveBeenCalledTimes(3);
	});
});
