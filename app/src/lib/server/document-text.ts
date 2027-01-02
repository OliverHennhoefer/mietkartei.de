import { and, asc, desc, eq, gte, like, notExists, or, sql } from 'drizzle-orm';
import { Inflate, Unzlib } from 'fflate';
import {
	MAX_DOCUMENT_PAGE_CHARS,
	MAX_DOCUMENT_TEXT_PAGES,
	type ExtractedDocumentPage
} from '../domain/documents';
import { foldGerman, STOPWORDS, terms } from './assistant/knowledge';
import type { Database } from './db';
import { runBatch } from './db/batch';
import { documentTexts, documents } from './db/schema';
import { getStorage, type Storage } from './storage';

// Derived full-text index of uploaded documents (document_texts). Text extraction runs in pure JS
// on both Node.js and Cloudflare Workers (no pdfjs-dist or native FTS5 dependency). Web uploads
// may also pass client-extracted pages from pdf-reader.ts for higher PDF fidelity.

/** Rows per INSERT statement: 15 rows × 6 columns = 90 bound parameters (D1 limit is 100). */
export const DOCUMENT_TEXT_BATCH_ROWS = 15;
/** Approximate UTF-8 byte budget per INSERT statement to stay well inside D1 statement limits. */
const DOCUMENT_TEXT_BATCH_BYTES = 64 * 1024;
/** Target length of the citation excerpt returned for each matching page. */
const EXCERPT_TARGET_CHARS = 300;
/** Safety caps for pure-JS FlateDecode inflation to prevent memory exhaustion on Workers. */
const MAX_STREAM_BYTES = 2 * 1024 * 1024;
const MAX_TOTAL_INFLATED_BYTES = 10 * 1024 * 1024;
/** Max documents indexed per hourly backfill run, matching MAX_DOCUMENT_BYTES without a circular import. */
export const BACKFILL_BATCH = 25;
const MAX_BACKFILL_BYTES = 10 * 1024 * 1024;
/** Max candidate rows pulled from SQL prefilter before in-memory scoring on Workers. */
const MAX_SEARCH_CANDIDATES = 500;
/** Max SQL LIKE patterns bound in search prefilter (well below D1's 100 bound-parameter limit). */
const MAX_LIKE_PATTERNS = 24;
/** Shorter tokens match only exactly; longer ones also match inside German compound words. */
const PART_MIN = 5;

const utf8Encoder = new TextEncoder();
const ARRAY_NUM_RE = /[+-]?(?:\d+\.?\d*|\.\d+)/y;
const NUM_RE = /[+-]?(?:\d+\.?\d*|\.\d+)(?=[\s()<>[\]{}/%]|$)/y;
const OP_RE = /[^\s()<>[\]{}/%]+/y;

const WIN_ANSI_EXTRA: Record<number, string> = {
	0x80: '€',
	0x82: '‚',
	0x83: 'ƒ',
	0x84: '„',
	0x85: '…',
	0x86: '†',
	0x87: '‡',
	0x88: 'ˆ',
	0x89: '‰',
	0x8a: 'Š',
	0x8b: '‹',
	0x8c: 'Œ',
	0x8e: 'Ž',
	0x91: '‘',
	0x92: '’',
	0x93: '“',
	0x94: '”',
	0x95: '•',
	0x96: '–',
	0x97: '—',
	0x98: '˜',
	0x99: '™',
	0x9a: 'š',
	0x9b: '›',
	0x9c: 'œ',
	0x9e: 'ž',
	0x9f: 'Ÿ'
};

/** Removes control characters (keeping newlines/tabs) and collapses excessive whitespace. */
export function normalizeDocumentText(text: string): string {
	const normalizedNewlines = text.replace(/\r\n?/g, '\n');
	let cleaned = '';
	for (let index = 0; index < normalizedNewlines.length; index++) {
		const code = normalizedNewlines.charCodeAt(index);
		cleaned +=
			code === 0x09 || code === 0x0a || (code >= 0x20 && code !== 0x7f)
				? normalizedNewlines[index]
				: ' ';
	}
	return cleaned
		.split('\n')
		.map((line) => line.replace(/[^\S\n]+/g, ' ').trim())
		.join('\n')
		.replace(/\n{3,}/g, '\n\n')
		.trim();
}

function normalizePages(pages: readonly ExtractedDocumentPage[]): ExtractedDocumentPage[] {
	const byPage = new Map<number, string>();
	for (const entry of pages) {
		if (!Number.isInteger(entry.page) || entry.page < 1 || entry.page > MAX_DOCUMENT_TEXT_PAGES) {
			continue;
		}
		if (typeof entry.content !== 'string') continue;
		const normalized = normalizeDocumentText(entry.content)
			.slice(0, MAX_DOCUMENT_PAGE_CHARS)
			.trim();
		if (!normalized) continue;
		byPage.set(entry.page, normalized);
	}
	return [...byPage.entries()]
		.sort(([a], [b]) => a - b)
		.slice(0, MAX_DOCUMENT_TEXT_PAGES)
		.map(([page, content]) => ({ page, content }));
}

function chunkByRowsAndBytes(
	pages: readonly ExtractedDocumentPage[],
	maxRows: number,
	maxBytes: number
): ExtractedDocumentPage[][] {
	const groups: ExtractedDocumentPage[][] = [];
	let current: ExtractedDocumentPage[] = [];
	let currentBytes = 0;
	for (const entry of pages) {
		const entryBytes = utf8Encoder.encode(entry.content).byteLength + 128;
		if (current.length > 0 && (current.length >= maxRows || currentBytes + entryBytes > maxBytes)) {
			groups.push(current);
			current = [];
			currentBytes = 0;
		}
		current.push(entry);
		currentBytes += entryBytes;
	}
	if (current.length > 0) groups.push(current);
	return groups;
}

/**
 * Replaces the indexed pages of a document atomically in D1-safe batches (<= 15 rows and ~64 KB
 * UTF-8 per INSERT). Empty pages are dropped and page counts/lengths are capped.
 */
export async function replaceDocumentPages(
	db: Database,
	accountId: string,
	documentId: string,
	pages: readonly ExtractedDocumentPage[]
): Promise<number> {
	const cleaned = normalizePages(pages);
	const updatedAt = new Date();
	const deleteExisting = db
		.delete(documentTexts)
		.where(and(eq(documentTexts.accountId, accountId), eq(documentTexts.documentId, documentId)));
	const inserts = chunkByRowsAndBytes(
		cleaned,
		DOCUMENT_TEXT_BATCH_ROWS,
		DOCUMENT_TEXT_BATCH_BYTES
	).map((group) =>
		db.insert(documentTexts).values(
			group.map((entry) => ({
				accountId,
				documentId,
				page: entry.page,
				content: entry.content,
				updatedAt
			}))
		)
	);
	await runBatch(db, [deleteExisting, ...inserts]);
	return cleaned.length;
}

/** Exact 1-byte-to-1-code-unit string so offsets match Uint8Array indices strictly. */
function bytesToRawLatin1(bytes: Uint8Array): string {
	const chunks: string[] = [];
	const step = 0x8000;
	for (let index = 0; index < bytes.length; index += step) {
		chunks.push(String.fromCharCode(...bytes.subarray(index, index + step)));
	}
	return chunks.join('');
}

function decodeWinAnsiBytes(bytes: readonly number[]): string {
	if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
		let result = '';
		for (let index = 2; index + 1 < bytes.length; index += 2) {
			result += String.fromCharCode((bytes[index] << 8) | bytes[index + 1]);
		}
		return result;
	}
	let result = '';
	for (const byte of bytes) {
		result += WIN_ANSI_EXTRA[byte] ?? String.fromCharCode(byte);
	}
	return result;
}

type InflateResult = { ok: true; data: Uint8Array } | { ok: false; exceeded: boolean };

function inflateWithLimit(
	compressed: Uint8Array,
	mode: 'zlib' | 'raw',
	maxBytes: number
): InflateResult {
	if (maxBytes <= 0) return { ok: false, exceeded: true };
	const parts: Uint8Array[] = [];
	let total = 0;
	let exceeded = false;
	let failed = false;
	const onData = (part: Uint8Array) => {
		total += part.byteLength;
		if (total > maxBytes) {
			exceeded = true;
			throw new Error('stream limit exceeded');
		}
		parts.push(part);
	};
	try {
		const stream = mode === 'zlib' ? new Unzlib(onData) : new Inflate(onData);
		stream.push(compressed, true);
	} catch {
		failed = true;
	}
	if (failed || exceeded) return { ok: false, exceeded };
	const out = new Uint8Array(total);
	let offset = 0;
	for (const part of parts) {
		out.set(part, offset);
		offset += part.byteLength;
	}
	return { ok: true, data: out };
}

function hasOnlyFlateFilter(dict: string): 'none' | 'flate' | 'other' {
	const arrayMatch = /\/Filter\s*\[([^\]]*)\]/.exec(dict);
	if (arrayMatch) {
		const filters = arrayMatch[1].match(/\/[A-Za-z0-9]+/g) ?? [];
		if (filters.length === 0) return 'none';
		return filters.every((name) => name === '/FlateDecode' || name === '/Fl') ? 'flate' : 'other';
	}
	const singleMatch = /\/Filter\s*(\/[A-Za-z0-9]+)/.exec(dict);
	if (!singleMatch) return 'none';
	return singleMatch[1] === '/FlateDecode' || singleMatch[1] === '/Fl' ? 'flate' : 'other';
}

function readPdfDict(source: string, start: number): { dict: string; end: number } | undefined {
	let index = start;
	while (index < source.length && /\s/.test(source[index])) index++;
	if (source[index] !== '<' || source[index + 1] !== '<') return undefined;
	let depth = 0;
	for (let pos = index; pos < source.length; pos++) {
		const ch = source[pos];
		if (ch === '(') {
			let parens = 1;
			pos++;
			while (pos < source.length && parens > 0) {
				if (source[pos] === '\\') pos += 2;
				else if (source[pos] === '(') {
					parens++;
					pos++;
				} else if (source[pos] === ')') {
					parens--;
					pos++;
				} else pos++;
			}
			pos--;
			continue;
		}
		if (ch === '<' && source[pos + 1] === '<') {
			depth++;
			pos++;
		} else if (ch === '>' && source[pos + 1] === '>') {
			depth--;
			pos++;
			if (depth === 0) return { dict: source.slice(index, pos + 1), end: pos + 1 };
		}
	}
	return undefined;
}

type PdfObject = { dict: string; streamBytes?: Uint8Array };

function parsePdfObjects(bytes: Uint8Array, raw: string): Map<number, PdfObject> {
	const objects = new Map<number, PdfObject>();
	const header = /(?:^|[\r\n])(\d+)\s+\d+\s+obj\b/g;
	let match: RegExpExecArray | null;
	while ((match = header.exec(raw)) !== null) {
		const objNum = Number(match[1]);
		let pos = match.index + match[0].length;
		const parsedDict = readPdfDict(raw, pos);
		if (!parsedDict) continue;
		pos = parsedDict.end;
		while (pos < raw.length && /\s/.test(raw[pos])) pos++;
		if (raw.startsWith('stream', pos)) {
			let dataStart = pos + 6;
			if (raw[dataStart] === '\r' && raw[dataStart + 1] === '\n') dataStart += 2;
			else if (raw[dataStart] === '\n' || raw[dataStart] === '\r') dataStart += 1;
			let dataEnd = -1;
			const lengthMatch = /\/Length\s+(\d+)\b(?!\s+\d+\s+R)/.exec(parsedDict.dict);
			if (lengthMatch) {
				const declared = Number(lengthMatch[1]);
				const candidate = dataStart + declared;
				if (candidate <= raw.length) {
					let after = candidate;
					while (after < raw.length && (raw[after] === '\r' || raw[after] === '\n')) after++;
					if (raw.startsWith('endstream', after)) dataEnd = candidate;
				}
			}
			if (dataEnd < 0) {
				const endIndex = raw.indexOf('endstream', dataStart);
				if (endIndex >= 0) {
					dataEnd = endIndex;
					if (raw[dataEnd - 1] === '\n') dataEnd--;
					if (raw[dataEnd - 1] === '\r') dataEnd--;
				}
			}
			if (dataEnd >= dataStart) {
				objects.set(objNum, {
					dict: parsedDict.dict,
					streamBytes: bytes.subarray(dataStart, dataEnd)
				});
				header.lastIndex = Math.max(header.lastIndex, dataEnd);
				continue;
			}
		}
		objects.set(objNum, { dict: parsedDict.dict });
	}
	return objects;
}

function decodePdfLiteral(content: string, start: number): { value: string; next: number } {
	const out: number[] = [];
	let pos = start + 1;
	let depth = 1;
	while (pos < content.length && depth > 0) {
		const code = content.charCodeAt(pos);
		if (code === 0x5c /* \ */) {
			pos++;
			if (pos >= content.length) break;
			const escaped = content[pos];
			if (escaped === 'n') out.push(0x0a);
			else if (escaped === 'r') out.push(0x0d);
			else if (escaped === 't') out.push(0x09);
			else if (escaped === 'b') out.push(0x08);
			else if (escaped === 'f') out.push(0x0c);
			else if (escaped === '\r') {
				if (content[pos + 1] === '\n') pos++;
			} else if (escaped === '\n') {
				// line continuation
			} else if (escaped >= '0' && escaped <= '7') {
				let oct = escaped;
				if (content[pos + 1] >= '0' && content[pos + 1] <= '7') oct += content[++pos];
				if (content[pos + 1] >= '0' && content[pos + 1] <= '7') oct += content[++pos];
				out.push(parseInt(oct, 8) & 0xff);
			} else {
				out.push(escaped.charCodeAt(0) & 0xff);
			}
			pos++;
		} else if (code === 0x28 /* ( */) {
			depth++;
			out.push(code);
			pos++;
		} else if (code === 0x29 /* ) */) {
			depth--;
			if (depth > 0) out.push(code);
			pos++;
		} else {
			out.push(code & 0xff);
			pos++;
		}
	}
	return { value: decodeWinAnsiBytes(out), next: pos };
}

function decodePdfHex(content: string, start: number): { value: string; next: number } {
	const end = content.indexOf('>', start + 1);
	const raw = (end >= 0 ? content.slice(start + 1, end) : content.slice(start + 1)).replace(
		/\s+/g,
		''
	);
	const padded = raw.length % 2 === 1 ? `${raw}0` : raw;
	const bytes: number[] = [];
	for (let index = 0; index < padded.length; index += 2) {
		const value = parseInt(padded.slice(index, index + 2), 16);
		if (!Number.isNaN(value)) bytes.push(value);
	}
	return { value: decodeWinAnsiBytes(bytes), next: end >= 0 ? end + 1 : content.length };
}

type PdfToken =
	| { kind: 'string'; value: string }
	| { kind: 'number'; value: number }
	| {
			kind: 'array';
			items: Array<{ kind: 'string'; value: string } | { kind: 'number'; value: number }>;
	  }
	| { kind: 'op'; value: string };

function execSticky(pattern: RegExp, input: string, pos: number): RegExpExecArray | null {
	pattern.lastIndex = pos;
	return pattern.exec(input);
}

function tokenizeTextBlock(block: string): PdfToken[] {
	const tokens: PdfToken[] = [];
	let pos = 0;
	while (pos < block.length) {
		const ch = block[pos];
		if (/\s/.test(ch)) {
			pos++;
			continue;
		}
		if (ch === '%') {
			const newline = block.indexOf('\n', pos);
			pos = newline >= 0 ? newline + 1 : block.length;
			continue;
		}
		if (ch === '(') {
			const decoded = decodePdfLiteral(block, pos);
			tokens.push({ kind: 'string', value: decoded.value });
			pos = decoded.next;
			continue;
		}
		if (ch === '<' && block[pos + 1] !== '<') {
			const decoded = decodePdfHex(block, pos);
			tokens.push({ kind: 'string', value: decoded.value });
			pos = decoded.next;
			continue;
		}
		if (ch === '[') {
			pos++;
			const items: Array<{ kind: 'string'; value: string } | { kind: 'number'; value: number }> =
				[];
			while (pos < block.length && block[pos] !== ']') {
				if (/\s/.test(block[pos])) {
					pos++;
					continue;
				}
				if (block[pos] === '(') {
					const decoded = decodePdfLiteral(block, pos);
					items.push({ kind: 'string', value: decoded.value });
					pos = decoded.next;
				} else if (block[pos] === '<') {
					const decoded = decodePdfHex(block, pos);
					items.push({ kind: 'string', value: decoded.value });
					pos = decoded.next;
				} else {
					const numMatch = execSticky(ARRAY_NUM_RE, block, pos);
					if (numMatch) {
						items.push({ kind: 'number', value: Number(numMatch[0]) });
						pos = ARRAY_NUM_RE.lastIndex;
					} else {
						pos++;
					}
				}
			}
			if (block[pos] === ']') pos++;
			tokens.push({ kind: 'array', items });
			continue;
		}
		if (ch === '/') {
			pos++;
			while (pos < block.length && !/[\s()<>[\]{}/%]/.test(block[pos])) pos++;
			continue;
		}
		const numMatch = execSticky(NUM_RE, block, pos);
		if (numMatch) {
			tokens.push({ kind: 'number', value: Number(numMatch[0]) });
			pos = NUM_RE.lastIndex;
			continue;
		}
		const opMatch = execSticky(OP_RE, block, pos);
		if (opMatch) {
			tokens.push({ kind: 'op', value: opMatch[0] });
			pos = OP_RE.lastIndex;
		} else {
			pos++;
		}
	}
	return tokens;
}

function isReadableText(text: string): boolean {
	if (!text.trim()) return false;
	let printable = 0;
	for (let index = 0; index < text.length; index++) {
		const code = text.charCodeAt(index);
		if (
			code === 0x09 ||
			code === 0x0a ||
			code === 0x0d ||
			(code >= 0x20 && code !== 0x7f && code !== 0xfffd)
		) {
			printable++;
		}
	}
	return printable / text.length >= 0.85;
}

function extractTextFromContentStream(stream: string): string {
	const parts: string[] = [];
	const append = (value: string) => {
		if (!value) return;
		parts.push(value);
	};
	const ensureBreak = (char: '\n' | ' ') => {
		const last = parts.at(-1);
		if (!last || last.endsWith('\n') || (char === ' ' && last.endsWith(' '))) return;
		parts.push(char);
	};

	let searchFrom = 0;
	while (searchFrom < stream.length) {
		const bt = stream.indexOf('BT', searchFrom);
		if (bt < 0) break;
		const before = bt === 0 ? ' ' : stream[bt - 1];
		const after = stream[bt + 2] ?? ' ';
		if (!/[\s()<>[\]{}/%]/.test(before) || !/[\s()<>[\]{}/%]/.test(after)) {
			searchFrom = bt + 2;
			continue;
		}
		const et = stream.indexOf('ET', bt + 2);
		const blockEnd = et >= 0 ? et : stream.length;
		const tokens = tokenizeTextBlock(stream.slice(bt + 2, blockEnd));
		let operands: PdfToken[] = [];
		let lastY: number | undefined;
		for (const token of tokens) {
			if (token.kind !== 'op') {
				operands.push(token);
				continue;
			}
			const op = token.value;
			if (op === 'Tj') {
				const str = [...operands].reverse().find((item) => item.kind === 'string');
				if (str && str.kind === 'string') append(str.value);
			} else if (op === "'" || op === '"') {
				ensureBreak('\n');
				const str = [...operands].reverse().find((item) => item.kind === 'string');
				if (str && str.kind === 'string') append(str.value);
			} else if (op === 'TJ') {
				const arr = [...operands].reverse().find((item) => item.kind === 'array');
				if (arr && arr.kind === 'array') {
					for (const item of arr.items) {
						if (item.kind === 'string') append(item.value);
						else if (item.value < -150) ensureBreak(' ');
					}
				}
			} else if (op === 'T*') {
				ensureBreak('\n');
			} else if (op === 'Td' || op === 'TD') {
				const nums = operands.filter((item) => item.kind === 'number');
				if (nums.length >= 2) {
					const ty = nums[nums.length - 1].value;
					const tx = nums[nums.length - 2].value;
					if (Math.abs(ty) > 0.1) ensureBreak('\n');
					else if (Math.abs(tx) > 0.5) ensureBreak(' ');
				}
			} else if (op === 'Tm') {
				const nums = operands.filter((item) => item.kind === 'number');
				if (nums.length >= 6) {
					const y = nums[nums.length - 1].value;
					if (lastY !== undefined && Math.abs(y - lastY) > 0.1) ensureBreak('\n');
					lastY = y;
				}
			}
			operands = [];
		}
		if (parts.length > 0) ensureBreak('\n');
		searchFrom = et >= 0 ? et + 2 : stream.length;
	}
	// Check readability BEFORE normalizeDocumentText turns control characters into spaces.
	const rawText = parts.join('');
	if (!isReadableText(rawText)) return '';
	return normalizeDocumentText(rawText);
}

function collectPageIds(
	objects: Map<number, PdfObject>,
	raw: string
): { pageIds: number[]; hasPagesTree: boolean } {
	const rootMatch = [...raw.matchAll(/\/Root\s+(\d+)\s+\d+\s+R\b/g)].at(-1);
	const ordered: number[] = [];
	if (rootMatch) {
		const rootObj = objects.get(Number(rootMatch[1]));
		const pagesRef = rootObj && /\/Pages\s+(\d+)\s+\d+\s+R\b/.exec(rootObj.dict);
		if (pagesRef) {
			const visited = new Set<number>();
			const walk = (id: number) => {
				if (visited.has(id) || ordered.length >= MAX_DOCUMENT_TEXT_PAGES) return;
				visited.add(id);
				const obj = objects.get(id);
				if (!obj) return;
				const kidsMatch = /\/Kids\s*\[([^\]]*)\]/.exec(obj.dict);
				if (kidsMatch) {
					for (const kid of kidsMatch[1].matchAll(/(\d+)\s+\d+\s+R\b/g)) {
						walk(Number(kid[1]));
					}
					return;
				}
				if (/\/Type\s*\/Page(?![A-Za-z])/.test(obj.dict)) ordered.push(id);
			};
			walk(Number(pagesRef[1]));
		}
	}
	if (ordered.length > 0) return { pageIds: ordered, hasPagesTree: true };
	const directPages = [...objects.entries()]
		.filter(([, obj]) => /\/Type\s*\/Page(?![A-Za-z])/.test(obj.dict))
		.sort(([a], [b]) => a - b)
		.slice(0, MAX_DOCUMENT_TEXT_PAGES)
		.map(([id]) => id);
	return { pageIds: directPages, hasPagesTree: directPages.length > 0 };
}

function contentRefsOfPage(dict: string): number[] {
	const arrayMatch = /\/Contents\s*\[([^\]]*)\]/.exec(dict);
	if (arrayMatch) {
		return [...arrayMatch[1].matchAll(/(\d+)\s+\d+\s+R\b/g)].map((match) => Number(match[1]));
	}
	const singleMatch = /\/Contents\s+(\d+)\s+\d+\s+R\b/.exec(dict);
	return singleMatch ? [Number(singleMatch[1])] : [];
}

function extractPdfPages(bytes: Uint8Array): ExtractedDocumentPage[] {
	const raw = bytesToRawLatin1(bytes);
	const objects = parsePdfObjects(bytes, raw);
	let inflatedTotal = 0;
	const decodedCache = new Map<number, string | null>();
	const decodeObjectStream = (objNum: number): string | undefined => {
		if (decodedCache.has(objNum)) return decodedCache.get(objNum) ?? undefined;
		const obj = objects.get(objNum);
		if (!obj?.streamBytes) {
			decodedCache.set(objNum, null);
			return undefined;
		}
		const filter = hasOnlyFlateFilter(obj.dict);
		if (filter === 'other') {
			decodedCache.set(objNum, null);
			return undefined;
		}
		const remaining = MAX_TOTAL_INFLATED_BYTES - inflatedTotal;
		const limit = Math.min(MAX_STREAM_BYTES, remaining);
		let data: Uint8Array | undefined;
		if (filter === 'none') {
			if (obj.streamBytes.byteLength > limit) {
				decodedCache.set(objNum, null);
				return undefined;
			}
			data = obj.streamBytes;
		} else {
			const zlibResult = inflateWithLimit(obj.streamBytes, 'zlib', limit);
			if (zlibResult.ok) {
				data = zlibResult.data;
			} else if (!zlibResult.exceeded) {
				// Only retry raw deflate on format mismatch, never after hitting the zip-bomb cap.
				const rawResult = inflateWithLimit(obj.streamBytes, 'raw', limit);
				if (rawResult.ok) data = rawResult.data;
			}
		}
		if (!data) {
			decodedCache.set(objNum, null);
			return undefined;
		}
		inflatedTotal += data.byteLength;
		const text = bytesToRawLatin1(data);
		decodedCache.set(objNum, text);
		return text;
	};

	// Unpack PDF 1.5+ /ObjStm containers so /Catalog, /Pages, and /Page dictionaries
	// stored in compressed object streams resolve with their true physical page order.
	for (const [objNum, obj] of [...objects.entries()]) {
		if (!obj.streamBytes || !/\/Type\s*\/ObjStm(?![A-Za-z])/.test(obj.dict)) continue;
		const nMatch = /\/N\s+(\d+)/.exec(obj.dict);
		const firstMatch = /\/First\s+(\d+)/.exec(obj.dict);
		if (!nMatch || !firstMatch) continue;
		const count = Number(nMatch[1]);
		const first = Number(firstMatch[1]);
		const decoded = decodeObjectStream(objNum);
		if (!decoded || first > decoded.length) continue;
		const headerNums = decoded.slice(0, first).match(/\d+/g);
		if (!headerNums || headerNums.length < count * 2) continue;
		for (let i = 0; i < count; i++) {
			const innerId = Number(headerNums[i * 2]);
			const innerOffset = first + Number(headerNums[i * 2 + 1]);
			const nextOffset =
				i + 1 < count ? first + Number(headerNums[(i + 1) * 2 + 1]) : decoded.length;
			if (innerOffset < first || innerOffset >= decoded.length) continue;
			const sliceEnd = Math.min(decoded.length, Math.max(innerOffset, nextOffset));
			const parsed = readPdfDict(decoded.slice(innerOffset, sliceEnd), 0);
			if (parsed && !objects.has(innerId)) {
				objects.set(innerId, { dict: parsed.dict });
			}
		}
	}

	const { pageIds, hasPagesTree } = collectPageIds(objects, raw);
	if (!hasPagesTree) return [];
	const pages: ExtractedDocumentPage[] = [];
	for (let index = 0; index < pageIds.length; index++) {
		const pageObj = objects.get(pageIds[index]);
		if (!pageObj) continue;
		const refs = contentRefsOfPage(pageObj.dict);
		const texts: string[] = [];
		for (const ref of refs) {
			const stream = decodeObjectStream(ref);
			if (!stream) continue;
			const extracted = extractTextFromContentStream(stream);
			if (extracted) texts.push(extracted);
		}
		const combined = normalizeDocumentText(texts.join('\n'));
		if (combined) pages.push({ page: index + 1, content: combined });
	}
	return normalizePages(pages);
}

/**
 * Pure-JS server-side text extraction for uploaded documents. Supports plain text/CSV/XML/JSON
 * and text-based PDFs (FlateDecode streams via fflate). Returns an empty array for binary/image
 * formats or malformed inputs.
 */
export function extractDocumentText(bytes: Uint8Array, mimeType: string): ExtractedDocumentPage[] {
	if (bytes.byteLength === 0) return [];
	const baseType = mimeType.toLowerCase().split(';')[0].trim();
	try {
		if (
			baseType.startsWith('text/') ||
			baseType === 'application/xml' ||
			baseType === 'application/json'
		) {
			const content = normalizeDocumentText(
				new TextDecoder('utf-8', { fatal: false }).decode(bytes)
			);
			return content ? normalizePages([{ page: 1, content }]) : [];
		}
		const hasPdfHeader =
			bytes.byteLength >= 5 &&
			bytes[0] === 0x25 &&
			bytes[1] === 0x50 &&
			bytes[2] === 0x44 &&
			bytes[3] === 0x46 &&
			bytes[4] === 0x2d;
		if (baseType === 'application/pdf' || hasPdfHeader) {
			return extractPdfPages(bytes);
		}
	} catch {
		return [];
	}
	return [];
}

/**
 * Indexes extracted text for a stored document. Prefers client-extracted pages when provided
 * (higher PDF fidelity from pdf-reader.ts); otherwise extracts text on the server. Never throws
 * so uploads succeed even when a file cannot be indexed.
 */
export async function indexDocumentBytes(
	db: Database,
	accountId: string,
	documentId: string,
	bytes: Uint8Array,
	mimeType: string,
	extractedPages?: readonly ExtractedDocumentPage[]
): Promise<number> {
	try {
		const provided = extractedPages ? normalizePages(extractedPages) : [];
		const pages = provided.length > 0 ? provided : extractDocumentText(bytes, mimeType);
		if (pages.length === 0) return 0;
		return await replaceDocumentPages(db, accountId, documentId, pages);
	} catch (error) {
		console.warn(
			'[document-text] Failed to index document:',
			documentId,
			error instanceof Error ? error.message : String(error)
		);
		return 0;
	}
}

/**
 * Incrementally indexes existing documents that have no rows in document_texts yet and have a
 * supported MIME type. Called from the hourly /api/jobs cron so pre-PR uploads become searchable
 * without blocking requests.
 */
export async function backfillDocumentTexts(
	db: Database,
	storage?: Storage,
	options: { limit?: number } = {}
): Promise<number> {
	const limit = Math.max(1, Math.min(100, options.limit ?? BACKFILL_BATCH));
	const candidates = await db
		.select({
			id: documents.id,
			accountId: documents.accountId,
			storageKey: documents.storageKey,
			mimeType: documents.mimeType,
			size: documents.size
		})
		.from(documents)
		.where(
			and(
				or(
					like(documents.mimeType, 'text/%'),
					eq(documents.mimeType, 'application/pdf'),
					eq(documents.mimeType, 'application/xml'),
					eq(documents.mimeType, 'application/json')
				),
				notExists(
					db
						.select({ one: sql`1` })
						.from(documentTexts)
						.where(eq(documentTexts.documentId, documents.id))
				)
			)
		)
		.orderBy(desc(documents.createdAt), asc(documents.id))
		.limit(limit);
	if (candidates.length === 0) return 0;

	const resolvedStorage = storage ?? (await getStorage());
	let indexed = 0;
	for (const doc of candidates) {
		if (doc.size <= 0 || doc.size > MAX_BACKFILL_BYTES) continue;
		const object = await resolvedStorage.get(doc.storageKey);
		if (!object) continue;
		const bytes = new Uint8Array(await new Response(object.body).arrayBuffer());
		const stored = await indexDocumentBytes(db, doc.accountId, doc.id, bytes, doc.mimeType);
		if (stored > 0) indexed++;
	}
	return indexed;
}

export type SearchDocumentOptions = {
	query: string;
	propertyId?: string;
	unitId?: string;
	leaseId?: string;
	tenantId?: string;
	category?: string;
	limit?: number;
};

export type DocumentSearchHit = {
	documentId: string;
	name: string;
	category: string | null;
	page: number;
	score: number;
	excerpt: string;
	propertyId: string | null;
	unitId: string | null;
	leaseId: string | null;
	tenantId: string | null;
};

export type DocumentSearchResult = {
	query: string;
	totalMatches: number;
	hits: DocumentSearchHit[];
};

type QueryTerm = { raw: string; folded: string; source: string };

function queryVariants(query: string): QueryTerm[] {
	const tokens = query.match(/[\p{L}\p{N}§]+/gu) ?? [];
	const pairs: QueryTerm[] = [];
	const seen = new Set<string>();
	for (const token of tokens) {
		const raw = terms(token);
		const folded = terms(foldGerman(token));
		let pair: QueryTerm | undefined;
		if (raw.length > 0) {
			pair = {
				raw: raw[0],
				folded: folded[0] ?? raw[0],
				source: token.normalize('NFC').toLowerCase()
			};
		} else {
			const clean = foldGerman(token).replace(/[^a-z0-9]/g, '');
			if (clean.length >= 2 && !STOPWORDS.has(clean)) {
				pair = { raw: clean, folded: clean, source: token.normalize('NFC').toLowerCase() };
			}
		}
		if (!pair) continue;
		const key = `${pair.raw}|${pair.folded}`;
		if (seen.has(key)) continue;
		seen.add(key);
		pairs.push(pair);
	}
	return pairs;
}

function escapeLike(value: string): string {
	return value.replaceAll('\\', '\\\\').replaceAll('%', '\\%').replaceAll('_', '\\_');
}

function buildSqlLikePatterns(wanted: readonly QueryTerm[]): string[] {
	const patterns = new Set<string>();
	const prioritized = [...wanted].sort((a, b) => b.source.length - a.source.length).slice(0, 8);
	for (const term of prioritized) {
		const stemSource = term.source
			.replace(/§/g, '')
			.replace(/(ern|en|er|es|e|n|s)$/, (suffix, _offset, full: string) =>
				full.length - suffix.length >= 3 ? '' : suffix
			);
		const stemFolded = foldGerman(stemSource);
		const reverseUmlaut = stemSource
			.replaceAll('ae', 'ä')
			.replaceAll('oe', 'ö')
			.replaceAll('ue', 'ü')
			.replaceAll('ss', 'ß');
		for (const candidate of [stemSource, stemFolded, reverseUmlaut]) {
			if (candidate.length < 2) continue;
			patterns.add(candidate);
			// SQLite LIKE is ASCII case-insensitive only; add uppercase leading umlaut for German nouns.
			const first = candidate[0];
			if (first === 'ä' || first === 'ö' || first === 'ü') {
				patterns.add(`${first.toUpperCase()}${candidate.slice(1)}`);
			}
			if (patterns.size >= MAX_LIKE_PATTERNS) return [...patterns];
		}
	}
	return [...patterns];
}

function tokenMatches(wanted: string, word: string): boolean {
	if (wanted === word) return true;
	return (
		(word.length >= PART_MIN && wanted.includes(word)) ||
		(wanted.length >= PART_MIN && word.includes(wanted))
	);
}

/** Finds the best character offset in `content` to center a ~300-character excerpt. */
function buildExcerpt(
	content: string,
	foldedContent: string,
	query: string,
	wantedTerms: readonly QueryTerm[]
): string {
	const flat = content.replace(/\s+/g, ' ').trim();
	if (flat.length <= EXCERPT_TARGET_CHARS) return flat;

	const lower = flat.toLowerCase();
	const phrase = query.trim().toLowerCase().replace(/\s+/g, ' ');
	let focus = phrase.length >= 3 ? lower.indexOf(phrase) : -1;

	if (focus < 0) {
		const foldedPhrase = foldGerman(phrase);
		if (foldedPhrase.length >= 3) {
			const foldedPos = foldedContent.indexOf(foldedPhrase);
			if (foldedPos >= 0) focus = Math.floor((foldedPos / foldedContent.length) * flat.length);
		}
	}

	if (focus < 0) {
		const hits: number[] = [];
		const wordPattern = /[\p{L}\p{N}]+/gu;
		let match: RegExpExecArray | null;
		while ((match = wordPattern.exec(flat)) !== null) {
			const rawWord = terms(match[0])[0] ?? match[0].toLowerCase();
			const foldedWord = terms(foldGerman(match[0]))[0] ?? foldGerman(match[0]);
			if (
				wantedTerms.some(
					({ raw, folded }) =>
						tokenMatches(raw, rawWord) ||
						tokenMatches(folded, foldedWord) ||
						tokenMatches(raw, foldedWord) ||
						tokenMatches(folded, rawWord)
				)
			) {
				hits.push(match.index);
			}
		}
		if (hits.length > 0) {
			let bestStart = hits[0];
			let bestCount = 0;
			let right = 0;
			for (let left = 0; left < hits.length; left++) {
				while (right < hits.length && hits[right] - hits[left] <= EXCERPT_TARGET_CHARS * 0.7) {
					right++;
				}
				const count = right - left;
				if (count > bestCount) {
					bestCount = count;
					bestStart = hits[left];
				}
			}
			focus = bestStart;
		} else {
			focus = 0;
		}
	}

	let start = Math.max(0, focus - Math.floor(EXCERPT_TARGET_CHARS / 3));
	let end = Math.min(flat.length, start + EXCERPT_TARGET_CHARS);
	if (end === flat.length) start = Math.max(0, end - EXCERPT_TARGET_CHARS);

	if (start > 0) {
		const prevSpace = flat.lastIndexOf(' ', start + 15);
		if (prevSpace >= start && prevSpace < end - 20) start = prevSpace + 1;
	}
	if (end < flat.length) {
		const nextSpace = flat.indexOf(' ', end - 15);
		if (nextSpace > start + 20 && nextSpace <= end + 20) end = nextSpace;
	}

	const slice = flat.slice(start, end).trim();
	return `${start > 0 ? '…' : ''}${slice}${end < flat.length ? '…' : ''}`;
}

/**
 * Searches indexed document pages within an account using a bounded SQL LIKE prefilter followed
 * by single-pass German-aware tokenization and umlaut folding. Returns citation-backed hits with
 * document name, 1-indexed page number, score and a focused excerpt.
 */
export async function searchDocumentContents(
	db: Database,
	accountId: string,
	options: SearchDocumentOptions
): Promise<DocumentSearchResult> {
	const query = options.query.trim();
	const wanted = queryVariants(query);
	if (!query || wanted.length === 0) {
		return { query, totalMatches: 0, hits: [] };
	}
	const limit = Math.max(1, Math.min(50, options.limit ?? 10));
	const conditions = [eq(documentTexts.accountId, accountId), eq(documents.accountId, accountId)];
	if (options.propertyId) conditions.push(eq(documents.propertyId, options.propertyId));
	if (options.unitId) conditions.push(eq(documents.unitId, options.unitId));
	if (options.leaseId) conditions.push(eq(documents.leaseId, options.leaseId));
	if (options.tenantId) conditions.push(eq(documents.tenantId, options.tenantId));
	if (options.category) conditions.push(eq(documents.category, options.category));

	const likePatterns = buildSqlLikePatterns(wanted);
	if (likePatterns.length > 0) {
		conditions.push(
			or(
				...likePatterns.map(
					(term) => sql`${documentTexts.content} LIKE ${`%${escapeLike(term)}%`} ESCAPE '\\'`
				)
			)!
		);
	}

	const rows = await db
		.select({
			documentId: documentTexts.documentId,
			name: documents.name,
			category: documents.category,
			page: documentTexts.page,
			content: documentTexts.content,
			propertyId: documents.propertyId,
			unitId: documents.unitId,
			leaseId: documents.leaseId,
			tenantId: documents.tenantId
		})
		.from(documentTexts)
		.innerJoin(documents, eq(documents.id, documentTexts.documentId))
		.where(and(...conditions))
		.limit(MAX_SEARCH_CANDIDATES);

	const normalizedPhrase = foldGerman(query).replace(/\s+/g, ' ').trim();
	const matches: DocumentSearchHit[] = [];

	for (const row of rows) {
		const foldedContent = foldGerman(row.content).replace(/\s+/g, ' ');
		const docTokens = (row.content.match(/[\p{L}\p{N}]+/gu) ?? []).map((token) => {
			const rawWord = terms(token)[0];
			const foldedToken = foldGerman(token);
			const foldedWord = terms(foldedToken)[0];
			if (rawWord || foldedWord) {
				const raw = rawWord ?? foldedWord;
				return [raw, foldedWord ?? raw] as const;
			}
			const clean = foldedToken.replace(/[^a-z0-9]/g, '');
			return [clean, clean] as const;
		});

		let termScore = 0;
		let matchedTerms = 0;
		for (const { raw, folded } of wanted) {
			let freq = 0;
			for (const [dRaw, dFolded] of docTokens) {
				if (!dRaw) continue;
				if (
					tokenMatches(raw, dRaw) ||
					(folded !== raw && tokenMatches(folded, dRaw)) ||
					(dFolded !== dRaw &&
						(tokenMatches(raw, dFolded) || (folded !== raw && tokenMatches(folded, dFolded))))
				) {
					freq++;
				}
			}
			if (freq > 0) {
				matchedTerms++;
				// Saturating term-frequency weight similar to BM25 TF scaling.
				termScore += (freq * 2.2) / (freq + 1.2);
			}
		}

		const hasPhrase = normalizedPhrase.length >= 3 && foldedContent.includes(normalizedPhrase);
		if (matchedTerms === 0 && !hasPhrase) continue;

		const coverageBonus = (matchedTerms / wanted.length) * 2;
		const phraseBonus = hasPhrase ? (wanted.length > 1 ? 3 : 1) : 0;
		const score = Math.round((termScore + coverageBonus + phraseBonus) * 100) / 100;

		matches.push({
			documentId: row.documentId,
			name: row.name,
			category: row.category,
			page: row.page,
			score,
			excerpt: buildExcerpt(row.content, foldedContent, query, wanted),
			propertyId: row.propertyId,
			unitId: row.unitId,
			leaseId: row.leaseId,
			tenantId: row.tenantId
		});
	}

	matches.sort(
		(a, b) => b.score - a.score || a.name.localeCompare(b.name, 'de') || a.page - b.page
	);

	return {
		query,
		totalMatches: matches.length,
		hits: matches.slice(0, limit)
	};
}

export type DocumentTextResult = {
	documentId: string;
	name: string;
	category: string | null;
	mimeType: string;
	totalPages: number;
	fromPage: number;
	hasMore: boolean;
	pages: ExtractedDocumentPage[];
};

/** Returns paginated extracted text pages for a document owned by the account, or undefined if missing. */
export async function getDocumentText(
	db: Database,
	accountId: string,
	documentId: string,
	options: { fromPage?: number; maxPages?: number } = {}
): Promise<DocumentTextResult | undefined> {
	const [doc] = await db
		.select({
			id: documents.id,
			name: documents.name,
			category: documents.category,
			mimeType: documents.mimeType
		})
		.from(documents)
		.where(and(eq(documents.accountId, accountId), eq(documents.id, documentId)));
	if (!doc) return undefined;

	const fromPage = Math.max(1, options.fromPage ?? 1);
	const maxPages = Math.max(1, Math.min(50, options.maxPages ?? 10));

	const [stats] = await db
		.select({ totalPages: sql<number>`count(*)` })
		.from(documentTexts)
		.where(and(eq(documentTexts.accountId, accountId), eq(documentTexts.documentId, documentId)));

	const rows = await db
		.select({ page: documentTexts.page, content: documentTexts.content })
		.from(documentTexts)
		.where(
			and(
				eq(documentTexts.accountId, accountId),
				eq(documentTexts.documentId, documentId),
				gte(documentTexts.page, fromPage)
			)
		)
		.orderBy(asc(documentTexts.page))
		.limit(maxPages + 1);

	const hasMore = rows.length > maxPages;
	const pages = hasMore ? rows.slice(0, maxPages) : rows;
	return {
		documentId: doc.id,
		name: doc.name,
		category: doc.category,
		mimeType: doc.mimeType,
		totalPages: Number(stats?.totalPages ?? 0),
		fromPage,
		hasMore,
		pages
	};
}
