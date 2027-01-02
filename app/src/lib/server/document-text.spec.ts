import { count, eq } from 'drizzle-orm';
import { deflateSync, strToU8, zlibSync } from 'fflate';
import { beforeEach, describe, expect, it } from 'vitest';
import { MAX_DOCUMENT_PAGE_CHARS, MAX_DOCUMENT_TEXT_PAGES } from '../domain/documents';
import { resetAccount, deleteAccount } from './accounts';
import type { Database } from './db';
import { documentTexts } from './db/schema';
import { deleteDocument, storeDocument } from './documents';
import {
	extractDocumentText,
	getDocumentText,
	indexDocumentBytes,
	normalizeDocumentText,
	replaceDocumentPages,
	searchDocumentContents
} from './document-text';
import { integrityChecks } from './integrity';
import {
	contextA,
	contextB,
	integrityProblems,
	memoryStorage,
	seedTenant,
	seedUnit,
	testDatabase
} from './testing';

function buildPdf(options: {
	pages: string[];
	compress?: 'none' | 'zlib' | 'raw';
	omitPagesTree?: boolean;
	extraStream?: { filter: string; data: Uint8Array };
}): Uint8Array {
	const chunks: Uint8Array[] = [];
	const pushText = (text: string) => {
		const buf = new Uint8Array(text.length);
		for (let i = 0; i < text.length; i++) buf[i] = text.charCodeAt(i) & 0xff;
		chunks.push(buf);
	};

	const pageCount = options.pages.length;
	const catalogId = 1;
	const pagesId = 2;
	const firstPageId = 3;
	const firstContentId = firstPageId + pageCount;
	const extraId = firstContentId + pageCount;

	pushText('%PDF-1.4\n');
	if (!options.omitPagesTree) {
		const kids = Array.from({ length: pageCount }, (_, i) => `${firstPageId + i} 0 R`).join(' ');
		pushText(`${catalogId} 0 obj\n<< /Type /Catalog /Pages ${pagesId} 0 R >>\nendobj\n`);
		pushText(
			`${pagesId} 0 obj\n<< /Type /Pages /Kids [ ${kids} ] /Count ${pageCount} >>\nendobj\n`
		);
		for (let i = 0; i < pageCount; i++) {
			pushText(
				`${firstPageId + i} 0 obj\n<< /Type /Page /Parent ${pagesId} 0 R /Contents ${firstContentId + i} 0 R >>\nendobj\n`
			);
		}
	}

	for (let i = 0; i < pageCount; i++) {
		const raw = strToU8(options.pages[i]);
		let streamData: Uint8Array = raw;
		let filterDict = '';
		if (options.compress === 'zlib') {
			streamData = zlibSync(raw);
			filterDict = ' /Filter /FlateDecode';
		} else if (options.compress === 'raw') {
			streamData = deflateSync(raw);
			filterDict = ' /Filter [/Fl]';
		}
		pushText(
			`${firstContentId + i} 0 obj\n<< /Length ${streamData.byteLength}${filterDict} >>\nstream\n`
		);
		chunks.push(streamData);
		pushText('\nendstream\nendobj\n');
	}

	if (options.extraStream) {
		pushText(
			`${extraId} 0 obj\n<< /Length ${options.extraStream.data.byteLength} /Filter ${options.extraStream.filter} >>\nstream\n`
		);
		chunks.push(options.extraStream.data);
		pushText('\nendstream\nendobj\n');
	}

	pushText(`trailer\n<< /Root ${catalogId} 0 R >>\n%%EOF\n`);

	const total = chunks.reduce((sum, part) => sum + part.byteLength, 0);
	const out = new Uint8Array(total);
	let offset = 0;
	for (const part of chunks) {
		out.set(part, offset);
		offset += part.byteLength;
	}
	return out;
}

describe('normalizeDocumentText', () => {
	it('removes control characters and collapses excessive whitespace', () => {
		expect(normalizeDocumentText('  Hallo\x00\x07  Welt \r\n\r\n\r\n  Zeile\t2 \r  Ende  ')).toBe(
			'Hallo Welt\n\nZeile 2\nEnde'
		);
	});
});

describe('extractDocumentText', () => {
	it('extracts plain text, CSV, XML and JSON as page 1', () => {
		expect(
			extractDocumentText(strToU8('Mietvertrag Lindenstraße'), 'text/plain; charset=utf-8')
		).toEqual([{ page: 1, content: 'Mietvertrag Lindenstraße' }]);
		expect(extractDocumentText(strToU8('a;b\n1;2'), 'text/csv')).toEqual([
			{ page: 1, content: 'a;b\n1;2' }
		]);
		expect(extractDocumentText(strToU8('<rechnung>123</rechnung>'), 'application/xml')).toEqual([
			{ page: 1, content: '<rechnung>123</rechnung>' }
		]);
		expect(extractDocumentText(strToU8('{"betrag": 500}'), 'application/json')).toEqual([
			{ page: 1, content: '{"betrag": 500}' }
		]);
	});

	it('returns empty array for empty bytes, images and invalid inputs', () => {
		expect(extractDocumentText(new Uint8Array(0), 'text/plain')).toEqual([]);
		expect(extractDocumentText(new Uint8Array([0xff, 0xd8, 0xff]), 'image/jpeg')).toEqual([]);
		expect(extractDocumentText(strToU8('   \n  '), 'text/plain')).toEqual([]);
	});

	it('extracts text operators, German escapes, UTF-16BE hex strings and WinAnsi from PDFs', () => {
		const page1 = [
			'BT /F1 12 Tf 72 720 Td',
			'(Mietvertrag \\(Entwurf\\)) Tj',
			'0 -16 Td',
			'[(Kaltmiete) -200 (betr\\344gt) -200 (950\\200)] TJ',
			"T* (W\\344rme und Gr\\374\\337e) '",
			'0 0 (Nachsatz) "',
			'1 0 0 1 72 640 Tm',
			'<FEFF005A00E40068006C006500720020004B0061006C0074007700610073007300650072> Tj',
			'ET'
		].join('\n');
		const page2 = 'BT (Seite zwei: Hausordnung und Ruhezeiten) Tj ET';
		const pdf = buildPdf({ pages: [page1, page2], compress: 'zlib' });

		const extracted = extractDocumentText(pdf, 'application/pdf');
		expect(extracted).toHaveLength(2);
		expect(extracted[0].page).toBe(1);
		expect(extracted[0].content).toContain('Mietvertrag (Entwurf)');
		expect(extracted[0].content).toContain('Kaltmiete beträgt 950€');
		expect(extracted[0].content).toContain('Wärme und Grüße');
		expect(extracted[0].content).toContain('Nachsatz');
		expect(extracted[0].content).toContain('Zähler Kaltwasser');
		expect(extracted[1]).toEqual({
			page: 2,
			content: 'Seite zwei: Hausordnung und Ruhezeiten'
		});
	});

	it('supports uncompressed PDFs, raw deflate streams, and ignores image streams', () => {
		const pdf = buildPdf({
			pages: ['BT (Hausmeisterservice GmbH) Tj ET'],
			compress: 'raw',
			extraStream: { filter: '/DCTDecode', data: new Uint8Array([0xff, 0xd8, 0xff, 0xd9]) }
		});
		expect(extractDocumentText(pdf, 'application/pdf')).toEqual([
			{ page: 1, content: 'Hausmeisterservice GmbH' }
		]);

		const uncompressed = buildPdf({
			pages: ['BT (Unkomprimierte Rechnung) Tj ET'],
			compress: 'none'
		});
		expect(extractDocumentText(uncompressed, 'application/octet-stream')).toEqual([
			{ page: 1, content: 'Unkomprimierte Rechnung' }
		]);
	});

	it('falls back to scanning BT/ET streams when no /Pages tree is present', () => {
		const pdf = buildPdf({
			pages: ['BT (ObjStm Fallback Seite 1) Tj ET', 'BT (ObjStm Fallback Seite 2) Tj ET'],
			compress: 'zlib',
			omitPagesTree: true
		});
		expect(extractDocumentText(pdf, 'application/pdf')).toEqual([
			{ page: 1, content: 'ObjStm Fallback Seite 1' },
			{ page: 2, content: 'ObjStm Fallback Seite 2' }
		]);
	});

	it('safely skips oversized compressed streams (zip bomb guard)', () => {
		const huge = new Uint8Array(3 * 1024 * 1024);
		huge.fill(0x41);
		const pdf = buildPdf({
			pages: [],
			extraStream: { filter: '/FlateDecode', data: zlibSync(huge) }
		});
		expect(extractDocumentText(pdf, 'application/pdf')).toEqual([]);
	});

	it('returns empty array for corrupt PDF data', () => {
		expect(extractDocumentText(strToU8('%PDF-1.4\nnot-valid-pdf'), 'application/pdf')).toEqual([]);
	});
});

describe('document text storage, search, pagination and lifecycle', () => {
	let db: Database;

	beforeEach(async () => {
		db = await testDatabase();
	});

	it('replaces document pages in D1-safe batches and enforces caps', async () => {
		const storage = memoryStorage();
		const doc = await storeDocument(
			db,
			contextA,
			{ name: 'Lang.txt', mimeType: 'text/plain', bytes: strToU8('Start') },
			{ storage }
		);
		if (!doc.ok) throw new Error('upload failed');

		const manyPages = [
			{ page: 0, content: 'Invalid page 0' },
			{ page: MAX_DOCUMENT_TEXT_PAGES + 1, content: 'Too high' },
			{ page: 1, content: '   ' },
			...Array.from({ length: 35 }, (_, idx) => ({
				page: idx + 2,
				content: `Seite ${idx + 2} ` + 'x'.repeat(MAX_DOCUMENT_PAGE_CHARS + 100)
			}))
		];
		const storedCount = await replaceDocumentPages(db, 'a', doc.id, manyPages);
		expect(storedCount).toBe(35);

		const text = await getDocumentText(db, 'a', doc.id, { fromPage: 2, maxPages: 10 });
		expect(text).toMatchObject({
			documentId: doc.id,
			name: 'Lang.txt',
			totalPages: 35,
			fromPage: 2,
			hasMore: true
		});
		expect(text?.pages).toHaveLength(10);
		expect(text?.pages[0].content.length).toBe(MAX_DOCUMENT_PAGE_CHARS);

		// Replace with fewer pages removes stale pages
		expect(
			await replaceDocumentPages(db, 'a', doc.id, [{ page: 1, content: 'Nur eine Seite' }])
		).toBe(1);
		const updated = await getDocumentText(db, 'a', doc.id);
		expect(updated?.totalPages).toBe(1);
		expect(updated?.hasMore).toBe(false);
		expect(updated?.pages).toEqual([{ page: 1, content: 'Nur eine Seite' }]);
	});

	it('prefers client-extracted pages and never fails upload when indexing throws', async () => {
		const storage = memoryStorage();
		const doc = await storeDocument(
			db,
			contextA,
			{
				name: 'Mietvertrag.pdf',
				mimeType: 'application/pdf',
				bytes: strToU8('%PDF-1.4\nbroken'),
				extractedPages: [
					{ page: 1, content: 'Client Text Seite eins' },
					{ page: 2, content: 'Client Text Seite zwei' }
				]
			},
			{ storage }
		);
		if (!doc.ok) throw new Error('upload failed');
		const text = await getDocumentText(db, 'a', doc.id);
		expect(text?.pages).toEqual([
			{ page: 1, content: 'Client Text Seite eins' },
			{ page: 2, content: 'Client Text Seite zwei' }
		]);

		// Indexing a nonexistent document fails FK constraint internally and returns 0 instead of throwing
		expect(
			await indexDocumentBytes(db, 'a', 'nonexistent-doc-id', strToU8('Hello world'), 'text/plain')
		).toBe(0);
	});

	it('searches with German umlaut folding, phrase bonus, focused excerpts, filters and account isolation', async () => {
		const storage = memoryStorage();
		const { propertyId, unitId } = await seedUnit(db, 'a', { propertyName: 'Lindenhaus' });
		const tenantId = await seedTenant(db, 'a', { firstName: 'Erika', lastName: 'Mustermann' });
		const otherUnit = await seedUnit(db, 'a', { propertyName: 'Birkenweg' });

		const contract = await storeDocument(
			db,
			contextA,
			{
				name: 'Mietvertrag Lindenhaus.pdf',
				category: 'Mietvertrag',
				mimeType: 'application/pdf',
				bytes: strToU8('%PDF-1.4'),
				links: { propertyId, unitId, tenantId },
				extractedPages: [
					{
						page: 1,
						content:
							'Dies ist ein langer Einleitungstext zum Wohnraummietvertrag. '.repeat(8) +
							'Die Zählerstände für Wärme und Kaltwasser werden jährlich abgelesen. ' +
							'Die Kündigung bedarf der Schriftform gemäß Gesetz. '.repeat(8)
					},
					{
						page: 2,
						content: 'Tierhaltung ist nach vorheriger Zustimmung erlaubt. Zähler Zähler Zähler.'
					}
				]
			},
			{ storage }
		);
		const bill = await storeDocument(
			db,
			contextA,
			{
				name: 'Heizungsrechnung.txt',
				category: 'Rechnung',
				mimeType: 'text/plain',
				bytes: strToU8('Zählerwechsel und Wärmemengenzähler in der Birkenwegstraße'),
				links: { propertyId: otherUnit.propertyId, unitId: otherUnit.unitId }
			},
			{ storage }
		);
		const foreign = await storeDocument(
			db,
			contextB,
			{
				name: 'Fremdes Dokument.txt',
				mimeType: 'text/plain',
				bytes: strToU8('Zählerstände Wärme geheim')
			},
			{ storage }
		);
		if (!contract.ok || !bill.ok || !foreign.ok) throw new Error('setup failed');

		// Umlaut folding ("Zaehlerstaende Waerme" ranks exact multi-term page 1 above single-term compound matches)
		const res = await searchDocumentContents(db, 'a', { query: 'Zaehlerstaende Waerme' });
		expect(res.totalMatches).toBe(3);
		expect(res.hits[0]).toMatchObject({
			documentId: contract.id,
			name: 'Mietvertrag Lindenhaus.pdf',
			category: 'Mietvertrag',
			page: 1,
			propertyId,
			unitId,
			tenantId
		});
		expect(res.hits[0].score).toBeGreaterThan(res.hits[1].score);
		expect(res.hits[0].excerpt).toContain('Zählerstände für Wärme');
		expect(res.hits[0].excerpt.startsWith('…')).toBe(true);
		expect(res.hits[0].excerpt.endsWith('…')).toBe(true);
		expect(res.hits[0].excerpt.length).toBeLessThanOrEqual(340);

		// Phrase and multi-term search across documents, never leaking account B
		const multi = await searchDocumentContents(db, 'a', { query: 'Zähler' });
		expect(multi.hits.map((h) => h.documentId)).not.toContain(foreign.id);
		expect(multi.totalMatches).toBe(3);

		// Category & property filters
		const filtered = await searchDocumentContents(db, 'a', {
			query: 'Zähler',
			propertyId,
			category: 'Mietvertrag',
			limit: 1
		});
		expect(filtered.totalMatches).toBe(2);
		expect(filtered.hits).toHaveLength(1);
		expect(filtered.hits[0].page).toBe(2); // higher term frequency on page 2

		// Empty query
		expect(await searchDocumentContents(db, 'a', { query: '   ' })).toEqual({
			query: '',
			totalMatches: 0,
			hits: []
		});

		// Account isolation on getDocumentText
		expect(await getDocumentText(db, 'a', foreign.id)).toBeUndefined();
	});

	it('removes document texts on document delete, factory reset and account deletion, and checks cross-account integrity', async () => {
		const storage = memoryStorage();
		const doc1 = await storeDocument(
			db,
			contextA,
			{ name: 'Note1.txt', mimeType: 'text/plain', bytes: strToU8('Erstes Dokument') },
			{ storage }
		);
		const doc2 = await storeDocument(
			db,
			contextA,
			{ name: 'Note2.txt', mimeType: 'text/plain', bytes: strToU8('Zweites Dokument') },
			{ storage }
		);
		const docB = await storeDocument(
			db,
			contextB,
			{ name: 'NoteB.txt', mimeType: 'text/plain', bytes: strToU8('Konto B') },
			{ storage }
		);
		if (!doc1.ok || !doc2.ok || !docB.ok) throw new Error('upload failed');

		const countTexts = async (accountId: string) =>
			(
				await db
					.select({ value: count() })
					.from(documentTexts)
					.where(eq(documentTexts.accountId, accountId))
			)[0].value;

		expect(await countTexts('a')).toBe(2);
		expect(await deleteDocument(db, contextA, doc1.id, { storage })).toBe(true);
		expect(await countTexts('a')).toBe(1);
		expect(await integrityProblems(db)).toEqual([]);

		// Auto-generated integrity rule catches cross-account document_texts rows
		expect(
			integrityChecks().some((check) =>
				check.problem.includes('document_texts.document_id point into another account')
			)
		).toBe(true);
		await db.insert(documentTexts).values({
			accountId: 'a',
			documentId: docB.id,
			page: 99,
			content: 'Cross account leak'
		});
		expect(await integrityProblems(db)).toContain(
			'1 rows of document_texts.document_id point into another account'
		);
		await db.delete(documentTexts).where(eq(documentTexts.content, 'Cross account leak'));

		// Factory reset clears document_texts of account A without touching B
		await resetAccount(db, contextA);
		expect(await countTexts('a')).toBe(0);
		expect(await countTexts('b')).toBe(1);
		expect(await integrityProblems(db)).toEqual([]);

		// Re-upload and delete entire account B
		await deleteAccount(db, 'b', { storage });
		expect(await countTexts('b')).toBe(0);
		expect(await integrityProblems(db)).toEqual([]);
	});
});
