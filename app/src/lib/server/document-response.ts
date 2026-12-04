import { canInline, contentDisposition } from '../domain/documents';
import type { openDocument } from './documents';

type OpenedDocument = NonNullable<Awaited<ReturnType<typeof openDocument>>>;

/**
 * The Response of a document download, for the app's download route and the REST API. Saved
 * under its name by default; `inline` lets the browser show a PDF or image instead. Only types
 * whose bytes were checked on upload are shown inline (storedMimeType). Everything else runs in a
 * CSP sandbox; an inline PDF does not, because Chrome refuses to open a PDF in a sandboxed
 * document.
 */
export function documentResponse(opened: OpenedDocument, inline = false): Response {
	const shown = inline && canInline(opened.contentType);
	return new Response(opened.body, {
		headers: {
			'Content-Type': opened.contentType,
			'Content-Length': String(opened.size),
			'Content-Disposition': contentDisposition(opened.document.name, shown),
			'Cache-Control': 'private, no-store',
			// Workers would gzip a text file on the fly, chunked and without Content-Length; the
			// explicit identity encoding keeps a download byte for byte as it was uploaded.
			'Content-Encoding': 'identity',
			'X-Content-Type-Options': 'nosniff',
			// An inline PDF also shows in a frame of the app's preview dialog (PreviewLink).
			...(shown && opened.contentType.startsWith('application/pdf')
				? { 'X-Frame-Options': 'SAMEORIGIN' }
				: { 'Content-Security-Policy': "sandbox; default-src 'none'; img-src 'self'" })
		}
	});
}
