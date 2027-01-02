import { describe, expect, it } from 'vitest';
import { parseCsv, toRecords } from '../csv';
import {
	applyRules,
	suggestContraAccount,
	detectPreset,
	fingerprintInput,
	fingerprintRows,
	formatIban,
	genericHeaderRow,
	mapRecord,
	mapRecords,
	normalizeIban,
	parseBankFile,
	proposeGenericMapping,
	rememberedRule,
	rememberStep,
	ruleMatches,
	splitComdirectText,
	suggestLease,
	type BankRow,
	type Rule
} from './bank-matching';

// One fixture per bank, as the bank writes it (semicolons, German dates and amounts, preambles).

const sparkasseCamt = [
	'Auftragskonto;Buchungstag;Valutadatum;Buchungstext;Verwendungszweck;Glaeubiger ID;Mandatsreferenz;Kundenreferenz (End-to-End);Sammlerreferenz;Lastschrift Ursprungsbetrag;Auslagenersatz Ruecklastschrift;Beguenstigter/Zahlungspflichtiger;Kontonummer/IBAN;BIC (SWIFT-Code);Betrag;Waehrung;Info',
	'DE02120300000000202051;01.10.26;01.10.26;GUTSCHR. UEBERWEISUNG;Miete Oktober;;;;;;;Max Müller;DE12500105175407324931;INGDDEFFXXX;850,00;EUR;Umsatz gebucht',
	'DE02120300000000202051;02.10.26;02.10.26;ONLINE-UEBERWEISUNG;Hausmeister September;;;;;;;Hausmeister GmbH;DE89370400440532013000;COBADEFFXXX;-120,50;EUR;Umsatz gebucht'
].join('\n');

const sparkasseMt940 = [
	'Auftragskonto;Buchungstag;Valutadatum;Buchungstext;Verwendungszweck;Beguenstigter/Zahlungspflichtiger;Kontonummer;BLZ;Betrag;Waehrung;Info',
	'12345678;03.10.26;03.10.26;GUTSCHRIFT;Miete Oktober Schmidt;Erika Schmidt;DE12500105175407324931;50010517;640,00;EUR;Umsatz gebucht'
].join('\n');

const volksbank = [
	'Bezeichnung Auftragskonto;IBAN Auftragskonto;BIC Auftragskonto;Bankname Auftragskonto;Buchungstag;Valuta;Name Zahlungsbeteiligter;IBAN Zahlungsbeteiligter;BIC (SWIFT-Code) Zahlungsbeteiligter;Buchungstext;Verwendungszweck;Betrag;Waehrung;Saldo nach Buchung;Bemerkung;Kategorie;Steuerrelevant;Glaeubiger ID;Mandatsreferenz',
	'Girokonto;DE02120300000000202051;BYLADEM1001;Volksbank;04.10.2026;04.10.2026;Erika Schmidt;DE12 5001 0517 5407 3249 31;INGDDEFFXXX;Überweisungsgutschr.;Miete 10/2026 Wohnung 2;640,00;EUR;3.000,00;;;;;'
].join('\n');

const ing = [
	'Umsatzanzeige;Datei erstellt am: 20.10.2026 10:00',
	'IBAN;DE12 5001 0517 5407 3249 31',
	'',
	'Buchung;Valuta;Auftraggeber/Empfänger;Buchungstext;Verwendungszweck;Saldo;Währung;Betrag;Währung',
	'05.10.2026;05.10.2026;Max Müller;Gutschrift;Miete Oktober;1.234,56;EUR;850,00;EUR',
	'06.10.2026;06.10.2026;Stadtwerke;Lastschrift;Abschlag Strom;384,56;EUR;-850,00;EUR'
].join('\n');

const ingNewWithBalance = [
	'Umsatzanzeige;Datei erstellt am: 02.01.2027 10:00',
	'',
	'IBAN;DE02 1203 0000 0000 2020 51',
	'Kontoname;Girokonto',
	'Bank;ING',
	'Kunde;Max Muster',
	'Zeitraum;23.04.2026 - 23.04.2026',
	'Saldo;1.000,00;EUR',
	'',
	'Sortierung;Datum absteigend',
	'',
	'Buchung;Wertstellungsdatum;Auftraggeber/Empfänger;Buchungstext;Verwendungszweck;Referenz;Saldo;Währung;Betrag;Währung',
	'23.04.2026;24.04.2026;WEG Musterstr. 1;Gutschrift;Guthaben Hausgeld 2025;;1.000,00;EUR;100,00;EUR'
].join('\n');

const ingNewWithoutBalance = [
	'Umsatzanzeige;Datei erstellt am: 02.01.2027 10:00',
	'',
	'Buchung;Wertstellungsdatum;Auftraggeber/Empfänger;Buchungstext;Verwendungszweck;Referenz;Betrag;Währung',
	'23.04.2026;24.04.2026;WEG Musterstr. 1;Gutschrift;Guthaben Hausgeld 2025;REF-1;100,00;EUR'
].join('\n');

const dkb = [
	'"Konto";"Girokonto DE02120300000000202051"',
	'',
	'"Kontostand vom 20.10.2026:";"3.000,00 €"',
	'',
	'"Buchungsdatum";"Wertstellung";"Status";"Zahlungspflichtige*r";"Zahlungsempfänger*in";"Verwendungszweck";"Umsatztyp";"IBAN";"Betrag (€)";"Gläubiger-ID";"Mandatsreferenz";"Kundenreferenz"',
	'"07.10.26";"07.10.26";"Gebucht";"Max Müller";"Oliver Beispiel";"Miete Oktober";"Eingang";"DE12500105175407324931";"850,00";"";"";""',
	'"08.10.26";"08.10.26";"Gebucht";"Oliver Beispiel";"Hausmeister GmbH";"Rechnung 4711";"Ausgang";"DE89370400440532013000";"-120,50";"";"";""',
	'"09.10.26";"";"Vorgemerkt";"Erika Schmidt";"Oliver Beispiel";"Miete";"Eingang";"DE12500105175407324931";"640,00";"";"";""'
].join('\n');

const comdirect = [
	';',
	'"Umsätze Girokonto";"Zeitraum: 30 Tage"',
	'"Neuer Kontostand";"3.000,00 EUR"',
	'',
	'"Buchungstag";"Wertstellung (Valuta)";"Vorgang";"Buchungstext";"Umsatz in EUR";',
	'"10.10.2026";"10.10.2026";"Übertrag / Überweisung";"Auftraggeber: Max Müller Buchungstext: Miete Oktober Ref. 7XY123";"850,00";',
	'"11.10.2026";"11.10.2026";"Lastschrift / Belastung";"Empfänger: Stadtwerke Buchungstext: Abschlag Strom Ref. ABC";"-120,50";'
].join('\n');

function records(text: string) {
	const rows = parseCsv(text);
	const detected = detectPreset(rows);
	if (!detected) throw new Error('no preset');
	return {
		preset: detected.preset,
		results: mapRecords(
			toRecords(rows, detected.headerIndex),
			detected.preset.mapping,
			detected.preset.skip
		)
	};
}

function row(result: { ok: boolean }): BankRow {
	if (!('row' in result)) throw new Error('row expected');
	return result.row as BankRow;
}

describe('detectPreset and mapRecords', () => {
	it('reads a Sparkasse CSV-CAMT export', () => {
		const { preset, results } = records(sparkasseCamt);
		expect(preset.id).toBe('sparkasse-camt');
		expect(results.map(row)).toEqual([
			{
				bookingDate: '2026-10-01',
				valueDate: '2026-10-01',
				amount: 85000,
				counterpartName: 'Max Müller',
				counterpartIban: 'DE12500105175407324931',
				purpose: 'Miete Oktober',
				externalId: null
			},
			{
				bookingDate: '2026-10-02',
				valueDate: '2026-10-02',
				amount: -12050,
				counterpartName: 'Hausmeister GmbH',
				counterpartIban: 'DE89370400440532013000',
				purpose: 'Hausmeister September',
				externalId: null
			}
		]);
	});

	it('reads the older Sparkasse CSV-MT940 export', () => {
		const { preset, results } = records(sparkasseMt940);
		expect(preset.id).toBe('sparkasse-mt940');
		expect(row(results[0])).toMatchObject({
			bookingDate: '2026-10-03',
			amount: 64000,
			counterpartName: 'Erika Schmidt',
			counterpartIban: 'DE12500105175407324931',
			purpose: 'Miete Oktober Schmidt'
		});
	});

	it('reads a Volksbank export and strips the spaces of the IBAN', () => {
		const { preset, results } = records(volksbank);
		expect(preset.id).toBe('volksbank');
		expect(row(results[0])).toMatchObject({
			bookingDate: '2026-10-04',
			valueDate: '2026-10-04',
			amount: 64000,
			counterpartName: 'Erika Schmidt',
			counterpartIban: 'DE12500105175407324931',
			purpose: 'Miete 10/2026 Wohnung 2'
		});
	});

	it('reads an ING export below its preamble lines, without an IBAN column', () => {
		const { preset, results } = records(ing);
		expect(preset.id).toBe('ing');
		expect(results.map(row)).toEqual([
			{
				bookingDate: '2026-10-05',
				valueDate: '2026-10-05',
				amount: 85000,
				counterpartName: 'Max Müller',
				counterpartIban: null,
				purpose: 'Miete Oktober',
				externalId: null
			},
			{
				bookingDate: '2026-10-06',
				valueDate: '2026-10-06',
				amount: -85000,
				counterpartName: 'Stadtwerke',
				counterpartIban: null,
				purpose: 'Abschlag Strom',
				externalId: null
			}
		]);
	});

	it('reads the new ING format with Wertstellungsdatum and Referenz, with or without Saldo', () => {
		for (const fixture of [ingNewWithBalance, ingNewWithoutBalance]) {
			const parsed = parseBankFile(fixture);
			expect(parsed?.preset?.id).toBe('ing');
			expect(parsed?.preset?.name).toBe('ING');
			expect(parsed?.results.map(row)).toEqual([
				{
					bookingDate: '2026-04-23',
					valueDate: '2026-04-24',
					amount: 10000,
					counterpartName: 'WEG Musterstr. 1',
					counterpartIban: null,
					purpose: 'Guthaben Hausgeld 2025',
					externalId: null
				}
			]);
		}
		expect(parseBankFile(ing)?.preset?.id).toBe('ing');
	});

	it('reads a DKB export: payer for incoming, payee for outgoing, pending rows left out', () => {
		const { preset, results } = records(dkb);
		expect(preset.id).toBe('dkb');
		expect(results).toEqual([
			{
				ok: true,
				row: {
					bookingDate: '2026-10-07',
					valueDate: '2026-10-07',
					amount: 85000,
					counterpartName: 'Max Müller',
					counterpartIban: 'DE12500105175407324931',
					purpose: 'Miete Oktober',
					externalId: null
				}
			},
			{
				ok: true,
				row: {
					bookingDate: '2026-10-08',
					valueDate: '2026-10-08',
					amount: -12050,
					counterpartName: 'Hausmeister GmbH',
					counterpartIban: 'DE89370400440532013000',
					purpose: 'Rechnung 4711',
					externalId: null
				}
			},
			{ ok: false, reason: 'Noch nicht gebucht (vorgemerkt)' }
		]);
	});

	it('reads a comdirect export and splits counterpart and purpose out of the text', () => {
		const { preset, results } = records(comdirect);
		expect(preset.id).toBe('comdirect');
		expect(results.map(row)).toEqual([
			{
				bookingDate: '2026-10-10',
				valueDate: '2026-10-10',
				amount: 85000,
				counterpartName: 'Max Müller',
				counterpartIban: null,
				purpose: 'Miete Oktober',
				externalId: null
			},
			{
				bookingDate: '2026-10-11',
				valueDate: '2026-10-11',
				amount: -12050,
				counterpartName: 'Stadtwerke',
				counterpartIban: null,
				purpose: 'Abschlag Strom',
				externalId: null
			}
		]);
	});

	it('maps a known header in other capitalization, including the skip column', () => {
		const header = dkb.split('\n')[4];
		const parsed = parseBankFile(dkb.replace(header, header.toUpperCase()));
		expect(parsed?.preset?.id).toBe('dkb');
		expect(parsed?.results.map((result) => result.ok)).toEqual([true, true, false]);
		expect(row(parsed!.results[0])).toMatchObject({ amount: 85000, counterpartName: 'Max Müller' });
	});

	it('knows no preset for a spreadsheet of its own', () => {
		const rows = parseCsv('Datum;Text;Betrag\n01.10.2026;Miete;850,00');
		expect(detectPreset(rows)).toBeUndefined();
	});

	it('disambiguates duplicate column headers in generic CSV files and reads the chosen position', () => {
		const csv = [
			'Datum;;Betrag;Betrag;Betrag (2);Währung;Währung',
			'01.10.2026;ignored;100,00;250,50;375,25;EUR;USD'
		].join('\n');
		const initial = parseBankFile(csv);
		expect(initial?.preset).toBeUndefined();
		expect(initial?.columns).toEqual([
			'Datum',
			'Betrag',
			'Betrag (3)',
			'Betrag (2)',
			'Währung',
			'Währung (2)'
		]);
		const proposed = proposeGenericMapping(initial!.columns);
		expect(proposed.bookingDate).toBe('Datum');
		expect(proposed.amount).toBe('Betrag');

		const baseMapping = {
			bookingDate: 'Datum',
			valueDate: null,
			counterpartName: null,
			counterpartIban: null,
			purpose: 'Währung (2)'
		};
		expect(row(parseBankFile(csv, { ...baseMapping, amount: 'Betrag' })!.results[0])).toMatchObject(
			{ bookingDate: '2026-10-01', amount: 10000, purpose: 'USD' }
		);
		expect(
			row(parseBankFile(csv, { ...baseMapping, amount: 'Betrag (3)' })!.results[0])
		).toMatchObject({ bookingDate: '2026-10-01', amount: 25050, purpose: 'USD' });
		expect(
			row(parseBankFile(csv, { ...baseMapping, amount: 'Betrag (2)' })!.results[0])
		).toMatchObject({ bookingDate: '2026-10-01', amount: 37525, purpose: 'USD' });
	});
});

describe('genericHeaderRow', () => {
	it('takes the first row as wide as the widest, skipping preamble lines', () => {
		const rows = parseCsv('Export;20.10.2026\n\nDatum;Text;Betrag\n01.10.2026;Miete;850,00');
		expect(genericHeaderRow(rows)).toBe(1);
	});

	it('is -1 for an empty file or one without columns', () => {
		expect(genericHeaderRow([])).toBe(-1);
		expect(genericHeaderRow([['Kontoauszug']])).toBe(-1);
	});
});

describe('proposeGenericMapping', () => {
	it('maps the columns by their names, ignoring case and spaces', () => {
		expect(proposeGenericMapping(['Datum', ' name ', 'Verwendungszweck', 'BETRAG'])).toEqual({
			bookingDate: 'Datum',
			valueDate: '',
			amount: 'BETRAG',
			counterpartName: ' name ',
			counterpartIban: '',
			purpose: 'Verwendungszweck'
		});
	});

	it('gives every column to one field only and prefers the earlier name', () => {
		expect(proposeGenericMapping(['Buchungstag', 'Datum', 'Wertstellung', 'IBAN', 'Text'])).toEqual(
			{
				bookingDate: 'Buchungstag',
				valueDate: 'Wertstellung',
				amount: '',
				counterpartName: '',
				counterpartIban: 'IBAN',
				purpose: 'Text'
			}
		);
	});

	it('leaves every field empty for unknown names', () => {
		expect(Object.values(proposeGenericMapping(['Spalte 1', 'Spalte 2']))).toEqual([
			'',
			'',
			'',
			'',
			'',
			''
		]);
	});
});

describe('mapRecord', () => {
	const mapping = {
		bookingDate: 'Datum',
		valueDate: null,
		amount: 'Betrag',
		counterpartName: 'Name',
		counterpartIban: null,
		purpose: 'Text'
	};

	it('names the invalid date or amount in German', () => {
		expect(mapRecord({ Datum: 'gestern', Betrag: '1', Name: '', Text: '' }, mapping)).toEqual({
			ok: false,
			reason: 'Ungültiges Datum „gestern“'
		});
		expect(mapRecord({ Datum: '01.10.2026', Betrag: 'viel', Name: '', Text: '' }, mapping)).toEqual(
			{
				ok: false,
				reason: 'Ungültiger Betrag „viel“'
			}
		);
	});

	it('collapses whitespace and leaves missing optional columns empty', () => {
		expect(
			mapRecord(
				{ Datum: '2026-10-01', Betrag: '1.234,56', Name: ' Max   Müller ', Text: '' },
				mapping
			)
		).toEqual({
			ok: true,
			row: {
				bookingDate: '2026-10-01',
				valueDate: null,
				amount: 123456,
				counterpartName: 'Max Müller',
				counterpartIban: null,
				purpose: '',
				externalId: null
			}
		});
	});

	it('reads a value date when there is one, else none, and an empty cell for a column the file lacks', () => {
		const withValue = { ...mapping, valueDate: 'Valuta', externalId: 'Ref' };
		const row = (Valuta: string) =>
			mapRecord({ Datum: '01.10.2026', Valuta, Betrag: '5', Name: 'A', Text: 'B' }, withValue);
		expect(row('02.10.2026')).toMatchObject({ ok: true, row: { valueDate: '2026-10-02' } });
		expect(row('irgendwann')).toMatchObject({ ok: true, row: { valueDate: null } });
		expect(row('')).toMatchObject({ ok: true, row: { valueDate: null, externalId: null } });
	});

	it('maps a record without the skip column as usual', () => {
		const skip = { column: 'Status', value: 'Vorgemerkt', reason: 'vorgemerkt' };
		const record = { Datum: '01.10.2026', Betrag: '5', Name: 'A', Text: 'B' };
		expect(mapRecords([record, { ...record, Status: 'Vorgemerkt' }], mapping, skip)).toEqual([
			expect.objectContaining({ ok: true }),
			{ ok: false, reason: 'vorgemerkt' }
		]);
	});
});

describe('fingerprints', () => {
	const line: BankRow = {
		bookingDate: '2026-10-01',
		valueDate: '2026-10-01',
		amount: 85000,
		counterpartName: 'Max  Müller',
		counterpartIban: 'DE12500105175407324931',
		purpose: ' Miete Oktober ',
		externalId: null
	};

	it('hashes bookingDate|amount|name|iban|purpose|occurrence, normalized', () => {
		expect(fingerprintInput(line, 0)).toBe(
			'2026-10-01|85000|Max Müller|DE12500105175407324931|Miete Oktober|0'
		);
	});

	it('numbers identical lines within a file and hashes with SHA-256', async () => {
		const rows = await fingerprintRows([line, { ...line, amount: -100 }, line]);
		expect(rows.map((row) => row.occurrence)).toEqual([0, 0, 1]);
		// sha256 of the inputs above with occurrence 0 and 1, computed once with Node's crypto.
		expect(rows[0].fingerprint).toBe(
			'82f93249ca9ba06a85dd58dc671cf7cb454965ccf9162222a4196175b4211f3a'
		);
		expect(rows[2].fingerprint).toBe(
			'ea9eccd21edf98b9a7b5dae9e83262fbbf7e73886aa272ebebfe189b06edff0c'
		);
		expect(rows[1].fingerprint).toMatch(/^[0-9a-f]{64}$/);
		expect(rows[1].fingerprint).not.toBe(rows[0].fingerprint);
	});

	it('gives the same fingerprints for the same file again', async () => {
		const first = await fingerprintRows([line, line]);
		const second = await fingerprintRows([line, line]);
		expect(second.map((row) => row.fingerprint)).toEqual(first.map((row) => row.fingerprint));
	});
});

describe('ibans', () => {
	it('normalizes and formats in groups of four', () => {
		expect(normalizeIban(' de12 5001 0517 5407 3249 31 ')).toBe('DE12500105175407324931');
		expect(normalizeIban('')).toBeNull();
		expect(normalizeIban(null)).toBeNull();
		expect(formatIban(' ')).toBe('');
		expect(formatIban('DE12500105175407324931')).toBe('DE12 5001 0517 5407 3249 31');
	});
});

describe('splitComdirectText', () => {
	it('keeps the whole text as purpose when it has no parts', () => {
		expect(splitComdirectText('Zinsen 3. Quartal')).toEqual({
			counterpartName: '',
			purpose: 'Zinsen 3. Quartal'
		});
	});
});

describe('rules', () => {
	const transaction = {
		amount: 85000,
		counterpartName: 'Max Müller',
		counterpartIban: 'DE12500105175407324931',
		purpose: 'Miete Oktober Wohnung 2'
	};
	const rules: Rule[] = [
		{
			id: 'r1',
			leaseId: 'l1',
			contraAccountId: null,
			field: 'purpose',
			pattern: 'wohnung 1',
			direction: 'incoming',
			confirmed: true
		},
		{
			id: 'r2',
			leaseId: 'l2',
			contraAccountId: null,
			field: 'counterpartName',
			pattern: 'müller',
			direction: 'incoming',
			confirmed: false
		},
		{
			id: 'r3',
			leaseId: 'l3',
			contraAccountId: null,
			field: 'counterpartIban',
			pattern: 'DE12 5001 0517 5407 3249 31',
			direction: 'incoming',
			confirmed: true
		}
	];

	it('matches case-insensitively, IBANs without spaces', () => {
		expect(ruleMatches(rules[0], transaction)).toBe(false);
		expect(ruleMatches(rules[1], transaction)).toBe(true);
		expect(ruleMatches(rules[2], transaction)).toBe(true);
		expect(
			ruleMatches({ field: 'purpose', pattern: '', direction: 'both', leaseId: null }, transaction)
		).toBe(false);
		expect(ruleMatches(rules[2], { ...transaction, counterpartIban: null })).toBe(false);
	});

	it('applies the first confirmed rule, a lease rule to incoming amounts only', () => {
		expect(applyRules(rules, transaction)?.id).toBe('r3');
		expect(applyRules(rules, { ...transaction, amount: -85000 })).toBeUndefined();
		expect(applyRules([rules[1]], transaction)).toBeUndefined();
	});

	it('books a Gegenkonto rule in the direction it names', () => {
		const contra: Rule = {
			...rules[2],
			id: 'r4',
			leaseId: null,
			contraAccountId: 'c1',
			direction: 'both'
		};
		const outgoing = { ...transaction, amount: -85000 };
		expect(applyRules([contra], outgoing)?.id).toBe('r4');
		expect(applyRules([contra], transaction)?.id).toBe('r4');
		// The lease rule ahead takes incoming money only, so the outgoing goes on to the next rule.
		expect(applyRules([rules[2], contra], outgoing)?.id).toBe('r4');
		const paidOut: Rule = { ...contra, direction: 'outgoing' };
		expect(applyRules([paidOut], outgoing)?.id).toBe('r4');
		expect(applyRules([paidOut], transaction)).toBeUndefined();
		const paidIn: Rule = { ...contra, direction: 'incoming' };
		expect(applyRules([paidIn], outgoing)).toBeUndefined();
		expect(applyRules([paidIn], transaction)?.id).toBe('r4');
	});

	it('keeps rent and money paid to the same tenant apart', () => {
		// The tenant pays rent and is paid for the Hausordnung from the same IBAN.
		const hausordnung: Rule = {
			...rules[2],
			id: 'r5',
			leaseId: null,
			contraAccountId: 'c2',
			direction: 'outgoing'
		};
		const both = [rules[2], hausordnung];
		const outgoing = { ...transaction, amount: -4500 };
		expect(applyRules(both, transaction)?.id).toBe('r3');
		expect(applyRules(both, outgoing)?.id).toBe('r5');
		expect(suggestContraAccount(outgoing, both)).toBe('c2');
		expect(suggestContraAccount(transaction, both)).toBeUndefined();
		// A lease rule says incoming, whatever its column holds.
		expect(ruleMatches({ ...rules[2], direction: 'both' }, outgoing)).toBe(false);
	});

	it('suggests a Gegenkonto when the first matching rule names one', () => {
		const contra: Rule = { ...rules[1], id: 'r4', leaseId: null, contraAccountId: 'c1' };
		expect(suggestContraAccount(transaction, [contra, rules[2]])).toBe('c1');
		expect(suggestContraAccount(transaction, [rules[2], contra])).toBeUndefined();
		expect(suggestContraAccount(transaction, [])).toBeUndefined();
		expect(
			suggestLease(transaction, { rules: [contra], leaseByIban: new Map(), leases: [] })
		).toBeUndefined();
	});

	it('suggests by rule, then IBAN, then last name, then unit name', () => {
		const leases = [
			{ id: 'l1', lastNames: ['Schmidt'], unitNames: ['Wohnung 1'] },
			{ id: 'l2', lastNames: ['Müller'], unitNames: ['Wohnung 2', 'Stellplatz 3'] }
		];
		const leaseByIban = new Map([['DE12500105175407324931', 'l1']]);
		const incoming = transaction;

		expect(suggestLease(incoming, { rules, leaseByIban, leases })).toEqual({
			leaseId: 'l2',
			source: 'rule'
		});
		expect(suggestLease(incoming, { rules: [], leaseByIban, leases })).toEqual({
			leaseId: 'l1',
			source: 'iban'
		});
		expect(suggestLease(incoming, { rules: [], leaseByIban: new Map(), leases })).toEqual({
			leaseId: 'l2',
			source: 'name'
		});
		expect(
			suggestLease(
				{ ...incoming, counterpartName: 'Unbekannt', purpose: 'Miete Stellplatz 3' },
				{ rules: [], leaseByIban: new Map(), leases }
			)
		).toEqual({ leaseId: 'l2', source: 'unit' });
		expect(
			suggestLease(
				{ ...incoming, counterpartName: 'Unbekannt', purpose: 'Spende' },
				{ rules: [], leaseByIban: new Map(), leases }
			)
		).toBeUndefined();
	});

	it('does not preselect a lease when the name or unit is ambiguous', () => {
		const leases = [
			{ id: 'a', lastNames: ['Schmidt'], unitNames: ['EG links'] },
			{ id: 'b', lastNames: ['Schmidt'], unitNames: ['EG links'] }
		];
		const context = { rules: [], leaseByIban: new Map<string, string>(), leases };
		for (const text of ['Schmidt', 'EG links', 'Schmidt EG links']) {
			expect(
				suggestLease({ ...transaction, counterpartName: '', purpose: text }, context)
			).toBeUndefined();
		}
	});

	it('suggests no lease for money paid out, even to a tenant', () => {
		const leases = [{ id: 'l2', lastNames: ['Müller'], unitNames: ['Wohnung 2'] }];
		const leaseByIban = new Map([['DE12500105175407324931', 'l1']]);
		expect(
			suggestLease({ ...transaction, amount: -4500 }, { rules, leaseByIban, leases })
		).toBeUndefined();
	});

	it('suggests the lease for paying out exactly an open Guthaben', () => {
		const leases = [
			{ id: 'l1', lastNames: ['Schmidt'], unitNames: ['Wohnung 1'] },
			{ id: 'l2', lastNames: ['Müller'], unitNames: ['Wohnung 2'] }
		];
		const payout = { ...transaction, amount: -4500 };
		const context = { rules, leaseByIban: new Map<string, string>(), leases };
		expect(suggestLease(payout, { ...context, guthaben: new Map([['l1', [-4500]]]) })).toEqual({
			leaseId: 'l1',
			source: 'guthaben'
		});
		// Another amount is no payout of it.
		expect(
			suggestLease(
				{ ...payout, amount: -4400 },
				{ ...context, guthaben: new Map([['l1', [-4500]]]) }
			)
		).toBeUndefined();
		// The same Guthaben on two leases: the name decides, else nothing.
		const both = new Map([
			['l1', [-4500]],
			['l2', [-4500]]
		]);
		expect(suggestLease(payout, { ...context, guthaben: both })).toEqual({
			leaseId: 'l2',
			source: 'guthaben'
		});
		expect(
			suggestLease(
				{ ...payout, counterpartName: 'Unbekannt', purpose: 'Erstattung' },
				{ ...context, guthaben: both }
			)
		).toBeUndefined();
	});

	it('does not search for names shorter than three characters', () => {
		const leases = [{ id: 'l1', lastNames: ['Li'], unitNames: ['EG'] }];
		expect(
			suggestLease(
				{ ...transaction, counterpartName: 'Lisa Egger', purpose: 'Miete' },
				{ rules: [], leaseByIban: new Map(), leases }
			)
		).toBeUndefined();
	});

	it('remembers the IBAN when there is one, else the name', () => {
		expect(rememberedRule(transaction)).toEqual({
			field: 'counterpartIban',
			pattern: 'DE12500105175407324931',
			direction: 'incoming'
		});
		expect(
			rememberedRule({ amount: -100, counterpartName: ' Max  Müller', counterpartIban: null })
		).toEqual({ field: 'counterpartName', pattern: 'Max Müller', direction: 'outgoing' });
		expect(
			rememberedRule({ amount: 100, counterpartName: '', counterpartIban: null })
		).toBeUndefined();
	});

	describe('rememberStep', () => {
		const rule = (overrides: Partial<Rule> = {}): Rule => ({
			id: 'r1',
			leaseId: 'l1',
			contraAccountId: null,
			field: 'counterpartIban',
			pattern: 'DE12500105175407324931',
			direction: 'incoming',
			confirmed: true,
			...overrides
		});
		const none = { rules: [], earlierTargets: [] };
		const lease = (id: string) => `lease:${id}`;
		const rent = (...leaseIds: string[]) => ({ targets: leaseIds.map(lease), remember: true });
		const deposit = (leaseId: string) => ({ targets: [lease(leaseId)], remember: false });

		it('remembers the counterpart of incoming rent only', () => {
			expect(rememberStep(transaction, rent('l1'), none)).toEqual({
				kind: 'create',
				field: 'counterpartIban',
				pattern: 'DE12500105175407324931',
				direction: 'incoming'
			});
			expect(
				rememberStep({ ...transaction, amount: -100 }, { ...rent('l1'), remember: false }, none)
			).toBeUndefined();
		});

		it('adds nothing when a rule already matches', () => {
			expect(rememberStep(transaction, rent('l1'), { ...none, rules: [rule()] })).toBeUndefined();
			expect(
				rememberStep(transaction, rent('l2'), { ...none, rules: [rule({ confirmed: false })] })
			).toBeUndefined();
		});

		it('drops confirmed rules for another lease back to suggestions', () => {
			expect(
				rememberStep(transaction, rent('l2'), {
					...none,
					rules: [
						rule(),
						rule({ id: 'r2', leaseId: 'l2' }),
						rule({ id: 'r3', field: 'purpose', pattern: 'Garage' })
					]
				})
			).toEqual({ kind: 'unconfirm', ruleIds: ['r1'] });
		});

		it('demotes on a split or a deposit elsewhere, and remembers neither', () => {
			const rules = [rule()];
			expect(rememberStep(transaction, rent('l1', 'l2'), { ...none, rules })).toEqual({
				kind: 'unconfirm',
				ruleIds: ['r1']
			});
			expect(rememberStep(transaction, deposit('l2'), { ...none, rules })).toEqual({
				kind: 'unconfirm',
				ruleIds: ['r1']
			});
			expect(rememberStep(transaction, deposit('l1'), { ...none, rules })).toBeUndefined();
			expect(rememberStep(transaction, deposit('l1'), none)).toBeUndefined();
			expect(rememberStep(transaction, rent('l1', 'l2'), none)).toBeUndefined();
		});

		it('remembers nobody whose money went to another lease before', () => {
			expect(
				rememberStep(transaction, rent('l1'), { ...none, earlierTargets: [lease('l1')] })
			).toMatchObject({
				kind: 'create'
			});
			expect(
				rememberStep(transaction, rent('l1'), {
					...none,
					earlierTargets: [lease('l1'), lease('l2')]
				})
			).toBeUndefined();
		});

		it('remembers and demotes Gegenkonto rules alike', () => {
			const contra = (id: string) => ({ targets: [`contra:${id}`], remember: true });
			expect(rememberStep({ ...transaction, amount: -100 }, contra('c1'), none)).toMatchObject({
				kind: 'create'
			});
			const rules = [rule({ leaseId: null, contraAccountId: 'c1', direction: 'both' })];
			expect(rememberStep(transaction, contra('c1'), { ...none, rules })).toBeUndefined();
			expect(rememberStep(transaction, contra('c2'), { ...none, rules })).toEqual({
				kind: 'unconfirm',
				ruleIds: ['r1']
			});
			expect(rememberStep(transaction, rent('l1'), { ...none, rules })).toEqual({
				kind: 'unconfirm',
				ruleIds: ['r1']
			});
			expect(
				rememberStep(transaction, contra('c1'), { ...none, earlierTargets: ['contra:c2'] })
			).toBeUndefined();
		});

		it('pays a tenant for the Hausordnung without touching their rent rule', () => {
			const hausordnung = { targets: ['contra:c1'], remember: true };
			const paidOut = { ...transaction, amount: -4500 };
			// The rent rule takes incoming money only: it neither blocks nor drops back.
			expect(rememberStep(paidOut, hausordnung, { ...none, rules: [rule()] })).toEqual({
				kind: 'create',
				field: 'counterpartIban',
				pattern: 'DE12500105175407324931',
				direction: 'outgoing'
			});
			// The new rule in turn leaves the next rent alone.
			const outgoingRule = rule({
				id: 'r2',
				leaseId: null,
				contraAccountId: 'c1',
				direction: 'outgoing'
			});
			expect(
				rememberStep(transaction, rent('l1'), { ...none, rules: [rule(), outgoingRule] })
			).toBeUndefined();
		});
	});
});
