import { describe, it, expect } from 'vitest';
import { readInvoiceXml, readInvoiceText } from './invoice';
import { invoiceFixture } from './invoice-fixture';
import {
	canonicalAmounts,
	validDraft,
	readFields,
	readSuggestion,
	initialFields,
	invoiceKey
} from './receipt-draft';

describe('invoice extraction', () => {
	it('distinguishes invoice gross from unpaid balance and never automates credits or conflicting totals', () => {
		const xml = invoiceFixture();
		expect(readInvoiceXml(xml).identity).toBeTruthy();
		const paid = readInvoiceXml(
			xml.replace('119.00</cbc:PayableAmount>', '19.00</cbc:PayableAmount>')
		);
		expect(paid).toMatchObject({
			total: '119,00',
			identity: '',
			date: '2025-01-31',
			start: '2025-01-01',
			end: '2025-01-31'
		});
		expect(paid.warnings.join(' ')).toContain('Abschläge');
		expect(readInvoiceXml(xml.replace('>380<', '>381<'))).toMatchObject({
			total: '-119,00',
			identity: ''
		});
		expect(readInvoiceXml(xml.replace('>19.00<', '>9.00<')).identity).toBe('');
		expect(readInvoiceXml(xml.replace('>EUR<', '>USD<')).total).toBe('');
		expect(readInvoiceXml(xml.replace('</Invoice>', '<InvoiceLine/></Invoice>')).identity).toBe('');
		expect(readInvoiceXml(xml.replace('</Invoice>', '<ID>zweite</ID></Invoice>')).identity).toBe(
			''
		);
		expect(() => readInvoiceXml('<!DOCTYPE fake>' + xml)).toThrow();
		expect(() => readInvoiceXml('<html/>')).toThrow();
	});
	it('reads compact CII dates and the seller instead of the buyer', () => {
		const xml = `<rsm:CrossIndustryInvoice>
   <rsm:ExchangedDocument><ram:ID>B-7</ram:ID><ram:TypeCode>380</ram:TypeCode><ram:IssueDateTime><udt:DateTimeString format="102">20260201</udt:DateTimeString></ram:IssueDateTime></rsm:ExchangedDocument>
   <rsm:SupplyChainTradeTransaction>
   <ram:ApplicableHeaderTradeAgreement><ram:SellerTradeParty><ram:Name>Haus &amp; Hof</ram:Name></ram:SellerTradeParty><ram:BuyerTradeParty><ram:Name>Käufer</ram:Name></ram:BuyerTradeParty></ram:ApplicableHeaderTradeAgreement>
   <ram:ApplicableHeaderTradeSettlement><ram:InvoiceCurrencyCode>EUR</ram:InvoiceCurrencyCode>
   <ram:BillingSpecifiedPeriod><ram:StartDateTime><udt:DateTimeString>20260101</udt:DateTimeString></ram:StartDateTime><ram:EndDateTime><udt:DateTimeString>20260131</udt:DateTimeString></ram:EndDateTime></ram:BillingSpecifiedPeriod>
   <ram:SpecifiedTradeSettlementHeaderMonetarySummation><ram:GrandTotalAmount>1500.43</ram:GrandTotalAmount></ram:SpecifiedTradeSettlementHeaderMonetarySummation></ram:ApplicableHeaderTradeSettlement>
   </rsm:SupplyChainTradeTransaction></rsm:CrossIndustryInvoice>`;
		expect(readInvoiceXml(xml)).toMatchObject({
			source: 'CII',
			number: 'B-7',
			supplier: 'Haus & Hof',
			date: '2026-02-01',
			start: '2026-01-01',
			end: '2026-01-31',
			total: '1.500,43',
			identity: ''
		});
	});
	it('keeps bounded German evidence and leaves conflicting totals blank', () => {
		const text =
			'Fein GmbH\nRechnungs-Nr. R-24\nRechnungsdatum: 1.2.2026\nLeistungszeitraum: 01.01.2026 bis 31.01.2026\nLeistung: Gartenpflege\nGesamtbetrag: 1.042,89 EUR\nprivater Vermerk';
		const f = readInvoiceText(text, 'PDF');
		expect(f).toMatchObject({
			date: '2026-02-01',
			start: '2026-01-01',
			end: '2026-01-31',
			number: 'R-24',
			total: '1.042,89',
			description: 'Gartenpflege',
			supplier: 'Fein GmbH'
		});
		expect(f.evidence.join(' ')).not.toContain('privater');
		expect(readInvoiceText(text + '\nRechnungsbetrag 300,00 €', 'Scan').total).toBe('');
	});
	it('never treats a labelled net amount or the remaining balance as invoice gross', () => {
		for (const line of [
			'Nettogesamtbetrag: 100,00 EUR',
			'Netto-Gesamtbetrag: 100,00 EUR',
			'Gesamtbetrag: 100,00 EUR netto',
			'Rechnungssumme: 100,00 EUR zzgl. MwSt.'
		]) {
			const text = line + '\nUmsatzsteuer: 19,00 EUR\nZahlbetrag: 119,00 EUR';
			const draft = readInvoiceText(text, 'PDF');
			expect(draft.total).toBe('');
			expect(draft.warnings.join(' ')).toContain('Bruttobetrag');
			expect(draft.evidence).toContain(line);
			const gross = readInvoiceText(text + '\nBruttobetrag: 119,00 EUR', 'Scan');
			expect(gross.total).toBe('119,00');
			expect(gross.warnings).toEqual([]);
		}
	});
	it('validates draft payloads and never accepts a rule identity supplied by the browser', () => {
		const facts = readInvoiceXml(invoiceFixture());
		const fields = initialFields(facts);
		expect(readSuggestion(facts).identity).toBe('');
		expect(readFields({ ...fields, positions: [] })).toBeUndefined();
		expect(
			readFields({ ...fields, positions: Array(11).fill(fields.positions[0]) })
		).toBeUndefined();
		expect(readFields({ ...fields, accountId: 'x' })).toEqual(fields);
		expect(invoiceKey({ ...fields, supplier: 'FEIN GMBH', number: 're 2025-01' })).toBe(
			invoiceKey(fields)
		);
	});
});

it('keeps entered amounts unambiguous across users and rejects malformed draft backups', () => {
	const facts = readInvoiceXml(invoiceFixture());
	const fields = initialFields(facts);
	fields.total = '1234';
	fields.positions[0].amount = '1234';
	const saved = canonicalAmounts(fields, 'datev');
	expect(saved.total).toBe('12,34');
	expect(canonicalAmounts(saved, 'comma')).toEqual(saved);
	const draft = { fields: saved, facts: { ...facts, identity: '' }, revision: 'v1', hints: [] };
	expect(validDraft(JSON.stringify(draft))).toBe(true);
	for (const invalid of [
		'{',
		'1',
		JSON.stringify({ ...draft, fields: {} }),
		JSON.stringify({ ...draft, facts: {} })
	])
		expect(validDraft(invalid)).toBe(false);
});

it('reads alternative UBL labels on credit notes and never infers gross from an amount due', () => {
	const credit = invoiceFixture()
		.replace('<Invoice ', '<CreditNote ')
		.replace('</Invoice>', '</CreditNote>')
		.replaceAll('InvoiceTypeCode', 'CreditNoteTypeCode')
		.replace('>380<', '>381<')
		.replaceAll('InvoiceLine', 'CreditNoteLine')
		.replaceAll('PartyLegalEntity', 'PartyName')
		.replaceAll('RegistrationName', 'Name')
		.replace('<cbc:Name>Gartenpflege</cbc:Name>', '<cbc:Description>Rabatt</cbc:Description>');
	expect(readInvoiceXml(credit)).toMatchObject({
		supplier: 'Fein GmbH',
		description: 'Rabatt',
		total: '-119,00',
		identity: ''
	});
	const incomplete = invoiceFixture()
		.replace('>380<', '>384<')
		.replaceAll('TaxInclusiveAmount', 'OtherAmount');
	expect(readInvoiceXml(incomplete)).toMatchObject({
		total: '',
		identity: '',
		warnings: expect.arrayContaining([
			expect.stringContaining('Bruttosumme fehlt'),
			expect.stringContaining('Rechnungsart')
		])
	});
	expect(() => readInvoiceXml(' '.repeat(2_000_001))).toThrow('zu groß');
	expect(readInvoiceXml(invoiceFixture().replace('DE123456789', 'A'.repeat(1201))).identity).toBe(
		''
	);
});

it('rejects malformed or oversized OCR amounts without losing German thousands groups', () => {
	expect(readInvoiceText('Bruttobetrag: 12.34.56,00 EUR', 'Scan').total).toBe('');
	expect(readInvoiceText('Bruttobetrag: 12345678901234567,89 EUR', 'Scan').total).toBe('');
	expect(readInvoiceText('Bruttobetrag: 123.456,00 EUR', 'Scan').total).toBe('123.456,00');
});
