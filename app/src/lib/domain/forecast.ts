import {
	addMonthsToMonth,
	firstOfMonth,
	lastOfMonth,
	monthOf,
	monthRange,
	monthsInRange,
	overlapDays,
	type IsoDate,
	type IsoMonth
} from '../dates';
import type { ExpenseCategory, HeatingCostModel, OperatingCostModel } from '../server/db/schema';
import { comparativeSchedule, type CappingPercent } from './comparative-rent';
import {
	indexSituation,
	type HistoryChange,
	type IndexLease,
	type IndexValueRow
} from './index-rent';
import { monthlyAmounts, rentOn, total, type LeaseTerm } from './rents';
import {
	prepaymentBasis,
	projectPrepayments,
	type HeatingPreview,
	type PrepaymentBasis,
	type PrepaymentStatement
} from './prepayment-forecast';

// Prognose: the next twelve months from what is known today. The rent is what the leases owe
// with every approved change (Staffel steps included); an Indexmiete that may rise is added from
// the first day it may take effect, as a second line. The costs are the average month of the
// last twelve. Next to it: what each lease may still rise by, and the expected result of the
// next Nebenkostenabrechnung from the last one. Pure: the server module loads the rows.

export type ForecastLease = IndexLease &
	LeaseTerm & {
		roomId?: string | null;
		id: string;
		label: string;
		propertyId: string;
		cappingPercent: CappingPercent;
		/** Only a prepayment counts against the costs of a statement, not a flat rate. */
		operatingCostModel: OperatingCostModel;
		heatingCostModel: HeatingCostModel;
		changes: readonly HistoryChange[];
	};

export type ForecastInput = {
	today: IsoDate;
	leases: readonly ForecastLease[];
	indexValues: readonly IndexValueRow[];
	expenses: readonly {
		date: IsoDate;
		amount: number;
		category: ExpenseCategory;
		propertyId: string | null;
	}[];
	/** The latest approved statement of each lease. */
	statements: readonly {
		leaseId: string;
		periodEnd: IsoDate;
		result: PrepaymentStatement;
		balance: number;
	}[];
};

export type ForecastMonth = {
	month: IsoMonth;
	/** What the leases owe, with every approved change. */
	rent: number;
	/** The index increases that may take effect by then. */
	increases: number;
	costs: number;
};

export type RentIncrease = {
	leaseId: string;
	label: string;
	kind: 'graduated' | 'indexed' | 'comparative';
	cappingPercent?: CappingPercent;
	/** The first day the new rent applies or may apply. */
	from: IsoDate;
	currentBaseRent: number;
	/** Per month; for 'comparative' the most the Kappungsgrenze allows. */
	increase: number;
};

export type SettlementEstimate = {
	leaseId: string;
	label: string;
	lastPeriodEnd: IsoDate;
	lastBalance: number;
	basis: PrepaymentBasis;
	/** Null if a reliable estimate is not possible. */
	yearlyCosts: number | null;
	/** The prepayments of a year at today's amounts. */
	yearlyPrepayments: number;
	/** yearlyCosts − yearlyPrepayments: positive = Nachzahlung. */
	balance: number | null;
	/** The monthly prepayment that would cover the costs, rounded up to whole euros. */
	suggestedPrepayment: number | null;
	warning?: string;
	currentPrepayment: number;
};

/** Recalculate the same settlement with a local preview, leaving the last statement intact. */
export function projectSettlement(
	{ basis, yearlyPrepayments }: Pick<SettlementEstimate, 'basis' | 'yearlyPrepayments'>,
	preview?: HeatingPreview
) {
	const { yearlyCosts, warning } = projectPrepayments(basis, preview);
	return {
		yearlyCosts,
		balance: yearlyCosts === null ? null : yearlyCosts - yearlyPrepayments,
		// Net credits affect the balance, but cannot create a negative monthly advance.
		suggestedPrepayment:
			yearlyCosts === null ? null : Math.max(0, Math.ceil(yearlyCosts / 1200) * 100),
		warning
	};
}

export type Forecast = {
	months: ForecastMonth[];
	/** The average month of the last twelve: every expense, loan rates included. */
	monthlyCosts: number;
	increases: RentIncrease[];
	settlements: SettlementEstimate[];
};

const byValidFrom = (a: HistoryChange, b: HistoryChange) => a.validFrom.localeCompare(b.validFrom);

function forecastMonths(today: IsoDate): IsoMonth[] {
	const first = addMonthsToMonth(monthOf(today), 1);
	return monthsInRange(first, addMonthsToMonth(first, 11));
}

function rentIncrease(
	lease: ForecastLease,
	values: readonly IndexValueRow[],
	today: IsoDate,
	lastMonth: IsoMonth
): RentIncrease | undefined {
	const current = rentOn(lease.changes, today);
	if (!current) return undefined;
	const base = { leaseId: lease.id, label: lease.label, currentBaseRent: current.baseRent };
	if (lease.rentModel === 'graduated') {
		const next = lease.changes
			.filter((change) => change.status === 'approved' && change.validFrom > today)
			.sort(byValidFrom)
			.find((change) => change.baseRent !== current.baseRent);
		return next
			? {
					...base,
					kind: 'graduated',
					from: next.validFrom,
					increase: next.baseRent - current.baseRent
				}
			: undefined;
	}
	if (lease.rentModel === 'indexed') {
		const situation = indexSituation(lease, lease.changes, values, today);
		if (!situation.proposal || situation.proposal.increase <= 0 || situation.pending) {
			return undefined;
		}
		const from =
			situation.waitingUntil && situation.waitingUntil > situation.provisionalFrom
				? situation.waitingUntil
				: situation.provisionalFrom;
		return { ...base, kind: 'indexed', from, increase: situation.proposal.increase };
	}
	const { changes, cappingPercent } = lease;
	if (
		lease.roomId ||
		lease.kind !== 'residential' ||
		changes.some((change) => change.status === 'proposed')
	) {
		return undefined;
	}
	const { next } = comparativeSchedule(changes, cappingPercent, today);
	if (
		!next ||
		monthOf(next.validFrom) > lastMonth ||
		(lease.endDate && next.validFrom > lease.endDate)
	) {
		return undefined;
	}
	return {
		...base,
		kind: 'comparative',
		from: next.validFrom,
		increase: next.increase,
		cappingPercent
	};
}

export function forecast(input: ForecastInput, options: { propertyId: string | null }): Forecast {
	const { today } = input;
	const leases = input.leases.filter(
		(lease) => !options.propertyId || lease.propertyId === options.propertyId
	);
	const months = forecastMonths(today);

	// The last twelve full months before this one.
	const pastStart = firstOfMonth(addMonthsToMonth(monthOf(today), -12));
	const pastEnd = firstOfMonth(monthOf(today));
	const pastCosts = input.expenses
		.filter((expense) => expense.date >= pastStart && expense.date < pastEnd)
		.filter((expense) => (options.propertyId ? expense.propertyId === options.propertyId : true))
		.reduce((sum, expense) => sum + expense.amount, 0);
	const monthlyCosts = Math.round(pastCosts / 12);

	const increases = leases
		.filter((lease) => !lease.endDate || lease.endDate > today)
		.flatMap((lease) => rentIncrease(lease, input.indexValues, today, months.at(-1)!) ?? [])
		.sort((a, b) => a.from.localeCompare(b.from));
	const indexed = increases.filter((increase) => increase.kind === 'indexed');

	const forecastMonthsRows = months.map((month) => {
		let rent = 0;
		for (const lease of leases) rent += total(monthlyAmounts(lease.changes, lease, month));
		// By the days of the month the higher rent applies, like monthlyAmounts prorates the rent.
		const range = monthRange(month);
		const days = overlapDays(range, range);
		const extra = indexed.reduce((sum, increase) => {
			const lease = leases.find((row) => row.id === increase.leaseId)!;
			const applies = overlapDays(range, {
				start: increase.from,
				end: lease.endDate ?? lastOfMonth('9999-12')
			});
			return sum + Math.round((increase.increase * applies) / days);
		}, 0);
		return { month, rent, increases: extra, costs: monthlyCosts };
	});

	const latest = new Map(input.statements.map((row) => [row.leaseId, row]));
	const settlements: SettlementEstimate[] = [];
	for (const lease of leases) {
		const statement = latest.get(lease.id);
		if (!statement) continue;
		if (lease.endDate && lease.endDate <= today) continue;
		const current = rentOn(lease.changes, today);
		if (!current) continue;
		const currentPrepayment =
			(lease.operatingCostModel === 'prepayment' ? current.operatingCostPrepayment : 0) +
			(lease.heatingCostModel === 'prepayment' ? current.heatingCostPrepayment : 0);
		const basis = prepaymentBasis(
			statement.result,
			lease.heatingCostModel,
			current.heatingCostPrepayment > 0
		);
		const yearlyPrepayments = currentPrepayment * 12;
		settlements.push({
			leaseId: lease.id,
			label: lease.label,
			lastPeriodEnd: statement.periodEnd,
			lastBalance: statement.balance,
			basis,
			yearlyPrepayments,
			...projectSettlement({ basis, yearlyPrepayments }),
			currentPrepayment
		});
	}
	settlements.sort((a, b) => {
		if (a.balance === null) return b.balance === null ? 0 : 1;
		return b.balance === null ? -1 : b.balance - a.balance;
	});

	return { months: forecastMonthsRows, monthlyCosts, increases, settlements };
}
