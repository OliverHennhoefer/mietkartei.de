import { describe, expect, it } from 'vitest';
import { statementCheck, suggestPortfolio, type Source } from './portfolio-import';

function lines(source: Source, ...rows: string[]) {
	return rows.map((text) => ({ source, page: source === 'lease' ? 1 : 2, text }));
}

describe('statementCheck', () => {
	it('checks the sign of a credit and updates when a figure is corrected', () => {
		const { values } = suggestPortfolio(
			lines(
				'statement',
				'Ihr Kostenanteil: 1.140,77 €',
				'Geleistete Vorauszahlungen 1.200,00 €',
				'Guthaben: 59,23 €'
			)
		);
		expect(statementCheck(values.notes!)).toMatchObject({
			matches: true,
			text: expect.stringContaining('Guthaben')
		});
		expect(statementCheck(values.notes!.replace('Guthaben', 'Nachzahlung'))?.matches).toBe(false);
		expect(statementCheck(values.notes!.replace('1.140,77', '1.200,00'))?.text).toContain(
			'Ausgleich'
		);
	});

	it('requires an unambiguous tenant share and never compares whole-building costs', () => {
		const notes = 'Kostenanteil 950 EUR\nVorauszahlungen 800 EUR\nNachzahlung 150 EUR';
		expect(statementCheck(notes)).toMatchObject({
			matches: true,
			text: expect.stringContaining('Nachzahlung')
		});
		expect(statementCheck(notes + '\nNachzahlung 6 EUR')).toBeUndefined();
		expect(statementCheck(notes.replace('Kostenanteil', 'Gesamtkosten'))).toBeUndefined();
		expect(statementCheck(notes.replace('800', '800,1,1'))).toBeUndefined();
	});
});

describe('suggestPortfolio', () => {
	it('reads the flat from the wrapped letter, even when the recipient lives elsewhere', () => {
		const letter = lines(
			'statement',
			'Marla Eckstein',
			'Hauptstraße 15',
			'04109 Leipzig',
			'hiermit rechnen wir die Betriebskosten für Wohnung 1 im Objekt Haus am Bach, Ulmenweg 22, 60311',
			'Frankfurt am Main für den Zeitraum 01.01.2025 bis 31.12.2025 ab. Nutzungszeitraum: 01.01.2025 bis',
			'31.12.2025 (365 von 365 Tagen), Fläche 74,3 m², 2 Personen.',
			'Kostenaufstellung'
		);
		expect(suggestPortfolio(letter).values).toEqual({
			street: 'Ulmenweg 22',
			postalCode: '60311',
			city: 'Frankfurt am Main',
			unitName: 'Wohnung 1',
			floorArea: '74,3',
			notes: 'S. 2 · Abrechnungszeitraum 01.01.2025 bis 31.12.2025'
		});
		letter[3].text = letter[3].text.replace('Wohnung 1', 'Wohnung 1 + Garage');
		expect(suggestPortfolio(letter).values).toEqual({});
	});

	it.each([
		['1 Person.', '1'],
		['2 Personen.', '2'],
		['2 Personen vom 01.01.2025 bis 31.03.2025, 1 Person vom 01.04.2025 bis 31.12.2025.', undefined]
	])('detects an area conflict irrespective of the occupancy history – %s', (occupancy, count) => {
		const draft = suggestPortfolio([
			...lines('lease', 'Wohnfläche: 75 m²'),
			...lines(
				'statement',
				'hiermit rechnen wir die Betriebskosten für EG im Objekt Haus 1, Ulmenweg 22, 60311 Frankfurt',
				'für den Zeitraum 01.01.2025 bis 31.12.2025 ab. Nutzungszeitraum: 01.01.2025 bis',
				'31.12.2025 (365 von 365 Tagen), Fläche 74,3 m², ' + occupancy
			)
		]);
		expect(draft.conflicts).toEqual(['floorArea']);
		expect(draft.evidence.persons?.[0].value).toBe(count);
	});

	it('combines complementary documents, normalising addresses, amounts, names and dates', () => {
		const draft = suggestPortfolio([
			...lines(
				'lease',
				'Mietobjekt: Lindenstr. 12 a,',
				'04109 Leipzig',
				'Mieter: Frau Mara von Berg und Herr Paul Groß',
				'Das Mietverhältnis beginnt am 1.4.2021.',
				'Vertragsende: 2028-03-31',
				'Die monatliche Nettokaltmiete beträgt 1.250,50 EUR.',
				'Vorauszahlung für Betriebskosten: 125,- €',
				'HK-Vorauszahlung 88.50',
				'Mietsicherheit: 3.000 €',
				'Bewohner: 2'
			),
			...lines(
				'statement',
				'Objekt: Lindenstraße 12a, 04109 Leipzig',
				'Wohnung: 2. OG links',
				'Ihre Wohnfläche: 72,50 m²',
				'Abrechnungszeitraum 01.01.2025 bis 31.12.2025',
				'Grundsteuer Wohnfläche 145,40 €',
				'Geleistete Vorauszahlungen 2.310,00 €',
				'Guthaben: 18,33 €'
			)
		]);
		expect(draft.conflicts).toEqual([]);
		expect(draft.values).toEqual({
			street: 'Lindenstr. 12 a',
			postalCode: '04109',
			city: 'Leipzig',
			unitName: '2. OG links',
			tenantNames: 'Mara von Berg; Paul Groß',
			persons: '2',
			floorArea: '72,5',
			startDate: '2021-04-01',
			endDate: '2028-03-31',
			baseRent: '1.250,50',
			operatingCostPrepayment: '125,00',
			heatingCostPrepayment: '88,50',
			securityDeposit: '3.000,00',
			notes:
				'S. 2 · Abrechnungszeitraum 01.01.2025 bis 31.12.2025\nS. 2 · Grundsteuer Wohnfläche 145,40 €\nS. 2 · Geleistete Vorauszahlungen 2.310,00 €\nS. 2 · Guthaben: 18,33 €'
		});
		expect(draft.evidence.street).toHaveLength(2);
		expect(draft.evidence.floorArea).toEqual([
			{ source: 'statement', page: 2, text: 'Ihre Wohnfläche: 72,50 m²', value: '72,5' }
		]);
	});

	it('keeps contradictory suggestions empty with both sources, including two rent amounts', () => {
		const draft = suggestPortfolio([
			...lines(
				'lease',
				'Wohnfläche: 61,00 qm',
				'Grundmiete: 700,00',
				'Grundmiete: 700,00',
				'Grundmiete: 725,00',
				'Indexmiete'
			),
			...lines('statement', 'Wohnfläche: 63.0 m2')
		]);
		expect(draft.values).toEqual({});
		expect(draft.conflicts).toEqual(['floorArea', 'baseRent']);
		expect(draft.evidence.baseRent?.map((row) => row.value)).toEqual(['700,00', '725,00']);
		expect(draft.warnings[0]).toContain('Mietmodell');
	});

	it('keeps previous occupants as evidence only, even when the lease omits them', () => {
		const previous = lines('statement', 'Mieter: Max Winter', 'Personen: 3');
		const draft = suggestPortfolio([...lines('lease', 'Wohnung: EG'), ...previous]);
		expect(draft.values).toEqual({ unitName: 'EG' });
		expect(draft.evidence.tenantNames?.[0].value).toBe('Max Winter');
		expect(draft.evidence.persons?.[0].value).toBe('3');
		const changed = suggestPortfolio([
			...lines('lease', 'Mieter: Mara Sommer', 'Bewohner: 1'),
			...previous
		]);
		expect(changed.conflicts).toEqual(['tenantNames', 'persons']);
		expect(changed.values).toEqual({});
	});

	it('does not turn two comma-separated full names into one new tenant', () => {
		const draft = suggestPortfolio(lines('lease', 'Mieter: Paul Klein, Anna Winter'));
		expect(draft.values.tenantNames).toBeUndefined();
		expect(draft.warnings[0]).toContain('Mietvertrag S. 1');
	});

	it('never infers monthly amounts or contractual dates from a statement', () => {
		const draft = suggestPortfolio(
			lines(
				'statement',
				'Mietbeginn: 01.01.2024',
				'Kaltmiete: 750',
				'Heizkostenvorauszahlung: 900,00 €',
				'Betriebskostenvorauszahlung: 1200 €',
				'Nebenkostenabrechnung 2025',
				'Nachzahlung 215,00 €'
			)
		);
		expect(draft.values).toEqual({
			notes: 'S. 2 · Nebenkostenabrechnung 2025\nS. 2 · Nachzahlung 215,00 €'
		});
	});

	it('ignores ambiguous money, unrelated people, invalid dates and unreadable text', () => {
		const draft = suggestPortfolio(
			lines(
				'lease',
				'',
				'Vermieter: Hans Schmidt',
				'Mieter: Mara',
				'Mietbeginn: 31.02.2023',
				'Grundmiete 8,25 € pro m²',
				'Kaution: 3 Monatsmieten',
				'Kaltmiete: 650 € bis 690 €',
				'Warmmiete: 900 €',
				'Kaltmiete: -780 €',
				'Nettomiete: 9999999999999999999999',
				'Wohnung: Straße 5, 10789 Berlin',
				'Gesamtwohnfläche 1000 m²',
				'Gartenweg 1, 55116 Mainz',
				'Kaltmiete: ' + '0'.repeat(555)
			)
		);
		expect(draft.values).toEqual({});
	});
	it('bounds the note without truncating a line and avoids guessing across files', () => {
		const draft = suggestPortfolio([
			...lines('lease', 'Mieter:', 'Grün, Lucia', 'Objekt: Straße 9'),
			...lines(
				'statement',
				'24103 Kiel',
				...Array.from({ length: 60 }, (_, i) => 'Gartenpflege Wohnfläche 128,00 € Haus ' + i)
			)
		]);
		expect(draft.values.tenantNames).toBe('Lucia Grün');
		expect(draft.values.city).toBeUndefined();
		expect(draft.values.notes!.length).toBeLessThanOrEqual(2000);
		expect(draft.warnings[0]).toContain('2.000');
	});
});
