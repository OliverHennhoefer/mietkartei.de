import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { invoiceFixture } from '#lib/domain/invoice-fixture.ts';
import { createOcrSession, receiptForm, recognize } from './recognize';

const { getDocument, createWorker } = vi.hoisted(() => ({
	getDocument: vi.fn(),
	createWorker: vi.fn()
}));
vi.mock('pdfjs-dist', () => ({ getDocument, GlobalWorkerOptions: {} }));
vi.mock('tesseract.js', () => ({ createWorker }));

const terminate = vi.fn();
const workerRecognize = vi.fn();
const destroy = vi.fn();
const close = vi.fn();
const render = vi.fn(() => ({ promise: Promise.resolve(), cancel: vi.fn() }));
const context = { drawImage: vi.fn(), fillRect: vi.fn() };

function makePage(text: string) {
	const items = text
		? [{ str: text, transform: [1, 0, 0, 1, 10, 20], width: text.length * 5, height: 10 }]
		: [];
	return {
		getViewport: ({ scale }: { scale: number }) => ({
			width: 600 * scale,
			height: 800 * scale,
			convertToViewportPoint: (x: number, y: number) => [x, y]
		}),
		getTextContent: async () => ({ items }),
		render,
		cleanup: vi.fn()
	};
}

beforeEach(() => {
	vi.clearAllMocks();
	getDocument.mockReset();
	vi.stubGlobal('document', { createElement: () => ({ getContext: () => context }) });
	vi.stubGlobal('createImageBitmap', async () => ({ width: 2000, height: 1000, close }));
	createWorker.mockResolvedValue({ recognize: workerRecognize, terminate });
	workerRecognize.mockResolvedValue({
		data: { text: 'Stadtwerke Muster GmbH\nBruttobetrag: 49,90 €' }
	});
});

afterEach(() => vi.unstubAllGlobals());

describe('receipt intake form', () => {
	it('reads an existing photo locally and sends only the id and suggestions', async () => {
		const download = vi.fn().mockResolvedValue(new Response(new Uint8Array([0xff, 0xd8, 0xff])));
		vi.stubGlobal('fetch', download);
		const doc = { id: 'scan', name: 'scan.jpg', mimeType: 'application/octet-stream' };
		const form = await receiptForm(doc, vi.fn());
		expect(download).toHaveBeenCalledWith('/dokumente/scan/herunterladen', { redirect: 'error' });
		expect(form.get('documentId')).toBe(doc.id);
		expect(form.has('file')).toBe(false);
		expect(JSON.parse(String(form.get('suggestion')))).toMatchObject({
			source: 'Scan',
			total: '49,90'
		});
		expect(terminate).toHaveBeenCalledOnce();
	});

	it('leaves stored XML to the server and uploads new XML unchanged', async () => {
		const download = vi.fn();
		vi.stubGlobal('fetch', download);
		const doc = { id: 'xml', name: 'invoice.XML', mimeType: 'application/octet-stream' };
		expect([...(await receiptForm(doc, vi.fn())).entries()]).toEqual([['documentId', 'xml']]);
		const file = new File([invoiceFixture()], 'invoice', { type: 'application/xml' });
		const upload = await receiptForm(file, vi.fn());
		expect(await (upload.get('file') as File).text()).toBe(invoiceFixture());
		expect(upload.has('suggestion')).toBe(false);
		expect(download).not.toHaveBeenCalled();
	});

	it('keeps a failed download out of the inbox but allows manual entry for a damaged PDF', async () => {
		vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(null, { status: 404 })));
		const doc = { id: 'pdf', name: 'invoice.pdf', mimeType: 'application/pdf' };
		await expect(receiptForm(doc, vi.fn())).rejects.toThrow();
		getDocument.mockReturnValueOnce({ promise: Promise.reject(new Error('Invalid PDF')), destroy });
		const upload = await receiptForm(
			new File(['%PDF-'], doc.name, { type: doc.mimeType }),
			vi.fn()
		);
		expect(JSON.parse(String(upload.get('suggestion')))).toMatchObject({
			source: 'Manuell',
			warnings: [expect.stringContaining('Auslesen nicht möglich')]
		});
	});
});

describe('receipt recognition', () => {
	it('limits a long scanned PDF from Dokumente and explains the partial result', async () => {
		vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('%PDF-1.6')));
		const getPage = vi.fn(async () => makePage(''));
		getDocument.mockReturnValueOnce({
			promise: Promise.resolve({ numPages: 20, getAttachments: async () => null, getPage }),
			destroy
		});
		const doc = { id: 'pdf', name: 'scan.pdf', mimeType: 'application/pdf' };
		const form = await receiptForm(doc, vi.fn());
		expect(JSON.parse(String(form.get('suggestion')))).toMatchObject({
			source: 'Scan',
			total: '49,90',
			warnings: expect.arrayContaining([
				expect.stringContaining('15 Seiten'),
				expect.stringContaining('drei gescannten Seiten')
			])
		});
		expect(getPage).toHaveBeenCalledTimes(18);
		expect(workerRecognize).toHaveBeenCalledTimes(3);
	});

	it('extracts embedded ZUGFeRD XML without invoking OCR', async () => {
		const xml = new TextEncoder().encode(invoiceFixture());
		getDocument.mockReturnValueOnce({
			promise: Promise.resolve({
				numPages: 1,
				getAttachments: async () => ({
					'factur-x.xml': { filename: 'factur-x.xml', content: xml }
				}),
				getPage: async () => makePage('')
			}),
			destroy
		});
		const file = new File(['%PDF-1.7'], 'zugferd.pdf', { type: 'text/plain' });
		expect(await recognize(file, vi.fn())).toMatchObject({
			source: 'ZUGFeRD',
			supplier: 'Fein GmbH',
			total: '119,00'
		});
		expect(createWorker).not.toHaveBeenCalled();
		expect(destroy).toHaveBeenCalledOnce();
	});

	it('never runs OCR on a digital PDF even when invoice regexes match nothing', async () => {
		getDocument.mockReturnValueOnce({
			promise: Promise.resolve({
				numPages: 1,
				getAttachments: async () => null,
				getPage: async () => makePage('Just an ordinary digital memo without amounts')
			}),
			destroy
		});
		const file = new File(['%PDF-1.7'], 'memo.pdf', { type: 'application/pdf' });
		const facts = await recognize(file, vi.fn());
		expect(facts.source).toBe('PDF');
		expect(facts.total).toBe('');
		expect(createWorker).not.toHaveBeenCalled();
		expect(render).not.toHaveBeenCalled();
	});

	it('runs OCR only on scan pages, caps at 3 scan pages, and shares one worker across a batch', async () => {
		const pages = [
			makePage('Digital cover letter text here'),
			makePage(''),
			makePage(''),
			makePage(''),
			makePage('')
		];
		getDocument.mockReturnValueOnce({
			promise: Promise.resolve({
				numPages: 5,
				getAttachments: async () => null,
				getPage: async (n: number) => pages[n - 1]
			}),
			destroy
		});
		const session = createOcrSession();
		const pdf = new File(['%PDF-1.7'], 'mixed.pdf', { type: 'application/pdf' });
		const img = new File([new Uint8Array([0xff, 0xd8, 0xff])], 'photo.jpg', { type: 'image/jpeg' });
		const pdfFacts = await recognize(pdf, vi.fn(), session);
		const imgFacts = await recognize(img, vi.fn(), session);
		await session.dispose();

		expect(pdfFacts.source).toBe('PDF');
		expect(pdfFacts.warnings.join(' ')).toContain('drei gescannten Seiten');
		expect(imgFacts).toMatchObject({ source: 'Scan', total: '49,90' });
		expect(createWorker).toHaveBeenCalledOnce();
		expect(workerRecognize).toHaveBeenCalledTimes(4);
		expect(terminate).toHaveBeenCalledOnce();
	});

	it('sniffs magic bytes so disguised non-PDF/non-image files are ignored safely', async () => {
		const fake = new File(['not a pdf'], 'fake.pdf', { type: 'application/pdf' });
		expect(await recognize(fake, vi.fn())).toMatchObject({ source: 'Manuell', evidence: [] });
		expect(getDocument).not.toHaveBeenCalled();
		expect(createWorker).not.toHaveBeenCalled();
	});
});
