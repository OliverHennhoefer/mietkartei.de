import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest';
import { invoiceFixture } from '#lib/domain/invoice-fixture.ts';
import { recognize } from './recognize';

const engine = vi.hoisted(() => ({
	getDocument: vi.fn(),
	createWorker: vi.fn(),
	destroy: vi.fn(),
	terminate: vi.fn(),
	render: vi.fn()
}));
vi.mock('tesseract.js', () => ({ createWorker: engine.createWorker }));
vi.mock('pdfjs-dist', () => ({ GlobalWorkerOptions: {}, getDocument: engine.getDocument }));
const progress = vi.fn();
const pdf = new File(['%PDF-1.6'], 'test.pdf', { type: 'application/pdf' });
function setup(
	text: string,
	pages: number,
	attachments?: Map<string, { filename: string; content?: Uint8Array }>
) {
	const getAttachmentContent = vi
		.fn()
		.mockResolvedValue(new TextEncoder().encode(invoiceFixture()));
	const page = {
		getTextContent: async () => ({ items: [{ str: text, hasEOL: true }, { str: '' }, {}] }),
		getViewport: () => ({ width: 200, height: 300 }),
		render: engine.render
	};
	const doc = {
		getPage: vi.fn().mockResolvedValue(page),
		numPages: pages,
		getAttachments: async () => attachments,
		getAttachmentContent
	};
	engine.getDocument.mockReturnValue({ promise: Promise.resolve(doc), destroy: engine.destroy });
	return doc;
}

beforeEach(() => {
	vi.clearAllMocks();
	vi.stubGlobal('document', {
		createElement: () => ({ getContext: () => ({ fillRect: vi.fn(), drawImage: vi.fn() }) })
	});
	engine.render.mockReturnValue({ promise: Promise.resolve() });
	engine.createWorker.mockImplementation(async (_code, _mode, { logger }) => {
		logger({ status: 'recognizing text', progress: 0.25 });
		return {
			recognize: async () => ({ data: { text: 'Bruttobetrag: 43,09 EUR' } }),
			terminate: engine.terminate
		};
	});
});
afterEach(() => {
	vi.unstubAllGlobals();
});
describe('local file extraction', () => {
	it('prefers a valid embedded invoice, skips unrelated files and destroys the PDF task', async () => {
		const doc = setup(
			'irrelevant',
			3,
			new Map([
				['1', { filename: 'logo.jpg' }],
				['2', { filename: 'metadata.xml', content: new Uint8Array([0]) }],
				['3', { filename: 'factur-x.xml' }]
			])
		);
		expect(await recognize(pdf, progress)).toMatchObject({
			source: 'ZUGFeRD',
			total: '119,00',
			identity: ''
		});
		expect(engine.destroy).toHaveBeenCalledOnce();
		expect(doc.getPage).not.toHaveBeenCalled();
	});
	it('bounds the number of pages, with a warning even for a text PDF', async () => {
		const doc = setup('Rechnungsnummer: 12345', 40);
		expect(await recognize(pdf, progress)).toMatchObject({
			source: 'PDF',
			number: '12345',
			warnings: [expect.stringContaining('15 Seiten')]
		});
		expect(doc.getPage).toHaveBeenCalledTimes(15);
		expect(engine.createWorker).not.toHaveBeenCalled();
	});
	it('runs OCR for only three scan pages, reports progress and releases worker and PDF', async () => {
		setup('', 5);
		expect(await recognize(pdf, progress)).toMatchObject({
			source: 'Scan',
			total: '43,09',
			warnings: [expect.stringContaining('drei')]
		});
		expect(engine.render).toHaveBeenCalledTimes(3);
		expect(engine.terminate).toHaveBeenCalledOnce();
		expect(engine.destroy).toHaveBeenCalledOnce();
		expect(progress).toHaveBeenCalledWith(expect.stringContaining('25 %'));
	});
	it('closes photos and keeps unsupported or corrupt documents editable', async () => {
		const close = vi.fn();
		vi.stubGlobal('createImageBitmap', async () => ({ width: 4000, height: 3000, close }));
		expect(
			await recognize(new File(['png'], 'photo.png', { type: 'image/png' }), progress)
		).toMatchObject({ source: 'Scan', total: '43,09' });
		expect(close).toHaveBeenCalledOnce();
		engine.getDocument.mockImplementationOnce(() => {
			throw new Error('test');
		});
		expect(await recognize(pdf, progress)).toMatchObject({
			source: 'Manuell',
			warnings: [expect.stringContaining('Auslesen')]
		});
		expect((await recognize(new File(['?'], 'test'), progress)).source).toBe('Manuell');
	});
});
