import { fromBase64 } from '../encoding';
import { parseXml } from '../xml';
import { storedMimeType } from './documents';

// Pure, dual-runtime parser for inbound receipt emails (E-Mail-Belegeingang).
// Uses only standard Web APIs so it runs identically on Node.js and Cloudflare Workers.
// Email body text is intentionally never retained or returned.

export const MAX_INBOUND_EMAIL_BYTES = 20 * 1024 * 1024;
export const MAX_INBOUND_ATTACHMENTS = 10;
export const MAX_INBOUND_ATTACHMENT_BYTES = 10 * 1024 * 1024;
export const MAX_INBOUND_XML_BYTES = 2 * 1024 * 1024;
export const MIN_INLINE_IMAGE_BYTES = 25 * 1024;
const MAX_FILENAME_LENGTH = 200;
const MAX_MIME_DEPTH = 6;
const MAX_MIME_PARTS = 100;
const MAX_JSON_ATTACHMENTS = 50;

const ALLOWED_EXTENSIONS: Record<string, readonly string[]> = {
	'application/pdf': ['.pdf'],
	'image/jpeg': ['.jpg', '.jpeg'],
	'image/png': ['.png'],
	'image/webp': ['.webp'],
	'application/xml': ['.xml'],
	'text/xml': ['.xml']
};

const EXTENSION_MIME_TYPES: Record<string, string> = {
	'.pdf': 'application/pdf',
	'.jpg': 'image/jpeg',
	'.jpeg': 'image/jpeg',
	'.png': 'image/png',
	'.webp': 'image/webp',
	'.xml': 'application/xml'
};

/** Exact format of generated inbound inbox tokens (20 random bytes as lowercase hex). */
const TOKEN_PATTERN = /^[0-9a-f]{40}$/i;

export type InboundAttachment = {
	filename: string;
	contentType: string;
	bytes: Uint8Array;
};

export type ParsedInboundEmail = {
	/** Recipient email addresses or header values inspected for inbox tokens. */
	to: string[];
	attachments: InboundAttachment[];
	/** Number of candidate attachment/file parts skipped (type, size, inline icon, or cap). */
	skipped: number;
};

/** Formats the landlord's forwarding address for a configured inbound domain. */
export function formatInboundAddress(token: string, domain: string): string | null {
	const cleanDomain = domain.trim().replace(/^@+/, '').toLowerCase();
	if (!cleanDomain || !token) return null;
	return `belege+${token}@${cleanDomain}`;
}

/** Splits an address list header while respecting quoted display names. */
function splitAddressList(header: string): string[] {
	const entries: string[] = [];
	let current = '';
	let inQuotes = false;
	let escaped = false;
	for (const char of header) {
		if (escaped) {
			current += char;
			escaped = false;
			continue;
		}
		if (char === '\\' && inQuotes) {
			current += char;
			escaped = true;
			continue;
		}
		if (char === '"') {
			inQuotes = !inQuotes;
			current += char;
			continue;
		}
		if (char === ',' && !inQuotes) {
			if (current.trim()) entries.push(current.trim());
			current = '';
			continue;
		}
		current += char;
	}
	if (current.trim()) entries.push(current.trim());
	return entries;
}

/**
 * Extracts all unique candidate 40-hex inbox tokens from recipient addresses
 * (`<local>+<token>@domain` or `<token>@domain`), normalized to lower case.
 */
export function extractInboundTokens(
	recipients: string | readonly string[] | null | undefined
): string[] {
	if (!recipients) return [];
	const list = typeof recipients === 'string' ? [recipients] : recipients;
	const found: string[] = [];
	const seen = new Set<string>();
	for (const raw of list) {
		for (const entry of splitAddressList(raw)) {
			const angle = /<([^<>]+)>/.exec(entry);
			const address = (angle ? angle[1] : entry).trim();
			const at = address.lastIndexOf('@');
			if (at <= 0) continue;
			const local = address.slice(0, at).trim();
			const plus = local.lastIndexOf('+');
			const candidate = (plus >= 0 ? local.slice(plus + 1) : local).trim();
			if (!TOKEN_PATTERN.test(candidate)) continue;
			const normalized = candidate.toLowerCase();
			if (!seen.has(normalized)) {
				seen.add(normalized);
				found.push(normalized);
			}
		}
	}
	return found;
}

/** First candidate token extracted from recipient addresses, or undefined. */
export function extractInboundToken(
	recipients: string | readonly string[] | null | undefined
): string | undefined {
	return extractInboundTokens(recipients)[0];
}

/**
 * Strips paths and control characters, forces an extension matching `mimeType` (preserving
 * numeric suffixes such as "Rechnung 15.03" as "Rechnung 15.03.pdf"), and bounds length.
 */
export function sanitizeInboundFilename(raw: string | undefined, mimeType: string): string {
	const cleaned = (raw ?? '')
		.replace(/\p{Cc}/gu, '')
		.split(/[/\\]/)
		.pop()!
		.trim()
		.replace(/^[.\s]+|[.\s]+$/g, '');
	const allowed = ALLOWED_EXTENSIONS[mimeType];
	const canonicalExt = allowed?.[0] ?? '';
	if (!cleaned) return `Beleg${canonicalExt}`;
	if (!allowed) return cleaned.slice(0, MAX_FILENAME_LENGTH).trimEnd();

	const extMatch = /(\.[A-Za-z][A-Za-z0-9]{1,7})$/.exec(cleaned);
	const matchedExt = extMatch?.[1].toLowerCase();
	const ext = matchedExt && allowed.includes(matchedExt) ? matchedExt : canonicalExt;
	const stem = (extMatch ? cleaned.slice(0, -extMatch[1].length) : cleaned).trim();
	const maxStem = Math.max(1, MAX_FILENAME_LENGTH - ext.length);
	const safeStem = stem.slice(0, maxStem).trimEnd();
	return `${safeStem}${ext}`;
}

function normalizeMimeType(declared: string | undefined): string {
	const type = (declared ?? '').toLowerCase().split(';', 1)[0].trim();
	return type === 'image/jpg' ? 'image/jpeg' : type;
}

function extensionOf(filename: string | undefined): string {
	if (!filename) return '';
	const match = /(\.[A-Za-z][A-Za-z0-9]{1,7})$/.exec(filename.trim());
	return match ? match[1].toLowerCase() : '';
}

function resolveAllowedMimeType(
	declared: string | undefined,
	filename: string | undefined
): string | undefined {
	const normalized = normalizeMimeType(declared);
	if (normalized in ALLOWED_EXTENSIONS) return normalized;
	if (!normalized || normalized === 'application/octet-stream') {
		return EXTENSION_MIME_TYPES[extensionOf(filename)];
	}
	return undefined;
}

function isValidXml(bytes: Uint8Array): boolean {
	if (bytes.byteLength > MAX_INBOUND_XML_BYTES) return false;
	try {
		const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes).replace(/^\uFEFF/, '');
		const root = parseXml(text);
		const rootName = root.name.toLowerCase();
		return rootName !== 'html' && rootName !== 'svg';
	} catch {
		return false;
	}
}

function validateAttachment(
	filename: string | undefined,
	declaredMime: string | undefined,
	bytes: Uint8Array | null
): InboundAttachment | null {
	if (!bytes || bytes.byteLength === 0 || bytes.byteLength > MAX_INBOUND_ATTACHMENT_BYTES) {
		return null;
	}
	const mimeType = resolveAllowedMimeType(declaredMime, filename);
	if (!mimeType) return null;
	if (mimeType === 'application/xml' || mimeType === 'text/xml') {
		if (!isValidXml(bytes)) return null;
	} else if (storedMimeType(mimeType, bytes) !== mimeType) {
		return null;
	}
	return {
		filename: sanitizeInboundFilename(filename, mimeType),
		contentType: mimeType,
		bytes
	};
}

function maxBase64Length(maxBytes: number): number {
	return Math.ceil(maxBytes / 3) * 4;
}

function decodeBase64Safe(raw: string, maxCompactLength?: number): Uint8Array | null {
	if (maxCompactLength !== undefined && raw.length > maxCompactLength * 2) return null;
	const compact = /\s/.test(raw) ? raw.replace(/\s+/g, '') : raw;
	if (maxCompactLength !== undefined && compact.length > maxCompactLength) return null;
	if (!compact) return new Uint8Array(0);
	if (!/^[A-Za-z0-9+/]+={0,2}$/.test(compact) || compact.length % 4 === 1) return null;
	const padded =
		compact.length % 4 === 0 ? compact : compact + '='.repeat(4 - (compact.length % 4));
	try {
		return fromBase64(padded);
	} catch {
		return null;
	}
}

function decodeQuotedPrintableBytes(raw: string, maxBytes: number): Uint8Array | null {
	const out = new Uint8Array(Math.min(raw.length, maxBytes));
	let length = 0;
	for (let i = 0; i < raw.length; i += 1) {
		const code = raw.charCodeAt(i);
		if (code === 0x3d) {
			if (raw[i + 1] === '\r' && raw[i + 2] === '\n') {
				i += 2;
				continue;
			}
			if (raw[i + 1] === '\n') {
				i += 1;
				continue;
			}
			if (i + 2 < raw.length) {
				const hex = raw.slice(i + 1, i + 3);
				if (/^[0-9A-Fa-f]{2}$/.test(hex)) {
					if (length >= maxBytes) return null;
					out[length++] = Number.parseInt(hex, 16);
					i += 2;
					continue;
				}
			}
		}
		if (length >= maxBytes) return null;
		out[length++] = code & 0xff;
	}
	return out.subarray(0, length);
}

function bytesToLatin1(bytes: Uint8Array): string {
	let result = '';
	for (let i = 0; i < bytes.length; i += 0x8000) {
		result += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
	}
	return result;
}

function latin1ToBytes(value: string): Uint8Array {
	const out = new Uint8Array(value.length);
	for (let i = 0; i < value.length; i += 1) {
		out[i] = value.charCodeAt(i) & 0xff;
	}
	return out;
}

function decodeCharset(bytes: Uint8Array, charset: string): string {
	try {
		return new TextDecoder(charset).decode(bytes);
	} catch {
		return new TextDecoder('utf-8').decode(bytes);
	}
}

/** Decodes RFC 2047 encoded words (`=?charset?Q|B?...?=`) in MIME headers. */
export function decodeRfc2047(value: string): string {
	// RFC 2047 § 6.2: linear whitespace between adjacent encoded words is ignored.
	const collapsed = value.replace(/(\?=)[ \t]+(?==\?)/g, '$1');
	return collapsed.replace(
		/=\?([^?]+)\?([bBqQ])\?([^?]*)\?=/g,
		(match, charset: string, encoding: string, text: string) => {
			if (encoding.toUpperCase() === 'B') {
				const bytes = decodeBase64Safe(text);
				return bytes ? decodeCharset(bytes, charset) : match;
			}
			const bytes = decodeQuotedPrintableBytes(text.replaceAll('_', ' '), text.length);
			return bytes ? decodeCharset(bytes, charset) : match;
		}
	);
}

function decodePercentBytes(value: string): Uint8Array {
	const out: number[] = [];
	for (let i = 0; i < value.length; i += 1) {
		if (
			value[i] === '%' &&
			i + 2 < value.length &&
			/^[0-9A-Fa-f]{2}$/.test(value.slice(i + 1, i + 3))
		) {
			out.push(Number.parseInt(value.slice(i + 1, i + 3), 16));
			i += 2;
		} else {
			out.push(value.charCodeAt(i) & 0xff);
		}
	}
	return Uint8Array.from(out);
}

function parseHeaderWithParams(raw: string): { value: string; params: Record<string, string> } {
	const segments: string[] = [];
	let current = '';
	let inQuotes = false;
	let escaped = false;
	for (const char of raw) {
		if (escaped) {
			current += char;
			escaped = false;
			continue;
		}
		if (char === '\\' && inQuotes) {
			escaped = true;
			continue;
		}
		if (char === '"') {
			inQuotes = !inQuotes;
			continue;
		}
		if (char === ';' && !inQuotes) {
			segments.push(current.trim());
			current = '';
			continue;
		}
		current += char;
	}
	segments.push(current.trim());

	const value = segments[0]?.trim().toLowerCase() ?? '';
	const plain: Record<string, string> = {};
	const continuations = new Map<string, { index: number; encoded: boolean; text: string }[]>();

	for (const segment of segments.slice(1)) {
		const eq = segment.indexOf('=');
		if (eq <= 0) continue;
		const key = segment.slice(0, eq).trim().toLowerCase();
		const paramValue = segment.slice(eq + 1).trim();
		const contMatch = /^([a-z0-9-]+)\*(\d+)(\*?)$/.exec(key);
		if (contMatch) {
			const [, base, indexStr, star] = contMatch;
			const list = continuations.get(base) ?? [];
			list.push({ index: Number(indexStr), encoded: star === '*', text: paramValue });
			continuations.set(base, list);
		} else if (key.endsWith('*')) {
			const base = key.slice(0, -1);
			const extMatch = /^([^']*)'[^']*'(.*)$/.exec(paramValue);
			plain[base] = extMatch
				? decodeCharset(decodePercentBytes(extMatch[2]), extMatch[1] || 'utf-8')
				: decodeRfc2047(paramValue);
		} else if (!(key in plain)) {
			plain[key] = decodeRfc2047(paramValue);
		}
	}

	for (const [base, parts] of continuations) {
		parts.sort((a, b) => a.index - b.index);
		let charset = 'utf-8';
		const joined = parts
			.map((part, idx) => {
				if (idx === 0 && part.encoded) {
					const extMatch = /^([^']*)'[^']*'(.*)$/.exec(part.text);
					if (extMatch) {
						if (extMatch[1]) charset = extMatch[1];
						return extMatch[2];
					}
				}
				return part.text;
			})
			.join('');
		const hasEncoded = parts.some((part) => part.encoded);
		plain[base] = hasEncoded ? decodeCharset(decodePercentBytes(joined), charset) : joined;
	}

	return { value, params: plain };
}

function splitHeaderBody(raw: string): { headers: Map<string, string[]>; body: string } {
	let separatorIndex = raw.indexOf('\r\n\r\n');
	let separatorLength = 4;
	const lfIndex = raw.indexOf('\n\n');
	if (lfIndex >= 0 && (separatorIndex < 0 || lfIndex < separatorIndex)) {
		separatorIndex = lfIndex;
		separatorLength = 2;
	}
	const headerBlock = separatorIndex >= 0 ? raw.slice(0, separatorIndex) : raw;
	const body = separatorIndex >= 0 ? raw.slice(separatorIndex + separatorLength) : '';
	const unfolded = headerBlock.replace(/\r?\n[ \t]+/g, ' ');
	const headers = new Map<string, string[]>();
	for (const line of unfolded.split(/\r?\n/)) {
		const colon = line.indexOf(':');
		if (colon <= 0) continue;
		const key = line.slice(0, colon).trim().toLowerCase();
		const value = line.slice(colon + 1).trim();
		const existing = headers.get(key);
		if (existing) existing.push(value);
		else headers.set(key, [value]);
	}
	return { headers, body };
}

function splitMultipart(body: string, boundary: string): string[] {
	const delimiter = `--${boundary}`;
	const parts: string[] = [];
	let index = body.indexOf(delimiter);
	while (index >= 0) {
		const afterDelimiter = index + delimiter.length;
		// Closing boundary `--boundary--` ends the multipart body.
		if (body.slice(afterDelimiter, afterDelimiter + 2) === '--') break;
		let start = afterDelimiter;
		if (body.slice(start, start + 2) === '\r\n') start += 2;
		else if (body[start] === '\n') start += 1;
		else {
			index = body.indexOf(delimiter, afterDelimiter);
			continue;
		}
		const next = body.indexOf(`\n${delimiter}`, start);
		if (next < 0) break;
		const end = next > start && body[next - 1] === '\r' ? next - 1 : next;
		parts.push(body.slice(start, end));
		index = next + 1;
	}
	return parts;
}

function decodeBody(
	rawBody: string,
	transferEncoding: string,
	maxBytes: number
): Uint8Array | null {
	const encoding = transferEncoding.trim().toLowerCase();
	if (encoding === 'base64') return decodeBase64Safe(rawBody, maxBase64Length(maxBytes));
	if (rawBody.length > maxBytes * 2) return null;
	if (encoding === 'quoted-printable') return decodeQuotedPrintableBytes(rawBody, maxBytes);
	return rawBody.length > maxBytes ? null : latin1ToBytes(rawBody);
}

type ParseState = {
	explicit: InboundAttachment[];
	inlineImages: InboundAttachment[];
	skipped: number;
	partsSeen: number;
};

/**
 * Prioritizes explicit attachments (plus PDF/XML parts) over inline images so signature logos
 * never crowd out real invoices.
 */
function finalizeAttachments(
	explicit: InboundAttachment[],
	inlineImages: InboundAttachment[],
	initialSkipped: number
): { attachments: InboundAttachment[]; skipped: number } {
	if (explicit.length > 0) {
		const kept = explicit.slice(0, MAX_INBOUND_ATTACHMENTS);
		return {
			attachments: kept,
			skipped: initialSkipped + (explicit.length - kept.length) + inlineImages.length
		};
	}
	const largeInline = inlineImages.filter(
		(item) => item.bytes.byteLength >= MIN_INLINE_IMAGE_BYTES
	);
	const kept = largeInline.slice(0, MAX_INBOUND_ATTACHMENTS);
	return {
		attachments: kept,
		skipped: initialSkipped + (inlineImages.length - kept.length)
	};
}

function isDocumentType(mimeType: string | undefined): boolean {
	return (
		mimeType === 'application/pdf' || mimeType === 'application/xml' || mimeType === 'text/xml'
	);
}

function parseMimeEntity(raw: string, state: ParseState, depth: number, inRelated: boolean): void {
	if (depth > MAX_MIME_DEPTH || state.partsSeen >= MAX_MIME_PARTS) return;
	state.partsSeen += 1;

	const { headers, body } = splitHeaderBody(raw);
	const contentType = parseHeaderWithParams(headers.get('content-type')?.[0] ?? 'text/plain');
	const disposition = parseHeaderWithParams(headers.get('content-disposition')?.[0] ?? '');
	const encoding = headers.get('content-transfer-encoding')?.[0] ?? '7bit';

	if (contentType.value.startsWith('multipart/') && contentType.params.boundary) {
		const related = inRelated || contentType.value === 'multipart/related';
		for (const part of splitMultipart(body, contentType.params.boundary)) {
			if (state.partsSeen >= MAX_MIME_PARTS) break;
			parseMimeEntity(part, state, depth + 1, related);
		}
		return;
	}

	if (contentType.value === 'message/rfc822') {
		const nested = decodeBody(body, encoding, MAX_INBOUND_EMAIL_BYTES);
		if (nested) parseMimeEntity(bytesToLatin1(nested), state, depth + 1, false);
		else state.skipped += 1;
		return;
	}

	const filename = disposition.params.filename ?? contentType.params.name;
	const resolvedType = resolveAllowedMimeType(contentType.value, filename);
	const isExplicit = disposition.value === 'attachment' || isDocumentType(resolvedType);
	const isInline =
		!isExplicit && (disposition.value === 'inline' || inRelated || headers.has('content-id'));

	// Skip ordinary message text/HTML bodies unless explicitly attached with a filename.
	if (
		!isExplicit &&
		!filename &&
		(contentType.value === 'text/plain' || contentType.value === 'text/html')
	) {
		return;
	}
	if (!isExplicit && !isInline && !filename) return;

	const bytes = decodeBody(body, encoding, MAX_INBOUND_ATTACHMENT_BYTES);
	const validated = validateAttachment(filename, contentType.value, bytes);
	if (!validated) {
		state.skipped += 1;
		return;
	}
	if (isInline && validated.contentType.startsWith('image/')) {
		state.inlineImages.push(validated);
	} else {
		state.explicit.push(validated);
	}
}

/**
 * Parses a raw RFC-2822 / MIME email into recipient addresses and validated document attachments.
 * Body text is discarded immediately.
 */
export function parseInboundMime(raw: Uint8Array | string): ParsedInboundEmail {
	const latin1 =
		typeof raw === 'string' ? bytesToLatin1(new TextEncoder().encode(raw)) : bytesToLatin1(raw);
	const { headers } = splitHeaderBody(latin1);
	const recipientHeaders = [
		...(headers.get('delivered-to') ?? []),
		...(headers.get('x-original-to') ?? []),
		...(headers.get('to') ?? []),
		...(headers.get('cc') ?? [])
	].map(decodeRfc2047);

	const state: ParseState = { explicit: [], inlineImages: [], skipped: 0, partsSeen: 0 };
	parseMimeEntity(latin1, state, 0, false);
	const { attachments, skipped } = finalizeAttachments(
		state.explicit,
		state.inlineImages,
		state.skipped
	);
	return { to: recipientHeaders, attachments, skipped };
}

/**
 * Parses a structured JSON webhook payload:
 * `{ to: string | string[], subject?: string, attachments?: [{ filename, contentType, contentBase64, inline?, contentId? }] }`.
 */
export function parseInboundJsonPayload(input: unknown): ParsedInboundEmail | null {
	if (!input || typeof input !== 'object' || Array.isArray(input)) return null;
	const record = input as Record<string, unknown>;
	const rawTo = record.to;
	const to =
		typeof rawTo === 'string'
			? [rawTo]
			: Array.isArray(rawTo) && rawTo.every((entry) => typeof entry === 'string')
				? rawTo
				: null;
	if (!to || to.length === 0) return null;

	const rawAttachments = record.attachments ?? [];
	if (!Array.isArray(rawAttachments)) return null;

	const capped = rawAttachments.slice(0, MAX_JSON_ATTACHMENTS);
	let initialSkipped = rawAttachments.length - capped.length;
	const explicit: InboundAttachment[] = [];
	const inlineImages: InboundAttachment[] = [];

	for (const entry of capped) {
		if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
			initialSkipped += 1;
			continue;
		}
		const item = entry as Record<string, unknown>;
		const contentBase64 = typeof item.contentBase64 === 'string' ? item.contentBase64 : null;
		if (!contentBase64) {
			initialSkipped += 1;
			continue;
		}
		const filename = typeof item.filename === 'string' ? item.filename : undefined;
		const contentType = typeof item.contentType === 'string' ? item.contentType : undefined;
		const resolvedType = resolveAllowedMimeType(contentType, filename);
		const isInline =
			!isDocumentType(resolvedType) &&
			(item.inline === true ||
				(typeof item.disposition === 'string' && item.disposition.toLowerCase() === 'inline') ||
				(typeof item.contentId === 'string' && item.contentId.trim().length > 0));
		const bytes = decodeBase64Safe(contentBase64, maxBase64Length(MAX_INBOUND_ATTACHMENT_BYTES));
		const validated = validateAttachment(filename, contentType, bytes);
		if (!validated) {
			initialSkipped += 1;
			continue;
		}
		if (isInline && validated.contentType.startsWith('image/')) {
			inlineImages.push(validated);
		} else {
			explicit.push(validated);
		}
	}

	const { attachments, skipped } = finalizeAttachments(explicit, inlineImages, initialSkipped);
	return { to, attachments, skipped };
}
