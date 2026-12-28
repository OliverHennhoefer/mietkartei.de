import { children, parseXml, textAt, type XmlElement } from '../xml';
import { daysInMonth, parseGermanDate } from '../dates';
import { formatCentsPlain, parseCents } from '../money';

// Only bounded evidence travels with a draft, never the entire OCR text.
export const sources = ['Manuell', 'PDF', 'Scan', 'UBL', 'CII', 'ZUGFeRD'] as const;
export type InvoiceSource = (typeof sources)[number];

export type Facts = {
	source: InvoiceSource;
	supplier: string;
	number: string;
	date: string;
	start: string;
	end: string;
	total: string;
	description: string;
	address: string;
	evidence: string[];
	warnings: string[];
};

export function emptyFacts(source: InvoiceSource = 'Manuell'): Facts {
	return {
		source,
		supplier: '',
		number: '',
		date: '',
		start: '',
		end: '',
		total: '',
		description: '',
		address: '',
		evidence: [],
		warnings: []
	};
}

function date(raw: string) {
	return parseGermanDate(raw.replace(/^(\d{4})(\d{2})(\d{2})$/, '$1-$2-$3')) ?? '';
}

function cents(value: string) {
	return /^-?\d{1,10}(\.\d{1,2})?$/.test(value) ? parseCents(value) : undefined;
}

function once(element: XmlElement | undefined, name: string) {
	const matches = children(element, name);
	return matches.length === 1 ? matches[0] : undefined;
}

function only(element: XmlElement | undefined, ...path: string[]) {
	for (const name of path) element = once(element, name);
	return textAt(element);
}

/** Read the invoice gross (BT-112), not the balance after prepayments (BT-115). */
export function readInvoiceXml(xml: string): Facts {
	if (xml.length > 2_000_000) throw new Error('Die Rechnungs-XML ist zu groß.');
	const root = parseXml(xml);
	const ubl = root.name === 'Invoice' || root.name === 'CreditNote';
	if (!ubl && root.name !== 'CrossIndustryInvoice')
		throw new Error('Keine UBL- oder CII-Rechnung.');
	const f = emptyFacts(ubl ? 'UBL' : 'CII');
	const document = ubl ? root : once(root, 'ExchangedDocument');
	const transaction = ubl ? root : once(root, 'SupplyChainTradeTransaction');
	const agreement = ubl ? root : once(transaction, 'ApplicableHeaderTradeAgreement');
	const settlement = ubl ? root : once(transaction, 'ApplicableHeaderTradeSettlement');
	const seller = ubl
		? once(once(root, 'AccountingSupplierParty'), 'Party')
		: once(agreement, 'SellerTradeParty');
	const partyName = (party: XmlElement | undefined) =>
		ubl
			? only(party, 'PartyLegalEntity', 'RegistrationName') || only(party, 'PartyName', 'Name')
			: only(party, 'Name');
	f.supplier = partyName(seller);
	f.number = only(document, 'ID');
	f.date = date(ubl ? only(root, 'IssueDate') : only(document, 'IssueDateTime', 'DateTimeString'));
	const period = once(settlement, ubl ? 'InvoicePeriod' : 'BillingSpecifiedPeriod');
	f.start = date(ubl ? only(period, 'StartDate') : only(period, 'StartDateTime', 'DateTimeString'));
	f.end = date(ubl ? only(period, 'EndDate') : only(period, 'EndDateTime', 'DateTimeString'));
	const delivery = ubl
		? once(once(once(root, 'Delivery'), 'DeliveryLocation'), 'Address')
		: once(
				once(once(transaction, 'ApplicableHeaderTradeDelivery'), 'ShipToTradeParty'),
				'PostalTradeAddress'
			);
	const street = only(delivery, ubl ? 'StreetName' : 'LineOne');
	const zip = only(delivery, ubl ? 'PostalZone' : 'PostcodeCode');
	f.address = [street, zip].filter(Boolean).join(' ');
	const type = only(
		document,
		ubl ? (root.name === 'CreditNote' ? 'CreditNoteTypeCode' : 'InvoiceTypeCode') : 'TypeCode'
	);
	const credit = root.name === 'CreditNote' || type === '381';
	const lines = children(
		transaction,
		ubl ? (credit ? 'CreditNoteLine' : 'InvoiceLine') : 'IncludedSupplyChainTradeLineItem'
	);
	const labels = lines.map((l) =>
		ubl
			? only(l, 'Item', 'Name') || only(l, 'Item', 'Description')
			: only(l, 'SpecifiedTradeProduct', 'Name')
	);
	f.description = labels.filter(Boolean).join(', ').slice(0, 200);
	const summary = once(
		settlement,
		ubl ? 'LegalMonetaryTotal' : 'SpecifiedTradeSettlementHeaderMonetarySummation'
	);
	const grossNode = once(summary, ubl ? 'TaxInclusiveAmount' : 'GrandTotalAmount');
	const gross = cents(textAt(grossNode));
	const due = cents(only(summary, ubl ? 'PayableAmount' : 'DuePayableAmount'));
	const currency = only(settlement, ubl ? 'DocumentCurrencyCode' : 'InvoiceCurrencyCode');
	if (
		currency !== 'EUR' ||
		(grossNode?.attributes.currencyID && grossNode.attributes.currencyID !== 'EUR')
	) {
		f.warnings.push(
			'Währung fehlt oder weicht von EUR ab. Bitte den Eurobetrag prüfen und eintragen.'
		);
	} else if (gross !== undefined) {
		f.total = formatCentsPlain(credit ? -Math.abs(gross) : gross);
		if (due !== undefined && due !== gross)
			f.warnings.push(
				`Zahlbetrag ${formatCentsPlain(due)} € weicht vom Brutto ab. Abschläge bitte getrennt zuordnen.`
			);
	} else f.warnings.push('Bruttosumme fehlt oder ist nicht eindeutig.');
	if (credit) f.warnings.push('Gutschrift als negativen Betrag prüfen.');
	if (!credit && type !== '380') f.warnings.push('Rechnungsart prüfen.');
	if (lines.length > 1)
		f.warnings.push(
			`${lines.length} Rechnungspositionen. Prüfe, ob der Gesamtbetrag zu einer Kostenart gehört.`
		);
	const net = cents(only(summary, ubl ? 'TaxExclusiveAmount' : 'TaxBasisTotalAmount'));
	const tax = cents(
		ubl ? only(once(root, 'TaxTotal'), 'TaxAmount') : only(summary, 'TaxTotalAmount')
	);
	if (net !== undefined && tax !== undefined && gross !== undefined && net + tax !== gross)
		f.warnings.push('Netto und Steuer ergeben nicht die Bruttosumme.');
	f.evidence = [
		f.supplier,
		f.number,
		f.date,
		f.address,
		...labels.slice(0, 6),
		f.total && `Brutto ${f.total} €`
	]
		.filter(Boolean)
		.map((s) => s.slice(0, 200));
	f.supplier = f.supplier.slice(0, 200);
	f.number = f.number.slice(0, 100);
	f.address = f.address.slice(0, 300);
	return f;
}

/** German text receipts are suggestions only. Keep the line behind each suggestion. */
export function readInvoiceText(text: string, source: 'PDF' | 'Scan'): Facts {
	const f = emptyFacts(source);
	const lines = text
		.slice(0, 150000)
		.split(/\r?\n/)
		.map((s) => s.trim().replace(/\s+/g, ' ').slice(0, 500))
		.filter(Boolean);
	const evidence = new Set<string>();
	function find(pattern: RegExp) {
		for (const line of lines) {
			const result = pattern.exec(line);
			if (result) {
				evidence.add(line.slice(0, 200));
				return result.slice(1);
			}
		}
		return [];
	}
	f.supplier = (
		find(/^(?:lieferant|rechnungssteller|aussteller)\s*:?\s+(.+)/i)[0] ??
		find(/^(.{2,90}\b(?:GmbH(?: & Co\.? KG)?|e\.?\s?K\.?|AG|GbR|KG|OHG|Stadtwerke)\b)/i)[0] ??
		''
	).slice(0, 200);
	f.number =
		find(
			/(?:rechnungs[- ]?(?:nr\.?|nummer)|rechnung nr\.?|re[-.]?nr\.?)\s*[:#]?\s*([\w./-]+)/i
		)[0]?.slice(0, 100) ?? '';
	f.date = date(
		find(
			/(?:rechnungsdatum|ausstellungsdatum|rechnung vom|^datum)\s*:?\s*(\d{1,2}\.\d{1,2}\.\d{4}|\d{4}-\d\d-\d\d)/i
		)[0] ?? ''
	);
	const [start, end] = find(
		/(?:leistungszeitraum|abrechnungszeitraum|lieferzeitraum|zeitraum)\s*:?\s*(?:vom?\s*)?(\d{1,2}\.\d{1,2}\.\d{4}|\d{4}-\d\d-\d\d)\s*(?:bis|[-–—])\s*(\d{1,2}\.\d{1,2}\.\d{4}|\d{4}-\d\d-\d\d)/i
	);
	f.start = date(start ?? '');
	f.end = date(end ?? '');
	if (!start) {
		const [month, year] = find(
			/(?:leistungszeitraum|abrechnungszeitraum|lieferzeitraum|zeitraum)\s*:?\s*(Januar|Februar|März|April|Mai|Juni|Juli|August|September|Oktober|November|Dezember)\s+(\d{4})$/i
		);
		if (month) {
			const m =
				'januar februar märz april mai juni juli august september oktober november dezember'
					.split(' ')
					.indexOf(month.toLowerCase()) + 1;
			f.start = date(`1.${m}.${year}`);
			f.end = date(`${daysInMonth(+year, m)}.${m}.${year}`);
		}
	}
	const amounts = new Set<number>();
	let foundNet = false;
	for (const line of lines) {
		const match =
			/(?:bruttobetrag|endsumme|gesamt(?:betrag|summe|preis)?(?:\s*\(?brutto\)?)?|rechnungs(?:betrag|summe)|summe brutto|^brutto)\s*:?\s*(?:€|EUR)?\s*(-?(?:\d{1,3}(?:\.\d{3})+,\d\d|\d+[,.]\d\d))(?![\d.,])/i.exec(
				line
			);
		if (!match || /\b(?:USD|CHF|GBP)\b/i.test(line)) continue;
		// A total label can be part of "Nettogesamtbetrag" or qualified after the amount.
		// The outstanding balance may already exclude advance payments.
		if (/netto|zzgl|zuzüglich|ohne\s+(?:MwSt|USt|Umsatzsteuer|Mehrwertsteuer)/i.test(line)) {
			foundNet = true;
			evidence.add(line.slice(0, 200));
			continue;
		}
		const amount = parseCents(match[1]);
		if (amount !== undefined) {
			amounts.add(amount);
			evidence.add(line.slice(0, 200));
		}
	}
	if (!amounts.size && foundNet)
		f.warnings.push('Nettobetrag erkannt. Bitte den Bruttobetrag aus der Rechnung eintragen.');
	if (amounts.size === 1) f.total = formatCentsPlain([...amounts][0]);
	if (amounts.size > 1) f.warnings.push('Mehrere Summen gefunden. Bitte den Bruttobetrag prüfen.');
	if (/\bGutschrift\b/i.test(text)) {
		f.warnings.push('Mögliche Gutschrift. Vorzeichen prüfen.');
		f.total = '';
	}
	f.description = (
		find(/^(?:leistung|betreff|beschreibung)\s*:?\s+(.+)/i)[0] ??
		find(
			/\b(Grundsteuer|Trinkwasser|Abwasser|Gartenpflege|Hausmeister|Gebäudereinigung|Allgemeinstrom|Müllabfuhr|Heizöl|Erdgas|Wohngebäudeversicherung|Schornsteinfeger)\b/i
		)[0] ??
		''
	).slice(0, 200);
	f.address = (
		find(/^(?:verbrauchsstelle|leistungsort|lieferstelle|objekt|lieferadresse)\s*:?\s+(.+)/i)[0] ??
		''
	).slice(0, 300);
	f.evidence = [...evidence].slice(0, 12);
	if (!f.evidence.length)
		f.warnings.push('Keine eindeutigen Felder gefunden. Bitte von Hand ergänzen.');
	return f;
}
