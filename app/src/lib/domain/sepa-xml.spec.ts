import { describe, expect, it } from 'vitest';
import {
	addTarget2BusinessDays,
	buildSepaCreditTransferXml,
	buildSepaDirectDebitXml,
	escapeXml,
	formatSepaAmount,
	isTarget2BusinessDay,
	isValidCreditorId,
	isValidSepaBic,
	isValidSepaIban,
	PAIN_001_NAMESPACE,
	PAIN_008_NAMESPACE,
	sepaId,
	sepaText
} from './sepa-xml';

const LANDLORD_IBAN = 'DE89370400440532013000';
const TENANT_IBAN = 'DE02120300000000202051';
const TENANT_IBAN_2 = 'DE02500105170137075030';

describe('SEPA helpers', () => {
	it('validates IBAN checksums, BICs, creditor IDs, and TARGET2 business days', () => {
		expect(isValidSepaIban('DE89 3704 0044 0532 0130 00')).toBe(true);
		expect(isValidSepaIban('DE00370400440532013000')).toBe(false);
		expect(isValidSepaIban('INVALID')).toBe(false);
		expect(isValidSepaIban('')).toBe(false);

		expect(isValidSepaBic('COBADEFFXXX')).toBe(true);
		expect(isValidSepaBic('COBADEFF')).toBe(true);
		expect(isValidSepaBic('')).toBe(true);
		expect(isValidSepaBic('BAD')).toBe(false);

		expect(isValidCreditorId('DE98ZZZ09999999999')).toBe(true);
		expect(isValidCreditorId('de98 zzz 09999999999')).toBe(true);
		expect(isValidCreditorId('DE00ZZZ09999999999')).toBe(false);
		expect(isValidCreditorId('DE98ZZZ0999999999')).toBe(false);
		expect(isValidCreditorId('1234')).toBe(false);

		expect(isTarget2BusinessDay('2026-12-25')).toBe(false);
		expect(isTarget2BusinessDay('2027-01-01')).toBe(false);
		expect(isTarget2BusinessDay('2027-01-02')).toBe(false);
		expect(isTarget2BusinessDay('2027-01-04')).toBe(true);
		expect(addTarget2BusinessDays('2026-12-24', 2)).toBe('2026-12-29');
		expect(addTarget2BusinessDays('2027-01-02', 2)).toBe('2027-01-05');
	});

	it('transliterates umlauts, strips disallowed chars, and escapes XML safely', () => {
		expect(sepaText('Müller & Söhne — Rückzahlung € 12,50 <>"', 140)).toBe(
			'Mueller S ohne - Rueckzahlung EUR 12,50'.replace('S ohne', 'Soehne')
		);
		expect(sepaText('ÄÖÜäöüßé', 20)).toBe('AeOeUeaeoeuesse');
		expect(sepaText('a'.repeat(200), 70)).toHaveLength(70);
		expect(sepaId('Abr 2025 / EG links', 'FB')).toBe('Abr-2025-/-EG-links');
		expect(sepaId('!!!', 'FALLBACK')).toBe('FALLBACK');
		expect(escapeXml(`a & b < c > d "e" 'f'`)).toBe(
			'a &amp; b &lt; c &gt; d &quot;e&quot; &apos;f&apos;'
		);
	});

	it('formats integer euro cents without floating-point drift', () => {
		expect(formatSepaAmount(1)).toBe('0.01');
		expect(formatSepaAmount(1999)).toBe('19.99');
		expect(formatSepaAmount(123456789)).toBe('1234567.89');
		expect(() => formatSepaAmount(0)).toThrow();
		expect(() => formatSepaAmount(-50)).toThrow();
		expect(() => formatSepaAmount(12.5)).toThrow();
	});
});

describe('buildSepaCreditTransferXml (pain.001.001.09)', () => {
	it('builds a valid batch transfer XML with transliteration, XML escaping, and exact control sums', () => {
		const xml = buildSepaCreditTransferXml({
			messageId: 'MK-PAY-2027-01',
			createdAt: '2027-01-02T10:15:00Z',
			requestedExecutionDate: '2027-01-05',
			debtor: { name: 'Bärbel Vermieter & Co.', iban: LANDLORD_IBAN, bic: 'COBADEFFXXX' },
			batchBooking: false,
			transfers: [
				{
					endToEndId: 'GUTHABEN-1',
					creditorName: 'Max Müller',
					creditorIban: TENANT_IBAN,
					creditorBic: 'BYLADEM1001',
					amountCents: 12345,
					purpose: 'BK-Guthaben 2026 <EG> & "Küche"'
				},
				{
					creditorName: 'Lisa Schäfer',
					creditorIban: TENANT_IBAN_2,
					amountCents: 6789,
					purpose: 'Kautionsrückzahlung Straße 4'
				}
			]
		});

		expect(xml).toContain(`xmlns="${PAIN_001_NAMESPACE}"`);
		expect(xml).toContain('<MsgId>MK-PAY-2027-01</MsgId>');
		expect(xml).toContain('<CreDtTm>2027-01-02T10:15:00</CreDtTm>');
		expect(xml).toContain('<NbOfTxs>2</NbOfTxs>');
		expect(xml).toContain('<CtrlSum>191.34</CtrlSum>');
		expect(xml).toContain('<BtchBookg>false</BtchBookg>');
		expect(xml).toContain('<Nm>Baerbel Vermieter Co.</Nm>');
		expect(xml).toContain('<BICFI>COBADEFFXXX</BICFI>');
		expect(xml).toContain('<BICFI>BYLADEM1001</BICFI>');
		expect(xml).toContain('<Id>NOTPROVIDED</Id>');
		expect(xml).toContain('<InstdAmt Ccy="EUR">123.45</InstdAmt>');
		expect(xml).toContain('<InstdAmt Ccy="EUR">67.89</InstdAmt>');
		expect(xml).toContain('<Nm>Max Mueller</Nm>');
		expect(xml).toContain('<Nm>Lisa Schaefer</Nm>');
		expect(xml).toContain('BK-Guthaben 2026 EG Kueche');
		expect(xml).not.toContain('<EG>');
		expect(xml).toContain('Kautionsrueckzahlung Strasse 4');
		expect(xml).toContain('<EndToEndId>CT-2</EndToEndId>');
	});

	it('rejects empty transfer lists, invalid IBANs, invalid BICs, and bad timestamps', () => {
		expect(() =>
			buildSepaCreditTransferXml({
				messageId: 'X',
				requestedExecutionDate: '2027-01-05',
				debtor: { name: 'A', iban: LANDLORD_IBAN },
				transfers: []
			})
		).toThrow();
		expect(() =>
			buildSepaCreditTransferXml({
				messageId: 'X',
				createdAt: 'not-a-date',
				requestedExecutionDate: '2027-01-05',
				debtor: { name: 'A', iban: LANDLORD_IBAN },
				transfers: [
					{ creditorName: 'B', creditorIban: TENANT_IBAN, amountCents: 100, purpose: 'p' }
				]
			})
		).toThrow();
		expect(() =>
			buildSepaCreditTransferXml({
				messageId: 'X',
				requestedExecutionDate: '2027-01-05',
				debtor: { name: 'A', iban: 'DE00000000000000000000' },
				transfers: [
					{ creditorName: 'B', creditorIban: TENANT_IBAN, amountCents: 100, purpose: 'p' }
				]
			})
		).toThrow();
		expect(() =>
			buildSepaCreditTransferXml({
				messageId: 'X',
				requestedExecutionDate: '2027-01-05',
				debtor: { name: 'A', iban: LANDLORD_IBAN, bic: 'BADBIC' },
				transfers: [
					{ creditorName: 'B', creditorIban: TENANT_IBAN, amountCents: 100, purpose: 'p' }
				]
			})
		).toThrow();
	});
});

describe('buildSepaDirectDebitXml (pain.008.001.08)', () => {
	it('builds a valid CORE direct debit XML with creditor ID and mandate metadata', () => {
		const xml = buildSepaDirectDebitXml({
			messageId: 'MK-DD-2027-01',
			createdAt: new Date('2027-01-02T08:00:00.000Z'),
			requestedCollectionDate: '2027-01-04',
			creditor: { name: 'Hausverwaltung GmbH', iban: LANDLORD_IBAN },
			creditorId: 'DE98ZZZ09999999999',
			sequenceType: 'RCUR',
			debits: [
				{
					endToEndId: 'MIETE-2027-01-W1',
					debtorName: 'Erika Mustermann',
					debtorIban: TENANT_IBAN,
					amountCents: 95050,
					mandateId: 'MANDAT-001',
					mandateSignedDate: '2024-03-01',
					purpose: 'Miete Januar 2027, WE 1'
				}
			]
		});

		expect(xml).toContain(`xmlns="${PAIN_008_NAMESPACE}"`);
		expect(xml).toContain('<MsgId>MK-DD-2027-01</MsgId>');
		expect(xml).toContain('<PmtMtd>DD</PmtMtd>');
		expect(xml).toContain('<Cd>CORE</Cd>');
		expect(xml).toContain('<SeqTp>RCUR</SeqTp>');
		expect(xml).toContain('<ReqdColltnDt>2027-01-04</ReqdColltnDt>');
		expect(xml).toContain('<Id>DE98ZZZ09999999999</Id>');
		expect(xml).toContain('<MndtId>MANDAT-001</MndtId>');
		expect(xml).toContain('<DtOfSgntr>2024-03-01</DtOfSgntr>');
		expect(xml).toContain('<InstdAmt Ccy="EUR">950.50</InstdAmt>');
		expect(xml).toContain('<CtrlSum>950.50</CtrlSum>');
		expect(xml).toContain('<BtchBookg>true</BtchBookg>');
		expect(xml).toContain('<Id>NOTPROVIDED</Id>');
	});

	it('rejects missing debits, invalid creditor ID, invalid sequence type, and missing mandate ID', () => {
		expect(() =>
			buildSepaDirectDebitXml({
				messageId: 'X',
				requestedCollectionDate: '2027-01-04',
				creditor: { name: 'A', iban: LANDLORD_IBAN },
				creditorId: 'DE98ZZZ09999999999',
				sequenceType: 'RCUR',
				debits: []
			})
		).toThrow();
		expect(() =>
			buildSepaDirectDebitXml({
				messageId: 'X',
				requestedCollectionDate: '2027-01-04',
				creditor: { name: 'A', iban: LANDLORD_IBAN },
				creditorId: 'NOPE',
				sequenceType: 'RCUR',
				debits: [
					{
						debtorName: 'B',
						debtorIban: TENANT_IBAN,
						amountCents: 100,
						mandateId: 'M1',
						mandateSignedDate: '2024-01-01',
						purpose: 'p'
					}
				]
			})
		).toThrow();
		expect(() =>
			buildSepaDirectDebitXml({
				messageId: 'X',
				requestedCollectionDate: '2027-01-04',
				creditor: { name: 'A', iban: LANDLORD_IBAN },
				creditorId: 'DE98ZZZ09999999999',
				sequenceType: 'RCUR',
				debits: [
					{
						debtorName: 'B',
						debtorIban: TENANT_IBAN,
						amountCents: 100,
						mandateId: '   ',
						mandateSignedDate: '2024-01-01',
						purpose: 'p'
					}
				]
			})
		).toThrow();
		expect(() =>
			buildSepaDirectDebitXml({
				messageId: 'X',
				requestedCollectionDate: '2027-01-04',
				creditor: { name: 'A', iban: LANDLORD_IBAN },
				creditorId: 'DE98ZZZ09999999999',
				sequenceType: 'BAD' as 'RCUR',
				debits: [
					{
						debtorName: 'B',
						debtorIban: TENANT_IBAN,
						amountCents: 100,
						mandateId: 'M1',
						mandateSignedDate: '2024-01-01',
						purpose: 'p'
					}
				]
			})
		).toThrow();
		expect(() =>
			buildSepaDirectDebitXml({
				messageId: 'X',
				requestedCollectionDate: '2027-01-04',
				creditor: { name: '   ', iban: LANDLORD_IBAN },
				creditorId: 'DE98ZZZ09999999999',
				sequenceType: 'RCUR',
				debits: [
					{
						debtorName: 'B',
						debtorIban: TENANT_IBAN,
						amountCents: 100,
						mandateId: 'M1',
						mandateSignedDate: '2024-01-01',
						purpose: 'p'
					}
				]
			})
		).toThrow();
		expect(isValidCreditorId(null)).toBe(false);
		const fallbackPurposeDebit = buildSepaDirectDebitXml({
			messageId: 'MK-DD-FB',
			requestedCollectionDate: '2027-01-04',
			creditor: { name: 'A', iban: LANDLORD_IBAN },
			creditorId: 'DE98ZZZ09999999999',
			sequenceType: 'RCUR',
			batchBooking: false,
			debits: [
				{
					debtorName: 'B',
					debtorIban: TENANT_IBAN,
					amountCents: 100,
					mandateId: 'M1',
					mandateSignedDate: '2024-01-01',
					purpose: '   '
				}
			]
		});
		expect(fallbackPurposeDebit).toContain('<BtchBookg>false</BtchBookg>');
		expect(fallbackPurposeDebit).toContain('<Ustrd>Miete</Ustrd>');
		const fallbackPurposeCredit = buildSepaCreditTransferXml({
			messageId: 'MK-CT-FB',
			requestedExecutionDate: '2027-01-05',
			debtor: { name: 'A', iban: LANDLORD_IBAN },
			transfers: [{ creditorName: 'B', creditorIban: TENANT_IBAN, amountCents: 100, purpose: '' }]
		});
		expect(fallbackPurposeCredit).toContain('<Ustrd>Auszahlung</Ustrd>');
	});
});
