import { formatNumber } from '../format';
import type { Analysis } from './analysis';
import type { TaxLine, TaxOverview } from './tax';

// One hundredth of a percent, independent of how the user types money.
export const FULL_SHARE = 10_000;
export const MAX_OWNERS = 100;

export function parseShare(value: string): number | null {
	const match = /^(\d{1,3})(?:[,.](\d{1,2}))?$/.exec(value.trim());
	if (!match) return null;
	const points = Number(match[1]) * 100 + Number((match[2] ?? '').padEnd(2, '0'));
	return points > 0 && points <= FULL_SHARE ? points : null;
}

export const percentOf = (points: number) => formatNumber(points / 100);

export type OwnershipShare = {
	coOwnerId: string;
	name: string;
	basisPoints: number;
	fromYear: number;
	propertyId: string;
};

/** Rows come in descending year order, then by position within each change. */
export function sharesInYear(history: OwnershipShare[], year: number): OwnershipShare[] {
	const start = history.find((row) => row.fromYear <= year)?.fromYear;
	return history.filter((row) => row.fromYear === start);
}

export const SHARE_NOTE =
	'Die Aufteilung gilt für das ganze Kalenderjahr. Persönliche Kosten, abweichende AfA und unterjährige Eigentümerwechsel sind gesondert zu prüfen.';

/**
 * Largest remainder with integer hundredths of a percent. Keep even the remainders exact:
 * at 57/43 of 50 cents both have half a cent left, but 0.57 * 50 is slightly below 28.5.
 * Stable sorting breaks ties in the saved order, and a refund cancels its original charge.
 */
function splitAmount(amount: number, weights: number[]): number[] {
	const scale = BigInt(FULL_SHARE);
	const products = weights.map((weight) => BigInt(Math.abs(amount)) * BigInt(weight));
	const parts = products.map((product) => Number(product / scale));
	const left = Math.abs(amount) - parts.reduce((sum, part) => sum + part, 0);
	const order = products
		.map((product, index) => ({ index, remainder: Number(product % scale) }))
		.sort((a, b) => b.remainder - a.remainder);
	for (const { index } of order.slice(0, left)) parts[index]++;
	return parts.map((part) => (amount < 0 && part ? -part : part));
}

/** Split each line (and each entry when present) once, then add the shares. Rounding the totals again would lose cents. */
export function splitTax(shares: OwnershipShare[], tax: Pick<TaxOverview, 'income' | 'costs'>) {
	const weights = shares.map((share) => share.basisPoints);
	const split = (lines: TaxLine[]) =>
		lines.map(({ line, label, elsterHint, amount, entries }) => {
			if (entries.length > 0) {
				const splitEntries = entries.map((entry) => ({
					label: entry.label,
					amounts: splitAmount(entry.amount, weights)
				}));
				const amounts = weights.map((_, ownerIndex) =>
					splitEntries.reduce((sum, entry) => sum + entry.amounts[ownerIndex], 0)
				);
				return { line, label, elsterHint, amounts, splitEntries };
			}
			return { line, label, elsterHint, amounts: splitAmount(amount, weights), splitEntries: [] };
		});
	const income = split(tax.income);
	const costs = split(tax.costs);
	return shares.map((share, index) => {
		const own = (lines: typeof income) =>
			lines.map(({ line, label, elsterHint, amounts, splitEntries }) => ({
				line,
				label,
				elsterHint,
				amount: amounts[index],
				entries: splitEntries.map((entry) => ({
					label: entry.label,
					amount: entry.amounts[index]
				}))
			}));
		const sum = (lines: typeof income) =>
			lines.reduce((total, row) => total + row.amounts[index], 0);
		const incomeTotal = sum(income);
		const costsTotal = sum(costs);
		return {
			...share,
			income: own(income),
			costs: own(costs),
			incomeTotal,
			costsTotal,
			result: incomeTotal - costsTotal
		};
	});
}

export type OwnerTax = ReturnType<typeof splitTax>[number];

/** Cash flows, without tax adjustments. Even in the all-years view split per property and year. */
export function splitCash(
	history: OwnershipShare[],
	analysis: Pick<Analysis, 'propertySeries' | 'totals'>
) {
	const byProperty = new Map<string, OwnershipShare[]>();
	for (const row of history) {
		const rows = byProperty.get(row.propertyId) ?? [];
		rows.push(row);
		byProperty.set(row.propertyId, rows);
	}
	const owners = new Map<string, { name: string; received: number; expenses: number }>();
	let unassignedIncome = analysis.totals.received;
	let unassignedExpenses = analysis.totals.expenses;
	for (const property of analysis.propertySeries) {
		const changes = byProperty.get(property.id);
		if (!changes) continue;
		const years = new Map<number, { received: number; expenses: number }>();
		for (const point of property.series) {
			const year = Number(point.key.slice(0, 4));
			const total = years.get(year) ?? { received: 0, expenses: 0 };
			total.received += point.received;
			total.expenses += point.expenses;
			years.set(year, total);
		}
		for (const [year, total] of years) {
			const shares = sharesInYear(changes, year);
			if (!shares.length) continue;
			const weights = shares.map((row) => row.basisPoints);
			const received = splitAmount(total.received, weights);
			const expenses = splitAmount(total.expenses, weights);
			shares.forEach(({ coOwnerId, name }, index) => {
				const row = owners.get(coOwnerId) ?? { name, received: 0, expenses: 0 };
				row.received += received[index];
				row.expenses += expenses[index];
				owners.set(coOwnerId, row);
			});
			unassignedIncome -= total.received;
			unassignedExpenses -= total.expenses;
		}
	}
	return {
		owners: [...owners.values()].sort((a, b) => a.name.localeCompare(b.name, 'de')),
		unassignedIncome,
		unassignedExpenses
	};
}
