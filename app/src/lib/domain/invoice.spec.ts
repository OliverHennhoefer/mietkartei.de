import { describe, expect, it } from 'vitest';
import { readInvoiceText, readInvoiceXml } from './invoice';
import { invoiceFixture } from './invoice-fixture';

describe('invoice extraction', () => {
	it('distinguishes a credit note and flags incomplete or corrected invoices', () => {
		const xml = invoiceFixture();
		const credit = xml
			.replaceAll('Invoice', 'CreditNote')
			.replace('>380<', '>381<')
			.replaceAll('PartyLegalEntity', 'PartyName')
			.replaceAll('RegistrationName', 'Name');
		expect(readInvoiceXml(credit)).toMatchObject({ supplier: 'Fein GmbH', total: '-119,00' });
		const corrected = xml
			.replace('>380<', '>384<')
			.replace('119.00</cbc:TaxInclusiveAmount>', '</cbc:TaxInclusiveAmount>');
		expect(readInvoiceXml(corrected).warnings).toEqual(
			expect.arrayContaining([
				expect.stringContaining('Bruttosumme fehlt'),
				expect.stringContaining('Rechnungsart prüfen')
			])
		);
		expect(() => readInvoiceXml(xml.padEnd(2_000_001))).toThrow(/zu groß/);
	});

	it('suggests the explicit service period but leaves conflicting scan totals for review', () => {
		const facts = readInvoiceText(
			'Leistungszeitraum: 01.01.2025 bis 28.02.2025\nLeistung: Gartenpflege\nGesamt: 15,00 EUR\nBrutto: 49,90 EUR',
			'Scan'
		);
		expect(facts).toMatchObject({
			start: '2025-01-01',
			end: '2025-02-28',
			description: 'Gartenpflege',
			total: ''
		});
		expect(facts.warnings.join(' ')).toContain('Mehrere Summen');
	});

	it('reads UBL gross, distinguishes credits, warns on mismatches and rejects unsafe XML', () => {
		const xml = invoiceFixture();
		expect(readInvoiceXml(xml)).toMatchObject({
			source: 'UBL',
			supplier: 'Fein GmbH',
			number: 'RE-2025-01',
			date: '2025-01-31',
			start: '2025-01-01',
			end: '2025-01-31',
			total: '119,00',
			description: 'Gartenpflege',
			address: 'Lindenstraße 4 10115',
			warnings: []
		});
		const paid = readInvoiceXml(
			xml.replace('119.00</cbc:PayableAmount>', '19.00</cbc:PayableAmount>')
		);
		expect(paid.total).toBe('119,00');
		expect(paid.warnings.join(' ')).toContain('Abschläge');
		expect(readInvoiceXml(xml.replace('>380<', '>381<')).total).toBe('-119,00');
		expect(readInvoiceXml(xml.replace('>19.00<', '>9.00<')).warnings.join(' ')).toContain(
			'Bruttosumme'
		);
		expect(readInvoiceXml(xml.replace('>EUR<', '>USD<')).total).toBe('');
		expect(
			readInvoiceXml(xml.replace('</Invoice>', '<InvoiceLine/></Invoice>')).warnings.join(' ')
		).toContain('Rechnungspositionen');
		expect(() => readInvoiceXml('<!DOCTYPE fake>' + xml)).toThrow();
		expect(() => readInvoiceXml('<html/>')).toThrow();
	});

	it('reads compact CII dates and seller instead of buyer', () => {
		const xml = `<rsm:CrossIndustryInvoice>
			<rsm:ExchangedDocument><ram:ID>B-7</ram:ID><ram:TypeCode>380</ram:TypeCode><ram:IssueDateTime><udt:DateTimeString format="102">20260201</udt:DateTimeString></ram:IssueDateTime></rsm:ExchangedDocument>
			<rsm:SupplyChainTradeTransaction>
				<ram:ApplicableHeaderTradeAgreement>
					<ram:SellerTradeParty><ram:Name>Haus &amp; Hof</ram:Name></ram:SellerTradeParty>
					<ram:BuyerTradeParty><ram:Name>Käufer</ram:Name></ram:BuyerTradeParty>
				</ram:ApplicableHeaderTradeAgreement>
				<ram:ApplicableHeaderTradeSettlement>
					<ram:InvoiceCurrencyCode>EUR</ram:InvoiceCurrencyCode>
					<ram:BillingSpecifiedPeriod>
						<ram:StartDateTime><udt:DateTimeString format="102">20260101</udt:DateTimeString></ram:StartDateTime>
						<ram:EndDateTime><udt:DateTimeString format="102">20260131</udt:DateTimeString></ram:EndDateTime>
					</ram:BillingSpecifiedPeriod>
					<ram:SpecifiedTradeSettlementHeaderMonetarySummation>
						<ram:GrandTotalAmount>250.50</ram:GrandTotalAmount>
						<ram:DuePayableAmount>250.50</ram:DuePayableAmount>
					</ram:SpecifiedTradeSettlementHeaderMonetarySummation>
				</ram:ApplicableHeaderTradeSettlement>
			</rsm:SupplyChainTradeTransaction>
		</rsm:CrossIndustryInvoice>`;
		expect(readInvoiceXml(xml)).toMatchObject({
			source: 'CII',
			supplier: 'Haus & Hof',
			number: 'B-7',
			date: '2026-02-01',
			start: '2026-01-01',
			end: '2026-01-31',
			total: '250,50'
		});
	});

	it('extracts German text fields, prefers gross over net and clears amount on credit notes', () => {
		const text = `Stadtwerke Muster GmbH
Rechnungsnummer: SW-44
Rechnungsdatum: 12.02.2026
Leistungszeitraum: Januar 2026
Verbrauchsstelle: Hauptstraße 10
Nettogesamtbetrag: 100,00 €
Bruttobetrag: 119,00 €`;
		expect(readInvoiceText(text, 'PDF')).toMatchObject({
			source: 'PDF',
			supplier: 'Stadtwerke Muster GmbH',
			number: 'SW-44',
			date: '2026-02-12',
			start: '2026-01-01',
			end: '2026-01-31',
			total: '119,00',
			address: 'Hauptstraße 10'
		});
		const netOnly = readInvoiceText('Nettogesamtbetrag: 100,00 €', 'Scan');
		expect(netOnly.total).toBe('');
		expect(netOnly.warnings.join(' ')).toContain('Nettobetrag');
		const credit = readInvoiceText('Gutschrift\nBruttobetrag: 50,00 €', 'PDF');
		expect(credit.total).toBe('');
		expect(credit.warnings.join(' ')).toContain('Gutschrift');
	});
});
