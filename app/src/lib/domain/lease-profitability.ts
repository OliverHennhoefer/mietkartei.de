import { daysInclusive, overlap, type DateRange, type IsoDate, type IsoMonth } from '../dates';
import type { ExpenseCategory, RentChargeKind } from '../server/db/schema';

// What each lease brought in over a period and what it cost: the money the tenants paid against
// the expenses of its units while it ran and a share of the property's own expenses. It answers
// "which tenant is the least profitable?". Loan payments stay out, as they finance the property and
// not a tenancy; so do expenses of the whole portfolio. A unit's expenses while it stood empty and
// the vacant share of the property's expenses stay with the landlord, not with a tenant.

/** Expenses that finance the property: not a cost of letting it. */
const FINANCING: ReadonlySet<ExpenseCategory> = new Set([
	'loan_payment',
	'loan_interest',
	'loan_repayment'
]);

/** How many of a lease's largest expenses are named, so the reason for a low figure shows. */
const LARGEST = 3;

const DAYS_PER_MONTH = 365.25 / 12;

export type ProfitabilityInput = {
	properties: readonly { id: string; name: string }[];
	units: readonly { id: string; propertyId: string; name: string; floorArea: number | null }[];
	leases: readonly {
		id: string;
		label: string;
		/** Every tenant the lease had, with the days they joined and left (null: start or end). */
		parties: readonly { name: string; joinedOn: IsoDate | null; leftOn: IsoDate | null }[];
		unitId: string;
		extraUnitIds: readonly string[];
		startDate: IsoDate;
		/** From when the rent account was kept: a lease entered later counts from then. */
		ledgerStart: IsoDate | null;
		endDate: IsoDate | null;
	}[];
	charges: readonly {
		leaseId: string;
		period: IsoMonth;
		kind: RentChargeKind;
		baseRent: number;
		parkingRent: number;
		operatingCostPrepayment: number;
		heatingCostPrepayment: number;
		amount: number;
	}[];
	payments: readonly { leaseId: string; date: IsoDate; amount: number }[];
	expenses: readonly {
		date: IsoDate;
		amount: number;
		category: ExpenseCategory;
		propertyId: string | null;
		unitId: string | null;
		description: string;
	}[];
	/** The Rückstand today per lease, from the ledger. */
	balances: readonly {
		leaseId: string;
		overdue: number;
		openSince: IsoMonth | null;
		instalmentReview?: true;
	}[];
	/** Zahlungserinnerungen and Mahnungen per lease, all ever sent. */
	reminders: readonly { leaseId: string; date: IsoDate }[];
};

export type LeaseProfitability = {
	leaseId: string;
	label: string;
	/**
	 * The tenants who were parties in the period, with the days they joined and left. The figures
	 * are the lease's: when the tenants changed in the period, they cover all of them together.
	 */
	tenants: { name: string; joinedOn: IsoDate | null; leftOn: IsoDate | null }[];
	propertyId: string;
	propertyName: string;
	units: string[];
	/** m² of the lease's units that have one. */
	floorArea: number;
	startDate: IsoDate;
	endDate: IsoDate | null;
	/** Days the lease ran in the period, from its ledger start when that is later. */
	days: number;
	/** Monthly rent charges in the period. */
	months: number;
	/** Kaltmiete charged, parking included. */
	baseRent: number;
	parkingRent: number;
	/** Betriebs- and Heizkostenvorauszahlungen charged. */
	prepayments: number;
	/** Results of Betriebskostenabrechnungen charged: positive Nachzahlung, negative Guthaben. */
	statementResults: number;
	/** CO₂ refunds and manual corrections. */
	otherCharges: number;
	charged: number;
	received: number;
	/** received / charged; null when nothing was charged. */
	collectionRate: number | null;
	/** Expenses booked to the lease's units while it ran. */
	unitExpenses: number;
	/** The lease's share of the expenses booked to the whole property, by area and days. */
	propertyShare: number;
	/** received − unitExpenses − propertyShare. */
	contribution: number;
	/** contribution per month the lease ran in the period. */
	contributionPerMonth: number;
	/** contributionPerMonth per m²; null without area. */
	contributionPerSqm: number | null;
	/**
	 * contribution / charged: the share of what the tenant owed that is left after the arrears and
	 * the expenses, comparable between a flat and a garage; null when nothing was charged.
	 */
	margin: number | null;
	/** Average Kaltmiete per m² and month; null without area or charges. */
	rentPerSqm: number | null;
	/** Rückstand today, whatever the period. */
	overdueToday: number;
	overdueSince: IsoMonth | null;
	/** True when an instalment agreement needs review and overdueToday is provisional. */
	instalmentReview?: true;
	/** Zahlungserinnerungen and Mahnungen sent in the period. */
	reminders: number;
	largestExpenses: {
		date: IsoDate;
		amount: number;
		category: ExpenseCategory;
		description: string;
	}[];
};

export type Profitability = {
	range: DateRange;
	/** Lowest margin first. */
	leases: LeaseProfitability[];
	/** Total matching leases before `limit` (equals `leases.length` when not truncated). */
	totalLeases: number;
	/** True when `limit` omitted further leases. */
	truncated?: boolean;
	totals: {
		charged: number;
		received: number;
		unitExpenses: number;
		propertyShare: number;
		contribution: number;
		overdueToday: number;
		instalmentReview?: true;
	};
	/** Expenses of the whole properties in view that no lease carries: the vacant share and units without area. */
	unassignedPropertyExpenses: number;
	/** Non-financing expenses booked to a unit while no lease ran on it. */
	vacantUnitExpenses: number;
	/** Expenses for the whole portfolio, left out of every lease. */
	portfolioExpenses: number;
	/** Loan payments left out, as they finance and do not run the property. */
	financingExpenses: number;
};

const within = (date: IsoDate, range: DateRange) => date >= range.start && date <= range.end;

/** Splits a multi-year range into calendar-year slices so expenses only hit leases active that year. */
function expenseSlices(range: DateRange): DateRange[] {
	if (daysInclusive(range.start, range.end) <= 366) return [range];
	const firstYear = Number(range.start.slice(0, 4));
	const lastYear = Number(range.end.slice(0, 4));
	const slices: DateRange[] = [];
	for (let year = firstYear; year <= lastYear; year++) {
		const part = overlap({ start: `${year}-01-01`, end: `${year}-12-31` }, range);
		if (part) slices.push(part);
	}
	return slices;
}

/** The rows by a key, so each lease reads only its own instead of scanning all of them. */
function groupBy<T>(rows: readonly T[], key: (row: T) => string | null): Map<string, T[]> {
	const groups = new Map<string, T[]>();
	for (const row of rows) {
		const value = key(row);
		if (value === null) continue;
		const group = groups.get(value);
		if (group) group.push(row);
		else groups.set(value, [row]);
	}
	return groups;
}

export function leaseProfitability(
	input: ProfitabilityInput,
	options: {
		range: DateRange;
		propertyId: string | null;
		activeOnly?: boolean;
		today?: IsoDate;
		limit?: number;
	}
): Profitability {
	const { range, propertyId } = options;
	const propertyName = new Map(input.properties.map((property) => [property.id, property.name]));
	const unitById = new Map(input.units.map((unit) => [unit.id, unit]));

	// The weight of a unit in its property's own expenses: its area, or 1 each where no unit of
	// the property has one. Units without an area next to ones with get none, like a garage.
	const propertyWeight = new Map<string, number>();
	const anyArea = new Set(
		input.units.filter((unit) => unit.floorArea).map((unit) => unit.propertyId)
	);
	const weightOf = (unit: { propertyId: string; floorArea: number | null }) =>
		anyArea.has(unit.propertyId) ? (unit.floorArea ?? 0) : 1;
	for (const unit of input.units) {
		propertyWeight.set(
			unit.propertyId,
			(propertyWeight.get(unit.propertyId) ?? 0) + weightOf(unit)
		);
	}

	const slices = expenseSlices(range).map((slice) => ({
		slice,
		days: daysInclusive(slice.start, slice.end),
		ownExpenses: new Map<string, number>()
	}));

	let financingExpenses = 0;
	let portfolioExpenses = 0;
	let ownTotal = 0;
	const indexedUnitExpenses: {
		index: number;
		date: IsoDate;
		amount: number;
		category: ExpenseCategory;
		propertyId: string | null;
		unitId: string;
		description: string;
	}[] = [];
	for (let index = 0; index < input.expenses.length; index++) {
		const expense = input.expenses[index];
		if (!within(expense.date, range)) continue;
		if (propertyId && expense.propertyId !== propertyId) continue;
		if (FINANCING.has(expense.category)) financingExpenses += expense.amount;
		else if (!expense.propertyId) portfolioExpenses += expense.amount;
		else if (!expense.unitId) {
			ownTotal += expense.amount;
			const bucket = slices.find((entry) => within(expense.date, entry.slice));
			if (bucket) {
				bucket.ownExpenses.set(
					expense.propertyId,
					(bucket.ownExpenses.get(expense.propertyId) ?? 0) + expense.amount
				);
			}
		} else {
			indexedUnitExpenses.push({ ...expense, index, unitId: expense.unitId });
		}
	}

	const overdue = new Map(input.balances.map((balance) => [balance.leaseId, balance]));
	// Only the rows of the period, grouped once: each lease then reads its own.
	const firstMonth = range.start.slice(0, 7);
	const lastMonth = range.end.slice(0, 7);
	const chargesOf = groupBy(
		input.charges.filter((charge) => charge.period >= firstMonth && charge.period <= lastMonth),
		(charge) => charge.leaseId
	);
	const paymentsOf = groupBy(
		input.payments.filter((payment) => within(payment.date, range)),
		(payment) => payment.leaseId
	);
	const remindersOf = groupBy(
		input.reminders.filter((reminder) => within(reminder.date, range)),
		(reminder) => reminder.leaseId
	);
	const expensesOf = groupBy(indexedUnitExpenses, (expense) => expense.unitId);
	const matchedUnitExpenses = new Set<number>();
	let carriedPropertyExpenses = 0;
	const allLeases: LeaseProfitability[] = [];
	for (const lease of input.leases) {
		const unit = unitById.get(lease.unitId);
		if (!unit || (propertyId && unit.propertyId !== propertyId)) continue;
		const ran = overlap(
			{ start: lease.ledgerStart ?? lease.startDate, end: lease.endDate ?? range.end },
			range
		);
		if (!ran) continue;
		const days = daysInclusive(ran.start, ran.end);
		const leaseUnits = [lease.unitId, ...lease.extraUnitIds].flatMap((id) => {
			const found = unitById.get(id);
			return found ? [found] : [];
		});
		const unitIds = new Set(leaseUnits.map((leaseUnit) => leaseUnit.id));

		let months = 0;
		let baseRent = 0;
		let parkingRent = 0;
		let prepayments = 0;
		let statementResults = 0;
		let otherCharges = 0;
		let charged = 0;
		for (const charge of chargesOf.get(lease.id) ?? []) {
			charged += charge.amount;
			if (charge.kind === 'rent') {
				months++;
				baseRent += charge.baseRent;
				parkingRent += charge.parkingRent;
				prepayments += charge.operatingCostPrepayment + charge.heatingCostPrepayment;
			} else if (charge.kind === 'statement_balance') statementResults += charge.amount;
			else otherCharges += charge.amount;
		}
		const received = (paymentsOf.get(lease.id) ?? []).reduce(
			(sum, payment) => sum + payment.amount,
			0
		);

		const unitRows = [...unitIds].flatMap((id) =>
			(expensesOf.get(id) ?? []).filter((expense) => within(expense.date, ran))
		);
		for (const row of unitRows) matchedUnitExpenses.add(row.index);
		const unitExpenses = unitRows.reduce((sum, expense) => sum + expense.amount, 0);

		let propertyShare = 0;
		for (const { slice, days: sliceDays, ownExpenses } of slices) {
			const sliceRan = overlap(ran, slice);
			if (!sliceRan) continue;
			const sliceOverlapDays = daysInclusive(sliceRan.start, sliceRan.end);
			for (const leaseUnit of leaseUnits) {
				const total = propertyWeight.get(leaseUnit.propertyId) ?? 0;
				const own = ownExpenses.get(leaseUnit.propertyId) ?? 0;
				if (!total || !own) continue;
				const share = Math.round(
					(own * weightOf(leaseUnit) * sliceOverlapDays) / (total * sliceDays)
				);
				propertyShare += share;
				carriedPropertyExpenses += share;
			}
		}

		const floorArea = leaseUnits.reduce((sum, leaseUnit) => sum + (leaseUnit.floorArea ?? 0), 0);
		const contribution = received - unitExpenses - propertyShare;
		const perMonth = Math.round(contribution / (days / DAYS_PER_MONTH));
		const balance = overdue.get(lease.id);
		allLeases.push({
			leaseId: lease.id,
			label: lease.label,
			tenants: lease.parties
				.filter(
					(party) =>
						(party.joinedOn === null || party.joinedOn <= ran.end) &&
						(party.leftOn === null || party.leftOn >= ran.start)
				)
				.map((party) => ({ ...party })),
			propertyId: unit.propertyId,
			propertyName: propertyName.get(unit.propertyId) ?? '',
			units: leaseUnits.map((leaseUnit) => leaseUnit.name),
			floorArea,
			startDate: lease.startDate,
			endDate: lease.endDate,
			days,
			months,
			baseRent,
			parkingRent,
			prepayments,
			statementResults,
			otherCharges,
			charged,
			received,
			collectionRate: charged > 0 ? Math.round((received / charged) * 1000) / 1000 : null,
			unitExpenses,
			propertyShare,
			contribution,
			contributionPerMonth: perMonth,
			contributionPerSqm: floorArea > 0 ? Math.round(perMonth / floorArea) : null,
			margin: charged > 0 ? Math.round((contribution / charged) * 1000) / 1000 : null,
			rentPerSqm:
				floorArea > 0 && months > 0
					? Math.round((baseRent - parkingRent) / months / floorArea)
					: null,
			overdueToday: balance?.overdue ?? 0,
			overdueSince: balance?.openSince ?? null,
			...(balance?.instalmentReview && { instalmentReview: true as const }),
			reminders: remindersOf.get(lease.id)?.length ?? 0,
			largestExpenses: [...unitRows]
				.sort((a, b) => b.amount - a.amount)
				.slice(0, LARGEST)
				.map(({ date, amount, category, description }) => ({ date, amount, category, description }))
		});
	}

	const asOf = options.today ?? range.end;
	const filtered = options.activeOnly
		? allLeases.filter(
				(lease) => lease.startDate <= asOf && (lease.endDate === null || lease.endDate >= asOf)
			)
		: allLeases;

	// Lowest margin first; a lease charged nothing yet goes last.
	filtered.sort(
		(a, b) =>
			(a.margin ?? Infinity) - (b.margin ?? Infinity) ||
			a.contributionPerMonth - b.contributionPerMonth ||
			a.label.localeCompare(b.label, 'de')
	);

	const sum = (pick: (lease: LeaseProfitability) => number) =>
		filtered.reduce((total, lease) => total + pick(lease), 0);
	const vacantUnitExpenses = indexedUnitExpenses.reduce(
		(total, expense) => (matchedUnitExpenses.has(expense.index) ? total : total + expense.amount),
		0
	);
	const totalLeases = filtered.length;
	const truncated = options.limit !== undefined && filtered.length > options.limit;
	const leases = truncated ? filtered.slice(0, options.limit) : filtered;
	return {
		range,
		leases,
		totalLeases,
		...(truncated ? { truncated: true } : {}),
		totals: {
			charged: sum((lease) => lease.charged),
			received: sum((lease) => lease.received),
			unitExpenses: sum((lease) => lease.unitExpenses),
			propertyShare: sum((lease) => lease.propertyShare),
			contribution: sum((lease) => lease.contribution),
			overdueToday: sum((lease) => lease.overdueToday),
			...(filtered.some((lease) => lease.instalmentReview) && { instalmentReview: true as const })
		},
		unassignedPropertyExpenses: ownTotal - carriedPropertyExpenses,
		vacantUnitExpenses,
		portfolioExpenses,
		financingExpenses
	};
}
