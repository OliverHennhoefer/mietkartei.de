import { proposeGenericMapping, type ColumnMapping } from '../../domain/bank-matching';
import { parseBankUpload, restrictToAccount, type ParsedUpload } from '../../domain/camt';
import {
	MAX_IMPORT_ROWS,
	mappingError,
	toColumnMapping,
	type MappingFields
} from '../../forms/bank';
import type { Database } from '../db';
import { getBankAccount } from './accounts';

export const TOO_MANY_ROWS = `Eine Datei darf höchstens ${MAX_IMPORT_ROWS.toLocaleString('de-DE')} Zeilen haben. Bitte teile den Zeitraum auf.`;

/** camt files may contain several statements. Only the lines for the selected IBAN count. */
export async function readImportRows(
	db: Database,
	accountId: string,
	bankAccountId: string,
	bytes: Uint8Array,
	generic: ColumnMapping | null
): Promise<ParsedUpload> {
	const parsed = parseBankUpload(bytes, generic);
	if (!parsed.ok || !parsed.accountIbans) return parsed;
	const account = await getBankAccount(db, accountId, bankAccountId);
	if (!account) return { ok: false, reason: 'Diese Bankverbindung gibt es nicht.' };
	const results = restrictToAccount(parsed.file.results, parsed.accountIbans, account.iban);
	return { ...parsed, file: { ...parsed.file, results } };
}

/** First try a known bank format, then a generic CSV mapping. The web preview and the
 * API both ask for missing columns before offering a commit. */
export async function prepareImportFile(
	db: Database,
	accountId: string,
	bankAccountId: string,
	bytes: Uint8Array,
	selected?: MappingFields
) {
	const read = (columns: ColumnMapping | null) =>
		readImportRows(db, accountId, bankAccountId, bytes, columns);
	let upload = await read(selected && !mappingError(selected) ? toColumnMapping(selected) : null);
	if (!upload.ok) return upload;
	const mapping = selected ?? proposeGenericMapping(upload.file.columns);
	if (!upload.file.preset && !selected && !mappingError(mapping)) {
		upload = await read(toColumnMapping(mapping));
		if (!upload.ok) return upload;
	}
	const { file } = upload;
	if (file.results.length > MAX_IMPORT_ROWS) return { ok: false as const, reason: TOO_MANY_ROWS };
	return {
		ok: true as const,
		file,
		mapping,
		mappingError: file.preset ? null : (mappingError(mapping) ?? null)
	};
}
