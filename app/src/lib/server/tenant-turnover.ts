import { and, asc, desc, eq, gt, inArray, or } from 'drizzle-orm';
import { addDays, addMonths, daysBetween, type IsoDate } from '../dates';
import { statementDeadline } from '../domain/statement';
import type { Database } from './db';
import {
	handoverProtocols,
	leases,
	leaseUnits,
	operatingCostStatements as statements,
	statementResults
} from './db/schema';
import { billingPeriods } from './deadlines';
import { handoverMeters, handoverReadings } from './handovers';
import type { LeaseSummary } from './leases';
import { meterLabel } from './operating-costs/meters';

/** The first lease taking over the main unit, including as an extra unit. A later
 * letting, or a lease of just the old parking space, is not the successor. */
export async function nextTenancy(
	db: Database,
	accountId: string,
	unitId: string,
	endDate: IsoDate
) {
	const asExtra = db
		.select({ id: leaseUnits.leaseId })
		.from(leaseUnits)
		.where(and(eq(leaseUnits.accountId, accountId), eq(leaseUnits.unitId, unitId)));
	const [next] = await db
		.select({
			id: leases.id,
			startDate: leases.startDate,
			moveIn: handoverProtocols.date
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
				or(eq(leases.unitId, unitId), inArray(leases.id, asExtra))
			)
		)
		.orderBy(asc(leases.startDate))
		.limit(1);
	return next ? { ...next, vacantDays: daysBetween(addDays(endDate, 1), next.startDate) } : null;
}

/** Match the statement's reading window at the contractual end, even if the actual
 * handover was earlier. The reading of an extra unit can belong to another property. */
export async function finalReadings(
	db: Database,
	accountId: string,
	unitIds: string[],
	endDate: IsoDate
) {
	const meters = await handoverMeters(db, accountId, unitIds, endDate);
	const readings = await handoverReadings(
		db,
		accountId,
		meters.map((meter) => meter.id),
		endDate
	);
	return meters.map((meter) => ({
		id: meter.id,
		label: meterLabel(meter),
		location: meter.location,
		propertyId: meter.propertyId,
		unitId: meter.unitId,
		unit: meter.unit,
		reading: readings.get(meter.id) ?? null
	}));
}

/** The final regular period at each property, not a separate short statement on move-out.
 * The latest version may be a correction. Only this lease's own result proves delivery. */
export async function finalStatements(db: Database, accountId: string, lease: LeaseSummary) {
	const end = lease.endDate;
	if (
		!end ||
		(lease.operatingCostModel !== 'prepayment' && lease.heatingCostModel !== 'prepayment')
	)
		return [];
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
			balance: statementResults.balance,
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
		// Look ahead one full period so a running year is included as well.
		const [period] = billingPeriods(own, [{ start: end, end }], addMonths(end, 12));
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
