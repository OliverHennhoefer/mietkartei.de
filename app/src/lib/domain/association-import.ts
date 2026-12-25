import { parseGermanDate } from '../dates';
import { formatCents, parseCents } from '../money';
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

function classify(label: string): Pick<Suggestion, 'kind' | 'betrkvItem' | 'hint'> {
	const text = label.toLowerCase();
	const ignored = { kind: 'ignore' } as const;
	if (
		/vorjahr|anfangsbestand|endbestand|rücklagenstand|kontostand|übertrag|zwischen(summe|saldo)|§\s*35\s*a|lohnanteil|arbeitskosten/.test(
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
		return /gezahlt|geleistet|\bist\b|zahlungseingang|monatlich/.test(text)
			? ignored
			: { kind: 'feesDue' };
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
		hint: [4, 5, 6].includes(betrkvItem)
			? 'Mit der Messdienstabrechnung und dem CO₂-Anteil abgleichen. Nur einmal als Beleg erfassen.'
			: undefined
	};
}

// German currency amounts. An integer needs a currency marker, so account numbers, years,
// weights and page numbers are not mistaken for costs. A trailing minus denotes a credit.
const money =
	/(?<![\d.,])([+−-]?\s*(?:\d{1,3}(?:\.\d{3})+|\d+)(?:,\d{2}(?!\d)|,[-–]|(?=\s*(?:€|EUR\b))))\s*([-−](?!\s*\d))?\s*(?:€|EUR\b)?/gi;
const fraction = /(?<![\d.,])(\d[\d.]*(?:,\d+)?)\s*(?:\/|von)\s*(\d[\d.]*(?:,\d+)?)/i;
const keyName = /\b(?:MEA|Miteigentumsanteile?|Wohnfläche|Einheiten|Personen|qm)\b|m²/i;
const weight = (value: string) => Number(value.replaceAll('.', '').replace(',', '.'));

function readLine(source: SourceLine): Suggestion | undefined {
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
	const classification = classify(description);
	return {
		...classification,
		source,
		description: description.slice(0, 200),
		amount:
			classification.kind === 'statedBalance' && /guthaben/i.test(description)
				? -Math.abs(amount)
				: amount,
		associationTotal: amounts.length >= 2 ? amountOf(amounts[0]) : undefined,
		key: key && /miteigentumsanteil/i.test(key) ? 'MEA' : key,
		keyShare: ratio ? weight(ratio[1]) : undefined,
		keyTotal: ratio ? weight(ratio[2]) : undefined
	};
}

export function suggestAssociation(lines: SourceLine[]) {
	let period: ReturnType<typeof calendarYear> | undefined;
	let year: number | undefined;
	const suggestions: Suggestion[] = [];
	const seen = new Set<string>();
	let section: 'landlord' | 'annex' | undefined;
	for (const source of lines) {
		// Avoid running the currency patterns over a whole embedded document without line breaks.
		if (source.text.length > 2000) continue;
		const range = source.text.match(
			/\b(\d{1,2}\.\d{1,2}\.\d{2,4})\s*(?:bis|[-–—])\s*(\d{1,2}\.\d{1,2}\.\d{2,4})\b/i
		);
		if (range && !period) {
			const periodStart = parseGermanDate(range[1]);
			const periodEnd = parseGermanDate(range[2]);
			if (periodStart && periodEnd && periodStart <= periodEnd) period = { periodStart, periodEnd };
		}
		const heading = source.text.match(
			/(?:wirtschaftsjahr|abrechnungsjahr|(?:hausgeld|jahres|einzel)abrechnung)\s*:?\s*(?:für\s+)?((?:19|20)\d{2})\b/i
		);
		if (heading) year ??= Number(heading[1]);
		const line = readLine(source);
		if (!line) {
			const header = source.text.trim().toLowerCase();
			if (/§\s*35\s*a|haushaltsnahe dienstleistungen|entwicklung der.*rücklage/.test(header))
				section = 'annex';
			else if (/nicht[- ]*(umlagefähig|umlegbar)/.test(header)) section = 'landlord';
			else if (/umlagefähig|umlegbar|einzelabrechnung|abrechnungsergebnis/.test(header))
				section = undefined;
			continue;
		}
		if (section === 'annex') {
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
	return { period: period ?? (year ? calendarYear(year) : undefined), suggestions };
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
			if (Math.abs(difference) > 1)
				warnings.push(
					lineLabels[kind] +
						' weicht um ' +
						formatCents(Math.abs(difference)) +
						' von den errechneten Beträgen ab.'
				);
		}
	}
	if (!lines.some((line) => line.kind === 'feesDue'))
		warnings.push(
			'Das Hausgeld laut Wirtschaftsplan fehlt. Ergänze den Sollbetrag oder prüfe, ob er 0 € beträgt.'
		);
	return { ...sums, statedBalance, total, computedBalance, warnings };
}
