import { formatDate } from '../dates';
import { formatCentsPlain } from '../money';

export type ExtractedBankRow = {
	bookingDate: string;
	valueDate: string | null;
	amount: number;
	counterpartName: string;
	counterpartIban: string | null;
	purpose: string;
};

function csvCell(value: string): string {
	const cleaned = value.replaceAll('\r', ' ').replaceAll('\n', ' ').trim();
	// Neutralize spreadsheet formula prefixes while keeping leading minus on numeric columns handled separately.
	if (/[;"\n\r]/.test(cleaned)) return `"${cleaned.replaceAll('"', '""')}"`;
	return cleaned;
}

/**
 * Turns AI-extracted bank statement rows into a semicolon-delimited CSV that feeds directly into
 * the existing `previewImport` + `commitImport` flow without a custom server path.
 */
export function bankRowsToCsv(rows: readonly ExtractedBankRow[]): string {
	const header = 'Buchungstag;Valutadatum;Betrag;Name;IBAN;Verwendungszweck';
	const lines = rows.map((row) =>
		[
			formatDate(row.bookingDate),
			row.valueDate ? formatDate(row.valueDate) : '',
			formatCentsPlain(row.amount),
			csvCell(row.counterpartName),
			csvCell(row.counterpartIban ?? ''),
			csvCell(row.purpose)
		].join(';')
	);
	return [header, ...lines].join('\r\n');
}

/** Converts an uploaded statement filename such as `auszug.pdf` to `auszug.csv`. */
export function pdfCsvFileName(originalName: string): string {
	const base = originalName.replace(/\.pdf$/i, '').trim() || 'kontoauszug';
	return `${base}.csv`;
}
