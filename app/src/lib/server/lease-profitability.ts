import { and, eq, gte, lte } from 'drizzle-orm';
import { monthOf, type IsoDate } from '../dates';
import { leaseProfitability, type Profitability } from '../domain/lease-profitability';
import { personName } from '../format';
import type { Database } from './db';
import { expenses, paymentReminders, payments, properties, rentCharges, units } from './db/schema';
import { listBalances } from './ledger';
import { leaseLabel, listLeases } from './leases';
import { windowRange, type ReturnsWindow } from './returns';

// Loads the rows of the comparison of the leases (lease-profitability.ts in the domain). The
// balances come first, as they bring the rent charges up to this month.

/** The last twelve months, one calendar year, or everything since the first rent account. */
export type ProfitabilityWindow = ReturnsWindow | 'all';

export async function loadLeaseProfitability(
	db: Database,
	accountId: string,
	options: {
		window: ProfitabilityWindow;
		propertyId: string | null;
		today: IsoDate;
		activeOnly?: boolean;
		limit?: number;
	}
): Promise<Profitability> {
	const balances = await listBalances(db, accountId, {
		untilMonth: monthOf(options.today),
		asOf: options.today
	});
	const fixedRange =
		options.window === 'all' ? undefined : windowRange(options.window, options.today);
	const firstMonth = fixedRange?.start.slice(0, 7);
	const lastMonth = fixedRange?.end.slice(0, 7);

	const [leaseRows, propertyRows, unitRows, chargeRows, paymentRows, expenseRows, reminderRows] =
		await Promise.all([
			listLeases(db, accountId),
			db
				.select({ id: properties.id, name: properties.name })
				.from(properties)
				.where(eq(properties.accountId, accountId)),
			db
				.select({
					id: units.id,
					propertyId: units.propertyId,
					name: units.name,
					floorArea: units.floorArea
				})
				.from(units)
				.where(eq(units.accountId, accountId)),
			db
				.select({
					leaseId: rentCharges.leaseId,
					period: rentCharges.period,
					kind: rentCharges.kind,
					baseRent: rentCharges.baseRent,
					parkingRent: rentCharges.parkingRent,
					operatingCostPrepayment: rentCharges.operatingCostPrepayment,
					heatingCostPrepayment: rentCharges.heatingCostPrepayment,
					amount: rentCharges.amount
				})
				.from(rentCharges)
				.where(
					firstMonth && lastMonth
						? and(
								eq(rentCharges.accountId, accountId),
								gte(rentCharges.period, firstMonth),
								lte(rentCharges.period, lastMonth)
							)
						: eq(rentCharges.accountId, accountId)
				),
			db
				.select({ leaseId: payments.leaseId, date: payments.date, amount: payments.amount })
				.from(payments)
				.where(
					fixedRange
						? and(
								eq(payments.accountId, accountId),
								gte(payments.date, fixedRange.start),
								lte(payments.date, fixedRange.end)
							)
						: eq(payments.accountId, accountId)
				),
			db
				.select({
					date: expenses.date,
					amount: expenses.amount,
					category: expenses.category,
					propertyId: expenses.propertyId,
					unitId: expenses.unitId,
					description: expenses.description
				})
				.from(expenses)
				.where(
					fixedRange
						? and(
								eq(expenses.accountId, accountId),
								gte(expenses.date, fixedRange.start),
								lte(expenses.date, fixedRange.end)
							)
						: eq(expenses.accountId, accountId)
				),
			db
				.select({ leaseId: paymentReminders.leaseId, date: paymentReminders.date })
				.from(paymentReminders)
				.where(
					fixedRange
						? and(
								eq(paymentReminders.accountId, accountId),
								gte(paymentReminders.date, fixedRange.start),
								lte(paymentReminders.date, fixedRange.end)
							)
						: eq(paymentReminders.accountId, accountId)
				)
		]);

	let range = fixedRange;
	if (!range) {
		let first = options.today;
		for (const lease of leaseRows) {
			if (options.propertyId && lease.property.id !== options.propertyId) continue;
			const start = lease.ledgerStart ?? lease.startDate;
			if (start < first) first = start;
		}
		range = { start: `${first.slice(0, 4)}-01-01`, end: options.today };
	}

	return leaseProfitability(
		{
			properties: propertyRows,
			units: unitRows,
			leases: leaseRows.map((lease) => ({
				id: lease.id,
				label: leaseLabel(lease),
				parties: lease.parties.map((party) => ({
					name: personName(party.tenant),
					joinedOn: party.joinedOn,
					leftOn: party.leftOn
				})),
				unitId: lease.unitId,
				extraUnitIds: lease.extraUnits.map((unit) => unit.id),
				startDate: lease.startDate,
				ledgerStart: lease.ledgerStart,
				endDate: lease.endDate
			})),
			charges: chargeRows,
			payments: paymentRows,
			expenses: expenseRows,
			balances,
			reminders: reminderRows
		},
		{
			range,
			propertyId: options.propertyId,
			activeOnly: options.activeOnly,
			today: options.today,
			limit: options.limit
		}
	);
}
