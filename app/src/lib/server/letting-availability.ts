import { and, eq, isNull, notExists, or, sql } from 'drizzle-orm';
import { addDays, type IsoDate } from '../dates';
import type { Database } from './db';
import { leases, leaseUnits, lettings, properties, units } from './db/schema';

/** The same units drive the suggestions on Neuvermietung and its place in the sidebar. */
export function availableUnits(db: Database, accountId: string, date: IsoDate) {
	const horizon = addDays(date, 120);
	// A lease can occupy both its main unit and extra units such as a parking space.
	// Keep future leases too, so a follow-on lease can rule out a suggestion.
	const occupancy = db
		.select({ unitId: leases.unitId, endDate: leases.endDate, main: sql<number>`1`.as('main') })
		.from(leases)
		.where(eq(leases.accountId, accountId))
		.unionAll(
			db
				.select({
					unitId: leaseUnits.unitId,
					endDate: leases.endDate,
					main: sql<number>`0`.as('main')
				})
				.from(leaseUnits)
				.innerJoin(leases, eq(leases.id, leaseUnits.leaseId))
				.where(and(eq(leaseUnits.accountId, accountId), eq(leases.accountId, accountId)))
		)
		.as('occupancy');
	const lastEnd = sql<IsoDate | null>`max(${occupancy.endDate})`;
	return db
		.select({
			unit: { id: units.id, name: units.name },
			property: { id: properties.id, name: properties.name },
			lastEnd
		})
		.from(units)
		.innerJoin(properties, eq(properties.id, units.propertyId))
		.leftJoin(occupancy, eq(occupancy.unitId, units.id))
		.where(
			and(
				eq(units.accountId, accountId),
				eq(properties.accountId, accountId),
				isNull(properties.archivedAt),
				notExists(
					db
						.select({ id: lettings.id })
						.from(lettings)
						.where(
							and(
								eq(lettings.accountId, accountId),
								eq(lettings.unitId, units.id),
								isNull(lettings.closedAt)
							)
						)
				)
			)
		)
		.groupBy(units.id)
		.having(
			or(
				// Never rented, or rented on its own at least once with every lease ending by the horizon.
				sql`count(${occupancy.unitId}) = 0`,
				and(
					sql`max(${occupancy.main}) = 1`,
					sql`count(${occupancy.endDate}) = count(${occupancy.unitId})`,
					sql`${lastEnd} <= ${horizon}`
				)
			)
		);
}
