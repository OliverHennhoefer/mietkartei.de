import type { Suggestion, LineKind } from '#lib/domain/association-import.ts';
import { agreedFields, decimal, type AssociationKey } from '#lib/domain/association-keys.ts';
import { defaultTaxRelief } from '#lib/domain/operating-costs.ts';
import { formatCentsPlain } from '#lib/money.ts';
import type { PageData } from './$types';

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
	line?: Suggestion,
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
		...categoryFields(options, category?.id ?? ''),
		laborCost: ''
	};
}
export type ReviewLine = ReturnType<typeof reviewLine>;
