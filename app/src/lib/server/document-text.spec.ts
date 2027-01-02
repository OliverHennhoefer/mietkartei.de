import { count, eq } from 'drizzle-orm';
import { deflateSync, strToU8, zlibSync } from 'fflate';
import { PDFDocument } from 'pdf-lib';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { MAX_DOCUMENT_PAGE_CHARS, MAX_DOCUMENT_TEXT_PAGES } from '../domain/documents';
import { resetAccount, deleteAccount } from './accounts';
import { foldGerman } from './assistant/knowledge';
import type { Database } from './db';
import { documents, documentTexts } from './db/schema';
import { deleteDocument, storeDocument } from './documents';
import {
	backfillDocumentTexts,
	extractDocumentText,
	getDocumentText,
	indexDocumentBytes,
	normalizeDocumentText,
	replaceDocumentPages,
	searchDocumentContents
} from './document-text';
import { integrityChecks } from './integrity';
import { restoreDocument } from './restore';
import {
	contextA,
	contextB,
	integrityProblems,
	memoryStorage,
	seedLease,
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

	it('leaves PDFs without a resolvable /Pages tree unindexed rather than fabricating page numbers', () => {
		const pdf = buildPdf({
			pages: ['BT (ObjStm Fallback Seite 1) Tj ET', 'BT (ObjStm Fallback Seite 2) Tj ET'],
			compress: 'zlib',
			omitPagesTree: true
		});
		expect(extractDocumentText(pdf, 'application/pdf')).toEqual([]);
	});

	it('resolves PDF 1.5+ /ObjStm compressed page trees with true physical page numbers', async () => {
		const doc = await PDFDocument.create();
		const p1 = doc.addPage();
		p1.drawText('Erste physische Seite');
		const p2 = doc.addPage();
		p2.drawText('Zweite physische Seite');
		const bytes = await doc.save({ useObjectStreams: true });
		expect(extractDocumentText(bytes, 'application/pdf')).toEqual([
			{ page: 1, content: 'Erste physische Seite' },
			{ page: 2, content: 'Zweite physische Seite' }
		]);

		const malformedObjStm = [
			'%PDF-1.5\n',
			'1 0 obj\n<< /Type /ObjStm /Length 4 >>\nstream\ntest\nendstream\nendobj\n',
			'2 0 obj\n<< /Type /ObjStm /N 1 /First 99 /Length 4 >>\nstream\ntest\nendstream\nendobj\n',
			'3 0 obj\n<< /Type /ObjStm /N 2 /First 4 /Length 8 >>\nstream\n1 0 test\nendstream\nendobj\n'
		].join('');
		expect(extractDocumentText(strToU8(malformedObjStm), 'application/pdf')).toEqual([]);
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

	it('handles complex PDF dicts, escapes, comments, CRLF streams, Contents arrays and edge cases', () => {
		const stream1 = [
			'% leading comment inside BT block',
			'ABT ignored BT',
			'% inline comment',
			'(Line\\nBreak\\r\\t\\b\\f\\\\\\',
			'Cont\\\r\nMore (nested (parens))) Tj',
			'50 0 Td',
			'[<4142> -200 (CD) 50 <454>] TJ',
			'1 0 0 1 10 700 Tm (First) Tj',
			'1 0 0 1 10 680 Tm (Second) Tj',
			'1 0 0 1 10 680 Tm (SameLine) Tj',
			'0 0 Td (NoMove) Tj',
			'[(Unclosed) ?] TJ',
			'ET',
			'BT (Unclosed block missing end) Tj %unclosed'
		].join('\n');
		const stream2 = 'BT (Fortsetzung Seite eins) Tj ET';
		const binaryStream = 'BT (\x01\x02\x03\x04\x05\x06\x07\x08\x01\x02) Tj ET';
		const rawPdf = [
			'%PDF-1.4\r\n',
			'1 0 obj\r\n<< /Type /Catalog /Pages 2 0 R /Title (Test \\(v1\\) \\\\ok) >>\r\nendobj\r\n',
			'2 0 obj\r\n<< /Type /Pages /Kids [ 3 0 R 4 0 R 5 0 R 99 0 R 2 0 R ] >>\r\nendobj\r\n',
			'3 0 obj\r\n<< /Type /Page /Contents [ 6 0 R 7 0 R 8 0 R 999 0 R ] >>\r\nendobj\r\n',
			'4 0 obj\r\n<< /Type /Page /Contents 6 0 R >>\r\nendobj\r\n',
			'5 0 obj\r\n<< /Type /Page >>\r\nendobj\r\n',
			// Object 6: CRLF + no /Length (tests endstream scan) + empty /Filter []
			`6 0 obj\r\n<< /Filter [] >>\r\nstream\r\n${stream1}\r\nendstream\r\nendobj\r\n`,
			// Object 7: single-byte CR line ending + valid text
			`7 0 obj\r<< /Length ${stream2.length} >>\rstream\r${stream2}\rendstream\rendobj\r`,
			// Object 8: non-printable binary BT/ET rejected by isReadableText
			`8 0 obj\n<< /Length ${binaryStream.length} >>\nstream\n${binaryStream}\nendstream\nendobj\n`,
			// Object 9: non-dict object ignored
			'9 0 obj\n42\nendobj\n',
			// Object 10: unsupported filter in array
			'10 0 obj\n<< /Filter [/DCTDecode] /Length 4 >>\nstream\nabcd\nendstream\nendobj\n',
			// Object 11: unclosed literal/hex edge cases
			'11 0 obj\n<< /Title (unclosed\n>>\nendobj\n',
			'trailer\r\n<< /Root 1 0 R >>\r\n%%EOF\r\n'
		].join('');
		const extracted = extractDocumentText(strToU8(rawPdf), 'application/pdf');
		expect(extracted.length).toBe(2);
		expect(extracted[0].page).toBe(1);
		expect(extracted[0].content).toContain('Line');
		expect(extracted[0].content).toContain('nested (parens)');
		expect(extracted[0].content).toContain('AB CD');
		expect(extracted[0].content).toContain('First');
		expect(extracted[0].content).toContain('Second');
		expect(extracted[0].content).toContain('Fortsetzung Seite eins');
		expect(extracted[0].content).toContain('Unclosed block missing end');
		// Page 2 reuses stream 6 via decodedCache
		expect(extracted[1].page).toBe(2);
		expect(extracted[1].content).toContain('AB CD');
	});

	it('skips oversized uncompressed streams and PDFs without a /Pages tree', () => {
		const big = 'A'.repeat(2 * 1024 * 1024 + 10);
		const bigPdf = [
			'%PDF-1.4\n',
			'1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n',
			'2 0 obj\n<< /Type /Pages /Kids [ 3 0 R ] >>\nendobj\n',
			'3 0 obj\n<< /Type /Page /Contents 4 0 R >>\nendobj\n',
			`4 0 obj\n<< /Length ${big.length} >>\nstream\n${big}\nendstream\nendobj\n`,
			'5 0 obj\n<< /Length 20 >>\nstream\nBT (   ) Tj ET\nendstream\nendobj\n',
			'6 0 obj\n<< /Length 12 >>\nstream\nno text here\nendstream\nendobj\n',
			'trailer\n<< /Root 1 0 R >>\n%%EOF\n'
		].join('');
		expect(extractDocumentText(strToU8(bigPdf), 'application/pdf')).toEqual([]);

		// Streams without a /Pages tree must not be assigned synthetic page numbers
		const fallbackPdf = [
			'%PDF-1.4\n',
			'1 0 obj\n<< /Length 12 >>\nstream\njust drawing\nendstream\nendobj\n',
			'2 0 obj\n<< /Length 16 >>\nstream\nBT (   ) Tj ET\nendstream\nendobj\n',
			'3 0 obj\n<< /Length 16 >>\nstream\nBT (Valid) Tj ET\nendstream\nendobj\n'
		].join('');
		expect(extractDocumentText(strToU8(fallbackPdf), 'application/pdf')).toEqual([]);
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

		// Umlaut folding ("Zaehlerstaende Waerme" ranks exact multi-term page 1 above single-term compound matches; page 2 has only "Zähler" and is excluded by the SQL LIKE prefilter)
		const res = await searchDocumentContents(db, 'a', { query: 'Zaehlerstaende Waerme' });
		expect(res.totalMatches).toBe(2);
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

		// unitId, leaseId and tenantId filters + duplicate/1-char/numeric tokens + folded phrase + end/start excerpts
		const leaseId = await seedLease(db, 'a', unitId, { baseRent: 75000 });
		const linkedDoc = await storeDocument(
			db,
			contextA,
			{
				name: 'A-Protokoll.txt',
				mimeType: 'text/plain',
				bytes: strToU8(
					'Beginn mit Sonderklausel 42 für Öl. ' +
						'Neutraler Fülltext ohne Treffer in der Mitte. '.repeat(12) +
						'Am Ende steht noch Rücklage für Heizöl.'
				),
				links: { propertyId, unitId, leaseId, tenantId }
			},
			{ storage }
		);
		const tieDoc = await storeDocument(
			db,
			contextA,
			{
				name: 'B-Protokoll.txt',
				mimeType: 'text/plain',
				bytes: strToU8('Identischer Treffer Heizkessel')
			},
			{ storage }
		);
		if (!linkedDoc.ok || !tieDoc.ok) throw new Error('setup failed');
		await replaceDocumentPages(db, 'a', tieDoc.id, [
			{ page: 1, content: 'Identischer Treffer Heizkessel' },
			{ page: 2, content: 'Identischer Treffer Heizkessel' },
			{ page: 3, content: 123 as unknown as string }
		]);
		const tieDocA = await storeDocument(
			db,
			contextA,
			{
				name: 'A-Heizung.txt',
				mimeType: 'text/plain',
				bytes: strToU8('Identischer Treffer Heizkessel')
			},
			{ storage }
		);
		if (!tieDocA.ok) throw new Error('setup failed');

		const byLinks = await searchDocumentContents(db, 'a', {
			query: 'a 42 42',
			unitId,
			leaseId,
			tenantId
		});
		expect(byLinks.hits.map((h) => h.documentId)).toEqual([linkedDoc.id]);
		expect(byLinks.hits[0].excerpt.startsWith('…')).toBe(false);
		expect(byLinks.hits[0].excerpt.endsWith('…')).toBe(true);

		const foldedPhrase = await searchDocumentContents(db, 'a', { query: 'Ruecklage fuer Heizoel' });
		expect(foldedPhrase.hits[0].documentId).toBe(linkedDoc.id);
		expect(foldedPhrase.hits[0].excerpt.startsWith('…')).toBe(true);
		expect(foldedPhrase.hits[0].excerpt.endsWith('…')).toBe(false);

		const tied = await searchDocumentContents(db, 'a', { query: 'Identischer Treffer Heizkessel' });
		expect(tied.hits.map((h) => [h.name, h.page])).toEqual([
			['A-Heizung.txt', 1],
			['B-Protokoll.txt', 1],
			['B-Protokoll.txt', 2],
			['A-Protokoll.txt', 1]
		]);

		// Empty and 1-char queries + image indexing returning 0
		expect(await searchDocumentContents(db, 'a', { query: '   ' })).toEqual({
			query: '',
			totalMatches: 0,
			hits: []
		});
		expect(await searchDocumentContents(db, 'a', { query: 'x' })).toEqual({
			query: 'x',
			totalMatches: 0,
			hits: []
		});
		expect(
			await indexDocumentBytes(
				db,
				'a',
				tieDocA.id,
				new Uint8Array([0xff, 0xd8, 0xff]),
				'image/jpeg'
			)
		).toBe(0);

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

	it('backfills unindexed documents newest-first, skips unsupported/missing/oversized files, and indexes restored documents', async () => {
		const storage = memoryStorage();
		const pdfBytes = buildPdf({
			pages: ['BT (Backfill PDF Inhalt Heizung) Tj ET'],
			compress: 'zlib'
		});
		const txtBytes = strToU8('Backfill Textdatei Nebenkosten');

		// Insert directly into documents + storage without indexing (simulates pre-PR uploads)
		storage.files.set('a/old.txt', txtBytes);
		storage.files.set('a/new.pdf', pdfBytes);
		storage.files.set('a/photo.jpg', new Uint8Array([0xff, 0xd8, 0xff]));
		await db.insert(documents).values([
			{
				id: 'doc-old-txt',
				accountId: 'a',
				name: 'Alt.txt',
				mimeType: 'text/plain',
				size: txtBytes.byteLength,
				storageKey: 'a/old.txt',
				createdAt: new Date('2026-01-01T00:00:00Z')
			},
			{
				id: 'doc-new-pdf',
				accountId: 'a',
				name: 'Neu.pdf',
				mimeType: 'application/pdf',
				size: pdfBytes.byteLength,
				storageKey: 'a/new.pdf',
				createdAt: new Date('2026-06-01T00:00:00Z')
			},
			{
				id: 'doc-missing',
				accountId: 'a',
				name: 'Fehlend.txt',
				mimeType: 'text/plain',
				size: 10,
				storageKey: 'a/missing.txt',
				createdAt: new Date('2026-07-01T00:00:00Z')
			},
			{
				id: 'doc-oversized',
				accountId: 'a',
				name: 'Riesig.pdf',
				mimeType: 'application/pdf',
				size: 11 * 1024 * 1024,
				storageKey: 'a/oversized.pdf',
				createdAt: new Date('2026-07-02T00:00:00Z')
			},
			{
				id: 'doc-zero',
				accountId: 'a',
				name: 'Leer.txt',
				mimeType: 'text/plain',
				size: 0,
				storageKey: 'a/zero.txt',
				createdAt: new Date('2026-07-03T00:00:00Z')
			},
			{
				id: 'doc-image',
				accountId: 'a',
				name: 'Foto.jpg',
				mimeType: 'image/jpeg',
				size: 3,
				storageKey: 'a/photo.jpg',
				createdAt: new Date('2026-08-01T00:00:00Z')
			}
		]);

		// limit=4 picks zero, oversized, missing, and newest PDF (newest-first)
		expect(await backfillDocumentTexts(db, storage, { limit: 4 })).toBe(1);
		expect(await getDocumentText(db, 'a', 'doc-new-pdf')).toMatchObject({
			totalPages: 1,
			pages: [{ page: 1, content: 'Backfill PDF Inhalt Heizung' }]
		});
		expect(await getDocumentText(db, 'a', 'doc-old-txt')).toMatchObject({
			totalPages: 0,
			pages: []
		});

		// Remaining run indexes the older text file
		expect(await backfillDocumentTexts(db, storage, { limit: 10 })).toBe(1);
		expect(await getDocumentText(db, 'a', 'doc-old-txt')).toMatchObject({
			totalPages: 1,
			pages: [{ page: 1, content: 'Backfill Textdatei Nebenkosten' }]
		});
		// Caught up (only missing/oversized/zero remain)
		expect(await backfillDocumentTexts(db, storage)).toBe(0);

		// restoreDocument indexes bytes immediately after putting them into storage
		const restoredBytes = strToU8('Wiederhergestellter Mietvertrag Kaution');
		await db.insert(documents).values({
			id: 'doc-restored',
			accountId: 'a',
			name: 'Restored.txt',
			mimeType: 'text/plain',
			size: restoredBytes.byteLength,
			storageKey: 'a/restored.txt'
		});
		const restoreResult = await restoreDocument(db, 'a', 'doc-restored', restoredBytes, {
			storage
		});
		expect(restoreResult).toEqual({ ok: true });
		const found = await searchDocumentContents(db, 'a', { query: 'Wiederhergestellter Kaution' });
		expect(found.hits.map((h) => h.documentId)).toEqual(['doc-restored']);
	});

	it('logs indexing failures without leaking document content and chunks batches by UTF-8 bytes', async () => {
		const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
		try {
			const secret = 'STRENG_GEHEIMER_INHALT_999';
			expect(await indexDocumentBytes(db, 'a', 'missing-id', strToU8(secret), 'text/plain')).toBe(
				0
			);
			expect(warn).toHaveBeenCalledTimes(1);
			expect(warn.mock.calls[0].join(' ')).not.toContain(secret);
			expect(warn.mock.calls[0]).toContain('missing-id');
		} finally {
			warn.mockRestore();
		}

		// 5 pages of ~18 KB (~90 KB total) must flush across multiple batches under the 64 KB byte budget
		const storage = memoryStorage();
		const doc = await storeDocument(
			db,
			contextA,
			{ name: 'Gross.txt', mimeType: 'text/plain', bytes: strToU8('Init') },
			{ storage }
		);
		if (!doc.ok) throw new Error('upload failed');
		const pages = Array.from({ length: 5 }, (_, i) => ({
			page: i + 1,
			content: `P${i + 1} ` + 'ä'.repeat(9_000)
		}));
		expect(await replaceDocumentPages(db, 'a', doc.id, pages)).toBe(5);
		const read = await getDocumentText(db, 'a', doc.id, { fromPage: 1, maxPages: 10 });
		expect(read?.totalPages).toBe(5);
		expect(read?.pages.map((p) => p.page)).toEqual([1, 2, 3, 4, 5]);
	});

	it('handles NFC folding, stopwords, leading umlaut prefilter, long queries and single-pass scoring', async () => {
		expect(foldGerman('Za\u0308hler'.normalize('NFD'))).toBe('zaehler');

		const storage = memoryStorage();
		const doc = await storeDocument(
			db,
			contextA,
			{
				name: 'Sonderfaelle.txt',
				mimeType: 'text/plain',
				bytes: strToU8(
					'Ärger mit Öl im Heizungsraum und Überprüfung der Wartungskosten sowie Wärmepumpe und Schornsteinfeger.'
				)
			},
			{ storage }
		);
		if (!doc.ok) throw new Error('upload failed');

		// Stopword-only query returns empty result cleanly
		expect(await searchDocumentContents(db, 'a', { query: 'fur und die' })).toEqual({
			query: 'fur und die',
			totalMatches: 0,
			hits: []
		});

		// Leading lowercase umlaut matches German capitalized noun despite SQLite ASCII-only LIKE
		expect((await searchDocumentContents(db, 'a', { query: 'ärger' })).hits).toHaveLength(1);
		expect((await searchDocumentContents(db, 'a', { query: 'öl' })).hits).toHaveLength(1);
		expect((await searchDocumentContents(db, 'a', { query: 'überprüfung' })).hits).toHaveLength(1);

		// Long multi-term query exercises 5-term prioritization and MAX_LIKE_PATTERNS cap
		const many = await searchDocumentContents(db, 'a', {
			query: 'Wartungskosten Wärmepumpe Schornsteinfeger Überprüfung Heizungsraum Extraone Extratwo'
		});
		expect(many.hits.map((h) => h.documentId)).toEqual([doc.id]);

		// Single-pass scoring: 1 occurrence of an ASCII word must produce TF = 2.2/(1+1.2) = 1.0 (+2.0 coverage +1.0 single-term phrase = 4.0)
		const scoreDoc = await storeDocument(
			db,
			contextA,
			{ name: 'Score.txt', mimeType: 'text/plain', bytes: strToU8('Hausmeister') },
			{ storage }
		);
		if (!scoreDoc.ok) throw new Error('upload failed');
		const scored = await searchDocumentContents(db, 'a', { query: 'Hausmeister' });
		expect(scored.hits[0].documentId).toBe(scoreDoc.id);
		expect(scored.hits[0].score).toBeCloseTo(4.0, 5);
	});

	it('does not fall back to ObjStm on scanned PDFs with a real /Pages tree and rejects raw control chars', () => {
		const scannedWithUnreferencedStream = [
			'%PDF-1.4\n',
			'1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n',
			'2 0 obj\n<< /Type /Pages /Kids [ 3 0 R ] /Count 1 >>\nendobj\n',
			'3 0 obj\n<< /Type /Page /Parent 2 0 R /Contents 4 0 R >>\nendobj\n',
			'4 0 obj\n<< /Length 20 >>\nstream\nBT /F1 12 Tf ET\nendstream\nendobj\n',
			'5 0 obj\n<< /Length 29 >>\nstream\nBT (ShouldNotMatchFallback) Tj ET\nendstream\nendobj\n',
			'trailer\n<< /Root 1 0 R >>\n%%EOF\n'
		].join('');
		expect(extractDocumentText(strToU8(scannedWithUnreferencedStream), 'application/pdf')).toEqual(
			[]
		);

		// Raw control characters make up >15% of the extracted text before normalization turns them into spaces
		const rawBinary = 'OK' + '\x01'.repeat(6);
		const controlPdf = buildPdf({ pages: [`BT (${rawBinary}) Tj ET`] });
		expect(extractDocumentText(controlPdf, 'application/pdf')).toEqual([]);

		// Zip-bomb zlib stream exceeding cap short-circuits cleanly
		const bomb = new Uint8Array(3 * 1024 * 1024);
		bomb.fill(0x42);
		const bombPdf = buildPdf({
			pages: [],
			extraStream: { filter: '/FlateDecode', data: zlibSync(bomb) }
		});
		expect(extractDocumentText(bombPdf, 'application/pdf')).toEqual([]);

		// Nested parens in dict, ABT delimiter outside BT block, direct /Page objects without /Pages root, and unsupported /Contents filter
		const directPagesPdf = [
			'%PDF-1.4\n',
			'1 0 obj\n<< /Type /Page /Title (Dict (nested) ok) /Contents [ 3 0 R 4 0 R ] >>\nendobj\n',
			'2 0 obj\n<< /Type /Page /Contents 4 0 R >>\nendobj\n',
			'3 0 obj\n<< /Length 26 >>\nstream\nABT BT (Direct Page) Tj ET\nendstream\nendobj\n',
			'4 0 obj\n<< /Filter [/DCTDecode] /Length 4 >>\nstream\nabcd\nendstream\nendobj\n',
			'trailer\n<< >>\n%%EOF\n'
		].join('');
		expect(extractDocumentText(strToU8(directPagesPdf), 'application/pdf')).toEqual([
			{ page: 1, content: 'Direct Page' }
		]);
	});

	it('covers backfill empty-text skip and prefilter edge cases', async () => {
		const storage = memoryStorage();
		const blankBytes = strToU8('   \n\t  ');
		storage.files.set('a/blank.txt', blankBytes);
		await db.insert(documents).values({
			id: 'doc-blank-txt',
			accountId: 'a',
			name: 'Leertext.txt',
			mimeType: 'text/plain',
			size: blankBytes.byteLength,
			storageKey: 'a/blank.txt',
			createdAt: new Date('2026-09-01T00:00:00Z')
		});
		expect(await backfillDocumentTexts(db, storage, { limit: 1 })).toBe(0);

		const edgeDoc = await storeDocument(
			db,
			contextA,
			{
				name: 'Edge.txt',
				mimeType: 'text/plain',
				bytes: strToU8('Kellner ø Gasverbrauch Äpfel')
			},
			{ storage }
		);
		if (!edgeDoc.ok) throw new Error('upload failed');

		// Short suffix ('gas' keeps 'gas'), 1-char reverse umlaut ('ae' -> 'ä' skipped), and LIKE-only false positive ('keller' vs 'Kellner')
		expect(await searchDocumentContents(db, 'a', { query: 'gas' })).toMatchObject({
			totalMatches: 1
		});
		expect(await searchDocumentContents(db, 'a', { query: 'ae' })).toMatchObject({
			totalMatches: 0
		});
		expect(await searchDocumentContents(db, 'a', { query: 'keller' })).toMatchObject({
			totalMatches: 0
		});
		// Leading-umlaut + ss terms generate >24 variants and hit the MAX_LIKE_PATTERNS=24 cap cleanly
		expect(
			await searchDocumentContents(db, 'a', {
				query: 'Äußerstrasse Übermassband Ärgerstrasse Ölstrasse Österreichss Übelstrasse'
			})
		).toMatchObject({ totalMatches: 0 });
	});
});
