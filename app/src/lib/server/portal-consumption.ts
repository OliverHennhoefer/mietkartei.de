import { and, asc, desc, eq, gte, inArray, isNull, lte, or, sql } from 'drizzle-orm';
import type { IsoDate } from '../dates';
import type { Reading } from '../domain/consumption';
import type { Database } from './db';
import { meterReadings, meters } from './db/schema';
import { meterLabel } from './operating-costs/meters';
import type { PortalAccess } from './tenant-portal';

/**
 * Up to twelve intervals per meter. Restrict both ends to the tenancy and the lifetime of
 * the meter before ranking. No interpolation across a move, even for an adjacent reading.
 * A removed meter keeps its own history, separate from the replacement.
 */
export async function portalConsumption(
	db: Database,
	{ accountId, lease }: PortalAccess,
	day: IsoDate
) {
	const units = new Map([lease.unit, ...lease.extraUnits].map((unit) => [unit.id, unit.name]));
	const until = lease.endDate && lease.endDate < day ? lease.endDate : day;
	const ranked = db
		.select({
			meterId: meterReadings.meterId,
			unitId: meters.unitId,
			kind: meters.kind,
			serialNumber: meters.serialNumber,
			location: meters.location,
			unit: meters.unit,
			readAt: meterReadings.readAt,
			value: meterReadings.value,
			estimated: meterReadings.estimated,
			position:
				sql<number>`row_number() over (partition by ${meterReadings.meterId} order by ${meterReadings.readAt} desc)`.as(
					'position'
				)
		})
		.from(meters)
		.innerJoin(meterReadings, eq(meterReadings.meterId, meters.id))
		.where(
			and(
				eq(meters.accountId, accountId),
				eq(meterReadings.accountId, accountId),
				inArray(meters.unitId, [...units.keys()]),
				gte(meterReadings.readAt, lease.startDate),
				lte(meterReadings.readAt, until),
				or(isNull(meters.installedAt), gte(meterReadings.readAt, meters.installedAt)),
				or(isNull(meters.removedAt), lte(meterReadings.readAt, meters.removedAt))
			)
		)
		.as('ranked');
	const rows = await db
		.select()
		.from(ranked)
		.where(lte(ranked.position, 13))
		.orderBy(asc(ranked.kind), desc(ranked.readAt), asc(ranked.meterId));
	const byMeter = new Map<string, Reading[]>();
	for (const { meterId, readAt, value, estimated } of rows) {
		const readings = byMeter.get(meterId) ?? [];
		readings.push({ readAt, value, estimated });
		byMeter.set(meterId, readings);
	}
	return rows
		.filter((row) => row.position === 1)
		.map((meter) => {
			const readings = byMeter.get(meter.meterId)!;
			return {
				id: meter.meterId,
				label: [meterLabel(meter), meter.location, units.size > 1 && units.get(meter.unitId!)]
					.filter(Boolean)
					.join(' · '),
				unit: meter.unit,
				latest: readings[0],
				intervals: readings.slice(1).map((start, index) => {
					const end = readings[index];
					return {
						start,
						end,
						amount: end.value >= start.value ? end.value - start.value : null,
						estimated: start.estimated || end.estimated
					};
				})
			};
		});
}
