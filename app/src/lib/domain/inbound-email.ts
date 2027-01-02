import { fromBase64 } from '../encoding';
import { storedMimeType } from './documents';

// Pure, dual-runtime parser for inbound receipt emails (E-Mail-Belegeingang).
// Uses only standard Web APIs so it runs identically on Node.js and Cloudflare Workers.
// Email body text is intentionally never retained or returned.

export const MAX_INBOUND_EMAIL_BYTES = 20 * 1024 * 1024;
export const MAX_INBOUND_ATTACHMENTS = 10;
export const MAX_INBOUND_ATTACHMENT_BYTES = 10 * 1024 * 1024;
export const MIN_INLINE_IMAGE_BYTES = 4 * 1024;
const MAX_FILENAME_LENGTH = 200;
const MAX_MIME_DEPTH = 6;

const ALLOWED_MIME_TYPES = new Set([
	'application/pdf',
	'image/jpeg',
	'image/png',
	'image/webp',
	'application/xml',
	'text/xml'
]);

const EXTENSION_MIME_TYPES: Record<string, string> = {
	'.pdf': 'application/pdf',
	'.jpg': 'image/jpeg',
	'.jpeg': 'image/jpeg',
	'.png': 'image/png',
	'.webp': 'image/webp',
	'.xml': 'application/xml'
};

const DEFAULT_EXTENSIONS: Record<string, string> = {
	'application/pdf': '.pdf',
	'image/jpeg': '.jpg',
	'image/png': '.png',
	'image/webp': '.webp',
	'application/xml': '.xml',
	'text/xml': '.xml'
};

const TOKEN_PATTERN = /^[\w-]{20,100}$/;

export type InboundAttachment = {
	filename: string;
	contentType: string;
	bytes: Uint8Array;
};

export type ParsedInboundEmail = {
	/** Recipient email addresses or header values inspected for the inbox token. */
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
 * Extracts the secret inbox token from recipient addresses (`<local>+<token>@domain` or
 * `<token>@domain`), normalized to lower case for SMTP case-insensitivity.
 */
export function extractInboundToken(
	recipients: string | readonly string[] | null | undefined
): string | undefined {
	if (!recipients) return undefined;
	const list = typeof recipients === 'string' ? [recipients] : recipients;
	for (const raw of list) {
		for (const entry of splitAddressList(raw)) {
			const angle = /<([^<>]+)>/.exec(entry);
			const address = (angle ? angle[1] : entry).trim();
			const at = address.lastIndexOf('@');
			if (at <= 0) continue;
			const local = address.slice(0, at).trim();
			const plus = local.lastIndexOf('+');
			const candidate = (plus >= 0 ? local.slice(plus + 1) : local).trim();
			if (TOKEN_PATTERN.test(candidate)) return candidate.toLowerCase();
		}
	}
	return undefined;
}

/** Strips paths and control characters and ensures a bounded name with an appropriate extension. */
export function sanitizeInboundFilename(raw: string | undefined, mimeType: string): string {
	const cleaned = (raw ?? '')
		.replace(/\p{Cc}/gu, '')
		.split(/[/\\]/)
		.pop()!
		.trim()
		.replace(/^[.\s]+|[.\s]+$/g, '');
	const fallbackExt = DEFAULT_EXTENSIONS[mimeType] ?? '';
	if (!cleaned) return `Beleg${fallbackExt}`;
	const extMatch = /(\.[A-Za-z0-9]{1,8})$/.exec(cleaned);
	const ext = extMatch ? extMatch[1] : fallbackExt;
	const stem = (extMatch ? cleaned.slice(0, -extMatch[1].length) : cleaned).trim();
	const maxStem = Math.max(1, MAX_FILENAME_LENGTH - ext.length);
	const safeStem = (stem || 'Beleg').slice(0, maxStem).trimEnd();
	return `${safeStem}${ext}`;
}

function normalizeMimeType(declared: string | undefined): string {
	const type = (declared ?? '').toLowerCase().split(';', 1)[0].trim();
	return type === 'image/jpg' ? 'image/jpeg' : type;
}

function extensionOf(filename: string | undefined): string {
	if (!filename) return '';
	const match = /(\.[A-Za-z0-9]{1,8})$/.exec(filename.trim());
	return match ? match[1].toLowerCase() : '';
}

function resolveAllowedMimeType(
	declared: string | undefined,
	filename: string | undefined
): string | undefined {
	const normalized = normalizeMimeType(declared);
	if (ALLOWED_MIME_TYPES.has(normalized)) return normalized;
	if (!normalized || normalized === 'application/octet-stream') {
		return EXTENSION_MIME_TYPES[extensionOf(filename)];
	}
	return undefined;
}

function isValidXml(bytes: Uint8Array): boolean {
	try {
		const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
		return text
			.replace(/^\uFEFF/, '')
			.trimStart()
			.startsWith('<');
	} catch {
		return false;
	}
}

function validateAttachment(
	filename: string | undefined,
	declaredMime: string | undefined,
	bytes: Uint8Array | null,
	isInline: boolean
): InboundAttachment | null {
	if (!bytes || bytes.byteLength === 0 || bytes.byteLength > MAX_INBOUND_ATTACHMENT_BYTES) {
		return null;
	}
	const mimeType = resolveAllowedMimeType(declaredMime, filename);
	if (!mimeType) return null;
	if (isInline && mimeType.startsWith('image/') && bytes.byteLength < MIN_INLINE_IMAGE_BYTES) {
		return null;
	}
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

const MAX_BASE64_COMPACT_LENGTH = Math.ceil(MAX_INBOUND_ATTACHMENT_BYTES / 3) * 4;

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

function decodeQuotedPrintableBytes(raw: string): Uint8Array {
	const unfolded = raw.replace(/=\r?\n/g, '');
	const out: number[] = [];
	for (let i = 0; i < unfolded.length; i += 1) {
		const code = unfolded.charCodeAt(i);
		if (code === 0x3d && i + 2 < unfolded.length) {
			const hex = unfolded.slice(i + 1, i + 3);
			if (/^[0-9A-Fa-f]{2}$/.test(hex)) {
				out.push(Number.parseInt(hex, 16));
				i += 2;
				continue;
			}
		}
		out.push(code & 0xff);
	}
	return Uint8Array.from(out);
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
			const bytes = decodeQuotedPrintableBytes(text.replaceAll('_', ' '));
			return decodeCharset(bytes, charset);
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

function decodeBody(rawBody: string, transferEncoding: string): Uint8Array | null {
	const encoding = transferEncoding.trim().toLowerCase();
	if (encoding === 'base64') return decodeBase64Safe(rawBody, MAX_BASE64_COMPACT_LENGTH);
	if (encoding === 'quoted-printable') return decodeQuotedPrintableBytes(rawBody);
	return latin1ToBytes(rawBody);
}

function parseMimeEntity(
	raw: string,
	state: { attachments: InboundAttachment[]; skipped: number },
	depth: number
): void {
	if (depth > MAX_MIME_DEPTH) return;
	const { headers, body } = splitHeaderBody(raw);
	const contentType = parseHeaderWithParams(headers.get('content-type')?.[0] ?? 'text/plain');
	const disposition = parseHeaderWithParams(headers.get('content-disposition')?.[0] ?? '');

	if (contentType.value.startsWith('multipart/') && contentType.params.boundary) {
		for (const part of splitMultipart(body, contentType.params.boundary)) {
			parseMimeEntity(part, state, depth + 1);
		}
		return;
	}

	const filename = disposition.params.filename ?? contentType.params.name;
	const isExplicitAttachment = disposition.value === 'attachment';
	const isInline =
		!isExplicitAttachment && (disposition.value === 'inline' || headers.has('content-id'));

	// Skip ordinary message text/HTML bodies unless explicitly attached with a filename.
	if (
		!isExplicitAttachment &&
		!filename &&
		(contentType.value === 'text/plain' || contentType.value === 'text/html')
	) {
		return;
	}
	if (!isExplicitAttachment && !isInline && !filename) return;

	if (state.attachments.length >= MAX_INBOUND_ATTACHMENTS) {
		state.skipped += 1;
		return;
	}

	const encoding = headers.get('content-transfer-encoding')?.[0] ?? '7bit';
	const bytes = decodeBody(body, encoding);
	const validated = validateAttachment(filename, contentType.value, bytes, isInline);
	if (validated) state.attachments.push(validated);
	else state.skipped += 1;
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
		...(headers.get('to') ?? []),
		...(headers.get('delivered-to') ?? []),
		...(headers.get('x-original-to') ?? [])
	].map(decodeRfc2047);

	const state: { attachments: InboundAttachment[]; skipped: number } = {
		attachments: [],
		skipped: 0
	};
	parseMimeEntity(latin1, state, 0);
	return { to: recipientHeaders, attachments: state.attachments, skipped: state.skipped };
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

	const attachments: InboundAttachment[] = [];
	let skipped = 0;

	for (const entry of rawAttachments) {
		if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
			skipped += 1;
			continue;
		}
		if (attachments.length >= MAX_INBOUND_ATTACHMENTS) {
			skipped += 1;
			continue;
		}
		const item = entry as Record<string, unknown>;
		const contentBase64 = typeof item.contentBase64 === 'string' ? item.contentBase64 : null;
		if (!contentBase64) {
			skipped += 1;
			continue;
		}
		const filename = typeof item.filename === 'string' ? item.filename : undefined;
		const contentType = typeof item.contentType === 'string' ? item.contentType : undefined;
		const isInline =
			item.inline === true ||
			(typeof item.disposition === 'string' && item.disposition.toLowerCase() === 'inline') ||
			(typeof item.contentId === 'string' && item.contentId.trim().length > 0);
		const bytes = decodeBase64Safe(contentBase64, MAX_BASE64_COMPACT_LENGTH);
		const validated = validateAttachment(filename, contentType, bytes, isInline);
		if (validated) attachments.push(validated);
		else skipped += 1;
	}

	return { to, attachments, skipped };
}
