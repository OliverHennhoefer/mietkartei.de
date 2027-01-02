import type { Suggestion, LineKind, SourceLine } from '#lib/domain/association-import.ts';
import { previousReceipts } from '#lib/domain/association-key-review.ts';
import { agreedFields, decimal, type AssociationKey } from '#lib/domain/association-keys.ts';
import { defaultTaxRelief } from '#lib/domain/operating-costs.ts';
import { formatCentsPlain } from '#lib/money.ts';
import type { PageData } from './$types';

export type SuggestionInput = Omit<Suggestion, 'source'> & { source?: SourceLine };

type Options = PageData['options'];
type Defaults = {
	options: Options;
	property: Pick<PageData['property'], 'ownershipShare' | 'ownershipShareTotal'>;
};

/** Use a default only when it also occurs in the choices of this property. */
export function categoryFields(options: Options, categoryId: string) {
	const category = options.categories.find((c) => c.id === categoryId);
	return {
		categoryId,
		allocationKeyId: options.keys.find((key) => key.id === category?.allocationKeyId)?.id ?? '',
		billingCircleId:
			options.circles.find((circle) => circle.id === category?.billingCircleId)?.id ?? '',
		taxRelief: defaultTaxRelief(category?.betrkvItem ?? null) ?? ''
	};
}

export function reviewLine(
	{ options, property }: Defaults,
	line?: SuggestionInput,
	mea?: AssociationKey
) {
	const category = line?.betrkvItem
		? options.categories.find((c) => c.betrkvItem === line.betrkvItem)
		: undefined;
	const key = line?.key ?? 'MEA';
	const useOwnership = key.toUpperCase() === 'MEA';
	return {
		source: line?.source,
		labor: line?.labor,
		existingId: '',
		hint: line?.hint,
		kind: line?.kind ?? ('allocableCosts' as LineKind),
		description: line?.description ?? '',
		amount: line ? formatCentsPlain(line.amount) : '',
		createItem: false,
		associationTotal:
			line?.associationTotal === undefined ? '' : formatCentsPlain(line.associationTotal),
		associationKey: key,
		associationKeyShare: decimal(
			line?.keyShare ?? (useOwnership ? (mea?.share ?? property.ownershipShare) : null)
		),
		associationKeyTotal: decimal(
			line?.keyTotal ?? (useOwnership ? (mea?.total ?? property.ownershipShareTotal) : null)
		),
		...agreedFields(),
		previousAgreement: undefined as ReturnType<typeof agreedFields> | undefined,
		...categoryFields(options, category?.id ?? ''),
		laborCost: ''
	};
}
export type ReviewLine = ReturnType<typeof reviewLine>;

export function reviewLines(
	data: {
		options: Options;
		property: Pick<
			PageData['property'],
			'id' | 'associationManager' | 'ownershipShare' | 'ownershipShareTotal'
		>;
		review: Pick<PageData['review'], 'existing'>;
	},
	suggestions: SuggestionInput[],
	mea: AssociationKey | undefined,
	period?: { periodStart: string; periodEnd: string }
) {
	const rows = suggestions.map((line) => reviewLine(data, line, mea));
	if (!period) return rows;
	const receipts = rows.flatMap((row, index) =>
		row.kind === 'allocableCosts' && row.categoryId && row.description.trim()
			? [
					{
						...period,
						id: String(index),
						propertyId: data.property.id,
						supplier: data.property.associationManager,
						categoryId: row.categoryId,
						billingCircleId: row.billingCircleId || null,
						description: row.description
					}
				]
			: []
	);
	const matches = previousReceipts(
		receipts,
		data.review.existing.filter((item) => item.associationTotal !== null)
	);
	for (const [index, prior] of matches) {
		if (
			!prior.allocable ||
			!prior.agreedKey ||
			prior.agreedKeyShare === null ||
			prior.agreedKeyTotal === null
		)
			continue;
		const fields = agreedFields({
			name: prior.agreedKey,
			share: prior.agreedKeyShare,
			total: prior.agreedKeyTotal
		});
		Object.assign(rows[Number(index)], fields, { previousAgreement: fields });
	}
	return rows;
}

/** A different receipt or period invalidates the suggestion. Keep manual corrections. */
export function clearPreviousAgreement(row: ReviewLine) {
	const previous = row.previousAgreement;
	if (!previous) return;
	if (
		row.agreedKey === previous.agreedKey &&
		row.agreedKeyShare === previous.agreedKeyShare &&
		row.agreedKeyTotal === previous.agreedKeyTotal
	)
		Object.assign(row, agreedFields());
	row.previousAgreement = undefined;
}
