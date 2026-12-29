import { and, asc, desc, eq, gt, inArray, isNull, or } from 'drizzle-orm';
import { addDays, daysBetween, type IsoDate } from '../dates';
import { statementDeadline } from '../domain/statement';
import type { Database } from './db';
import {
	handoverProtocols,
	leases,
	leaseUnits,
	operatingCostStatements as statements,
	statementResults
} from './db/schema';
import { finalBillingPeriod, finalReadingDate, hasPrepayments } from './deadlines';
import { handoverConflicts, handoverMeters, handoverReadings } from './handovers';
import type { LeaseSummary } from './leases';
import { meterLabel } from './operating-costs/meters';
import { statementClaim } from './statements';

/** The first lease taking over the main unit, including as an extra unit. A later
 * letting, or a lease of just the old parking space, is not the successor. */
export async function nextTenancy(
	db: Database,
	accountId: string,
	unitId: string,
	endDate: IsoDate,
	roomId?: string | null
) {
	const asExtra = db
		.select({ id: leaseUnits.leaseId })
		.from(leaseUnits)
		.where(and(eq(leaseUnits.accountId, accountId), eq(leaseUnits.unitId, unitId)));
	const [next] = await db
		.select({
			id: leases.id,
			startDate: leases.startDate,
			moveIn: handoverProtocols.date,
			readings: handoverProtocols.readings
		})
		.from(leases)
		.leftJoin(
			handoverProtocols,
			and(
				eq(handoverProtocols.leaseId, leases.id),
				eq(handoverProtocols.accountId, accountId),
				eq(handoverProtocols.kind, 'move_in')
			)
		)
		.where(
			and(
				eq(leases.accountId, accountId),
				gt(leases.startDate, endDate),
				or(
					and(
						eq(leases.unitId, unitId),
						roomId ? or(eq(leases.roomId, roomId), isNull(leases.roomId)) : undefined
					),
					inArray(leases.id, asExtra)
				)
			)
		)
		.orderBy(asc(leases.startDate))
		.limit(1);
	if (!next) return null;
	const { readings, ...successor } = next;
	return {
		...successor,
		vacantDays: daysBetween(addDays(endDate, 1), next.startDate),
		conflicts:
			next.moveIn && readings
				? await handoverConflicts(db, accountId, { date: next.moveIn, readings })
				: []
	};
}

/** The overview and turnover tab use the same periods and meter readings.
 * Extra units can have a different billing cycle. There are at most two reading dates. */
export async function leaseEndChecks(db: Database, accountId: string, lease: LeaseSummary) {
	const end = lease.endDate;
	if (!end) return { meters: [], statements: [] };
	const unitIds = [lease.unitId, ...lease.extraUnits.map((unit) => unit.id)];
	const [meters, statements] = await Promise.all([
		handoverMeters(db, accountId, unitIds, end),
		finalStatements(db, accountId, lease)
	]);
	const byDate = Map.groupBy(meters, (meter) => {
		const period = statements.find((row) => row.propertyId === meter.propertyId)?.period;
		return finalReadingDate(end, period?.end, meter.removedAt);
	});
	const groups = await Promise.all(
		Array.from(byDate, async ([date, group]) => {
			const readings = await handoverReadings(
				db,
				accountId,
				group.map((meter) => meter.id),
				date
			);
			return group.map((meter) => ({
				id: meter.id,
				label: meterLabel(meter),
				location: meter.location,
				propertyId: meter.propertyId,
				unitId: meter.unitId,
				unit: meter.unit,
				date,
				reading: readings.get(meter.id) ?? null
			}));
		})
	);
	return { meters: groups.flat(), statements };
}

/** The final regular period at each property, not a separate short statement on move-out.
 * The latest version may be a correction. Only this lease's own result proves delivery. */
async function finalStatements(db: Database, accountId: string, lease: LeaseSummary) {
	const end = lease.endDate;
	if (!end || !hasPrepayments(lease)) return [];
	const units = [lease.unit, ...lease.extraUnits];
	const propertyIds = [...new Set(units.map((unit) => unit.propertyId))];
	const rows = await db
		.select({
			id: statements.id,
			propertyId: statements.propertyId,
			periodStart: statements.periodStart,
			periodEnd: statements.periodEnd,
			status: statements.status,
			version: statements.version,
			balance: statementClaim(db),
			deliveredOn: statementResults.deliveredOn
		})
		.from(statements)
		.leftJoin(
			statementResults,
			and(
				eq(statementResults.accountId, accountId),
				eq(statementResults.statementId, statements.id),
				eq(statementResults.leaseId, lease.id)
			)
		)
		.where(and(eq(statements.accountId, accountId), inArray(statements.propertyId, propertyIds)))
		.orderBy(desc(statements.version));
	return propertyIds.map((propertyId) => {
		const own = rows.filter((row) => row.propertyId === propertyId);
		const period = finalBillingPeriod(own, end);
		const versions = own.filter(
			(row) => row.periodStart === period.start && row.periodEnd === period.end
		);
		return {
			propertyId,
			units: units.filter((unit) => unit.propertyId === propertyId).map((unit) => unit.name),
			period,
			latest: versions[0] ?? null,
			// A correction does not undo a delivery already made within the deadline.
			deadline:
				lease.kind === 'residential' && !versions.some((row) => row.deliveredOn)
					? statementDeadline(period.end)
					: null
		};
	});
}
