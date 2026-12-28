import { PAPERLESS_ALLOWED_URLS } from '$app/env/private';
import { MAX_DOCUMENT_BYTES } from '../documents';
import { readBytesLimited } from '../limited-response';

export type Connection = { baseUrl: string; token: string; signal?: AbortSignal };
export type Tag = { id: number; name: string };

export class PaperlessError extends Error {}

function normalize(value: string) {
	try {
		const url = new URL(value);
		if (
			!['https:', 'http:'].includes(url.protocol) ||
			url.username ||
			url.password ||
			url.search ||
			url.hash ||
			url.href.includes('?') ||
			url.href.includes('#')
		)
			return;
		return url.href.replace(/\/+$/, '');
	} catch {
		return undefined;
	}
}

/** An operator may allow a private Docker service. A user cannot choose an arbitrary host or path. */
export function allowedBases() {
	return PAPERLESS_ALLOWED_URLS.split(',')
		.map(normalize)
		.filter((url): url is string => !!url);
}

export function trustedBase(value: string) {
	const base = normalize(value);
	if (!base || !allowedBases().includes(base))
		throw new PaperlessError('Diese Paperless-Adresse ist auf der Instanz nicht freigegeben.');
	return base;
}

const INVALID = 'Paperless hat eine unerwartete Antwort geliefert.';
const UNAVAILABLE = 'Paperless ist nicht erreichbar. Prüfe Adresse und Verbindung.';
const PAGE_SIZE = 10;

/** Construct paths here, never from next/download links. Never forward a token on redirects. */
async function request(connection: Connection, path: string, pdf = false) {
	const url = trustedBase(connection.baseUrl) + '/api/' + path;
	try {
		const timeout = AbortSignal.timeout(10000);
		const response = await fetch(url, {
			headers: {
				authorization: 'Token ' + connection.token,
				// The API negotiates its renderer before returning the file. Check the PDF signature below.
				accept: pdf ? '*/*' : 'application/json'
			},
			redirect: 'error',
			signal: connection.signal ? AbortSignal.any([connection.signal, timeout]) : timeout
		});
		if (response.status !== 200) {
			await response.body?.cancel().catch(() => {});
			throw new PaperlessError(
				[401, 403].includes(response.status)
					? 'Paperless hat den Zugriff verweigert. Prüfe das Token und seine Rechte.'
					: UNAVAILABLE
			);
		}
		const bytes = await readBytesLimited(response, pdf ? MAX_DOCUMENT_BYTES : 1024 * 1024);
		if (!bytes)
			throw new PaperlessError(
				pdf ? 'Die Datei ist größer als 10 MB.' : 'Die Antwort von Paperless ist zu groß.'
			);
		return bytes;
	} catch (cause) {
		// Network exceptions and upstream response bodies must not reach pages or logs.
		if (cause instanceof PaperlessError) throw cause;
		throw new PaperlessError(UNAVAILABLE);
	}
}

function record(value: unknown): value is Record<string, unknown> {
	return !!value && typeof value === 'object' && !Array.isArray(value);
}

function positiveId(value: unknown): value is number {
	return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

async function list(connection: Connection, path: string, limit: number) {
	const bytes = await request(connection, path);
	let body: unknown;
	try {
		body = JSON.parse(new TextDecoder().decode(bytes));
	} catch {
		throw new PaperlessError(INVALID);
	}
	if (
		!record(body) ||
		!Array.isArray(body.results) ||
		body.results.length > limit ||
		!body.results.every(record) ||
		(body.next != null && typeof body.next !== 'string')
	)
		throw new PaperlessError(INVALID);
	return { results: body.results, more: !!body.next };
}

export async function listTags(connection: Connection) {
	const tags: Tag[] = [];
	const seen = new Set<number>();
	for (let page = 1; page <= 10; page++) {
		const { results, more } = await list(
			connection,
			`tags/?page_size=100&page=${page}&ordering=id`,
			100
		);
		for (const tag of results) {
			if (
				!positiveId(tag.id) ||
				seen.has(tag.id) ||
				typeof tag.name !== 'string' ||
				!tag.name.trim()
			)
				throw new PaperlessError(INVALID);
			seen.add(tag.id);
			tags.push({ id: tag.id, name: tag.name });
		}
		if (!more) return tags.sort((a, b) => a.name.localeCompare(b.name, 'de'));
	}
	throw new PaperlessError(
		'Die Tag-Liste ist zu lang. Beschränke die sichtbaren Tags des Paperless-Benutzers.'
	);
}

export async function taggedDocuments(connection: Connection, tagId: number, page: number) {
	if (!positiveId(tagId) || !positiveId(page))
		throw new PaperlessError('Wähle ein Tag und eine gültige Seite.');
	const { results, more } = await list(
		connection,
		// Omit the full OCR text from the bounded metadata response.
		`documents/?tags__id__all=${tagId}&fields=id,title,tags&ordering=id&page_size=${PAGE_SIZE}&page=${page}`,
		PAGE_SIZE
	);
	const rows = results.map((row) => {
		if (
			!positiveId(row.id) ||
			typeof row.title !== 'string' ||
			!Array.isArray(row.tags) ||
			!row.tags.includes(tagId)
		)
			throw new PaperlessError(INVALID);
		return { id: row.id, title: row.title.trim() };
	});
	return { rows, more };
}

export async function downloadPdf(connection: Connection, id: number) {
	const bytes = await request(connection, `documents/${id}/download/`, true);
	if (new TextDecoder().decode(bytes.subarray(0, 5)) !== '%PDF-')
		throw new PaperlessError('Kein PDF verfügbar.');
	return bytes;
}
