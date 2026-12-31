import { today } from '../dates';
import type { AuditContext } from './audit';
import type { Database } from './db';
import { exportZip } from './export';

/**
 * The ZIP with export.json and the documents, streamed while it is built, so its size is not
 * known up front (no Content-Length). Owners only; logged once complete.
 */
export async function accountExportResponse(db: Database, context: AuditContext) {
	const body = await exportZip(db, context);
	return new Response(body, {
		headers: {
			'content-type': 'application/zip',
			// Workers would otherwise compress the stream on the fly; the archive is compressed.
			'content-encoding': 'identity',
			'content-disposition': `attachment; filename="mietkartei-export-${today()}.zip"`,
			'cache-control': 'private, no-store'
		}
	});
}
