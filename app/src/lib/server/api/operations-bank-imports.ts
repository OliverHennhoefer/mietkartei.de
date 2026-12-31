import { fromBase64, sha256Hex, toHex } from '../../encoding';
import { mappingFieldNames, MAX_IMPORT_BYTES, type MappingFields } from '../../forms/bank';
import { getBankAccount } from '../bank/accounts';
import { prepareImportFile } from '../bank/import-file';
import { commitImport, previewImport, StaleBankPreview } from '../bank/imports';
import { ApiError } from './errors';
import { schema, type Field, type InputObject } from './input';
import type { ApiContext, Operation } from './operations';

function invalid(message: string): never {
	throw new ApiError(400, 'invalid_input', message);
}

function missing(): never {
	throw new ApiError(404, 'not_found', 'Bank account not found.');
}

async function source(file: File | undefined, input: InputObject) {
	const fileName = file?.name ?? String(input.fileName ?? '');
	if (!fileName.trim() || fileName.length > 200)
		invalid('Pass a file with a name of at most 200 characters.');
	let bytes: Uint8Array<ArrayBuffer>;
	if (file) bytes = new Uint8Array(await file.arrayBuffer());
	else {
		try {
			bytes = fromBase64(String(input.contentBase64));
		} catch {
			invalid('Pass the file as base64.');
		}
	}
	if (bytes.byteLength === 0) invalid('The file is empty.');
	if (bytes.byteLength > MAX_IMPORT_BYTES)
		throw new ApiError(413, 'file_too_large', 'A statement may have at most 2 MB.');
	return { fileName, bytes };
}

function selectedColumns(input: InputObject): MappingFields | undefined {
	if (!mappingFieldNames.some((field) => input[field])) return undefined;
	return Object.fromEntries(
		mappingFieldNames.map((field) => [field, input[field] ?? ''])
	) as MappingFields;
}

async function processFile({ db, caller, file }: ApiContext, input: InputObject, commit: boolean) {
	const { accountId, id: userId } = caller.user;
	const id = String(input.id);
	if (commit && !input.confirm) invalid('Check the entire preview and confirm the import first.');
	if (!(await getBankAccount(db, accountId, id))) missing();
	const { fileName, bytes } = await source(file, input);
	const selected = selectedColumns(input);
	const upload = await prepareImportFile(db, accountId, id, bytes, selected);
	if (!upload.ok) invalid(upload.reason);
	const { columns, preset, results } = upload.file;
	if (
		selected &&
		(preset || Object.values(selected).some((name) => name && !columns.includes(name)))
	) {
		invalid('Only map columns from the preview of a generic CSV.');
	}
	const mapping = preset ? null : upload.mapping;
	const details = {
		bankAccountId: id,
		fileName,
		preset: preset?.id ?? 'generic',
		columns,
		mapping
	};
	if (upload.mappingError) {
		if (commit) invalid(upload.mappingError);
		return { ...details, mappingError: upload.mappingError, previewVersion: null, rows: [] };
	}
	const digest = toHex(await crypto.subtle.digest('SHA-256', bytes));
	const sourceHash = await sha256Hex(JSON.stringify([fileName, digest, details.preset, mapping]));
	if (commit) {
		try {
			const imported = await commitImport(db, { accountId, userId }, id, fileName, results, {
				sourceHash,
				previewVersion: String(input.previewVersion)
			});
			return imported ?? missing();
		} catch (error) {
			if (error instanceof StaleBankPreview)
				throw new ApiError(
					409,
					'stale_preview',
					'The file, account or proposed bookings changed. Preview and confirm again.'
				);
			throw error;
		}
	}
	const preview = await previewImport(db, accountId, id, results, sourceHash);
	if (!preview) missing();
	const offset = Number(input.offset ?? 0);
	const limit = Number(input.limit ?? 50);
	// Use the original row, without the internal fingerprint used for duplicate detection.
	const rows = preview.rows.slice(offset, offset + limit).map((entry) => {
		const result = results[entry.index];
		return { ...entry, row: result.ok ? result.row : null };
	});
	return {
		...details,
		counts: preview.counts,
		rows,
		more: offset + limit < preview.rows.length,
		previewVersion: preview.previewVersion
	};
}

/** Both transports preview and then submit the same file. No temporary file or bank
 * credentials are saved between calls. */
function bankImport(commit: boolean, multipart: boolean): Operation {
	const fields: Record<string, Field> = {
		id: {
			type: 'string',
			maxLength: 64,
			description: 'Destination bank account id from list_bank_accounts.'
		}
	};
	const required = ['id'];
	if (!multipart) {
		fields.fileName = { type: 'string', maxLength: 200, description: 'Statement file name.' };
		fields.contentBase64 = {
			type: 'string',
			maxLength: Math.ceil(MAX_IMPORT_BYTES / 3) * 4,
			description: 'File bytes as standard base64, without a data URL prefix.'
		};
		required.push('fileName', 'contentBase64');
	}
	for (const name of mappingFieldNames) {
		fields[name] = {
			type: 'string',
			description:
				'Generic CSV only. Header of the ' +
				name +
				' column. A custom mapping requires bookingDate and amount.'
		};
	}
	if (commit) {
		fields.previewVersion = {
			type: 'string',
			maxLength: 64,
			description: 'Version of the reviewed preview.'
		};
		fields.confirm = {
			type: 'boolean',
			description:
				'True only after the owner has approved the complete import and automatic bookings.'
		};
		required.push('previewVersion', 'confirm');
	} else {
		fields.limit = {
			type: 'integer',
			minimum: 1,
			maximum: 200,
			description: 'Preview rows per page, default 50.'
		};
		fields.offset = {
			type: 'integer',
			minimum: 0,
			description: 'Rows to skip, default 0. Increase by limit while more is true.'
		};
	}
	const action = commit ? 'import_bank_transactions' : 'preview_bank_import';
	return {
		name: multipart ? action + '_file' : action,
		description:
			(commit
				? 'Imports the same file and mapping after preview and explicit approval. Applies confirmed rules and skips invalid and duplicate rows. If no rows are new, importId is null and no import is recorded. Preview again on a 409 conflict.'
				: 'Previews all changes without importing. Review every page of rows, including rule matches, before requesting approval. For automatic rent bookings check rentPeriod (null if no month is designated) and parts (amount in euro cents and contraAccountId per posting). If mappingError is set, choose headers from columns and preview again.') +
			' Owner only. CSV or camt.053 (XML or ZIP), up to 2 MB and 10,000 rows.' +
			(multipart ? ' Send multipart/form-data with the upload in file.' : ''),
		method: 'POST',
		path:
			'/bank-accounts/{id}/imports' + (commit ? '' : '/preview') + (multipart ? '' : '/content'),
		scope: commit ? 'manage' : 'read',
		readOnly: !commit,
		...(multipart ? { restOnly: true, multipart: true } : { mcpOnly: true }),
		input: schema(fields, required),
		run: (context, input) => processFile(context, input, commit)
	};
}

export const bankImportOperations = [
	bankImport(false, true),
	bankImport(true, true),
	bankImport(false, false),
	bankImport(true, false)
];
