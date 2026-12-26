import { parseGermanDate } from '../dates';
import { formatCents, parseCents } from '../money';
import { associationTolerance } from './association';
import { calendarYear } from './operating-costs';

// Only the unit's share goes into the statement. Printed subtotals are checks, never expenses.
export const lineLabels = {
	allocableCosts: 'Umlagefähige Kosten',
	nonAllocableCosts: 'Vermieterkosten',
	reserveContribution: 'Zuführung zur Rücklage',
	reserveWithdrawal: 'Entnahme aus der Rücklage',
	feesDue: 'Hausgeld laut Wirtschaftsplan',
	statedBalance: 'Ergebnis (+ Nachzahlung, − Guthaben)',
	checkAllocable: 'Kontrollsumme umlagefähig',
	checkNonAllocable: 'Kontrollsumme Vermieterkosten',
	checkTotal: 'Kontrollsumme gesamt',
	ignore: 'Auslassen'
} as const;

export type LineKind = keyof typeof lineLabels;
export const lineKinds = Object.keys(lineLabels) as [LineKind, ...LineKind[]];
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
	[/heiz|fernwärme|brennstoff/, 4],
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
	const subtotal = text.replace(/^(?:summe|gesamt(?:summe)?)\s*(?:der\s+)?/, '');
	if (/^(?:nicht[- ]*(?:umlagefähig|umlegbar)|vermieterkosten)/.test(subtotal))
		return { kind: 'checkNonAllocable' };
	if (/^(?:umlagefähig|umlegbar)/.test(subtotal)) return { kind: 'checkAllocable' };
	if (/abrechnungsspitze|nachzahlung|nachschuss|guthaben|abrechnungsergebnis/.test(text))
		return { kind: 'statedBalance' };
	if (/rücklag|rückstell/.test(text)) {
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
	if (/gesamtkosten|kosten gesamt|summe kosten|gesamtsumme|abrechnungssumme/.test(text))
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
	/(?<![\d.,])([+−-]?\s*(?:\d{1,3}(?:\.\d{3})+|\d+)(?:,\d{2}(?!\d)|,[-–]|(?=\s*(?:€|EUR\b))))\s*([-−](?!\s*\d))?\s*(?:€|EUR\b)?/gi;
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
			classification.kind === 'statedBalance' && /guthaben/i.test(description)
				? -Math.abs(amount)
				: amount,
		associationTotal: amounts.length >= 2 ? amountOf(amounts[0]) : undefined,
		key: key && /miteigentumsanteil/i.test(key) ? 'MEA' : key,
		keyShare: ratio ? weight(ratio[1]) : weights ? weight(weights[2]) : undefined,
		keyTotal: ratio ? weight(ratio[2]) : weights ? weight(weights[1]) : undefined
	};
}

// The selected pages may contain a second unit or a previous year's statement.
// Service periods on individual invoices are not additional Wirtschaftsjahre.
function statementScope(lines: SourceLine[]) {
	const units = new Set<string>();
	const years = new Set<number>();
	type Period = ReturnType<typeof calendarYear>;
	const labeled = new Map<string, Period>();
	const standalone = new Map<string, Period>();
	let heatingPage: number | undefined;
	for (const { text, page } of lines) {
		if (text.length > 2000) continue;
		for (const match of text.matchAll(
			/\b(?:wohnung|einheit|wohneinheit|objekteinheit|WE)\s*(?:[- ]?(nr\.?|nummer))?\s*[:#-]?\s*([a-z]{0,3}[-/]?\d[\w./-]*)\b(?!,)/gi
		)) {
			// On cost lines "WE 1 / 10" is a weight. Keep explicit unit numbers
			// anywhere on the line, but do not read amounts as part of a unit label.
			const [label, qualifier, number] = match;
			const firstAmount = text.search(money);
			const end = match.index + label.length;
			if (
				!qualifier &&
				firstAmount >= 0 &&
				(end > firstAmount || text.search(fraction) === end - number.length)
			)
				continue;
			units.add(number.toUpperCase());
		}
		// Heating providers also print "Abrechnungszeitraum", sometimes below the heading.
		// A WEG header starts a new section even on the same page.
		const associationHeading =
			/wirtschaftsjahr|hausgeldabrechnung|weg[- ]?abrechnung|^\s*(?:jahres|einzel)abrechnung\b/i.test(
				text
			);
		if (associationHeading) heatingPage = undefined;
		else {
			if (heatingHeading.test(text.trim())) heatingPage = page;
			if (
				heatingPage === page ||
				/leistung|lieferung|verbrauch|heiz|warmwasser|messdienst/i.test(text)
			)
				continue;
		}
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
	const problem =
		units.size > 1
			? 'Mehrere Wohnungen erkannt. Wähle nur die Seiten einer Wohnung.'
			: years.size > 1 || ranges.size > 1 || conflict
				? 'Mehrere Wirtschaftsjahre erkannt. Wähle nur die Seiten eines Wirtschaftsjahres.'
				: undefined;
	const period = explicit ?? (year ? calendarYear(year) : undefined);
	return { unit: units.values().next().value, problem, period };
}

const heatingHeading =
	/^(?:anlage\s*[:–-]?\s*)?(?:heiz(?:kosten)?abrechnung|warmwasser(?:kosten)?abrechnung|verbrauchsabrechnung|messdienst)\b/i;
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

/** Only omit a separate breakdown if it accounts for an earlier WEG charge in full. */
function checkHeatingBreakdown(rows: Suggestion[], start: number) {
	const heating = (row: Suggestion) => row.kind === 'allocableCosts' && isHeating(row.betrkvItem);
	const details = rows.slice(start).filter(heating);
	if (details.length < 2) return;
	const total = details.reduce((sum, row) => sum + row.amount, 0);
	if (!total || !rows.slice(0, start).some((row) => heating(row) && row.amount === total)) return;
	for (const row of details) {
		row.kind = 'ignore';
		row.hint =
			'Die Aufschlüsselung des Messdienstes entspricht einer früheren Position. Prüfe, ob sie dort schon enthalten ist.';
	}
}

export function suggestAssociation(lines: SourceLine[]) {
	const scope = statementScope(lines);
	let columnsPage = 0;
	let reversedPage = 0;
	const suggestions: Suggestion[] = [];
	const seen = new Set<string>();
	let section: 'landlord' | 'annex' | undefined;
	let heatingStart: number | undefined;
	for (const source of lines) {
		// Avoid running the currency patterns over a whole embedded document without line breaks.
		if (source.text.length > 2000) continue;
		if (columnHeading.test(source.text)) columnsPage = source.page;
		else if (/(?:ihr anteil|ihre kosten|wohnungsanteil).*gesamt/i.test(source.text))
			reversedPage = source.page;
		const line = readLine(source, columnsPage === source.page);
		if (!line) {
			const header = source.text.trim().toLowerCase();
			if (heatingHeading.test(header)) heatingStart ??= suggestions.length;
			if (/§\s*35\s*a|haushaltsnahe dienstleistungen|entwicklung der.*rücklage/.test(header))
				section = 'annex';
			else if (/nicht[- ]*(umlagefähig|umlegbar)/.test(header)) section = 'landlord';
			else if (/umlagefähig|umlegbar|einzelabrechnung|abrechnungsergebnis/.test(header))
				section = undefined;
			continue;
		}
		if (reversedPage === source.page && line.associationTotal !== undefined) {
			line.kind = 'ignore';
			line.hint =
				'Die Spalte mit dem Wohnungsanteil steht vor der Gesamtsumme. Bitte prüfe beide Beträge und trage sie von Hand ein.';
		} else if (section === 'annex') {
			line.kind = 'ignore';
			line.hint =
				'Diese Zeile steht im Anhang. Bitte prüfe, ob sie bereits in den Kosten enthalten ist.';
		} else if (section === 'landlord' && line.kind === 'allocableCosts') {
			line.kind = 'nonAllocableCosts';
			line.hint = 'Die WEG führt diese Position unter den nicht umlagefähigen Kosten.';
		}
		if (line.kind === 'checkNonAllocable' || line.kind === 'checkAllocable') section = undefined;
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
		reserveContribution: 0,
		reserveWithdrawal: 0,
		feesDue: 0
	};
	let statedBalance: number | null = null;
	for (const { kind, amount } of lines) {
		if (kind === 'statedBalance') statedBalance = amount;
		else if (
			kind === 'allocableCosts' ||
			kind === 'nonAllocableCosts' ||
			kind === 'reserveContribution' ||
			kind === 'reserveWithdrawal' ||
			kind === 'feesDue'
		)
			sums[kind] += amount;
	}
	const total = sums.allocableCosts + sums.nonAllocableCosts + sums.reserveContribution;
	const computedBalance = total - sums.feesDue;
	const warnings: string[] = [];
	let blocked = false;
	const checks = {
		checkAllocable: sums.allocableCosts,
		checkNonAllocable: sums.nonAllocableCosts,
		checkTotal: total,
		statedBalance: computedBalance
	};
	for (const { kind, amount } of lines) {
		if (
			kind === 'checkAllocable' ||
			kind === 'checkNonAllocable' ||
			kind === 'checkTotal' ||
			kind === 'statedBalance'
		) {
			const difference = checks[kind] - amount;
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
	return { ...sums, statedBalance, total, computedBalance, warnings, blocked };
}
