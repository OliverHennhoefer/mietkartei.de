import {
	documentLinkKeys,
	MAX_DOCUMENT_CATEGORY,
	MAX_DOCUMENT_ITEMS,
	MAX_DOCUMENT_PAGE_CHARS,
	MAX_DOCUMENT_TEXT_PAGES,
	MAX_EXTRACTED_PAGES_JSON_BYTES,
	validDocumentCategory,
	type ExtractedDocumentPage
} from '../domain/documents';
import {
	MAX_ACCOUNT_DOCUMENT_BYTES,
	MAX_ACCOUNT_DOCUMENTS,
	MAX_DOCUMENT_BYTES,
	MAX_DOCUMENT_NAME,
	type DocumentError,
	type DocumentFilter,
	type DocumentLinks
} from '../server/documents';
import { formId, FormParser, type ParseResult } from './fields';

// Parses the upload form of /dokumente and the lease's Dokumente tab, the filter of the list
// and the id a delete button sends. The limit is the one the server module enforces.

export type DocumentUploadInput = {
	file: File;
	/** The name shown in lists and used as the file name of the download. */
	name: string;
	category: string | null;
	propertyId: string | null;
	leaseId: string | null;
	tenantId: string | null;
};

const MAX_MEGABYTES = Math.round(MAX_DOCUMENT_BYTES / 1024 / 1024);

/** Only an explicitly empty field clears a category. Older assignment forms omit it. */
export function parseDocumentCategory(form: FormData) {
	const entry = form.get('category');
	if (entry === null) return { ok: true, category: undefined } as const;
	if (typeof entry === 'string') {
		const category = entry.trim() || null;
		if (!category || validDocumentCategory(category)) return { ok: true, category } as const;
	}
	return {
		ok: false,
		message: `Gib die Dokumentart in einer Zeile mit höchstens ${MAX_DOCUMENT_CATEGORY} Zeichen ein.`
	} as const;
}

export function parseDocumentUpload(form: FormData): ParseResult<DocumentUploadInput> {
	const parser = new FormParser<DocumentUploadInput>(form);
	const chosen = form.get('file');
	let file: File | null = null;
	if (chosen instanceof File && chosen.name && chosen.size === 0) {
		// A chosen file without content; fields.file() would call it "not chosen".
		parser.fail('file', 'Die Datei ist leer.');
	} else {
		file = parser.file('file', { required: true, maxBytes: MAX_DOCUMENT_BYTES });
	}
	const name = documentName(parser.optionalText('name', MAX_DOCUMENT_NAME), file?.name ?? '');
	const result = parseDocumentCategory(form);
	if (!result.ok) parser.fail('category', result.message);
	const category = parser.raw('category') || null;
	const propertyId = parser.id('propertyId', { required: false });
	const leaseId = parser.id('leaseId', { required: false });
	const tenantId = parser.id('tenantId', { required: false });
	return parser.result(() => ({
		file: file as File,
		name,
		category,
		propertyId,
		leaseId,
		tenantId
	}));
}

/**
 * The typed name, or the file name when none was typed. A typed name without the file's
 * extension gets it, so the download keeps opening with the right program. A name longer
 * than MAX_DOCUMENT_NAME is shortened before its extension, which stays.
 */
export function documentName(typed: string | null, fileName: string): string {
	const file = fileName.trim();
	let name = typed ?? file;
	let extension = /\.[A-Za-z0-9]{1,8}$/.exec(file)?.[0] ?? '';
	if (extension && name.toLowerCase().endsWith(extension.toLowerCase())) {
		// Keep the extension as it is written in the name.
		extension = name.slice(-extension.length);
		name = name.slice(0, -extension.length);
	}
	return `${name.slice(0, MAX_DOCUMENT_NAME - extension.length).trimEnd()}${extension}`;
}

const errorMessages: Record<
	DocumentError | 'property-locked' | 'draft-locked' | 'signature-locked',
	string
> = {
	'too-large': `Die Datei ist zu groß (höchstens ${MAX_MEGABYTES} MB).`,
	empty: 'Die Datei ist leer.',
	'unknown-link': 'Die gewählte Verknüpfung gibt es nicht mehr.',
	'property-locked': 'Wartungsverträge und Prüfprotokolle bleiben bei ihrem Objekt.',
	'draft-locked':
		'Diese Rechnung liegt im Belegeingang. Bitte prüfe oder entferne sie zuerst dort.',
	'signature-locked':
		'Digitale Unterschriften werden direkt am Übergabeprotokoll verwaltet und können hier nicht hochgeladen oder geändert werden.',
	quota: `Der Speicher dieses Kontos ist voll (höchstens ${Math.round(MAX_ACCOUNT_DOCUMENT_BYTES / 1024 / 1024 / 1024)} GB oder ${MAX_ACCOUNT_DOCUMENTS.toLocaleString('de-DE')} Dokumente). Lösche Dokumente, die du nicht mehr brauchst.`
};

/** The German sentence for a refusal of storeDocument or updateDocumentLinks. */
export function documentErrorMessage(
	reason: DocumentError | 'property-locked' | 'draft-locked' | 'signature-locked'
): string {
	return errorMessages[reason];
}

/** An id of a form or query, or undefined when it is empty or overlong. */
function idOf(value: FormDataEntryValue | null): string | undefined {
	const id = typeof value === 'string' ? value.trim() : '';
	return id && id.length <= 64 ? id : undefined;
}

/**
 * The filter of /dokumente from its query parameters; empty or overlong values are ignored.
 * `unassigned=1` shows the inbox: documents linked to nothing yet.
 */
export function parseDocumentFilter(params: URLSearchParams): DocumentFilter {
	const filter: DocumentFilter = {};
	for (const key of documentLinkKeys) {
		const value = idOf(params.get(key));
		if (value) filter[key] = value;
	}
	if (params.get('unassigned') === '1') filter.unassigned = true;
	return filter;
}

export function parseDocumentItems(form: FormData) {
	const ids = form
		.getAll('costItemId')
		.filter((value) => value !== '')
		.map(idOf);
	if (ids.length > MAX_DOCUMENT_ITEMS || ids.some((id) => !id) || new Set(ids).size !== ids.length)
		return undefined;
	return ids as string[];
}

/** The links the assign dialog sends; a select left at "Keine Verknüpfung" clears its link. */
export function parseDocumentLinks(form: FormData): Omit<DocumentLinks, 'taskId' | 'equipmentId'> {
	return Object.fromEntries(
		documentLinkKeys
			.filter((key) => key !== 'costItemId')
			.map((key) => [key, idOf(form.get(key)) ?? null])
	);
}

/** The `documentId` a delete button sends, or undefined when it is missing or malformed. */
export function parseDocumentId(form: FormData): string | undefined {
	return formId(form, 'documentId') ?? undefined;
}

/**
 * Parses optional client-extracted PDF pages submitted as JSON from the upload form. Invalid or
 * oversized payloads are silently ignored so the server-side extractor runs as fallback.
 */
export function parseExtractedPages(form: FormData): ExtractedDocumentPage[] | undefined {
	const raw = form.get('extractedPages');
	if (typeof raw !== 'string' || !raw.trim() || raw.length > MAX_EXTRACTED_PAGES_JSON_BYTES) {
		return undefined;
	}
	try {
		const parsed: unknown = JSON.parse(raw);
		if (!Array.isArray(parsed)) return undefined;
		const pages: ExtractedDocumentPage[] = [];
		for (const item of parsed) {
			if (pages.length >= MAX_DOCUMENT_TEXT_PAGES) break;
			if (!item || typeof item !== 'object') continue;
			const { page, content } = item as { page?: unknown; content?: unknown };
			if (
				typeof page !== 'number' ||
				!Number.isInteger(page) ||
				page < 1 ||
				page > MAX_DOCUMENT_TEXT_PAGES ||
				typeof content !== 'string'
			) {
				continue;
			}
			const trimmed = content.slice(0, MAX_DOCUMENT_PAGE_CHARS).trim();
			if (trimmed) pages.push({ page, content: trimmed });
		}
		return pages.length > 0 ? pages : undefined;
	} catch {
		return undefined;
	}
}
