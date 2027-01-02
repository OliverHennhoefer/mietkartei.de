import { describe, expect, it } from 'vitest';
import { parseBankFile, proposeGenericMapping } from './bank-matching';
import { bankRowsToCsv, pdfCsvFileName } from './bank-statement-csv';

describe('bank-statement-csv', () => {
	it('formats extracted rows into CSV that round-trips through parseBankFile and proposeGenericMapping', () => {
		const csv = bankRowsToCsv([
			{
				bookingDate: '2026-12-01',
				valueDate: '2026-12-01',
				amount: 85050,
				counterpartName: 'Max; "Muster"',
				counterpartIban: 'DE89370400440532013000',
				purpose: 'Miete\nDezember 2026'
			},
			{
				bookingDate: '2026-12-05',
				valueDate: null,
				amount: -12490,
				counterpartName: 'Stadtwerke',
				counterpartIban: null,
				purpose: 'Abschlag Wasser'
			}
		]);
		const initial = parseBankFile(csv);
		expect(initial).toBeDefined();
		const mapping = proposeGenericMapping(initial!.columns);
		expect(mapping).toEqual({
			bookingDate: 'Buchungstag',
			valueDate: 'Valutadatum',
			amount: 'Betrag',
			counterpartName: 'Name',
			counterpartIban: 'IBAN',
			purpose: 'Verwendungszweck'
		});
		const parsed = parseBankFile(csv, mapping);
		expect(parsed?.results).toEqual([
			{
				ok: true,
				row: {
					bookingDate: '2026-12-01',
					valueDate: '2026-12-01',
					amount: 85050,
					counterpartName: 'Max; "Muster"',
					counterpartIban: 'DE89370400440532013000',
					purpose: 'Miete Dezember 2026',
					externalId: null
				}
			},
			{
				ok: true,
				row: {
					bookingDate: '2026-12-05',
					valueDate: null,
					amount: -12490,
					counterpartName: 'Stadtwerke',
					counterpartIban: null,
					purpose: 'Abschlag Wasser',
					externalId: null
				}
			}
		]);
	});

	it('derives a CSV filename from a PDF filename', () => {
		expect(pdfCsvFileName('Kontoauszug_2026.PDF')).toBe('Kontoauszug_2026.csv');
		expect(pdfCsvFileName('.pdf')).toBe('kontoauszug.csv');
	});
});
