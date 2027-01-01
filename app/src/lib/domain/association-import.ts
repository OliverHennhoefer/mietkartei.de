import { parseGermanDate } from '../dates';
import { formatCents, parseCents } from '../money';
import { associationTolerance, associationTotals } from './association';
import { calendarYear } from './operating-costs';

// Only the unit's share goes into the statement. Printed subtotals are checks, never expenses.
export const lineLabels = {
	allocableCosts: 'Umlagefähige Kosten',
	nonAllocableCosts: 'Vermieterkosten',
	associationIncome: 'Erträge',
	reserveContribution: 'Zuführung zur Rücklage',
	reserveWithdrawal: 'Entnahme aus der Rücklage',
	feesDue: 'Hausgeld laut Wirtschaftsplan',
	statedBalance: 'Ergebnis (+ Nachzahlung, − Guthaben)',
	checkAllocable: 'Kontrollsumme umlagefähig',
	checkNonAllocable: 'Kontrollsumme Vermieterkosten',
	checkTotal: 'Kontrollsumme Kosten vor Erträgen',
	checkIncome: 'Kontrollsumme Erträge',
	checkNetTotal: 'Kontrollsumme Kosten nach Erträgen',
	ignore: 'Auslassen'
} as const;

export type LineKind = keyof typeof lineLabels;
export const lineKinds = Object.keys(lineLabels) as [LineKind, ...LineKind[]];
export const sumFields = [
	'allocableCosts',
	'nonAllocableCosts',
	'associationIncome',
	'reserveContribution',
	'reserveWithdrawal',
	'feesDue'
] as const satisfies readonly LineKind[];

export function isSumField(kind: LineKind): kind is (typeof sumFields)[number] {
	return sumFields.some((field) => field === kind);
}

export const maxImportLines = 200;
export const maxPdfPages = 100;

export type SourceLine = {
	page: number;
	text: string;
	/** Indices of the proposed amount in the original line, including its currency marker. */
	amountRange?: { start: number; end: number };
	/** Position on the rendered page, relative to its height. */
	top: number;
	height: number;
};

export type ImportLine = { kind: LineKind; amount: number };
export type Suggestion = ImportLine & {
	source: SourceLine;
	description: string;
	betrkvItem?: number;
	associationTotal?: number;
	key?: string;
	keyShare?: number;
	keyTotal?: number;
	hint?: string;
	labor?: { amount: number; source: SourceLine };
};

const categories: [RegExp, number][] = [
	[/grundsteuer/, 1],
	[/heiz.*warmwasser|warmwasser.*heiz/, 6],
	[/heiz|fernwärme|brennstoff|wärmekosten/, 4],
	[/warmwasser/, 5],
	[/abwasser|entwässerung|niederschlagswasser|schmutzwasser|kanalgebühr/, 3],
	[/kaltwasser|frischwasser|wasserversorgung|wasserkosten|^wasser\b/, 2],
	[/aufzug|fahrstuhl/, 7],
	[/straßenreinigung|müll|abfall|winterdienst|schnee/, 8],
	[/(haus|gebäude|treppenhaus|treppen|flur)reinigung|ungeziefer|schädlingsbekämpfung/, 9],
	[/gartenpflege|grünpflege|grünflächenpflege|grünanlagen/, 10],
	[/beleuchtung|allgemeinstrom|hausstrom/, 11],
	[/schornstein|kaminkehrer/, 12],
	[/versicherung|haftpflicht/, 13],
	[/hauswart|hausmeister/, 14],
	[/wascheinrichtung|waschküche/, 16]
];

export function isHeating(item: number | null | undefined) {
	return item === 4 || item === 5 || item === 6;
}

const laborLabel = /arbeitskosten|lohn(?:kosten|anteil)/i;

// Income can mention a cost category (Waschküche) or contain "Guthaben" (Guthabenzinsen).
// Only unambiguous proceeds belong here. A credit on an invoice remains a signed cost.
const incomeLabel =
	/\bertr(?:ag|äge)\b|(?:zins|miet|pacht|gesamt)ertr(?:ag|äge)\b|erlöse?\b|einnahmen?\b|(?:gut)?habenzins(?:en)?\b|waschmarkenverk[aä]uf|verkauf (?:von )?waschmarken|vermietung.*(?:gemeinschafts?|allgemein)eigentum/;
const incomeHeading =
	/^(?:(?:nicht[- ])?(?:umlagefähige|umlegbare) )?(?:erträge|erlöse|einnahmen)(?: der weg)?[:.]?$/;
const incomeTotal = /^(?:abzgl\.?|abzüglich|minus)\s*(?:der )?(?:erträge|erlöse|einnahmen)$/;
const reserve = /rücklag|rückstell/;
const reserveAnnex =
	/entwicklung .*rück(?:lage|stellung)|rücklagen(?:entwicklung|spiegel)|zinsbescheinigung|steuerbescheinigung/i;
const netTotal =
	/abrechnungssumme|(?:kosten|ausgaben)(?: gesamt)?\s*(?:abzüglich|abzgl\.?|nach(?: abzug)?|minus|\.\/\.|[−–—-])\s*(?:der )?(?:erträge|erlöse|einnahmen)/;
const incomeHint =
	'Prüfe, ob der Betrag die Abrechnung mindert oder bereits verrechnet wurde. Zinsen, die in der Rücklage bleiben, lässt du aus.';

export function classifyAssociationLine(
	label: string
): Pick<Suggestion, 'kind' | 'betrkvItem' | 'hint'> {
	const text = label.toLowerCase();
	const ignored = { kind: 'ignore' } as const;
	if (
		laborLabel.test(text) ||
		/vorjahr|anfangsbestand|endbestand|rücklagenstand|kontostand|übertrag|zwischen(summe|saldo)|§\s*35\s*a/.test(
			text
		)
	)
		return ignored;
	if (
		/(?:kosten|ausgaben)(?: gesamt)? vor (?:abzug )?(?:der )?(?:erträge|erlöse|einnahmen)/.test(
			text
		)
	)
		return { kind: 'checkTotal' };
	if (netTotal.test(text)) return { kind: 'checkNetTotal' };
	if (reserve.test(text) && /zins/.test(text)) return { ...ignored, hint: incomeHint };
	if (incomeLabel.test(text)) {
		// Owner payments are neither proceeds nor evidence of the planned Hausgeld.
		if (/hausgeld|wohngeld|vorauszahlung|sonderumlage/.test(text)) return ignored;
		if (
			reserve.test(text) ||
			/verrechnet|abgezogen|berücksichtigt|enthalten|nachrichtlich|davon|storno|korrektur/.test(
				text
			)
		)
			return { ...ignored, hint: incomeHint };
		// Treat summaries as controls. Never infer a new credit from a mixed cost/income label.
		if (/saldo|ausgaben|\bkosten\b|gesamtkosten/.test(text)) return ignored;
		if (incomeHeading.test(text) || incomeTotal.test(text) || /summe|gesamt/.test(text))
			return { kind: 'checkIncome' };
		if (/abzug|abzüglich|abzgl/.test(text)) return ignored;
		return { kind: 'associationIncome' };
	}
	const subtotal = text.replace(/^(?:summe|gesamt(?:summe)?)\s*(?:der\s+)?/, '');
	if (/^(?:nicht[- ]*(?:umlagefähig|umlegbar)|vermieterkosten)/.test(subtotal))
		return { kind: 'checkNonAllocable' };
	if (/^(?:umlagefähig|umlegbar)/.test(subtotal)) return { kind: 'checkAllocable' };
	if (/abrechnungsspitze|nachzahlung|nachschuss|guthaben|abrechnungsergebnis/.test(text))
		return { kind: 'statedBalance' };
	if (reserve.test(text)) {
		if (/entnahme|entnommen|aus der/.test(text)) return { kind: 'reserveWithdrawal' };
		if (
			/zuführung|zufuhr|einzahlung|beitrag|dotierung/.test(text) ||
			/^(erhaltungs|instandhaltungs)?rücklage$/.test(text)
		)
			return { kind: 'reserveContribution' };
		return ignored;
	}
	if (/hausgeld|wohngeld|vorauszahlung|wirtschaftsplan/.test(text)) {
		if (/gezahlt|bezahlt|geleistet|\bist\b|zahlungseingang|monatlich|rückstand/.test(text))
			return ignored;
		if (/(?:haus|wohn)geldzahlung/.test(text) && !/soll|wirtschaftsplan/.test(text)) return ignored;
		return { kind: 'feesDue' };
	}
	if (/gesamtkosten|kosten gesamt|summe kosten|gesamtsumme/.test(text))
		return { kind: 'checkTotal' };
	if (/summe|gesamt|saldo|abschlag/.test(text)) return ignored;
	if (
		/nicht[- ]*(umlagefähig|umlegbar)|verwalt|instandhalt|instandsetz|reparatur|bankgebühr|bankkosten|kontoführung|geldverkehr|rechtskosten|beirat/.test(
			text
		)
	)
		return { kind: 'nonAllocableCosts' };
	const betrkvItem = categories.find(([test]) => test.test(text))?.[1];
	if (!betrkvItem) return { ...ignored, hint: 'Keine eindeutige Zuordnung. Bitte prüfen.' };
	return {
		kind: 'allocableCosts',
		betrkvItem,
		hint: isHeating(betrkvItem)
			? 'Mit der Messdienstabrechnung und dem CO₂-Anteil abgleichen. Nur einmal als Beleg erfassen.'
			: undefined
	};
}

// German currency amounts. An integer needs a currency marker, so account numbers, years,
// weights and page numbers are not mistaken for costs. A trailing minus denotes a credit.
const money =
	/(?<![\d.,])([+−-]?\s*(?:\d{1,3}(?:\.\d{3})+|\d+)(?:,\d{2}(?!\d)|,[-–]|(?=\s*(?:€|EUR\b))))(?!\s*%)(?:\s*([-−](?!\s*\d)))?(?:\s*(?:€|EUR\b))?/gi;
const fraction = /(?<![\d.,])(\d[\d.]*(?:,\d+)?)\s*(?:\/|von)\s*(\d[\d.]*(?:,\d+)?)/i;
const keyName = /\b(?:MEA|Miteigentumsanteile?|Wohnfläche|Einheiten|WE|Personen|qm)\b|m²/i;
const weight = (value: string) => Number(value.replaceAll('.', '').replace(',', '.'));

// In this layout the two weights are bare columns between the two amounts. Read
// them only below a header naming both weights and the final apartment cost.
const columnHeading =
	/(?:gesamtanteile|gesamteinheiten|schlüsselsumme)\s+(?:ihr(?:e)? anteil(?:e)?|ihre einheiten)\s+(?:ihre kosten|betrag|ihr betrag)/i;
const columnWeights = /(\d[\d.]*(?:,\d+)?)\s+(\d[\d.]*(?:,\d+)?)\s*$/;

function readLine(source: SourceLine, separateColumns: boolean): Suggestion | undefined {
	const text = source.text.trim();
	const key = text.match(keyName)?.[0];
	const ratio = key ? text.match(fraction) : null;
	// Mask the weights, keeping string indices for the label and the original source.
	const body = ratio ? text.replace(ratio[0], ' '.repeat(ratio[0].length)) : text;
	const amounts = [...body.matchAll(money)];
	const last = amounts.at(-1);
	if (!last) return;
	const amountOf = (match: RegExpMatchArray) =>
		parseCents((match[2] ? '-' : '') + match[1].replace('−', '-'));
	const amount = amountOf(last);
	const description = body
		.slice(0, amounts[0].index)
		.replace(keyName, '')
		.replace(/^\s*\d+[.)-]?\s+/, '')
		.replace(/[\s.:|–-]+$/, '')
		.trim();
	if (amount === undefined || !/\p{L}/u.test(description)) return;
	const classification = classifyAssociationLine(description);
	const weights =
		separateColumns && key && !ratio && amounts.length >= 2
			? body.slice(amounts[0].index + amounts[0][0].length, last.index).match(columnWeights)
			: undefined;
	const start = last.index + last[0].length - last[0].trimStart().length;
	const end = last.index + last[0].trimEnd().length;
	return {
		...classification,
		source: { ...source, text, amountRange: { start, end } },
		description: description.slice(0, 200),
		amount:
			classification.kind === 'associationIncome' || classification.kind === 'checkIncome'
				? Math.abs(amount)
				: classification.kind === 'statedBalance' &&
					  /guthaben/i.test(description) &&
					  !/nachzahlung|nachschuss/i.test(description)
					? -Math.abs(amount)
					: amount,
		associationTotal: amounts.length >= 2 ? amountOf(amounts[0]) : undefined,
		key: key && /miteigentumsanteil/i.test(key) ? 'MEA' : key,
		keyShare: ratio ? weight(ratio[1]) : weights ? weight(weights[2]) : undefined,
		keyTotal: ratio ? weight(ratio[2]) : weights ? weight(weights[1]) : undefined
	};
}

const heatingText =
	/heiz|warmwasser|fernwärme|wärmekosten|wärmedienst|wärmeabrechnung|messdienst|verbrauch/i;

function isAssociationHeading(text: string) {
	return (
		!heatingText.test(text) &&
		/wirtschaftsjahr|hausgeldabrechnung|weg[- ]?abrechnung|^\s*(?:jahres|einzel)abrechnung\b/i.test(
			text
		)
	);
}

// The selected pages may contain a second unit or a previous year's statement.
// Service periods on individual invoices are not additional Wirtschaftsjahre.
function statementScope(lines: SourceLine[]) {
	const units = new Set<string>();
	const years = new Set<number>();
	type Period = ReturnType<typeof calendarYear>;
	const labeled = new Map<string, Period>();
	const standalone = new Map<string, Period>();
	let inHeatingAnnex = false;
	let inAnnex = false;
	for (const { text } of lines) {
		if (text.length > 2000) continue;
		const trimmed = text.trim();
		const firstAmount = text.search(money);
		// Heating providers also print "Abrechnungszeitraum" or "Einzelabrechnung Heizkosten".
		// Only a non-heating WEG header starts a new section and resets annex tracking.
		const associationHeading = isAssociationHeading(text);
		if (associationHeading) {
			inHeatingAnnex = false;
			inAnnex = false;
		} else {
			const headingOrBalance =
				firstAmount < 0 ||
				/\b(?:saldo|zwischensaldo|nachzahlung|nachschuss|guthaben|abrechnungsspitze)\b/i.test(
					trimmed
				);
			if (headingOrBalance && isHeatingHeading(trimmed)) inHeatingAnnex = true;
			if (reserveAnnex.test(text) || /§\s*35\s*a|haushaltsnahe dienstleistungen/i.test(text))
				inAnnex = true;
		}
		for (const match of text.matchAll(
			/\b(?:wohnung|einheit|wohneinheit|objekteinheit|WE)\s*(?:[- ]?(nr\.?|nummer))?\s*[:#-]?\s*([a-z]{0,3}[-/]?\d[\w./-]*)\b(?!,)/gi
		)) {
			// On cost lines "WE 1 / 10" is a weight. Keep explicit unit numbers
			// anywhere on the line, but do not read amounts, weights or quantifiers as unit labels.
			const [label, qualifier, number] = match;
			const end = match.index + label.length;
			const before = text.slice(0, match.index);
			const after = text.slice(end);
			if (
				/^\s*(?:monat|jahr|zimmer|tag|woche|pers(?:on)?|qm|m²|m³|kwh|mwh|stk|stück|prozent|%)/i.test(
					after
				)
			)
				continue;
			if (
				!qualifier &&
				((firstAmount >= 0 &&
					(end > firstAmount || text.search(fraction) === end - number.length)) ||
					/(?:schlüssel|verteiler(?:schlüssel)?)\s*:?\s*$/i.test(before) ||
					/\b(?:nach|gemäß|per)\s+$/i.test(before))
			)
				continue;
			units.add(number.toUpperCase().replace(/(^|[-/])0+(?=\d)/g, '$1'));
		}
		if (inHeatingAnnex || inAnnex) continue;
		if (
			!associationHeading &&
			(/leistung|lieferung/i.test(text) ||
				heatingText.test(text) ||
				/vorjahr|vortrag|saldo aus|nachzahlung aus|guthaben aus|beschluss|wirtschaftsplan/i.test(
					text
				))
		)
			continue;
		const year = text.match(yearPattern);
		if (year) years.add(Number(year[1]));
		const range = text.match(periodPattern);
		if (!range) continue;
		const periodStart = parseGermanDate(range[1]);
		const periodEnd = parseGermanDate(range[2]);
		if (!periodStart || !periodEnd || periodStart > periodEnd) continue;
		const key = periodStart + '/' + periodEnd;
		if (
			associationHeading ||
			/abrechnungs(?:jahr|zeitraum)|(?:jahres|einzel)abrechnung|^\s*zeitraum\b/i.test(text)
		)
			labeled.set(key, { periodStart, periodEnd });
		else if (/^(?:vom|von|für)?\s*$/i.test(text.slice(0, range.index).trim()))
			standalone.set(key, { periodStart, periodEnd });
	}
	// A bare range on the next line also takes precedence over a calendar-year
	// guess. Non-calendar years can be named after either endpoint.
	const ranges = labeled.size ? labeled : standalone;
	const explicit = ranges.values().next().value;
	const year = years.values().next().value;
	const conflict =
		explicit &&
		year &&
		year !== Number(explicit.periodStart.slice(0, 4)) &&
		year !== Number(explicit.periodEnd.slice(0, 4));
	const warnings: string[] = [];
	if (units.size > 1)
		warnings.push(
			'Mehrere Wohnungen erkannt (' +
				[...units].join(', ') +
				'). Grenzt die Seiten auf eine Wohnung ein oder prüft alle Positionen genau.'
		);
	if (years.size > 1 || ranges.size > 1 || conflict)
		warnings.push(
			'Mehrere Wirtschaftsjahre erkannt. Grenzt die Seiten auf ein Wirtschaftsjahr ein oder prüft Zeitraum und Positionen genau.'
		);
	const problem = warnings[0];
	const period = explicit ?? (year ? calendarYear(year) : undefined);
	return { unit: units.values().next().value, problem, warnings, period };
}

const anlagePrefix = /^anlage(?:[ \t]+[\da-z]+)?(?:[ \t]*[:–-][ \t]*|[ \t]+)/i;
const providerPrefix =
	/^(?:techem|ista|minol|brunata|kalorimeta|kalo|metrona|noventic|bfw|ecolab)(?:[ \t]*[:–-][ \t]*|[ \t]+)/i;
const heatingHeading =
	/^(?:(?:einzel|jahres|nebenkosten|kosten)?abrechnung[ \t]+(?:(?:für|der)[ \t]+)?(?:heiz(?:ungs?|kosten)?(?:[- ]+und[ \t]+warmwasser(?:kosten)?)?|warmwasser(?:kosten)?|fernwärme(?:kosten)?|wärme(?:kosten)?)|(?:heiz(?:ungs?|kosten)?(?:[- ]+und[ \t]+warmwasser(?:kosten)?)?|warmwasser(?:kosten)?|verbrauchs|fernwärme(?:kosten)?|wärme(?:kosten|dienst)?|messdienst)abrechnung|messdienst)\b/i;

function isHeatingHeading(text: string) {
	return heatingHeading.test(text.trim().replace(anlagePrefix, '').replace(providerPrefix, ''));
}
const periodPattern =
	/\b(\d{1,2}\.\d{1,2}\.\d{2,4})\s*(?:bis|[-–—])\s*(\d{1,2}\.\d{1,2}\.\d{2,4})\b/i;
const yearPattern =
	/(?:wirtschaftsjahr|abrechnungsjahr|(?:hausgeld|jahres|einzel|weg[- ]?)abrechnung)\s*:?\s*(?:für\s+)?((?:19|20)\d{2})\b/i;

/** An explicit labor-only amount can be offered for one unique cost. Never add it to the bill. */
function matchLabor(suggestions: Suggestion[]) {
	for (const row of suggestions) {
		if (row.kind !== 'allocableCosts' || !row.betrkvItem) continue;
		const id = row.betrkvItem;
		if (
			suggestions.some(
				(other) => other !== row && other.kind === 'allocableCosts' && other.betrkvItem === id
			)
		)
			continue;
		const wages = suggestions.filter((w) => {
			if (w.kind !== 'ignore' || !laborLabel.test(w.description)) return false;
			// A repair and routine maintenance can refer to the same equipment.
			const work = w.description
				.replace(laborLabel, '')
				.replace(/§\s*35\s*a/i, '')
				.trim();
			return classifyAssociationLine(work).betrkvItem === id;
		});
		if (wages.length === 1 && wages[0].amount > 0 && wages[0].amount <= row.amount)
			row.labor = { source: wages[0].source, amount: wages[0].amount };
	}
}

/**
 * Omits a trailing Messdienst breakdown when the WEG table already billed an overlapping heating
 * scope, while preserving genuinely separate hot-water-only annexes (e.g. Heizung before +
 * Warmwasserabrechnung after).
 */
function checkHeatingBreakdown(rows: Suggestion[], start: number) {
	const heating = (row: Suggestion) => row.kind === 'allocableCosts' && isHeating(row.betrkvItem);
	const details = rows.slice(start).filter(heating);
	if (!details.length) return;
	const earlier = rows.slice(0, start).filter(heating);
	if (!earlier.length) return;
	const earlierItems = new Set(earlier.map((row) => row.betrkvItem));
	const detailItems = new Set(details.map((row) => row.betrkvItem));
	const earlierAmounts = new Set(earlier.map((row) => row.amount));
	const disjoint =
		earlierItems.size === 1 &&
		detailItems.size === 1 &&
		((earlierItems.has(4) && detailItems.has(5)) || (earlierItems.has(5) && detailItems.has(4))) &&
		!details.some((row) => earlierAmounts.has(row.amount));
	if (disjoint) return;

	const hint =
		'Die Aufschlüsselung des Messdienstes entspricht einer früheren Position. Prüfe, ob sie dort schon enthalten ist.';
	for (const row of details) {
		row.kind = 'ignore';
		row.hint = hint;
	}
	// Ignore annex-own prepayments, balances or totals when the WEG main table already provides them.
	const priorKinds = new Set(rows.slice(0, start).map((row) => row.kind));
	for (const row of rows.slice(start)) {
		if (
			(row.kind === 'feesDue' ||
				row.kind === 'statedBalance' ||
				row.kind === 'checkTotal' ||
				row.kind === 'checkIncome' ||
				row.kind === 'checkNetTotal' ||
				row.kind === 'checkAllocable' ||
				row.kind === 'checkNonAllocable') &&
			priorKinds.has(row.kind)
		) {
			row.kind = 'ignore';
			row.hint = hint;
		}
	}
}

export function suggestAssociation(lines: SourceLine[]) {
	const scope = statementScope(lines);
	let columnsPage = 0;
	let reversedPage = 0;
	const suggestions: Suggestion[] = [];
	const seen = new Set<string>();
	let section: 'landlord' | 'income' | 'reserve' | 'annex' | undefined;
	let heatingStart: number | undefined;
	for (const source of lines) {
		// Avoid running the currency patterns over a whole embedded document without line breaks.
		if (source.text.length > 2000) continue;
		if (columnHeading.test(source.text)) columnsPage = source.page;
		else if (/(?:ihr anteil|ihre kosten|wohnungsanteil).*gesamt/i.test(source.text))
			reversedPage = source.page;
		const line = readLine(source, columnsPage === source.page);
		if (!line) {
			const header = source.text
				.trim()
				.toLowerCase()
				.replace(/^\d+[.)-]?\s+/, '');
			const isHeatingHeader = isHeatingHeading(header);
			if (isHeatingHeader) heatingStart ??= suggestions.length;
			if (reserveAnnex.test(header) || /§\s*35\s*a|haushaltsnahe dienstleistungen/.test(header))
				section = 'annex';
			else if (section === 'annex') {
				if (isAssociationHeading(source.text)) section = undefined;
			} else if (incomeHeading.test(header)) section = 'income';
			else if (/^(?:erhaltungs|instandhaltungs)?rücklagen?:?$/.test(header)) section = 'reserve';
			else if (/nicht[- ]*(umlagefähig|umlegbar)/.test(header)) section = 'landlord';
			else if (
				!isHeatingHeader &&
				(/umlagefähig|umlegbar|einzelabrechnung|abrechnungsergebnis/.test(header) ||
					/^(?:ausgaben|kosten)(?: der weg)?[:.]?$/.test(header))
			)
				section = undefined;
			continue;
		}
		if (
			isHeatingHeading(source.text) &&
			line.kind !== 'allocableCosts' &&
			line.kind !== 'nonAllocableCosts'
		) {
			heatingStart ??= suggestions.length;
		}
		if (reversedPage === source.page && line.associationTotal !== undefined) {
			line.kind = 'ignore';
			line.hint =
				'Die Spalte mit dem Wohnungsanteil steht vor der Gesamtsumme. Bitte prüfe beide Beträge und trage sie von Hand ein.';
		} else if (section === 'annex') {
			line.kind = 'ignore';
			line.hint =
				'Diese Zeile steht im Anhang. Bitte prüfe, ob sie bereits in den Kosten enthalten ist.';
		} else if (
			section === 'reserve' &&
			(line.kind === 'associationIncome' || line.kind === 'checkIncome')
		) {
			line.kind = 'ignore';
			line.hint = incomeHint;
		} else if (
			section === 'income' &&
			(line.kind === 'allocableCosts' || line.kind === 'nonAllocableCosts')
		) {
			// A bare "Waschküche" under Einnahmen is not evidence of an allocable bill.
			line.kind = 'ignore';
			line.hint =
				'Diese Position steht unter den Erträgen. Prüfe, ob sie den Saldo der Wohnung mindert.';
		} else if (section === 'landlord' && line.kind === 'allocableCosts') {
			line.kind = 'nonAllocableCosts';
			line.hint = 'Die WEG führt diese Position unter den nicht umlagefähigen Kosten.';
		}
		if (
			line.kind === 'checkNonAllocable' ||
			line.kind === 'checkAllocable' ||
			((section === 'income' || section === 'reserve') &&
				(line.kind.startsWith('check') || line.kind === 'feesDue' || line.kind === 'statedBalance'))
		)
			section = undefined;
		const signature = line.description.toLowerCase() + '|' + line.amount;
		if (seen.has(signature)) {
			line.kind = 'ignore';
			line.hint = 'Diese Position kommt mehrfach vor. Bitte auf ein Duplikat prüfen.';
		}
		seen.add(signature);
		suggestions.push(line);
		if (suggestions.length > maxImportLines) break;
	}
	if (heatingStart) checkHeatingBreakdown(suggestions, heatingStart);
	matchLabor(suggestions);
	return { ...scope, suggestions };
}

/** Used for the live preview and again with validated amounts before the server stores anything. */
export function sumAssociationLines(lines: ImportLine[]) {
	const sums = {
		allocableCosts: 0,
		nonAllocableCosts: 0,
		associationIncome: 0,
		reserveContribution: 0,
		reserveWithdrawal: 0,
		feesDue: 0
	};
	let statedBalance: number | null = null;
	for (const { kind, amount } of lines) {
		if (kind === 'statedBalance') statedBalance = amount;
		else if (isSumField(kind)) sums[kind] += amount;
	}
	const { costsTotal: total, netCosts, computedBalance } = associationTotals(sums);
	const warnings: string[] = [];
	let blocked = false;
	const checks: Partial<Record<LineKind, number>> = {
		checkAllocable: sums.allocableCosts,
		checkNonAllocable: sums.nonAllocableCosts,
		checkTotal: total,
		checkIncome: sums.associationIncome,
		checkNetTotal: netCosts,
		statedBalance: computedBalance
	};
	for (const { kind, amount } of lines) {
		if ((kind === 'associationIncome' || kind === 'checkIncome') && amount < 0) {
			blocked = true;
			warnings.push('Trage Erträge und ihre Kontrollsumme als positive Beträge ein.');
		}
		const expected = checks[kind];
		if (expected !== undefined) {
			const difference = expected - amount;
			// Same one-euro tolerance as the ongoing association reconciliation.
			if (Math.abs(difference) > associationTolerance) blocked = true;
			if (Math.abs(difference) > 1)
				warnings.push(
					lineLabels[kind] +
						' weicht um ' +
						formatCents(Math.abs(difference)) +
						' von den errechneten Beträgen ab.'
				);
		}
	}
	if (!lines.some((line) => line.kind === 'feesDue')) {
		blocked = true;
		warnings.push(
			'Das Hausgeld laut Wirtschaftsplan fehlt. Ergänze den Sollbetrag. Trage 0 € ein, wenn kein Hausgeld fällig war.'
		);
	}
	if (
		sums.associationIncome > 0 &&
		statedBalance === null &&
		!lines.some((line) => line.kind === 'checkNetTotal')
	) {
		warnings.push(
			'Es fehlt ein Vergleichswert nach Abzug der Erträge. Prüfe, ob die Erträge schon in den Kosten berücksichtigt sind.'
		);
	}
	return { ...sums, statedBalance, total, netCosts, computedBalance, warnings, blocked };
}
