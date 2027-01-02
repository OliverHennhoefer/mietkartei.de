import { and, eq, isNull, lte } from 'drizzle-orm';
import { arrearsSummary } from '../arrears-summary';
import { dayOf, monthOf, today, type DateRange, type IsoDate } from '../dates';
import { analyse, type Analysis, type AnalysisUnit } from '../domain/analysis';
import type { Database } from './db';
import {
	depositTransactions,
	expenses,
	leases,
	leaseUnits,
	payments,
	properties,
	rentCharges,
	taxSelfUse,
	units
} from './db/schema';
import { listBalances } from './ledger';

// Loads the rows of the Auswertung and hands them to the domain. A fixed number of queries,
// whatever the account holds: the balances (which sync the rent charges first), then properties,
// units, leases, extra units, charges, payments, expenses and deposit movements.

export type AnalysisPage = Analysis & {
	/** Rückstand today of the leases in view. */
	arrears: number;
	/** Link to the affected lease or arrears filter while an instalment agreement needs review. */
	instalmentReviewHref: string | null;
	/** True when any lease in view has an instalment agreement under review and arrears is provisional. */
	instalmentReview?: true;
	/** The years with data, newest first, for the year select. */
	years: number[];
	/** Every property, for the property select. */
	propertyOptions: { id: string; name: string }[];
};

/** One calendar year, or everything from the first year with data to the current one. */
export type AnalysisPeriod = number | 'all';

export async function loadAnalysis(
	db: Database,
	accountId: string,
	options: {
		period: AnalysisPeriod;
		propertyId: string | null;
		today?: IsoDate;
		excludeArchived?: boolean;
		range?: DateRange;
	}
): Promise<AnalysisPage> {
	const date = options.today ?? today();
	const balances = await listBalances(db, accountId, { untilMonth: monthOf(date), asOf: date });
	const [
		propertyRows,
		unitRows,
		leaseRows,
		extraRows,
		chargeRows,
		paymentRows,
		expenseRows,
		depositRows,
		selfUseRows
	] = await Promise.all([
		db
			.select({
				id: properties.id,
				name: properties.name,
				acquisitionDate: properties.acquisitionDate
			})
			.from(properties)
			.where(
				options.excludeArchived
					? and(eq(properties.accountId, accountId), isNull(properties.archivedAt))
					: eq(properties.accountId, accountId)
			)
			.orderBy(properties.name),
		db
			.select({
				id: units.id,
				propertyId: units.propertyId,
				name: units.name,
				floorArea: units.floorArea,
				createdAt: units.createdAt
			})
			.from(units)
			.where(eq(units.accountId, accountId))
			.orderBy(units.name),
		db
			.select({
				id: leases.id,
				unitId: leases.unitId,
				startDate: leases.startDate,
				endDate: leases.endDate,
				ledgerStart: leases.ledgerStart
			})
			.from(leases)
			.where(eq(leases.accountId, accountId)),
		db
			.select({ leaseId: leaseUnits.leaseId, unitId: leaseUnits.unitId })
			.from(leaseUnits)
			.where(eq(leaseUnits.accountId, accountId)),
		db
			.select({
				leaseId: rentCharges.leaseId,
				period: rentCharges.period,
				kind: rentCharges.kind,
				baseRent: rentCharges.baseRent,
				parkingRent: rentCharges.parkingRent,
				amount: rentCharges.amount
			})
			.from(rentCharges)
			.where(eq(rentCharges.accountId, accountId)),
		db
			.select({ leaseId: payments.leaseId, date: payments.date, amount: payments.amount })
			.from(payments)
			.where(eq(payments.accountId, accountId)),
		db
			.select({
				id: expenses.id,
				date: expenses.date,
				amount: expenses.amount,
				category: expenses.category,
				propertyId: expenses.propertyId,
				unitId: expenses.unitId,
				description: expenses.description
			})
			.from(expenses)
			.where(eq(expenses.accountId, accountId)),
		db
			.select({ leaseId: depositTransactions.leaseId, amount: depositTransactions.amount })
			.from(depositTransactions)
			// Held today: movements dated later have not happened yet, whatever the period shown.
			.where(
				and(eq(depositTransactions.accountId, accountId), lte(depositTransactions.date, date))
			),
		db
			.select({
				unitId: taxSelfUse.unitId,
				startDate: taxSelfUse.startDate,
				endDate: taxSelfUse.endDate
			})
			.from(taxSelfUse)
			.where(eq(taxSelfUse.accountId, accountId))
	]);

	// A unit counts for vacancy from the Kaufdatum of its property when given. Without it, from its
	// creation, or from its first lease when that is earlier (a lease entered for a unit created
	// today that started years ago).
	const acquiredOn = new Map(
		propertyRows.map((property) => [property.id, property.acquisitionDate])
	);
	const firstLease = new Map<string, IsoDate>();
	const extraByLease = new Map<string, string[]>();
	for (const row of extraRows) {
		const list = extraByLease.get(row.leaseId);
		if (list) list.push(row.unitId);
		else extraByLease.set(row.leaseId, [row.unitId]);
	}
	for (const lease of leaseRows) {
		for (const unitId of [lease.unitId, ...(extraByLease.get(lease.id) ?? [])]) {
			const first = firstLease.get(unitId);
			if (!first || lease.startDate < first) firstLease.set(unitId, lease.startDate);
		}
	}

	const currentYear = Number(date.slice(0, 4));
	// A loop, not Math.min(...rows): an account may have more payments than a call takes arguments.
	let firstYear = currentYear;
	for (const day of [
		// A lease entered later counts from its ledger start: nothing is booked before.
		...leaseRows.map((lease) => lease.ledgerStart ?? lease.startDate),
		...paymentRows.map((payment) => payment.date),
		...expenseRows.map((expense) => expense.date),
		// A unit counts for vacancy from its creation, so its history starts there too. Not from the
		// Kaufdatum: years before anything was entered would only show vacancy, no rent.
		...unitRows.map((unit) => dayOf(unit.createdAt))
	]) {
		firstYear = Math.min(firstYear, Number(day.slice(0, 4)));
	}
	const years: number[] = [];
	for (let year = currentYear; year >= firstYear; year--) years.push(year);

	const all = options.period === 'all';
	const range =
		options.range ??
		(all
			? { start: `${firstYear}-01-01`, end: `${currentYear}-12-31` }
			: { start: `${options.period}-01-01`, end: `${options.period}-12-31` });
	const activeUnits = options.excludeArchived
		? unitRows.filter((unit) => acquiredOn.has(unit.propertyId))
		: unitRows;

	const result = analyse(
		{
			properties: propertyRows,
			units: activeUnits.map((unit) => {
				const acquired = acquiredOn.get(unit.propertyId);
				const created = dayOf(unit.createdAt);
				const first = firstLease.get(unit.id);
				const start: Pick<AnalysisUnit, 'since' | 'sinceSource'> = acquired
					? { since: acquired, sinceSource: 'acquisition' }
					: first && first < created
						? { since: first, sinceSource: 'lease' }
						: { since: created, sinceSource: 'created' };
				return {
					id: unit.id,
					propertyId: unit.propertyId,
					name: unit.name,
					floorArea: unit.floorArea,
					...start
				};
			}),
			leases: leaseRows.map((lease) => ({
				...lease,
				extraUnitIds: extraByLease.get(lease.id) ?? []
			})),
			charges: chargeRows,
			payments: paymentRows,
			expenses: expenseRows,
			deposits: depositRows,
			selfUse: selfUseRows
		},
		{ range, propertyId: options.propertyId, granularity: all ? 'year' : 'month', today: date }
	);

	const unitsInView = new Set(result.units.map((unit) => unit.id));
	const leasesInView = new Set(
		leaseRows.filter((lease) => unitsInView.has(lease.unitId)).map((lease) => lease.id)
	);
	const { overdue: arrears, instalmentReviewHref } = arrearsSummary(
		balances.filter((balance) => leasesInView.has(balance.leaseId))
	);

	return {
		...result,
		arrears,
		instalmentReviewHref,
		...(instalmentReviewHref && { instalmentReview: true as const }),
		years,
		propertyOptions: propertyRows
	};
}
