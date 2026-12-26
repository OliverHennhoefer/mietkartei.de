import { parseGermanDate } from '../dates';
import { personName, splitPersonName } from '../format';
import { formatCents, formatCentsPlain, parseCents } from '../money';
import { singleLine, streetKey } from './address';

export const sources = { lease: 'Mietvertrag', statement: 'Vorjahresabrechnung' } as const;
export type Source = keyof typeof sources;
export type SourceLine = { source: Source; page: number; text: string; scan?: boolean };

export const fieldLabels = {
	street: 'Straße und Hausnummer',
	postalCode: 'PLZ',
	city: 'Ort',
	unitName: 'Einheit',
	floorArea: 'Wohnfläche in m²',
	persons: 'Personen bei Einzug',
	tenantNames: 'Mieter',
	startDate: 'Mietbeginn',
	endDate: 'Vertragsende',
	baseRent: 'Kaltmiete',
	operatingCostPrepayment: 'Betriebskostenvorauszahlung',
	heatingCostPrepayment: 'Heizkostenvorauszahlung',
	securityDeposit: 'Kaution',
	notes: 'Notiz zur Vorjahresabrechnung'
};
export type FieldName = keyof typeof fieldLabels;
export type Evidence = SourceLine & { value: string };
export type Suggestions = {
	values: Partial<Record<FieldName, string>>;
	evidence: Partial<Record<FieldName, Evidence[]>>;
	conflicts: FieldName[];
	warnings: string[];
};

export function sameAddress(a: { street: string; postalCode: string }, b: typeof a) {
	return a.postalCode === b.postalCode && streetKey(a.street) === streetKey(b.street);
}

export function nameKey(value: string) {
	return singleLine(value).toLowerCase();
}

const rentLabels = {
	baseRent: /^(?:(?:netto[- ]?)?kaltmiete|grundmiete|nettomiete)\b/i,
	operatingCostPrepayment:
		/^(?:(?:betriebs|neben)kosten[- ]?vorauszahlung|(?:bk|nk)[- ]?vorauszahlung|vorauszahlung (?:für |auf (?:die )?)?(?:betriebs|neben)kosten)\b/i,
	heatingCostPrepayment:
		/^(?:heizkosten[- ]?vorauszahlung|hk[- ]?vorauszahlung|vorauszahlung (?:für |auf (?:die )?)?heizkosten)\b/i,
	securityDeposit: /^(?:(?:miet)?kaution|mietsicherheit)\b/i
} as const;

// Only a single, labelled euro amount. Never take a rent per m², a date or a multiplier
// ("3 Monatsmieten") for the contractual amount.
function euros(text: string) {
	const match =
		/^(?:\s*(?:beträgt|von|in Höhe von|monatlich|mtl\.|€|EUR|:))*\s*(\d{1,3}(?:\.\d{3})+|\d+)(,\d{1,2}|,[-–]|\.\d{1,2})?\s*(?:€|EUR|Euro)?\s*(?:monatlich|mtl\.|pro Monat|\/\s*Monat)?[.]?$/i.exec(
			text
		);
	if (!match) return;
	const cents = parseCents(match[1] + (match[2] ?? ''));
	return cents === undefined ? undefined : formatCentsPlain(cents);
}

function names(text: string) {
	const parts = text.split(/\s+(?:und|&)\s+|;\s*/i);
	const people = parts.map((part) => {
		const value = part.replace(/^(?:Frau|Herrn?)\s+/i, '').trim();
		if (!/^[\p{L}][\p{L} ,’'-]{1,100}$/u.test(value) || /,.*,/u.test(value)) return;
		// "Klein, Paul" is clear. "Paul Klein, Anna Winter" may name two people.
		if (value.includes(',') && value.split(',').every((side) => side.trim().includes(' '))) return;
		const person = splitPersonName(value);
		return person && personName(person);
	});
	return people.every(Boolean) ? [...new Set(people)].join('; ') : undefined;
}

// In a mietkartei letter the recipient's postal address may differ from the flat's.
// The introductory paragraph identifies the rented unit even when it wraps in the PDF.
function statementIntro(text: string) {
	const match =
		/^hiermit rechnen wir die Betriebskosten für (.{1,100}?) im Objekt .{1,100}?, ([^,]{1,100}), (\d{5}) (.{2,100}?) für den Zeitraum (\d{2}\.\d{2}\.\d{4} bis \d{2}\.\d{2}\.\d{4}) ab\./i.exec(
			text
		);
	if (!match || match[1].includes(' + ')) return;
	const [, unitName, street, postalCode, city, period] = match;
	// A change of occupancy adds date ranges instead of a single headcount.
	const area = /, Fläche ([\d,.]+) m²(?:, (\d{1,2}) Person(?:en)?\.)?/.exec(text);
	return { unitName, street, postalCode, city, period, floorArea: area?.[1], persons: area?.[2] };
}

// These lines describe the closed period. Keep them together, editable and separate
// from the lease fields. A paid annual total does not imply twelve equal instalments.
function statementRow(text: string) {
	return (
		(/^(?:(?:neben|betriebs)kostenabrechnung\s+\d{4}|abrechnungszeitraum|abrechnungsperiode|nutzungszeitraum|(?:ihre? |anteilige )?(?:kosten gesamt|gesamtkosten|kostenanteil|anteil gesamt)|(?:geleistete |gezahlte |summe (?:der )?)?(?:(?:betriebs|neben|heiz)kosten)?vorauszahlungen|(?:ihre? )?(?:guthaben|nachzahlung))\b/i.test(
			text
		) &&
			/\d/.test(text)) ||
		(/^(?:grundsteuer|wasserversorgung|wasser|abwasser|entwässerung|heizkosten|warmwasser|müll(?:abfuhr|entsorgung|beseitigung)|hausreinigung|gebäudereinigung|gartenpflege|hausmeister|hauswart|schornsteinreinigung|gebäudeversicherung|versicherung|allgemeinstrom|beleuchtung|aufzug|winterdienst|straßenreinigung)\b/i.test(
			text
		) &&
			/\d/.test(text) &&
			/€|EUR|wohnfläche|personen|einheiten|verbrauch|m²/i.test(text))
	);
}

// Compare only an explicitly labelled tenant share with payments and settlement.
// The building's Gesamtkosten and the contractual instalments are not comparable.
export function statementCheck(notes: string) {
	const amounts = { costs: new Set<number>(), paid: new Set<number>(), balance: new Set<number>() };
	for (const line of notes.split('\n')) {
		const match =
			/^(?:S\. \d+ · )?((?:Ihr )?Kostenanteil|(?:Geleistete |Gezahlte )?Vorauszahlungen|(?:Ihre )?Nachzahlung|(?:Ihr )?Guthaben)\s*:?\s*([\d.,]+)\s*(?:€|EUR)$/i.exec(
				line.trim()
			);
		if (!match) continue;
		const cents = parseCents(match[2]);
		if (cents === undefined) continue;
		const label = match[1].toLowerCase();
		if (label.endsWith('kostenanteil')) amounts.costs.add(cents);
		else if (label.endsWith('vorauszahlungen')) amounts.paid.add(cents);
		else amounts.balance.add(label.endsWith('guthaben') ? -cents : cents);
	}
	if (Object.values(amounts).some((set) => set.size !== 1)) return;
	const [costs] = amounts.costs;
	const [paid] = amounts.paid;
	const [balance] = amounts.balance;
	const difference = costs - paid;
	const result = difference < 0 ? 'Guthaben' : 'Nachzahlung';
	return {
		matches: difference === balance,
		text:
			formatCents(costs) +
			' Kostenanteil abzüglich ' +
			formatCents(paid) +
			' Vorauszahlungen ergeben ' +
			(difference === 0 ? 'einen Ausgleich' : formatCents(Math.abs(difference)) + ' ' + result) +
			'.'
	};
}

export function suggestPortfolio(input: SourceLine[]): Suggestions {
	const values: Suggestions['values'] = {};
	const evidence: Suggestions['evidence'] = {};
	const warnings = new Set<string>();
	const conflicts: FieldName[] = [];
	const lines = input.map((line) => ({ ...line, text: singleLine(line.text) }));
	let notesLength = 0;
	for (const [index, line] of lines.entries()) {
		const { source, text } = line;
		if (!text || text.length > 500) continue;
		function offer(field: FieldName, value?: string, quote = text) {
			if (!value) return;
			const found = (evidence[field] ??= []);
			if (found.some((item) => item.source === source && item.value === value)) return;
			if (field === 'notes') {
				if (notesLength + value.length + 1 > 2000) {
					warnings.add(
						'Die Notiz ist auf 2.000 Zeichen begrenzt. Weitere Zeilen stehen im Original.'
					);
					return;
				}
				notesLength += value.length + 1;
			} else if (found.length >= 6) return;
			found.push({ ...line, text: quote, value });
		}

		const nearby = (offset: number) => {
			const other = lines[index + offset];
			return other?.source === source && other.page === line.page ? other.text : '';
		};
		const following = nearby(1);
		if (source === 'statement' && /^hiermit rechnen wir/i.test(text)) {
			const paragraph = [text, following, nearby(2), nearby(3), nearby(4)]
				.join(' ')
				.split(' Kostenaufstellung')[0]
				.trim();
			const intro = statementIntro(paragraph);
			if (intro) {
				for (const key of [
					'street',
					'postalCode',
					'city',
					'unitName',
					'floorArea',
					'persons'
				] as const) {
					offer(key, intro[key], paragraph);
				}
				offer('notes', 'S. ' + line.page + ' · Abrechnungszeitraum ' + intro.period, paragraph);
			}
		}
		const address =
			/^(?:mietobjekt|mietsache|objekt(?:anschrift)?|liegenschaft|anschrift (?:des mietobjekts|der wohnung)|wohnung in|vermietet wird die wohnung in)\s*:?\s*(.*)$/i.exec(
				text
			);
		if (address) {
			const first = address[1] || following;
			const combined = /\b\d{5}\s/.test(first) ? first : first + ' ' + nearby(address[1] ? 1 : 2);
			const match =
				/^(.{2,90}?\s\d+(?:\s?[a-z])?(?:[-/]\d+)?),?\s+(\d{5})\s+([\p{L} .()-]{2,80})(?:,|$)/iu.exec(
					combined
				);
			if (match) {
				const quote = address[1] ? text.replace(address[1], () => combined) : text + ' ' + combined;
				offer('street', match[1], quote);
				offer('postalCode', match[2], quote);
				offer('city', match[3].trim(), quote);
			}
		}
		const unit =
			/^(?:einheit|wohneinheit|mieteinheit|wohnung(?:snummer)?|lage(?: der wohnung)?)\s*(?::|nr\.?|nummer)\s*(.{1,80})$/i.exec(
				text
			);
		if (unit && !/\b\d{5}\b/.test(unit[1])) offer('unitName', unit[1]);
		const area =
			/^(?:die |ihre )?(?:wohnfläche|fläche der wohnung|mietfläche)\s*(?:beträgt|:)?\s*(?:ca\.?\s*)?(\d+(?:[.,]\d+)?)\s*(?:m²|m2|qm)(?=\s|[.,]|$)/i.exec(
				text
			);
		if (area) offer('floorArea', String(Number(area[1].replace(',', '.'))).replace('.', ','));
		const personCount =
			/^(?:personen(?:zahl)?|bewohner|anzahl (?:der )?personen)\s*:?\s*(\d{1,2})$/i.exec(text);
		if (personCount) offer('persons', personCount[1]);
		const tenant = /^(?:mieter(?:in)?(?: \d)?|mietpartei|vertragspartner|nutzer)\s*:\s*(.*)$/i.exec(
			text
		);
		if (tenant) {
			const people = names(tenant[1] || following);
			if (people) offer('tenantNames', people, tenant[1] ? text : text + ' ' + following);
			else if (source === 'lease')
				warnings.add(
					`Mietvertrag S. ${line.page} · Mieternamen nicht eindeutig. Prüfe die Vertragspartner und trage sie einzeln ein.`
				);
		}

		if (source === 'statement') {
			if (statementRow(text)) offer('notes', 'S. ' + line.page + ' · ' + text);
			continue;
		}
		const date =
			/^(mietbeginn|vertragsbeginn|beginn des mietverhältnisses|(?:das )?mietverhältnis beginnt|mietende|vertragsende|(?:das )?mietverhältnis endet)\s*:?\s*(?:am |zum )?(\d{1,2}\.\d{1,2}\.\d{4}|\d{4}-\d{2}-\d{2})\b/i.exec(
				text
			);
		if (date) offer(/ende/i.test(date[1]) ? 'endDate' : 'startDate', parseGermanDate(date[2]));
		const label = text.replace(/^(?:die |monatliche |[-•]\s*)+/i, '');
		for (const key of Object.keys(rentLabels) as (keyof typeof rentLabels)[]) {
			const prefix = rentLabels[key].exec(label);
			if (prefix) offer(key, euros(label.slice(prefix[0].length)));
		}
		if (
			/\b(?:staffelmiete|indexmiete|pauschalmiete|betriebskostenpauschale|heizkostenpauschale|inklusivmiete)\b/i.test(
				text
			)
		)
			warnings.add(
				'Prüfe das Mietmodell. Dieser Import eignet sich für feste Wohnraummieten mit Vorauszahlungen. Andere Modelle kannst du im regulären Mietvertrag erfassen.'
			);
	}

	for (const key of Object.keys(evidence) as FieldName[]) {
		const found = evidence[key]!;
		if (key === 'notes') {
			values.notes = found.map((item) => item.value).join('\n');
			continue;
		}
		const normalize = key === 'street' ? streetKey : nameKey;
		if (found.some((item) => normalize(item.value) !== normalize(found[0].value))) {
			conflicts.push(key);
		} else if (
			(key === 'tenantNames' || key === 'persons') &&
			found.every((item) => item.source === 'statement')
		) {
			// A change of tenants may have happened since the last statement.
			continue;
		} else values[key] = found[0].value;
	}
	return { values, evidence, conflicts, warnings: [...warnings] };
}
