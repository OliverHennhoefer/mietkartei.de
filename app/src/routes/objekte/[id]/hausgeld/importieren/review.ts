import type { Suggestion, LineKind } from '#lib/domain/association-import.ts';
import {
	agreedFields,
	decimal,
	keyName,
	type AssociationKey
} from '#lib/domain/association-keys.ts';
import { defaultTaxRelief, repeatDescription, yearOf } from '#lib/domain/operating-costs.ts';
import { formatCentsPlain } from '#lib/money.ts';
import type { PageData } from './$types';

type Options = PageData['options'];
type ExistingCost = PageData['review']['existing'][number];
type Defaults = {
	options: Options;
	property: Pick<PageData['property'], 'ownershipShare' | 'ownershipShareTotal'>;
	review?: Pick<PageData['review'], 'existing'>;
};

function agreedOf(item: ExistingCost): AssociationKey | undefined {
	if (!item.agreedKey || item.agreedKeyShare === null || item.agreedKeyTotal === null) return;
	return { name: item.agreedKey, share: item.agreedKeyShare, total: item.agreedKeyTotal };
}

function sameKey(a: AssociationKey, b: AssociationKey) {
	return keyName(a.name) === keyName(b.name) && a.share === b.share && a.total === b.total;
}

/**
 * Look up the lease-agreed WEG key used on the matching receipt of the previous year
 * (or the latest earlier year if the previous year has no receipts). Prefers a normalized
 * description match; when PDF wording changes slightly between years, falls back to the
 * category only if every prior receipt in that category shared the same agreed key.
 */
export function previousAgreedKey(
	existing: readonly ExistingCost[],
	{
		categoryId,
		description,
		year
	}: { categoryId: string; description: string; year: number }
): AssociationKey | undefined {
	if (!year || !existing.length) return;
	const earlier = existing.filter((item) => {
		const itemYear = yearOf(item.periodStart);
		return itemYear > 0 && itemYear < year;
	});
	if (!earlier.length) return;
	const targetYear = earlier.some((item) => yearOf(item.periodStart) === year - 1)
		? year - 1
		: Math.max(...earlier.map((item) => yearOf(item.periodStart)));
	const prior = earlier.filter((item) => yearOf(item.periodStart) === targetYear);
	const scoped = categoryId ? prior.filter((item) => item.categoryId === categoryId) : prior;
	if (!scoped.length) return;

	const wanted = keyName(description);
	if (wanted) {
		const byDescription = scoped.filter(
			(item) => keyName(repeatDescription(item.description, item.periodStart, year)) === wanted
		);
		if (byDescription.length > 0) {
			const first = agreedOf(byDescription[0]);
			return first &&
				byDescription.every((item) => {
					const key = agreedOf(item);
					return key && sameKey(key, first);
				})
				? first
				: undefined;
		}
	}

	if (!categoryId) return;
	const first = agreedOf(scoped[0]);
	return first &&
		scoped.every((item) => {
			const key = agreedOf(item);
			return key && sameKey(key, first);
		})
		? first
		: undefined;
}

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
	{ options, property, review }: Defaults,
	line?: Suggestion,
	mea?: AssociationKey,
	year?: number
) {
	const category = line?.betrkvItem
		? options.categories.find((c) => c.betrkvItem === line.betrkvItem)
		: undefined;
	const key = line?.key ?? 'MEA';
	const useOwnership = key.toUpperCase() === 'MEA';
	const agreed =
		line && line.kind === 'allocableCosts' && review?.existing && year
			? previousAgreedKey(review.existing, {
					categoryId: category?.id ?? '',
					description: line.description,
					year
				})
			: undefined;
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
		...agreedFields(agreed),
		...categoryFields(options, category?.id ?? ''),
		laborCost: ''
	};
}
export type ReviewLine = ReturnType<typeof reviewLine>;
