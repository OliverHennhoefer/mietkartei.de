// Pure helpers of the documents feature (Dokumente): the size and type shown in lists, the
// Content-Disposition header of the download route, and the texts of a document's links.

const oneDecimal = new Intl.NumberFormat('de-DE', { maximumFractionDigits: 1 });

export const MAX_DOCUMENT_CATEGORY = 60;
export const MAX_DOCUMENT_TEXT_PAGES = 100;
export const MAX_DOCUMENT_PAGE_CHARS = 20_000;
/** Cap serialized client-extracted pages well below BODY_SIZE_LIMIT (12 MiB) alongside a 10 MiB PDF. */
export const MAX_CLIENT_EXTRACTED_PAGES_BYTES = 512 * 1024;
export const MAX_EXTRACTED_PAGES_JSON_BYTES = 1024 * 1024;

export type ExtractedDocumentPage = { page: number; content: string };

/** Categories are short, single-line labels. An empty field is stored as null. */
export function validDocumentCategory(value: string) {
	return (
		value.length > 0 &&
		value.length <= MAX_DOCUMENT_CATEGORY &&
		value === value.trim() &&
		!/\p{Cc}/u.test(value)
	);
}

/** `1536` → `1,5 KB`: bytes below 1 KB, kilobytes below 1 MB, else megabytes, one decimal. */
export function formatFileSize(bytes: number): string {
	if (bytes < 1024) return `${bytes}\u00a0B`;
	const kilobytes = bytes / 1024;
	if (kilobytes < 1024) return `${oneDecimal.format(kilobytes)}\u00a0KB`;
	return `${oneDecimal.format(kilobytes / 1024)}\u00a0MB`;
}

const typeLabels: [RegExp, string][] = [
	[/^application\/pdf$/, 'PDF'],
	[/^image\//, 'Bild'],
	[/^text\/plain$/, 'Text'],
	[/^text\/csv$/, 'CSV'],
	[
		/^application\/(msword|vnd\.openxmlformats-officedocument\.wordprocessingml|vnd\.oasis\.opendocument\.text)/,
		'Textdokument'
	],
	[
		/^application\/(vnd\.ms-excel|vnd\.openxmlformats-officedocument\.spreadsheetml|vnd\.oasis\.opendocument\.spreadsheet)/,
		'Tabelle'
	],
	[/^application\/(zip|x-zip-compressed)$/, 'ZIP'],
	[/^(message\/rfc822|application\/vnd\.ms-outlook)$/, 'E-Mail']
];

/** A short German word for the file type, `Datei` when the type is not a known one. */
export function documentTypeLabel(mimeType: string): string {
	const type = mimeType.toLowerCase().split(';')[0].trim();
	const match = typeLabels.find(([pattern]) => pattern.test(type));
	return match ? match[1] : 'Datei';
}

const inlineTypes = new Set([
	'application/pdf',
	'image/png',
	'image/jpeg',
	'image/gif',
	'image/webp'
]);

/** Whether the browser may show the file instead of saving it: PDFs and common images only. */
export function canInline(mimeType: string): boolean {
	return inlineTypes.has(mimeType.toLowerCase().split(';')[0].trim());
}

// The first bytes each inline type starts with; null is any byte. WebP is RIFF....WEBP.
const signatures: Record<string, (number | null)[][]> = {
	'application/pdf': [[0x25, 0x50, 0x44, 0x46, 0x2d]],
	'image/png': [[0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]],
	'image/jpeg': [[0xff, 0xd8, 0xff]],
	'image/gif': [
		[0x47, 0x49, 0x46, 0x38, 0x37, 0x61],
		[0x47, 0x49, 0x46, 0x38, 0x39, 0x61]
	],
	'image/webp': [[0x52, 0x49, 0x46, 0x46, null, null, null, null, 0x57, 0x45, 0x42, 0x50]]
};

/**
 * The type a document is stored and served with. The browser sends the type it guesses from
 * the file name, so a type the browser may show inline is kept only when the bytes start like
 * such a file; otherwise the document is stored as `application/octet-stream` and only ever
 * downloaded.
 */
export function storedMimeType(declared: string, bytes: Uint8Array): string {
	const type = declared.toLowerCase().split(';')[0].trim();
	if (!type) return 'application/octet-stream';
	const candidates = signatures[type];
	if (!candidates) return type;
	const matches = candidates.some(
		(signature) =>
			bytes.length >= signature.length &&
			signature.every((byte, index) => byte === null || bytes[index] === byte)
	);
	return matches ? type : 'application/octet-stream';
}

/** A handover photo must be a supported image with matching bytes. */
export function handoverPhotoType(declared: string, bytes: Uint8Array): string | undefined {
	const type = storedMimeType(declared, bytes);
	return ['image/jpeg', 'image/png', 'image/webp'].includes(type) ? type : undefined;
}

const transliterations: Record<string, string> = {
	ä: 'ae',
	ö: 'oe',
	ü: 'ue',
	Ä: 'Ae',
	Ö: 'Oe',
	Ü: 'Ue',
	ß: 'ss'
};

/** The file name for clients that read only the plain `filename` parameter: ASCII, no quotes. */
export function asciiFilename(filename: string): string {
	const ascii = filename
		.replace(/[äöüÄÖÜß]/g, (char) => transliterations[char])
		.normalize('NFD')
		.replace(/\p{M}/gu, '')
		.replace(/[^A-Za-z0-9 ._-]/g, '_')
		.trim();
	return ascii || 'Dokument';
}

/**
 * The Content-Disposition header of a download (RFC 6266): the ASCII name for old clients and
 * the real name percent-encoded as RFC 5987 wants it, which also covers `'`, `(`, `)` and `*`.
 */
export function contentDisposition(filename: string, inline = false): string {
	const encoded = encodeURIComponent(filename).replace(
		/[!'()*]/g,
		(char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`
	);
	const type = inline ? 'inline' : 'attachment';
	return `${type}; filename="${asciiFilename(filename)}"; filename*=UTF-8''${encoded}`;
}

export type LinkOption = { id: string; label: string };
export type UnitOption = LinkOption & { propertyId: string };

/** The rows a document can be linked to, as options for selects and for the link texts. */
export type DocumentLinkOptions = {
	properties: LinkOption[];
	units: UnitOption[];
	leases: LinkOption[];
	tenants: LinkOption[];
	costItems: LinkOption[];
	/** Each with the page of its year, as an expense has no page of its own. */
	expenses: ExpenseOption[];
};

export type ExpenseOption = LinkOption & { href: string };

export const documentLinkKeys = [
	'propertyId',
	'unitId',
	'leaseId',
	'tenantId',
	'costItemId',
	'expenseId'
] as const;
export type LinkKind = (typeof documentLinkKeys)[number];

export const MAX_DOCUMENT_ITEMS = 100;
export type DocumentLinkIds = Record<LinkKind, string | null> & { costItemIds?: string[] };

export function linkedItemIds(links: Pick<Partial<DocumentLinkIds>, 'costItemId' | 'costItemIds'>) {
	return links.costItemIds ?? (links.costItemId ? [links.costItemId] : []);
}

/** The six editable links in a fixed order, independent of how the page built its row. */
export function documentLinkVersion(links: Partial<DocumentLinkIds>) {
	const ids = linkedItemIds(links);
	const items = ids.length > 1 ? [...ids].sort() : (ids[0] ?? null);
	return JSON.stringify(
		documentLinkKeys.map((key) => (key === 'costItemId' ? items : (links[key] ?? null)))
	);
}

export type DocumentLink = { kind: LinkKind; label: string; href: string };

export const linkKindLabels: Record<LinkKind, string> = {
	propertyId: 'Objekt',
	unitId: 'Einheit',
	leaseId: 'Mietvertrag',
	tenantId: 'Mieter',
	costItemId: 'Beleg',
	expenseId: 'Ausgabe'
};

function option<T extends LinkOption>(list: T[], id: string | null): T | undefined {
	return id ? list.find((candidate) => candidate.id === id) : undefined;
}

/**
 * The links of a document as texts with the page they lead to, in the order property, unit,
 * lease, tenant, cost item, expense. A link whose row is not among the options (gone, or of another
 * account) is left out; `omit` drops kinds the page already shows, such as the lease on its tab.
 */
export function describeDocumentLinks(
	document: DocumentLinkIds,
	options: DocumentLinkOptions,
	omit: LinkKind[] = []
): DocumentLink[] {
	const links: DocumentLink[] = [];
	const property = option(options.properties, document.propertyId);
	if (property && !omit.includes('propertyId')) {
		links.push({ kind: 'propertyId', label: property.label, href: `/objekte/${property.id}` });
	}
	const unit = option(options.units, document.unitId);
	if (unit && !omit.includes('unitId')) {
		links.push({
			kind: 'unitId',
			label: unit.label,
			href: `/objekte/${unit.propertyId}/einheiten/${unit.id}`
		});
	}
	const lease = option(options.leases, document.leaseId);
	if (lease && !omit.includes('leaseId')) {
		links.push({ kind: 'leaseId', label: lease.label, href: `/vertraege/${lease.id}` });
	}
	const tenant = option(options.tenants, document.tenantId);
	if (tenant && !omit.includes('tenantId')) {
		links.push({ kind: 'tenantId', label: tenant.label, href: `/mieter/${tenant.id}` });
	}
	for (const id of linkedItemIds(document)) {
		const costItem = option(options.costItems, id);
		if (costItem && !omit.includes('costItemId')) {
			links.push({
				kind: 'costItemId',
				label: costItem.label,
				href: `/betriebskosten/belege/${costItem.id}`
			});
		}
	}
	const expense = option(options.expenses, document.expenseId);
	if (expense && !omit.includes('expenseId')) {
		links.push({ kind: 'expenseId', label: expense.label, href: expense.href });
	}
	return links;
}
