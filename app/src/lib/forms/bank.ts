import { isIsoDate } from '../dates';
import { matchingFieldIds, ruleDirectionIds, type ColumnMapping } from '../domain/bank-matching';
import { formatCents } from '../money';
import type { MatchingField, RuleDirection } from '../server/db/schema';
import { FormParser, type ParseResult } from './fields';

// Parsers of the banking forms: bank accounts, the two-step CSV import, the inline assignment of
// a transaction and the matching rules. Ids are checked against the account by the server module.

export type BankAccountInput = {
	name: string;
	iban: string;
	bic: string | null;
	holder: string;
	/** The account number in the landlord's bookkeeping (e.g. „1200“), for the DATEV export. */
	ledgerNumber?: string | null;
};

export function parseBankAccount(form: FormData): ParseResult<BankAccountInput> {
	const parser = new FormParser<BankAccountInput>(form);
	const name = parser.text('name', { max: 100 });
	const iban = parser.iban('iban');
	const bic = parser.optionalText('bic', 11)?.toUpperCase() ?? null;
	if (bic && !/^[A-Z]{6}[A-Z0-9]{2}([A-Z0-9]{3})?$/.test(bic)) {
		parser.fail('bic', 'Bitte gib eine gültige BIC an (8 oder 11 Zeichen).');
	}
	const holder = parser.text('holder', { max: 100 });
	const ledgerNumber = parser.optionalText('ledgerNumber', 20);
	return parser.result(() => ({ name, iban: iban!, bic, holder, ledgerNumber }));
}

export type BankDetails = { ledgerNumber: string | null; holder?: string };

/** The IBAN stays fixed. Older forms may only send the account number. */
export function parseBankDetails(form: FormData): ParseResult<BankDetails> {
	const parser = new FormParser<BankDetails>(form);
	const ledgerNumber = parser.optionalText('ledgerNumber', 20);
	const holder = form.has('holder') ? parser.text('holder', { max: 200 }) : undefined;
	return parser.result(() => ({ ledgerNumber, holder }));
}

/** The columns the user maps for a file without a preset; raw column names, '' = none. */
export type MappingFields = {
	bookingDate: string;
	valueDate: string;
	amount: string;
	counterpartName: string;
	counterpartIban: string;
	purpose: string;
};

export const mappingFieldNames = [
	'bookingDate',
	'valueDate',
	'amount',
	'counterpartName',
	'counterpartIban',
	'purpose'
] as const;

export type ImportInput = {
	bankAccountId: string;
	/** Step 1: the uploaded file. */
	file: File | null;
	/** Step 2: the file's bytes, base64, carried in a hidden field. */
	content: string | null;
	fileName: string;
	/** A preset id, or `generic` for the user's own column mapping. '' until the file was read. */
	preset: string;
	mapping: MappingFields;
};

export const MAX_IMPORT_BYTES = 2 * 1024 * 1024;
/** Rows of one file; a year of a landlord's account is a few hundred. */
export const MAX_IMPORT_ROWS = 10_000;

export function parseImport(form: FormData): ParseResult<ImportInput> {
	const parser = new FormParser<ImportInput>(form);
	const bankAccountId = parser.id('bankAccountId');
	const content = parser.optionalText('content', 4 * MAX_IMPORT_BYTES);
	const file = parser.file('file', { required: !content, maxBytes: MAX_IMPORT_BYTES });
	const fileName = parser.optionalText('fileName') ?? file?.name ?? 'kontoauszug.csv';
	const preset = parser.optionalText('preset', 40) ?? '';
	const mapping = {} as MappingFields;
	for (const field of mappingFieldNames) mapping[field] = parser.raw(field).slice(0, 200);
	return parser.result(() => ({
		bankAccountId: bankAccountId!,
		file,
		content,
		fileName,
		preset,
		mapping
	}));
}

/**
 * Why a generic mapping cannot be applied yet, as the sentence the preview shows; undefined when
 * the date and the amount column are chosen. The import step decides, not the parser, because the
 * first upload of a generic file has no mapping yet and still needs its preview.
 */
export function mappingError(mapping: MappingFields): string | undefined {
	if (!mapping.bookingDate) return 'Bitte wähle die Spalte mit dem Buchungstag.';
	if (!mapping.amount) return 'Bitte wähle die Spalte mit dem Betrag.';
	return undefined;
}

/** The user's selects → the mapping the domain applies; an empty select means "no such column". */
export function toColumnMapping(mapping: MappingFields): ColumnMapping {
	return {
		bookingDate: mapping.bookingDate,
		valueDate: mapping.valueDate || null,
		amount: mapping.amount,
		counterpartName: mapping.counterpartName || null,
		counterpartIban: mapping.counterpartIban || null,
		purpose: mapping.purpose || null
	};
}

const assignmentTargets = ['rent', 'deposit'] as const;
export type AssignmentTarget = (typeof assignmentTargets)[number];

export type AssignmentInput = {
	target: AssignmentTarget;
	rentPeriod?: string | null;
	/** The lease(s) and signed amounts; they sum to the transaction's amount. */
	parts: { leaseId: string; amount: number }[];
};

/** Form fields of the inline assignment; the error keys the page shows. */
export type AssignmentFields = {
	rentPeriod: string;
	leaseId: string;
	target: string;
	splitLeaseId: string;
	amount: string;
	splitAmount: string;
};

/**
 * Parses the inline form of one open transaction. Amounts are typed as positive numbers; the
 * sign of the transaction is applied. Without a second lease the whole amount goes to the lease.
 */
export type AssignmentResult = ParseResult<AssignmentInput, AssignmentFields>;

export function parseAssignment(form: FormData, transactionAmount: number): AssignmentResult {
	const parser = new FormParser<AssignmentFields>(form);
	const leaseId = parser.id('leaseId');
	const target = parser.oneOf('target', assignmentTargets);
	const rentPeriod =
		target === 'rent' && transactionAmount > 0 && form.has('rentPeriod')
			? parser.month('rentPeriod', { required: false })
			: undefined;
	const splitLeaseId = parser.id('splitLeaseId', { required: false });
	const sign = transactionAmount < 0 ? -1 : 1;
	const total = Math.abs(transactionAmount);

	let parts: { leaseId: string; amount: number }[] = [{ leaseId: leaseId ?? '', amount: total }];
	if (splitLeaseId) {
		const amount = parser.money('amount', { min: 1 });
		const splitAmount = parser.money('splitAmount', { min: 1 });
		if (splitLeaseId === leaseId) {
			parser.fail('splitLeaseId', 'Bitte wähle einen anderen Mietvertrag für den zweiten Teil.');
		}
		if (target === 'deposit') {
			parser.fail(
				'splitLeaseId',
				'Eine Kaution kann nicht auf zwei Mietverträge aufgeteilt werden.'
			);
		}
		if (amount !== null && splitAmount !== null && amount + splitAmount !== total) {
			parser.fail(
				'splitAmount',
				`Die beiden Beträge müssen zusammen ${formatCents(total)} ergeben.`
			);
		}
		parts = [
			{ leaseId: leaseId ?? '', amount: amount ?? 0 },
			{ leaseId: splitLeaseId, amount: splitAmount ?? 0 }
		];
	} else {
		// The amount fields only matter for a split; keep what was typed for the re-render.
		parser.raw('amount');
		parser.raw('splitAmount');
	}

	return parser.result(() => ({
		target: target!,
		...(rentPeriod !== undefined ? { rentPeriod } : {}),
		parts: parts.map((part) => ({ leaseId: part.leaseId, amount: sign * part.amount }))
	}));
}

/** Exactly one of leaseId and contraAccountId is set. */
export type RuleInput = {
	/** What the rule is for, e.g. „Miete Müller“. */
	name: string;
	leaseId: string | null;
	contraAccountId: string | null;
	field: MatchingField;
	pattern: string;
	/** Which transactions the rule takes; always incoming for a lease. */
	direction: RuleDirection;
	/** Confirmed rules assign on import; unconfirmed ones only suggest. */
	confirmed: boolean;
};

/** Form fields of a rule: `target` is `lease:<id>` or `contra:<id>`, one select for both. */
export type RuleFields = {
	name: string;
	target: string;
	field: string;
	pattern: string;
	direction: string;
	confirmed: string;
};

export type RuleParseResult = ParseResult<RuleInput, RuleFields>;

export function parseRule(form: FormData): RuleParseResult {
	const parser = new FormParser<RuleFields>(form);
	const name = parser.text('name', { max: 100 });
	const target = parser.taggedId('target', ['lease', 'contra'], { required: true });
	const field = parser.oneOf('field', matchingFieldIds);
	const pattern = parser.text('pattern', { max: 200 });
	if (pattern && pattern.length < 2) parser.fail('pattern', 'Mindestens zwei Zeichen.');
	// Missing means both, as for the rules from before directions; rent is always incoming.
	const direction = parser.oneOf('direction', ruleDirectionIds, { required: false }) ?? 'both';
	const confirmed = parser.flag('confirmed');
	return parser.result(() => ({
		name,
		leaseId: target!.kind === 'lease' ? target!.id : null,
		contraAccountId: target!.kind === 'contra' ? target!.id : null,
		field: field!,
		pattern,
		direction: target!.kind === 'lease' ? 'incoming' : direction,
		confirmed
	}));
}

export type DatevNumbersInput = { advisorNumber: string; clientNumber: string };

/** Beraternummer (1001 to 9999999) and Mandantennummer (1 to 99999), as DATEV allows them. */
export function parseDatevNumbers(form: FormData): ParseResult<DatevNumbersInput> {
	const parser = new FormParser<DatevNumbersInput>(form);
	const advisorNumber = parser.text('advisorNumber', { max: 7 });
	const clientNumber = parser.text('clientNumber', { max: 5 });
	if (advisorNumber && !(/^\d+$/.test(advisorNumber) && Number(advisorNumber) >= 1001)) {
		parser.fail('advisorNumber', 'Eine Zahl von 1001 bis 9999999.');
	}
	if (clientNumber && !(/^\d+$/.test(clientNumber) && Number(clientNumber) >= 1)) {
		parser.fail('clientNumber', 'Eine Zahl von 1 bis 99999.');
	}
	return parser.result(() => ({
		advisorNumber: String(Number(advisorNumber)),
		clientNumber: String(Number(clientNumber))
	}));
}

/** The period of the DATEV-Export: within one calendar year, as DATEV wants one Wirtschaftsjahr. */
export function datevPeriodOf(
	from: string | null,
	to: string | null,
	today: string
): { from: string; to: string; error: string | null } {
	const year = today.slice(0, 4);
	const start = from && isIsoDate(from) ? from : `${Number(year) - 1}-01-01`;
	const end = to && isIsoDate(to) ? to : `${start.slice(0, 4)}-12-31`;
	if (end < start) return { from: start, to: end, error: 'Das Ende liegt vor dem Anfang.' };
	if (end.slice(0, 4) !== start.slice(0, 4)) {
		return {
			from: start,
			to: end,
			error: 'DATEV nimmt nur ein Wirtschaftsjahr je Stapel. Wähle einen Zeitraum in einem Jahr.'
		};
	}
	return { from: start, to: end, error: null };
}
