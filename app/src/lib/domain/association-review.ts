import { reconcileAssociation, type AssociationFigures, type AssociationItem } from './association';
import { isHeating } from './association-import';

export type ExistingCost = AssociationItem & {
	id: string;
	description: string;
	categoryId: string;
	betrkvItem: number | null;
	associationTotal: number | null;
};
type Period = Pick<AssociationFigures, 'periodStart' | 'periodEnd'>;
export type Candidate = Period & { categoryId: string; amount: number; description: string };

export function overlaps(a: Period, b: Period) {
	return a.periodStart <= b.periodEnd && b.periodStart <= a.periodEnd;
}

/** Even a manually entered Beleg without WEG figures may already cover this amount. */
export function duplicateCost(item: Candidate, others: Candidate[]) {
	return others.find(
		(other) =>
			overlaps(item, other) &&
			other.amount === item.amount &&
			(other.categoryId === item.categoryId ||
				other.description.trim().toLowerCase() === item.description.trim().toLowerCase())
	);
}

export function matchesHeating(item: ExistingCost, period: Period, cents: number | undefined) {
	return (
		item.periodStart === period.periodStart &&
		item.periodEnd === period.periodEnd &&
		item.allocable &&
		isHeating(item.betrkvItem) &&
		item.amount === cents
	);
}

export function reviewAssociation(
	figures: AssociationFigures,
	existing: ExistingCost[],
	selected: { amount: number }[],
	linkedIds: string[],
	feesPaid: number
) {
	const recorded = existing.filter(
		(item) => item.associationTotal !== null || linkedIds.includes(item.id)
	);
	const items = selected.map(({ amount }) => ({
		periodStart: figures.periodStart,
		periodEnd: figures.periodEnd,
		amount,
		allocable: true
	}));
	return reconcileAssociation(figures, feesPaid, [...recorded, ...items]);
}
