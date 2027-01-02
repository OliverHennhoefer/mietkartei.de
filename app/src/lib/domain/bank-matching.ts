import { disambiguateHeaders, findHeaderRow, parseCsv, toRecords } from '../csv';
import { parseGermanDate, type IsoDate } from '../dates';
import { sha256Hex } from '../encoding';
import { parseCents } from '../money';
import type { MatchingField, RuleDirection } from '../server/db/schema';

// Bank import and matching without a database: which columns of a bank's CSV export mean what
// (presets), how a record becomes a transaction, the fingerprint that keeps a re-imported file
// from adding anything, and which lease a transaction most likely belongs to. Everything here is
// pure, so the specs check each preset against a fixture string.

/** One statement line as the import stores it. Amount in signed cents, incoming positive. */
export type BankRow = {
	bookingDate: IsoDate;
	valueDate: IsoDate | null;
	amount: number;
	counterpartName: string;
	counterpartIban: string | null;
	purpose: string;
	externalId: string | null;
};

/** Which column of the file holds which field. Null = the file has no such column. */
export type ColumnMapping = {
	bookingDate: string;
	valueDate: string | null;
	amount: string;
	counterpartName: string | null;
	/** DKB lists payer and payee apart; outgoing amounts take the counterpart from here. */
	counterpartNameOutgoing?: string | null;
	counterpartIban: string | null;
	purpose: string | null;
	externalId?: string | null;
	/** comdirect writes "Auftraggeber: … Buchungstext: …" into one column; split it. */
	textFormat?: 'comdirect';
};

export type BankPreset = {
	id: string;
	name: string;
	/** Column names the header row must carry (case-insensitive, trimmed). */
	required: string[];
	mapping: ColumnMapping;
	/** Rows with this value in the column are left out, e.g. DKB's "Vorgemerkt". */
	skip?: { column: string; value: string; reason: string };
};

export const GENERIC_PRESET_ID = 'generic';

/** The exports this import understands without a column mapping; the first match wins. */
const bankPresets: readonly BankPreset[] = [
	{
		id: 'sparkasse-camt',
		name: 'Sparkasse (CSV-CAMT)',
		required: [
			'Buchungstag',
			'Valutadatum',
			'Verwendungszweck',
			'Beguenstigter/Zahlungspflichtiger',
			'Kontonummer/IBAN',
			'Betrag'
		],
		mapping: {
			bookingDate: 'Buchungstag',
			valueDate: 'Valutadatum',
			amount: 'Betrag',
			counterpartName: 'Beguenstigter/Zahlungspflichtiger',
			counterpartIban: 'Kontonummer/IBAN',
			purpose: 'Verwendungszweck'
		}
	},
	{
		id: 'sparkasse-mt940',
		name: 'Sparkasse (CSV-MT940)',
		required: [
			'Buchungstag',
			'Valutadatum',
			'Verwendungszweck',
			'Beguenstigter/Zahlungspflichtiger',
			'Kontonummer',
			'BLZ',
			'Betrag'
		],
		mapping: {
			bookingDate: 'Buchungstag',
			valueDate: 'Valutadatum',
			amount: 'Betrag',
			counterpartName: 'Beguenstigter/Zahlungspflichtiger',
			counterpartIban: 'Kontonummer',
			purpose: 'Verwendungszweck'
		}
	},
	{
		id: 'volksbank',
		name: 'Volksbank / Raiffeisenbank',
		required: [
			'Buchungstag',
			'Valuta',
			'Name Zahlungsbeteiligter',
			'IBAN Zahlungsbeteiligter',
			'Verwendungszweck',
			'Betrag'
		],
		mapping: {
			bookingDate: 'Buchungstag',
			valueDate: 'Valuta',
			amount: 'Betrag',
			counterpartName: 'Name Zahlungsbeteiligter',
			counterpartIban: 'IBAN Zahlungsbeteiligter',
			purpose: 'Verwendungszweck'
		}
	},
	{
		id: 'ing',
		name: 'ING',
		required: ['Buchung', 'Valuta', 'Auftraggeber/Empfänger', 'Verwendungszweck', 'Betrag'],
		mapping: {
			bookingDate: 'Buchung',
			valueDate: 'Valuta',
			amount: 'Betrag',
			counterpartName: 'Auftraggeber/Empfänger',
			counterpartIban: null,
			purpose: 'Verwendungszweck'
		}
	},
	{
		id: 'ing',
		name: 'ING',
		required: [
			'Buchung',
			'Wertstellungsdatum',
			'Auftraggeber/Empfänger',
			'Verwendungszweck',
			'Betrag'
		],
		mapping: {
			bookingDate: 'Buchung',
			valueDate: 'Wertstellungsdatum',
			amount: 'Betrag',
			counterpartName: 'Auftraggeber/Empfänger',
			counterpartIban: null,
			purpose: 'Verwendungszweck'
		}
	},
	{
		id: 'dkb',
		name: 'DKB',
		required: [
			'Buchungsdatum',
			'Wertstellung',
			'Zahlungspflichtige*r',
			'Zahlungsempfänger*in',
			'Verwendungszweck',
			'IBAN',
			'Betrag (€)'
		],
		mapping: {
			bookingDate: 'Buchungsdatum',
			valueDate: 'Wertstellung',
			amount: 'Betrag (€)',
			counterpartName: 'Zahlungspflichtige*r',
			counterpartNameOutgoing: 'Zahlungsempfänger*in',
			counterpartIban: 'IBAN',
			purpose: 'Verwendungszweck'
		},
		skip: { column: 'Status', value: 'Vorgemerkt', reason: 'Noch nicht gebucht (vorgemerkt)' }
	},
	{
		id: 'comdirect',
		name: 'comdirect',
		required: ['Buchungstag', 'Wertstellung (Valuta)', 'Vorgang', 'Buchungstext', 'Umsatz in EUR'],
		mapping: {
			bookingDate: 'Buchungstag',
			valueDate: 'Wertstellung (Valuta)',
			amount: 'Umsatz in EUR',
			counterpartName: null,
			counterpartIban: null,
			purpose: 'Buchungstext',
			textFormat: 'comdirect'
		}
	}
];

/** The preset whose required columns a row of the file carries, with that header row's index. */
export function detectPreset(
	rows: string[][]
): { preset: BankPreset; headerIndex: number } | undefined {
	for (const preset of bankPresets) {
		const headerIndex = findHeaderRow(rows, preset.required);
		if (headerIndex >= 0) return { preset, headerIndex };
	}
	return undefined;
}

/**
 * The header row of a file without a known preset: the first row as wide as the widest row,
 * which skips the short preamble lines some banks write above the table. -1 for an empty file.
 */
export function genericHeaderRow(rows: string[][]): number {
	const width = rows.reduce((max, row) => Math.max(max, row.length), 0);
	if (width < 2) return -1;
	return rows.findIndex((row) => row.length === width);
}

/** The fields a generic file maps by hand, in the order the import page shows them. */
export type GenericField =
	'bookingDate' | 'valueDate' | 'amount' | 'counterpartName' | 'counterpartIban' | 'purpose';

/** Column names that mean a field, lower case; earlier names win over later ones. */
const genericSynonyms: Record<GenericField, readonly string[]> = {
	bookingDate: ['buchungstag', 'buchungsdatum', 'buchung', 'datum', 'date', 'booking date'],
	valueDate: ['valuta', 'valutadatum', 'wertstellung', 'wertstellungsdatum', 'value date'],
	amount: ['betrag', 'betrag (eur)', 'betrag (€)', 'betrag in eur', 'umsatz', 'amount'],
	counterpartName: [
		'name',
		'gegenseite',
		'name der gegenseite',
		'auftraggeber/empfänger',
		'empfänger',
		'zahlungsempfänger',
		'auftraggeber',
		'begünstigter',
		'name zahlungsbeteiligter'
	],
	counterpartIban: ['iban', 'iban der gegenseite', 'iban zahlungsbeteiligter', 'kontonummer/iban'],
	purpose: ['verwendungszweck', 'zweck', 'buchungstext', 'text', 'beschreibung', 'purpose']
};

/**
 * A first mapping for a generic file from its column names, so a file headed "Datum; Name;
 * Verwendungszweck; Betrag" needs no selects at all. Each field takes the first unused column
 * that is one of its names; '' where none is. The landlord can still change every select.
 */
export function proposeGenericMapping(columns: readonly string[]): Record<GenericField, string> {
	const normalized = columns.map((column) => column.trim().toLowerCase());
	const used = new Set<number>();
	const mapping = {} as Record<GenericField, string>;
	for (const field of Object.keys(genericSynonyms) as GenericField[]) {
		mapping[field] = '';
		for (const synonym of genericSynonyms[field]) {
			const index = normalized.findIndex((name, at) => !used.has(at) && name === synonym);
			if (index < 0) continue;
			mapping[field] = columns[index];
			used.add(index);
			break;
		}
	}
	return mapping;
}

export type ParsedBankFile = {
	/** The column names of the header row, for the mapping selects of a generic file. */
	columns: string[];
	/** The preset detected from the header (or camt); undefined for a file that needs a mapping. */
	preset: Pick<BankPreset, 'id' | 'name'> | undefined;
	/** Empty for a generic file until a mapping is given. */
	results: RowResult[];
};

/**
 * The decoded text of an export → its rows as transactions. A known header selects the preset;
 * otherwise the widest row is the header and `generic` says which of its columns mean what.
 * Undefined when the file has no table at all.
 */
export function parseBankFile(
	text: string,
	generic?: ColumnMapping | null
): ParsedBankFile | undefined {
	const rows = parseCsv(text);
	const detected = detectPreset(rows);
	if (detected) {
		const { preset, headerIndex } = detected;
		// The header matched case-insensitively; spell its columns as the preset does, so the
		// mapping's exact-key lookups find them (`BUCHUNGSTAG` → `Buchungstag`).
		const names = [...Object.values(preset.mapping), preset.skip?.column];
		const spelling = new Map(
			names.filter((name): name is string => !!name).map((name) => [name.toLowerCase(), name])
		);
		const header = rows[headerIndex].map(
			(cell) =>
				spelling.get(
					cell
						.replace(/^\ufeff/, '')
						.trim()
						.toLowerCase()
				) ?? cell
		);
		return {
			columns: rows[headerIndex],
			preset,
			results: mapRecords(
				toRecords([header, ...rows.slice(headerIndex + 1)], 0),
				preset.mapping,
				preset.skip
			)
		};
	}
	const headerIndex = genericHeaderRow(rows);
	if (headerIndex < 0) return undefined;
	const uniqueHeader = disambiguateHeaders(rows[headerIndex]);
	const columns = uniqueHeader.filter((cell) => cell !== '');
	return {
		columns,
		preset: undefined,
		results: generic
			? mapRecords(toRecords([uniqueHeader, ...rows.slice(headerIndex + 1)], 0), generic)
			: []
	};
}

/** Whitespace runs become one space; the fields compare and hash in this form. */
export function normalizeText(value: string): string {
	return value.replace(/\s+/g, ' ').trim();
}

/** `de12 5001 0517 5407 3249 31` → `DE12500105175407324931`; null when empty. */
export function normalizeIban(value: string | null | undefined): string | null {
	const iban = (value ?? '').replace(/\s+/g, '').toUpperCase();
	return iban === '' ? null : iban;
}

/** `DE12500105175407324931` → `DE12 5001 0517 5407 3249 31`, for pages. */
export function formatIban(iban: string): string {
	return (normalizeIban(iban) ?? '').replace(/(.{4})(?=.)/g, '$1 ');
}

/** comdirect: "Auftraggeber: Max Müller Buchungstext: Miete Oktober Ref. 123" → both parts. */
export function splitComdirectText(text: string): { counterpartName: string; purpose: string } {
	const match = /^(?:Auftraggeber|Empfänger|Empfaenger):\s*(.*?)\s*Buchungstext:\s*(.*)$/s.exec(
		normalizeText(text)
	);
	if (!match) return { counterpartName: '', purpose: normalizeText(text) };
	return {
		counterpartName: normalizeText(match[1]),
		purpose: normalizeText(match[2].replace(/\s*Ref\.\s*\S+$/, ''))
	};
}

export type RowResult = { ok: true; row: BankRow } | { ok: false; reason: string };

/** One record of the file → a transaction, or the German reason why it is not one. */
export function mapRecord(record: Record<string, string>, mapping: ColumnMapping): RowResult {
	const cell = (column: string | null | undefined) => (column ? (record[column] ?? '') : '');

	const bookingDate = parseGermanDate(cell(mapping.bookingDate));
	if (!bookingDate) return { ok: false, reason: `Ungültiges Datum „${cell(mapping.bookingDate)}“` };
	const valueText = cell(mapping.valueDate);
	const valueDate = valueText ? (parseGermanDate(valueText) ?? null) : null;
	const amount = parseCents(cell(mapping.amount));
	if (amount === undefined) {
		return { ok: false, reason: `Ungültiger Betrag „${cell(mapping.amount)}“` };
	}

	let counterpartName = normalizeText(cell(mapping.counterpartName));
	if (amount < 0 && mapping.counterpartNameOutgoing) {
		counterpartName = normalizeText(cell(mapping.counterpartNameOutgoing));
	}
	let purpose = normalizeText(cell(mapping.purpose));
	if (mapping.textFormat === 'comdirect') {
		const parts = splitComdirectText(cell(mapping.purpose));
		counterpartName = counterpartName || parts.counterpartName;
		purpose = parts.purpose;
	}
	const externalId = normalizeText(cell(mapping.externalId)) || null;

	return {
		ok: true,
		row: {
			bookingDate,
			valueDate,
			amount,
			counterpartName,
			counterpartIban: normalizeIban(cell(mapping.counterpartIban)),
			purpose,
			externalId
		}
	};
}

/** Every record of the file in order; a skipped row (DKB "Vorgemerkt") is reported like an invalid one. */
export function mapRecords(
	records: Record<string, string>[],
	mapping: ColumnMapping,
	skip?: BankPreset['skip']
): RowResult[] {
	return records.map((record) => {
		if (skip && normalizeText(record[skip.column] ?? '') === skip.value) {
			return { ok: false, reason: skip.reason };
		}
		return mapRecord(record, mapping);
	});
}

/** The text the fingerprint hashes: the normalized fields and the occurrence, pipe-separated. */
export function fingerprintInput(row: BankRow, occurrence: number): string {
	return [
		row.bookingDate,
		String(row.amount),
		normalizeText(row.counterpartName),
		row.counterpartIban ?? '',
		normalizeText(row.purpose),
		String(occurrence)
	].join('|');
}

export type FingerprintedRow = BankRow & { occurrence: number; fingerprint: string };

/**
 * Numbers identical lines within one file 0, 1, 2 … and hashes each row with its number, so a
 * tenant paying twice on one day keeps both lines while a re-import of the file adds nothing.
 */
export async function fingerprintRows(rows: BankRow[]): Promise<FingerprintedRow[]> {
	const seen = new Map<string, number>();
	return Promise.all(
		rows.map(async (row) => {
			const key = fingerprintInput(row, 0);
			const occurrence = seen.get(key) ?? 0;
			seen.set(key, occurrence + 1);
			return {
				...row,
				occurrence,
				fingerprint: await sha256Hex(fingerprintInput(row, occurrence))
			};
		})
	);
}

// Matching

export const matchingFieldLabels: Record<MatchingField, string> = {
	counterpartIban: 'IBAN der Gegenseite',
	counterpartName: 'Name der Gegenseite',
	purpose: 'Verwendungszweck'
};

/** The fields a rule may test, in the order the selects list them; the schema's list, client-safe. */
export const matchingFieldIds = Object.keys(matchingFieldLabels) as MatchingField[];

export const ruleDirectionLabels: Record<RuleDirection, string> = {
	both: 'Eingänge und Ausgänge',
	incoming: 'nur Eingänge',
	outgoing: 'nur Ausgänge'
};

/** The directions in the order the select lists them; the schema's list, client-safe. */
export const ruleDirectionIds = Object.keys(ruleDirectionLabels) as RuleDirection[];

/** The direction of a transaction's money: incoming for positive amounts, else outgoing. */
export function directionOf(transaction: Pick<BankRow, 'amount'>): 'incoming' | 'outgoing' {
	return transaction.amount > 0 ? 'incoming' : 'outgoing';
}

/** Exactly one of leaseId and contraAccountId is set. */
export type Rule = {
	id: string;
	leaseId: string | null;
	contraAccountId: string | null;
	field: MatchingField;
	pattern: string;
	/** Which transactions the rule takes; a lease rule takes incoming ones whatever it says. */
	direction: RuleDirection;
	confirmed: boolean;
};

/** Where a rule or a booking sends money, as one comparable key: `lease:<id>` or `contra:<id>`. */
export function targetKey(target: {
	leaseId?: string | null;
	contraAccountId?: string | null;
}): string {
	return target.leaseId ? `lease:${target.leaseId}` : `contra:${target.contraAccountId ?? ''}`;
}

type Matchable = Pick<BankRow, 'amount' | 'counterpartName' | 'counterpartIban' | 'purpose'>;

/**
 * Whether the rule takes the transaction: its direction fits (a lease rule takes incoming money
 * only, as rent) and its field contains its pattern, case-insensitively (IBANs without spaces).
 */
export function ruleMatches(
	rule: Pick<Rule, 'field' | 'pattern' | 'direction' | 'leaseId'>,
	transaction: Matchable
): boolean {
	const direction = rule.leaseId ? 'incoming' : rule.direction;
	if (direction !== 'both' && direction !== directionOf(transaction)) return false;
	if (rule.field === 'counterpartIban') {
		const pattern = normalizeIban(rule.pattern);
		return (
			!!pattern && !!transaction.counterpartIban && transaction.counterpartIban.includes(pattern)
		);
	}
	const pattern = normalizeText(rule.pattern).toLowerCase();
	if (!pattern) return false;
	return normalizeText(transaction[rule.field]).toLowerCase().includes(pattern);
}

/**
 * The confirmed rule that books the transaction on import; the first matching rule wins. A lease
 * rule takes incoming amounts only (rent); a Gegenkonto rule the direction it names.
 */
export function applyRules(rules: readonly Rule[], transaction: Matchable): Rule | undefined {
	return rules.find((candidate) => candidate.confirmed && ruleMatches(candidate, transaction));
}

/**
 * The Gegenkonto an open transaction most likely goes to: the first matching rule (unconfirmed
 * ones too, in creation order) when it is a Gegenkonto rule. A lease rule first means the lease.
 */
export function suggestContraAccount(
	transaction: Matchable,
	rules: readonly Rule[]
): string | undefined {
	return rules.find((rule) => ruleMatches(rule, transaction))?.contraAccountId ?? undefined;
}

export type SuggestionSource = 'rule' | 'iban' | 'name' | 'unit' | 'guthaben';

export const suggestionSourceLabels: Record<SuggestionSource, string> = {
	rule: 'nach Regel',
	iban: 'gleiche IBAN wie früher',
	name: 'Name des Mieters im Text',
	unit: 'Name der Einheit im Text',
	guthaben: 'Guthaben aus der Abrechnung'
};

export type LeaseHints = {
	id: string;
	/** Tenant last names of the lease. */
	lastNames: string[];
	/** The main unit and the extra units. */
	unitNames: string[];
};

/**
 * The lease an open transaction most likely belongs to. Incoming money: a rule (unconfirmed ones
 * too, in creation order), the IBAN of an earlier assignment, then a tenant's last name or a unit
 * name contained in counterpart or purpose. Names shorter than three characters are not searched
 * for. Outgoing money only when it is exactly an open Guthaben from a statement (the payout); money
 * paid to a tenant otherwise (for the Hausordnung, say) is no rent of theirs. Two leases with the
 * same Guthaben are told apart by the names, else there is no suggestion.
 */
export function suggestLease(
	transaction: Matchable,
	context: {
		rules: readonly Rule[];
		leaseByIban: ReadonlyMap<string, string>;
		leases: readonly LeaseHints[];
		/** The open statement Guthaben per lease, as negative amounts (see openGuthaben). */
		guthaben?: ReadonlyMap<string, readonly number[]>;
	}
): { leaseId: string; source: SuggestionSource } | undefined {
	const haystack = normalizeText(
		`${transaction.counterpartName} ${transaction.purpose}`
	).toLowerCase();
	const contains = (name: string) => {
		const needle = normalizeText(name).toLowerCase();
		return needle.length >= 3 && haystack.includes(needle);
	};

	if (directionOf(transaction) !== 'incoming') {
		const candidates = [...(context.guthaben ?? [])]
			.filter(([, amounts]) => amounts.includes(transaction.amount))
			.map(([leaseId]) => leaseId);
		if (candidates.length === 1) return { leaseId: candidates[0], source: 'guthaben' };
		const named = context.leases.filter(
			(lease) =>
				candidates.includes(lease.id) &&
				(lease.lastNames.some(contains) || lease.unitNames.some(contains))
		);
		return named.length === 1 ? { leaseId: named[0].id, source: 'guthaben' } : undefined;
	}

	const rule = context.rules.find((candidate) => ruleMatches(candidate, transaction));
	if (rule?.leaseId) return { leaseId: rule.leaseId, source: 'rule' };

	const byIban =
		transaction.counterpartIban && context.leaseByIban.get(transaction.counterpartIban);
	if (byIban) return { leaseId: byIban, source: 'iban' };

	// A tenant can have several leases, and different tenants can share a surname.
	// Let the unit disambiguate them instead of picking whichever lease was listed first.
	const named = context.leases.filter((lease) => lease.lastNames.some(contains));
	if (named.length === 1) return { leaseId: named[0].id, source: 'name' };
	const units = (named.length ? named : context.leases).filter((lease) =>
		lease.unitNames.some(contains)
	);
	return units.length === 1 ? { leaseId: units[0].id, source: 'unit' } : undefined;
}

/**
 * The rule an assignment remembers: on the IBAN when the transaction has one, else the name, for
 * money in the transaction's direction only. A tenant paying rent and getting paid for the
 * Hausordnung thus gets one rule for each.
 */
export function rememberedRule(
	transaction: Pick<BankRow, 'amount' | 'counterpartName' | 'counterpartIban'>
): { field: MatchingField; pattern: string; direction: RuleDirection } | undefined {
	const direction = directionOf(transaction);
	if (transaction.counterpartIban)
		return { field: 'counterpartIban', pattern: transaction.counterpartIban, direction };
	const name = normalizeText(transaction.counterpartName);
	return name ? { field: 'counterpartName', pattern: name, direction } : undefined;
}

export type RememberStep =
	| { kind: 'create'; field: MatchingField; pattern: string; direction: RuleDirection }
	| { kind: 'unconfirm'; ruleIds: string[] };

/**
 * What assigning a transaction does to the rules. Incoming rent on one lease, and any booking to
 * one Gegenkonto, remembers the counterpart with a confirmed rule, so the next transfer is booked
 * on import. A counterpart whose money goes to more than one place (the Jobcenter, parents with
 * two flats, the town taking Grundsteuer and Müll) must not book on its own: when the landlord
 * books money a confirmed rule matches anywhere else (another lease or Gegenkonto, a split, a
 * deposit on another lease), that rule drops back to a suggestion, and a
 * counterpart whose money went elsewhere before gets no rule. Rules and history count in the
 * transaction's direction only: paying a tenant for the Hausordnung leaves their rent rule alone.
 * Undefined when nothing changes, also when a rule for the target already matches.
 *
 * `targets` are the targetKeys of the booking (two for a split; a deposit names its lease);
 * `earlierTargets` those of earlier bookings of the counterpart in the same direction;
 * `remember` says whether the booking may create a rule: incoming rent or a Gegenkonto, not a
 * deposit.
 */
export function rememberStep(
	transaction: Matchable,
	assignment: { targets: readonly string[]; remember: boolean },
	context: { rules: readonly Rule[]; earlierTargets: readonly string[] }
): RememberStep | undefined {
	const single = assignment.targets.length === 1 ? assignment.targets[0] : undefined;
	const matching = context.rules.filter((rule) => ruleMatches(rule, transaction));
	const conflicting = matching.filter((rule) => rule.confirmed && targetKey(rule) !== single);
	if (conflicting.length) return { kind: 'unconfirm', ruleIds: conflicting.map((rule) => rule.id) };
	if (!single || !assignment.remember || matching.length) return undefined;
	if (context.earlierTargets.some((target) => target !== single)) return undefined;
	const rule = rememberedRule(transaction);
	return rule && { kind: 'create', ...rule };
}
