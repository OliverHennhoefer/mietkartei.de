import { associationTolerance } from '../domain/association';
import {
	lineKinds,
	maxImportLines,
	maxPdfPages,
	sumAssociationLines,
	type ImportLine
} from '../domain/association-import';
import { formatCentsPlain } from '../money';
import type { AssociationStatementInput } from '../server/association-statements';
import type { CostItemInput } from '../server/operating-costs';
import { associationStatementInput, parseAssociationStatement } from './association-statements';
import { AMOUNT_INPUT_FIELD, FormParser } from './fields';
import { parseCostItem } from './operating-costs';

type ReviewedLine = ImportLine & {
	page: number | null;
	description: string;
	item?: CostItemInput;
	existingId?: string;
};
export type AssociationImport = {
	file: File;
	statement: AssociationStatementInput;
	lines: ReviewedLine[];
};
type Failure = { message: string; index?: number };

/** Copy only fields the review actually offers. Property, period and supplier belong to the whole import. */
function lineFields(form: FormData, index: number) {
	const fields = new FormData();
	for (const name of [
		'kind',
		'page',
		'description',
		'amount',
		'createItem',
		'existingId',
		'categoryId',
		'allocationKeyId',
		'billingCircleId',
		'associationTotal',
		'associationKey',
		'associationKeyShare',
		'associationKeyTotal',
		'taxRelief',
		'laborCost'
	]) {
		const value = form.get(index + '.' + name);
		if (typeof value === 'string') fields.set(name, value);
	}
	if (form.get(AMOUNT_INPUT_FIELD) === 'datev') fields.set(AMOUNT_INPUT_FIELD, 'datev');
	return fields;
}

function readItem(
	fields: FormData,
	propertyId: string,
	supplier: string | null,
	form: FormData
): CostItemInput | Failure {
	fields.set('propertyId', propertyId);
	fields.set('periodStart', String(form.get('periodStart')));
	fields.set('periodEnd', String(form.get('periodEnd')));
	fields.set('allocable', 'on');
	if (supplier) fields.set('supplier', supplier);
	const result = parseCostItem(fields);
	if (!result.ok) return { message: Object.values(result.errors)[0] };
	const { allocationKeyId, circleFromCategory, receipt, ...item } = result.data;
	if (circleFromCategory || receipt || !allocationKeyId)
		return { message: 'Bitte wähle den Umlageschlüssel für den Beleg.' };
	if (
		item.associationTotal === null ||
		!fields.get('associationKey')?.toString().trim() ||
		!item.associationKeyShare
	) {
		return {
			message:
				'Für einen Beleg sind die Gesamtkosten, der Schlüssel der WEG und der Anteil der Wohnung erforderlich.'
		};
	}
	const expected = Math.round(
		(item.associationTotal * item.associationKeyShare) / item.associationKeyTotal!
	);
	if (Math.abs(expected - item.amount) > associationTolerance)
		return {
			message:
				'Der Wohnungsanteil weicht um mehr als 1 € vom WEG-Schlüssel ab. Prüfe Gesamtbetrag und Anteil.'
		};
	return { ...item, allocationKeyId };
}

export function parseAssociationImport(
	form: FormData,
	propertyId: string,
	supplier: string | null
): AssociationImport | Failure {
	const parser = new FormParser<{
		count: number;
		file: File;
		periodStart: string;
		periodEnd: string;
	}>(form);
	const count = parser.number('count', { integer: true, min: 1, max: maxImportLines });
	const file = parser.file('file', { required: true });
	const periodStart = parser.date('periodStart');
	const periodEnd = parser.date('periodEnd');
	if (!file || !count || !periodStart || !periodEnd || parser.hasErrors)
		return { message: Object.values(parser.errors)[0] };
	if (!parser.flag('confirmed'))
		return { message: 'Bitte bestätige, dass du die Positionen geprüft hast.' };

	const lines: ReviewedLine[] = [];
	for (let index = 0; index < count; index++) {
		const fields = lineFields(form, index);
		const row = new FormParser<ReviewedLine>(fields);
		const kind = row.oneOf('kind', lineKinds);
		const create = row.flag('createItem');
		const existingId = row.id('existingId', { required: false });
		if (existingId && create)
			return { index, message: 'Bitte wähle entweder einen vorhandenen oder einen neuen Beleg.' };
		if ((create || existingId) && kind !== 'allocableCosts')
			return { index, message: 'Nur umlagefähige Kosten dürfen als Beleg übernommen werden.' };
		if (kind === 'ignore') continue;
		const description = row.text('description');
		const page = row.number('page', { integer: true, required: false, min: 1, max: maxPdfPages });
		const positive =
			kind === 'feesDue' || kind === 'reserveContribution' || kind === 'reserveWithdrawal';
		const amount = row.money('amount', { min: positive ? 0 : -100_000_000_00 });
		if (!kind || amount === null || row.hasErrors)
			return { index, message: Object.values(row.errors)[0] };
		if (
			(kind === 'statedBalance' || kind === 'feesDue') &&
			lines.some((line) => line.kind === kind)
		) {
			return {
				index,
				message:
					'Übernimm das Jahresergebnis und das Hausgeld laut Wirtschaftsplan jeweils nur einmal.'
			};
		}
		const item = create ? readItem(fields, propertyId, supplier, form) : undefined;
		if (item && 'message' in item) return { index, ...item };
		lines.push({ kind, description, page, amount, item, existingId: existingId ?? undefined });
	}
	if (
		!lines.some((line) =>
			['allocableCosts', 'nonAllocableCosts', 'reserveContribution', 'reserveWithdrawal'].includes(
				line.kind
			)
		)
	) {
		return { message: 'Wähle mindestens eine Kosten- oder Rücklagenposition aus.' };
	}
	// The browser never supplies trusted totals. Feed the sums through the ordinary statement rules.
	const sums = sumAssociationLines(lines);
	if (sums.blocked) return { message: sums.warnings.join(' ') };
	const header = new FormData();
	header.set('periodStart', periodStart);
	header.set('periodEnd', periodEnd);
	for (const field of [
		'allocableCosts',
		'nonAllocableCosts',
		'reserveContribution',
		'reserveWithdrawal',
		'feesDue'
	] as const) {
		header.set(field, formatCentsPlain(sums[field]));
	}
	if (sums.statedBalance !== null) {
		header.set('statedBalance', formatCentsPlain(Math.abs(sums.statedBalance)));
		header.set('balanceKind', sums.statedBalance < 0 ? 'credit' : 'due');
	}
	const result = parseAssociationStatement(header);
	if (!result.ok) return { message: Object.values(result.errors)[0] };
	return { file, statement: associationStatementInput(result.data), lines };
}
