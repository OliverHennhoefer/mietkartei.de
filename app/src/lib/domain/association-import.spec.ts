import { describe, expect, it } from 'vitest';
import { pageLines } from '../association-pdf';
import { maxImportLines, suggestAssociation, sumAssociationLines } from './association-import';

function read(...lines: string[]) {
	return suggestAssociation(
		lines.map((text, index) => ({ page: index + 1, top: 0, height: 0.02, text }))
	);
}

describe('WEG statements', () => {
	it('joins fragments drawn by column in page order and keeps the original location', () => {
		const fragments = [
			{ x: 200, y: 40, text: '357,00' },
			{ x: 200, y: 20, text: '42' },
			{ x: 210, y: 20, text: '0,00' },
			{ x: 10, y: 20, text: 'Hausreinigung' },
			{ x: 10, y: 39, text: 'Versicherung' }
		];
		const lines = pageLines(
			4,
			100,
			fragments.map((part) => ({ ...part, width: 10, height: 10 }))
		);
		expect(lines).toEqual([
			{ page: 4, top: 0.1, height: 0.13, text: 'Hausreinigung 420,00' },
			{ page: 4, top: 0.29, height: 0.13, text: 'Versicherung 357,00' }
		]);
	});
	it('uses the unit column, not the total or the weights, and distinguishes reserves from fees and costs', () => {
		const { period, suggestions } = read(
			'Hausgeldabrechnung 2025',
			'Zeitraum vom 1.7.2025 bis 30.6.26',
			'4110 Gebäudeversicherung 4.200,00 € MEA 85 / 1.000 357,00 €',
			'Hausreinigung 420 €',
			'Verwaltervergütung 360,-',
			'Erhaltungsrücklage 900,00',
			'Heizkosten 1.240 EUR',
			'Entnahme aus der Erhaltungsrücklage 176,21 €',
			'Hausgeld laut Wirtschaftsplan 3.500,00',
			'Guthaben 223,00',
			'Summe umlagefähige Kosten 2.017,00',
			'Nicht umlagefähige Kosten 360,00',
			'Gesamtkosten 3.277,00'
		);
		expect(period).toEqual({ periodStart: '2025-07-01', periodEnd: '2026-06-30' });
		expect(suggestions[0]).toMatchObject({
			description: 'Gebäudeversicherung',
			betrkvItem: 13,
			key: 'MEA',
			keyShare: 85,
			keyTotal: 1000,
			amount: 35700,
			associationTotal: 420000,
			source: { page: 3 }
		});
		const { text, amountRange } = suggestions[0].source;
		expect(text.slice(amountRange?.start, amountRange?.end)).toBe('357,00 €');
		expect(suggestions[1].betrkvItem).toBe(9);
		expect(suggestions[4].hint).toContain('Messdienst');
		expect(sumAssociationLines(suggestions)).toEqual({
			allocableCosts: 201700,
			nonAllocableCosts: 36000,
			associationIncome: 0,
			netCosts: 327700,
			reserveContribution: 90000,
			reserveWithdrawal: 17621,
			feesDue: 350000,
			total: 327700,
			computedBalance: -22300,
			blocked: false,
			statedBalance: -22300,
			warnings: []
		});
	});
	it('deducts the unit’s credited income once and compares gross, income and net totals separately', () => {
		const { suggestions } = read(
			'Gebäudeversicherung 1.000,00',
			'Verwaltervergütung 200,00',
			'Summe nicht umlagefähige Kosten 200,00',
			'Gesamtkosten 1.200,00',
			'Erträge',
			'Waschmarkenverkäufe 200,00 MEA 100 / 1000 20,00-',
			'Habenzinsen −5,00',
			'Vermietung von Allgemeineigentum 75,00',
			'Summe Erträge -100,00',
			'Kosten abzgl. Erträge 1.100,00',
			'Hausgeld laut Wirtschaftsplan 1.150,00',
			'Guthaben 50,00'
		);
		expect(suggestions.slice(4, 9)).toMatchObject([
			{ kind: 'associationIncome', amount: 2000, associationTotal: 20000 },
			{ kind: 'associationIncome', amount: 500 },
			{ kind: 'associationIncome', amount: 7500 },
			{ kind: 'checkIncome', amount: 10000 },
			{ kind: 'checkNetTotal', amount: 110000 }
		]);
		expect(sumAssociationLines(suggestions)).toMatchObject({
			total: 120000,
			associationIncome: 10000,
			netCosts: 110000,
			computedBalance: -5000,
			statedBalance: -5000,
			warnings: [],
			blocked: false
		});
		suggestions[4].amount += 101;
		expect(sumAssociationLines(suggestions)).toMatchObject({
			blocked: true,
			warnings: [
				expect.stringContaining('Kontrollsumme Erträge'),
				expect.stringContaining('Kontrollsumme Kosten nach Erträgen'),
				expect.stringContaining('Ergebnis')
			]
		});
	});

	it('distinguishes income from expenses, fees, already offset income, reserves and annex figures', () => {
		const { suggestions } = read(
			'Erträge Waschküche 20,00',
			'Guthabenzinsen 5,00',
			'Mieteinnahmen Gemeinschaftseigentum 75,00',
			'Waschküche 12,00-',
			'Erträge Waschküche bereits verrechnet 20,00',
			'Hausgeldeinnahmen 900,00',
			'Zinserträge aus der Rücklage 5,00',
			'Zinsen aus der Erhaltungsrücklage 2,00',
			'Erhaltungsrücklage',
			'Habenzinsen 7,00',
			'Einnahmen',
			'Waschküche 20,00',
			'Erlöse Waschmarken 12,00',
			'Gesamteinnahmen 112,00',
			'Umlagefähige Kosten',
			'Hausreinigung 55,00',
			'Entwicklung der Erhaltungsrücklage',
			'Guthabenzinsen 17,00'
		);
		expect(suggestions.map((row) => row.kind)).toEqual([
			'associationIncome',
			'associationIncome',
			'associationIncome',
			'allocableCosts',
			'ignore',
			'ignore',
			'ignore',
			'ignore',
			'ignore',
			'ignore',
			'associationIncome',
			'checkIncome',
			'allocableCosts',
			'ignore'
		]);
		expect(sumAssociationLines(suggestions)).toMatchObject({
			associationIncome: 11200,
			allocableCosts: 4300,
			statedBalance: null,
			reserveWithdrawal: 0
		});
	});

	it('keeps the section across column headings and resets it at an expenses heading', () => {
		const header = 'Kostenart Gesamtkosten Schlüssel Gesamtanteile Ihr Anteil Ihre Kosten';
		const { suggestions } = read(
			'Nicht umlagefähige Kosten',
			header,
			'Rechtsschutzversicherung 900,00 € MEA 1.000,00 100,00 90,00 €',
			'Erträge',
			header,
			'Waschküche 20,00',
			'Erhaltungsrücklage',
			header,
			'Habenzinsen 5,00',
			'Kosten',
			header,
			'Hausreinigung 40,00'
		);
		expect(suggestions.map(({ kind }) => kind)).toEqual([
			'nonAllocableCosts',
			'ignore',
			'ignore',
			'allocableCosts'
		]);
	});

	it('keeps income and reserve headings distinct from tenant costs and credited interest', () => {
		const { suggestions } = read(
			'1. Umlagefähige Erträge',
			'Waschküche 5,00',
			'2. Nicht umlagefähige Erträge',
			'Waschküche 6,00',
			'Entwicklung Erhaltungsrücklage',
			'Habenzinsen 10,00'
		);
		expect(suggestions.map(({ kind }) => kind)).toEqual(['ignore', 'ignore', 'ignore']);
	});

	it.each(['Kosten ./. Erträge', 'Kosten – Erträge', 'Ausgaben − Einnahmen'])(
		'checks the net amount in %s without counting it as income',
		(label) => {
			const { suggestions } = read(
				'Hausmeister 100,00',
				'Waschmarkenverkäufe 20,00',
				'Erträge bereits abgezogen 20,00',
				label + ' 80,00',
				'Hausgeld 80,00'
			);
			expect(suggestions[2].kind).toBe('ignore');
			expect(suggestions[3].kind).toBe('checkNetTotal');
			expect(sumAssociationLines(suggestions)).toMatchObject({
				associationIncome: 2000,
				computedBalance: 0,
				warnings: [],
				blocked: false
			});
		}
	);

	it('treats a repeated deduction in the summary as a check, never as a second credit', () => {
		const { suggestions } = read(
			'Hausreinigung 250,00',
			'Verkauf von Waschmarken 30,00',
			'Gesamtkosten vor Erträgen 250,00',
			'abzgl. Einnahmen -30,00',
			'Kosten nach Erträgen 220,00',
			'Soll-Hausgeld 220,00',
			'Saldo Einnahmen und Ausgaben 220,00'
		);
		expect(suggestions.map(({ kind }) => kind)).toEqual([
			'allocableCosts',
			'associationIncome',
			'checkTotal',
			'checkIncome',
			'checkNetTotal',
			'feesDue',
			'ignore'
		]);
		expect(sumAssociationLines(suggestions)).toMatchObject({
			associationIncome: 3000,
			computedBalance: 0,
			blocked: false,
			warnings: []
		});
	});

	it('warns without a net comparison, blocks negative input and keeps net credits signed', () => {
		const lines = read('Guthabenzinsen 5,00', 'Soll-Hausgeld 0,00').suggestions;
		expect(sumAssociationLines(lines)).toMatchObject({
			computedBalance: -500,
			blocked: false,
			warnings: [expect.stringContaining('Vergleichswert')]
		});
		expect(
			sumAssociationLines([...lines, ...read('Abrechnungssumme -5,00').suggestions])
		).toMatchObject({
			warnings: [],
			blocked: false
		});
		expect(sumAssociationLines([...lines, { kind: 'checkIncome', amount: -500 }]).blocked).toBe(
			true
		);
		expect(
			sumAssociationLines([...lines, { kind: 'associationIncome', amount: -500 }]).blocked
		).toBe(true);
	});

	it('flags repeats, ignores balances, labor-only annexes and ambiguous rows, and warns about differences', () => {
		const { period, suggestions } = read(
			'Wirtschaftsjahr: 2024',
			'unlesbar',
			'1.200,00',
			'31.02.2024 – 31.12.2024',
			'Hauswart 1.200,00',
			'Hauswart 1.200,00',
			'Zwischensumme Hauswart 1.200,00',
			'Hauswart Arbeitskosten 800,00',
			'Endbestand Rücklage 5.000,00',
			'Rücklage Zinsen 200,00',
			'Hausgeld gezahlt 1.300,00',
			'Diverses 6,54',
			'Summe Kosten 1.500,00',
			'Abrechnungsspitze 100,00-'
		);
		expect(period).toEqual({ periodStart: '2024-01-01', periodEnd: '2024-12-31' });
		expect(suggestions[1].hint).toContain('Duplikat');
		expect(suggestions.slice(1, 8).every((s) => s.kind === 'ignore')).toBe(true);
		expect(sumAssociationLines(suggestions)).toMatchObject({
			total: 120000,
			statedBalance: -10000,
			warnings: [
				expect.stringContaining('300,00'),
				expect.stringContaining('1.300,00'),
				expect.stringContaining('Hausgeld')
			]
		});
	});
	it('identifies different WEG keys, credits and non-allocable repairs even for an allocable category', () => {
		const { suggestions, period } = read(
			'Gartenpflege Wohnfläche 72,50 von 725,00 1.100,00 110,00',
			'Müllabfuhr −8,04 €',
			'Reparatur Aufzug 200,00',
			'Zuführung Instandhaltungsrücklage 50,00'
		);
		expect(period).toBeUndefined();
		expect(suggestions[0]).toMatchObject({
			key: 'Wohnfläche',
			keyShare: 72.5,
			keyTotal: 725,
			amount: 11000,
			associationTotal: 110000
		});
		expect(suggestions[1]).toMatchObject({ betrkvItem: 8, amount: -804 });
		expect(suggestions[2].kind).toBe('nonAllocableCosts');
		expect(suggestions[3].kind).toBe('reserveContribution');
	});
	it('respects non-allocable sections and does not add a separate tax statement twice', () => {
		const { suggestions } = read(
			'Nicht umlagefähige Betriebskosten',
			'Hauswart 90,00',
			'Umlagefähige Kosten',
			'Gartenpflege 195,40',
			'Haushaltsnahe Dienstleistungen nach § 35a EStG',
			'Gartenpflege 125,00'
		);
		expect(suggestions.map((line) => line.kind)).toEqual([
			'nonAllocableCosts',
			'allocableCosts',
			'ignore'
		]);
		expect(sumAssociationLines(suggestions).total).toBe(28540);
	});

	it('keeps a Messdienst breakdown available for review without adding it to the WEG charge again', () => {
		const appendix = ['Anlage Heizkostenabrechnung', 'Heizkosten 825,55 €', 'Warmwasser 414,45 €'];
		const { suggestions } = read(
			'Heizung und Warmwasser 1.240,00 €',
			'Soll-Hausgeld 1.100,00 €',
			'Nachzahlung 140,00 €',
			...appendix
		);
		expect(suggestions.slice(-2).map((s) => s.kind)).toEqual(['ignore', 'ignore']);
		expect(sumAssociationLines(suggestions)).toMatchObject({ total: 124000, blocked: false });
		expect(sumAssociationLines(read(...appendix).suggestions).total).toBe(124000);
		const separate = read('Heizkosten 825,55 €', 'Warmwasserabrechnung', 'Warmwasser 414,45 €');
		expect(sumAssociationLines(separate.suggestions).total).toBe(124000);
	});

	it('keeps negative shares next to a positive total and treats subtotals as checks', () => {
		const { suggestions } = read(
			'Wasser 120,00 -10,00',
			'Hauswart 100,00',
			'Summe der umlagefähigen Kosten 90,00',
			'Gesamt nicht umlegbare Kosten 0,00',
			'Hausgeld Soll 100,00',
			'Abrechnungsergebnis 10,00-'
		);
		expect(suggestions[0]).toMatchObject({ amount: -1000, associationTotal: 12000 });
		expect(suggestions[2].kind).toBe('checkAllocable');
		expect(suggestions[3].kind).toBe('checkNonAllocable');
		expect(sumAssociationLines(suggestions)).toMatchObject({ total: 9000, warnings: [] });
	});

	it('reports overflow instead of silently importing a partial statement', () => {
		expect(read(...Array(maxImportLines + 3).fill('Versicherung 100,00')).suggestions).toHaveLength(
			maxImportLines + 1
		);
	});
});

describe('layouts and scope of an individual WEG PDF', () => {
	it('distinguishes WE allocation weights from apartment numbers on the same page', () => {
		const lines = [
			'Wohnung Nr. 7',
			'Verwaltervergütung 3.600,00 € WE 10 1 360,00 €',
			'Hausreinigung 4.200,00 € WE 1 / 10 420,00 €',
			'Gartenpflege WE 1/10 1.500,00 € 150,00 €',
			'Kosten gesamt Wohnung 3.600,00 €'
		].map((text) => ({ text, page: 1, top: 0, height: 0.02 }));
		const result = suggestAssociation(lines);
		expect(result.problem).toBeUndefined();
		expect(result.unit).toBe('7');
		expect(result.suggestions[1]).toMatchObject({
			amount: 42000,
			key: 'WE',
			keyShare: 1,
			keyTotal: 10
		});
		for (const text of ['WE 8', 'WE 8 300,00 €', 'Abrechnung WE Nr. 8 300,00 €']) {
			expect(suggestAssociation([...lines, { ...lines[0], text }]).problem).toContain(
				'Mehrere Wohnungen'
			);
		}
	});
	it('recognizes units and reports mixed selections as warnings, even on a single page', () => {
		expect(read('Einheit A-07', 'Wohnung Nr. A-07').unit).toBe('A-7');
		expect(read('Einheit A-07 / Wohnung B-08').problem).toContain('Mehrere Wohnungen');
		expect(read('Wirtschaftsjahr 2024', 'Jahresabrechnung 2025').problem).toContain(
			'Mehrere Wirtschaftsjahre'
		);
		expect(
			read('Abrechnungszeitraum 01.01.2025 - 31.12.2025', 'Wirtschaftsjahr 01.01.2025 - 30.06.2025')
				.problem
		).toBeTruthy();
		expect(
			read(
				'Leistung 01.02.2025 bis 28.02.2025',
				'Wirtschaftsjahr 01.01.2025 - 31.12.2025',
				'X'.repeat(2001)
			).period
		).toEqual({ periodStart: '2025-01-01', periodEnd: '2025-12-31' });
	});
	it('keeps invoice dates separate from the statement year and honors non-calendar years', () => {
		const invoice = 'Leistungszeitraum 01.02.2025 bis 28.02.2025';
		expect(read(invoice).period).toBeUndefined();
		expect(read(invoice, 'Jahresabrechnung 2025').period).toEqual({
			periodStart: '2025-01-01',
			periodEnd: '2025-12-31'
		});
		expect(read('01.10.2024 bis 30.09.2025').period).toEqual({
			periodStart: '2024-10-01',
			periodEnd: '2025-09-30'
		});
	});
	it('uses an explicit standalone range before a calendar-year label', () => {
		const period = { periodStart: '2025-07-01', periodEnd: '2026-06-30' };
		const range = '01.07.2025 - 30.06.2026';
		expect(read('Jahresabrechnung 2025', range)).toMatchObject({ period, problem: undefined });
		expect(read('Jahresabrechnung 2026', 'Zeitraum vom ' + range)).toMatchObject({
			period,
			problem: undefined
		});
		expect(read('Jahresabrechnung 2024', range).problem).toContain('Mehrere Wirtschaftsjahre');
		expect(read('Jahresabrechnung 2025', '01.01.2025 bis 31.12.2025', range).problem).toBeTruthy();
	});
	it('does not interpret the heating appendix as a second WEG year', () => {
		const heating = 'Abrechnungszeitraum 01.07.2024 - 30.06.2025';
		const title = 'Wirtschaftsjahr 01.01.2025 - 31.12.2025';
		const expected = {
			period: { periodStart: '2025-01-01', periodEnd: '2025-12-31' },
			problem: undefined
		};
		expect(read(title, 'Heizkostenabrechnung ' + heating)).toMatchObject(expected);
		expect(read('Jahresabrechnung 2025', 'Messdienst ' + heating)).toMatchObject(expected);
		const samePage = (...text: string[]) =>
			suggestAssociation(text.map((text) => ({ text, page: 1, top: 0, height: 0.02 })));
		expect(samePage(title, 'Heizkostenabrechnung', heating)).toMatchObject(expected);
		expect(samePage('Heizkostenabrechnung', heating, title)).toMatchObject(expected);
		expect(samePage('Heizkostenabrechnung', heating, 'Jahresabrechnung 2025')).toMatchObject(
			expected
		);
		expect(read('Heizkostenabrechnung', title, 'Jahresabrechnung 2026').problem).toBeTruthy();
	});
	it('keeps multi-page heating annexes and Einzelabrechnung Heizkosten from resetting tracking', () => {
		const result = read(
			'Wirtschaftsjahr 01.01.2025 - 31.12.2025',
			'Heizkostenabrechnung',
			'Einzelabrechnung Heizkosten 01.07.2024 - 30.06.2025',
			'Abrechnungszeitraum 01.07.2024 - 30.06.2025'
		);
		expect(result).toMatchObject({
			period: { periodStart: '2025-01-01', periodEnd: '2025-12-31' },
			warnings: [],
			problem: undefined
		});
	});
	it('ignores reserve development, § 35a annexes and prior-year/Wirtschaftsplan lines for periods', () => {
		const result = read(
			'Wirtschaftsjahr 2025',
			'Nachzahlung aus Vorjahr 01.01.2024 - 31.12.2024',
			'Saldo aus 2024',
			'Beschluss Wirtschaftsplan 2026',
			'Entwicklung der Erhaltungsrücklage 01.01.2024 - 31.12.2024',
			'Abrechnungsjahr 2024',
			'§ 35a EStG Bescheinigung',
			'Bescheinigung zur Jahresabrechnung 2024'
		);
		expect(result).toMatchObject({
			period: { periodStart: '2025-01-01', periodEnd: '2025-12-31' },
			warnings: [],
			problem: undefined
		});
	});
	it('normalizes leading zeros in unit numbers and ignores non-unit quantifiers and key labels', () => {
		const result = read(
			'Wohnung 04',
			'WE 4',
			'Abrechnungszeitraum 12 Monate',
			'Einheit 3 Zimmer',
			'Verteilt nach WE 10',
			'Schlüssel: WE 12'
		);
		expect(result).toMatchObject({
			unit: '4',
			warnings: [],
			problem: undefined
		});
	});
	it('reports both unit and year ambiguity together without hiding extracted lines', () => {
		const result = read(
			'Wohnung 04',
			'Wohnung 05',
			'Jahresabrechnung 2024',
			'Jahresabrechnung 2025',
			'Hausreinigung 420,00 €'
		);
		expect(result.warnings).toHaveLength(2);
		expect(result.warnings[0]).toContain('Mehrere Wohnungen');
		expect(result.warnings[1]).toContain('Mehrere Wirtschaftsjahre');
		expect(result.suggestions).toHaveLength(1);
	});
	it('requires the planned fees and only tolerates rounding within one euro', () => {
		const costs = 'Gebäudeversicherung 357,00 €';
		const fees = 'Soll-Hausgeld 0,00 €';
		const totals = (...lines: string[]) => sumAssociationLines(read(costs, ...lines).suggestions);
		expect(totals().blocked).toBe(true);
		expect(totals(fees, 'Nachzahlung 358,00 €')).toMatchObject({
			blocked: false,
			warnings: [expect.stringContaining('1,00')]
		});
		expect(totals(fees, 'Nachzahlung 358,01 €').blocked).toBe(true);
	});
	it('never substitutes actual payments or arrears for planned Hausgeld', () => {
		const costs = 'Hausreinigung 3.277,00 €';
		const paid = 'Bezahltes Hausgeld 3.100,00 €';
		const missing = read(costs, paid, 'Nachzahlung 177,00 €');
		expect(sumAssociationLines(missing.suggestions)).toMatchObject({ feesDue: 0, blocked: true });
		const complete = read(
			costs,
			'Soll-Hausgeld 3.200,00 €',
			'Hausgeldzahlungen 3.100,00 €',
			'Hausgeldrückstand 100,00 €',
			'Abrechnungsspitze 77,00 €'
		);
		expect(sumAssociationLines(complete.suggestions)).toMatchObject({
			feesDue: 320000,
			computedBalance: 7700,
			warnings: []
		});
	});
	it('only assigns the separate weights below their own heading and flags reversed amounts', () => {
		const row = 'Gartenpflege 1.500,00 € MEA 1.000,00 83,50 125,25 €';
		const { suggestions } = suggestAssociation(
			[
				'Kostenart Gesamtkosten Schlüssel Gesamtanteile Ihr Anteil Ihre Kosten',
				row,
				'Kostenart Ihr Anteil Gesamtbetrag',
				'Hausreinigung 420,00 € 5.040,00 €'
			].map((text) => ({ text, page: 1, top: 0, height: 0.02 }))
		);
		expect(suggestions[0]).toMatchObject({
			amount: 12525,
			keyTotal: 1000,
			keyShare: 83.5,
			associationTotal: 150000
		});
		expect(suggestions[1]).toMatchObject({
			kind: 'ignore',
			hint: expect.stringContaining('Spalte')
		});
		expect(read(row).suggestions[0].keyTotal).toBeUndefined();
	});
	it('only offers unique labor evidence and never adds it to the bill', () => {
		const cost = 'Hausreinigung 420,00 €';
		const labor = 'Hausreinigung Arbeitskosten 300,00 €';
		const { suggestions } = read(cost, '§ 35a EStG', labor);
		expect(suggestions[0].labor).toMatchObject({ amount: 30000, source: { page: 3 } });
		expect(sumAssociationLines(suggestions).total).toBe(42000);
		for (const lines of [
			[cost, labor, labor],
			[cost, 'Treppenhausreinigung 220,00 €', labor],
			[
				'Wartung Aufzug 200,00 €',
				'Reparatur Aufzug 350,00 €',
				'§ 35a EStG',
				'Reparatur Aufzug Arbeitskosten 150,00 €'
			],
			[cost, 'Hausreinigung Lohnanteil 500,00 €']
		])
			expect(read(...lines).suggestions[0].labor).toBeUndefined();
	});
	it('omits heating annex breakdowns under Einzelabrechnung Heizkosten without double-counting', () => {
		const result = read(
			'Wirtschaftsjahr 01.01.2025 - 31.12.2025',
			'Heizkosten 1.240,00 €',
			'Einzelabrechnung Heizkosten',
			'Grundkosten Heizung 372,00 €',
			'Verbrauchskosten Heizung 868,00 €'
		);
		expect(sumAssociationLines(result.suggestions).allocableCosts).toBe(124000);
		expect(result.suggestions.slice(1).every((row) => row.kind === 'ignore')).toBe(true);
	});
	it('omits a single renamed heating total in an Einzelabrechnung Heizkosten annex', () => {
		const result = read(
			'Wirtschaftsjahr 01.01.2025 - 31.12.2025',
			'Heizkosten 1.240,00 €',
			'Einzelabrechnung Heizkosten',
			'Heizungskosten 1.240,00 €'
		);
		expect(sumAssociationLines(result.suggestions).allocableCosts).toBe(124000);
		expect(result.suggestions[1].kind).toBe('ignore');
	});
	it('omits both breakdown rows and a renamed subtotal in an Einzelabrechnung Heizkosten annex', () => {
		const result = read(
			'Wirtschaftsjahr 01.01.2025 - 31.12.2025',
			'Heizkosten 1.240,00 €',
			'Einzelabrechnung Heizkosten',
			'Grundkosten Heizung 372,00 €',
			'Verbrauchskosten Heizung 868,00 €',
			'Heizung und Warmwasser 1.240,00 €'
		);
		expect(sumAssociationLines(result.suggestions).allocableCosts).toBe(124000);
		expect(result.suggestions.slice(1).every((row) => row.kind === 'ignore')).toBe(true);
	});
	it('keeps multi-page Einzelabrechnung Heizkosten annexes from triggering a second-year warning', () => {
		const result = read(
			'Wirtschaftsjahr 01.01.2025 - 31.12.2025',
			'Heizkosten 1.240,00 €',
			'Einzelabrechnung Heizkosten 01.07.2024 - 30.06.2025',
			'Abrechnungszeitraum 01.07.2024 - 30.06.2025',
			'Grundkosten Heizung 372,00 €',
			'Verbrauchskosten Heizung 868,00 €'
		);
		expect(result).toMatchObject({
			period: { periodStart: '2025-01-01', periodEnd: '2025-12-31' },
			warnings: [],
			problem: undefined
		});
		expect(sumAssociationLines(result.suggestions).allocableCosts).toBe(124000);
	});
	it('suppresses Messdienst breakdowns under common German headings, subtotals, rounding diffs, and annex balances', () => {
		const headings = [
			'Anlage 1: Einzelabrechnung Heizkosten',
			'Abrechnung der Heizkosten',
			'Einzelabrechnung der Heizkosten',
			'Heizkosten- und Warmwasserabrechnung',
			'Techem Heizkostenabrechnung',
			'Anlage 1: Techem Einzelabrechnung Heizkosten',
			'Fernwärmeabrechnung',
			'Einzelabrechnung Heizkosten Saldo 140,00 €'
		];
		for (const heading of headings) {
			const result = read(
				'Wirtschaftsjahr 01.01.2025 - 31.12.2025',
				'Heizkosten 1.240,00 €',
				'Soll-Hausgeld 1.100,00 €',
				'Nachzahlung 140,00 €',
				heading,
				'Abrechnungszeitraum 01.07.2024 - 30.06.2025',
				'Grundkosten Heizung 282,00 €',
				'Verbrauchskosten Heizung 657,99 €',
				'Heizkosten 940,00 €',
				'Warmwasser 300,00 €',
				'Vorauszahlungen 1.200,00 €',
				'Guthaben 40,00 €'
			);
			expect(result.warnings, heading).toEqual([]);
			expect(sumAssociationLines(result.suggestions), heading).toMatchObject({
				allocableCosts: 124000,
				feesDue: 110000,
				statedBalance: 14000,
				blocked: false
			});
		}
	});
	it('keeps § 35a annexes active across umlagefähig subheadings, ignores percentages, and preserves combined Nachzahlung/Guthaben sign', () => {
		const result = read(
			'Hausgeldabrechnung 2025',
			'Heizung 30,00 % Grundkosten / 70,00 % Verbrauchskosten',
			'Gartenpflege 200,00 €',
			'Soll-Hausgeld 123,00 €',
			'Abrechnungsspitze (Nachzahlung / Guthaben) 77,00 €',
			'§ 35a EStG Bescheinigung',
			'Umlagefähige Handwerkerleistungen',
			'Gartenpflege 150,00 €'
		);
		expect(sumAssociationLines(result.suggestions)).toMatchObject({
			allocableCosts: 20000,
			feesDue: 12300,
			statedBalance: 7700,
			blocked: false,
			warnings: []
		});
	});
});
