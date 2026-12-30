import {
	statementFilename,
	statementLetter,
	type PrintableLeaseStatement
} from '../domain/statement-letter';
import { pdfResponse, renderLetter } from './pdf';

/** The same approved letter and archive filename for the app, tenant portal and REST API. */
export async function statementResponse(result: PrintableLeaseStatement): Promise<Response> {
	const bytes = await renderLetter(statementLetter(result));
	return pdfResponse(bytes, await statementFilename(result));
}
