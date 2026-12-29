import { addDays, daysBetween, overlap, type DateRange, type IsoDate } from '../dates';
import type { MeterKind } from '../server/db/schema';

// Consumption from meter readings. A meter has readings on dates; the value on any other day is
// interpolated between the readings around it. A reading within three days of the day asked for
// counts as taken on that day, so a Zwischenablesung on 30 June serves both the lease ending that
// day and the one starting on 1 July (§ 9b HeizKV). Consumption is clipped to the meter's
// lifetime, so a replaced meter contributes what it measured before it was removed and the new
// one what it measured since it was installed.

export type Reading = {
	readAt: IsoDate;
	value: number;
	/** An estimate standing in for a missing reading (§ 9a HeizKV). */
	estimated: boolean;
};

export type Meter = {
	id: string;
	/** Null for a building meter. */
	unitId: string | null;
	kind: MeterKind;
	serialNumber?: string | null;
	/** kWh, m³ or Einheiten. */
	unit: string;
	installedAt: IsoDate | null;
	removedAt: IsoDate | null;
	readings: Reading[];
};

/** A reading this many days before or after a date is used as the reading on that date. */
export const EXACT_READING_DAYS = 3;

const FOREVER: DateRange = { start: '0000-01-01', end: '9999-12-31' };

function sortReadings<T extends Reading>(readings: readonly T[]): T[] {
	return [...readings].sort((a, b) => (a.readAt < b.readAt ? -1 : a.readAt > b.readAt ? 1 : 0));
}

/** The reading nearest to the date, within EXACT_READING_DAYS; the earlier one wins a tie. */
export function readingNear<T extends Reading>(
	readings: readonly T[],
	date: IsoDate
): T | undefined {
	let best: T | undefined;
	let bestDistance = Number.POSITIVE_INFINITY;
	for (const reading of sortReadings(readings)) {
		const distance = Math.abs(daysBetween(reading.readAt, date));
		if (distance <= EXACT_READING_DAYS && distance < bestDistance) {
			best = reading;
			bestDistance = distance;
		}
	}
	return best;
}

export type MeterValue = {
	value: number;
	/** At least one of the readings used is an estimate. */
	estimated: boolean;
	/** A reading near the date was used, nothing interpolated. */
	exact: boolean;
	/** The reading's date when exact. */
	readAt?: IsoDate;
};

/**
 * The meter's value on a date: the reading near it, else linear interpolation between the last
 * reading before and the first after. Undefined when there is no reading on one side.
 */
export function valueAt(readings: readonly Reading[], date: IsoDate): MeterValue | undefined {
	const near = readingNear(readings, date);
	if (near)
		return { value: near.value, estimated: near.estimated, exact: true, readAt: near.readAt };
	let before: Reading | undefined;
	let after: Reading | undefined;
	for (const reading of sortReadings(readings)) {
		if (reading.readAt < date) before = reading;
		else if (reading.readAt > date && !after) after = reading;
	}
	if (!before || !after) return undefined;
	const span = daysBetween(before.readAt, after.readAt);
	const value =
		before.value + ((after.value - before.value) * daysBetween(before.readAt, date)) / span;
	return { value, estimated: before.estimated || after.estimated, exact: false };
}

export function lifetime(meter: Pick<Meter, 'installedAt' | 'removedAt'>): DateRange {
	return { start: meter.installedAt ?? FOREVER.start, end: meter.removedAt ?? FOREVER.end };
}

/** A meter needs two distinct dates in service to measure consumption in the period. */
export function meterPeriod(meter: Meter, period: DateRange): DateRange | undefined {
	const clipped = overlap(period, lifetime(meter));
	return clipped && clipped.start < clipped.end ? clipped : undefined;
}

// A continuously installed meter has one closing value at the turn of the year.
// Use it on both sides, even if a 4 January reading falls inside the tolerance
// only for the new year. Keep an installation or first reading usable on its own.
function boundary(meter: Meter, date: IsoDate): IsoDate {
	if (!date.endsWith('-01-01') || date === meter.installedAt || date === meter.removedAt)
		return date;
	const previous = addDays(date, -1);
	return valueAt(meter.readings, previous) ? previous : date;
}

export type Consumption = {
	value: number;
	estimated: boolean;
	/** Both bounds come from readings near them. */
	exact: boolean;
	/** No usable value on at least one bound. The value is 0 then. */
	missing: boolean;
};

const none: Consumption = { value: 0, estimated: false, exact: true, missing: false };

/**
 * What the meter counted from `from` to `to`: its value on `to` minus its value on `from`, both
 * dates clipped to the meter's lifetime. A meter not in service between the dates reads 0.
 */
export function meterConsumption(meter: Meter, from: IsoDate, to: IsoDate): Consumption {
	const clipped = meterPeriod(meter, { start: from, end: to });
	if (!clipped) return none;
	const start = valueAt(meter.readings, boundary(meter, clipped.start));
	const end = valueAt(meter.readings, boundary(meter, clipped.end));
	if (!start || !end) return { value: 0, estimated: false, exact: false, missing: true };
	return {
		value: end.value - start.value,
		estimated: start.estimated || end.estimated,
		exact: start.exact && end.exact,
		missing: false
	};
}

/**
 * Whether a reading the meter's consumption from `from` to `to` rests on is lower than the one
 * before it: a typo or a replaced meter entered as a new reading. The consumption would come out
 * too low or negative, and the allocation would shift the cost onto the other units. Only the
 * readings from the one giving the value on `from` to the one giving the value on `to` count.
 */
export function readingsDecrease(meter: Meter, from: IsoDate, to: IsoDate): boolean {
	const clipped = meterPeriod(meter, { start: from, end: to });
	if (!clipped) return false;
	const readings = sortReadings(meter.readings);
	const first = boundIndex(readings, boundary(meter, clipped.start), 'start');
	const last = boundIndex(readings, boundary(meter, clipped.end), 'end');
	if (first === undefined || last === undefined) return false;
	for (let index = first + 1; index <= last; index++) {
		if (readings[index].value < readings[index - 1].value) return true;
	}
	return false;
}

/**
 * The index of the reading valueAt rests on for the date: the one near it, else the last before
 * it (for a period's start) or the first after it (for its end).
 */
function boundIndex(
	readings: readonly Reading[],
	date: IsoDate,
	side: 'start' | 'end'
): number | undefined {
	const near = readingNear(readings, date);
	if (near) return readings.indexOf(near);
	const index =
		side === 'start'
			? readings.findLastIndex((reading) => reading.readAt < date)
			: readings.findIndex((reading) => reading.readAt > date);
	return index < 0 ? undefined : index;
}

/** Only the estimates used at the bounds of this period, including interpolation. */
export function estimatedReadings(meter: Meter, period: DateRange): Reading[] {
	const range = meterPeriod(meter, period);
	if (!range) return [];
	const readings = sortReadings(meter.readings);
	const selected = new Set<Reading>();
	for (const date of [range.start, range.end]) {
		const at = boundary(meter, date);
		for (const side of ['start', 'end'] as const) {
			const index = boundIndex(readings, at, side);
			if (index !== undefined && readings[index].estimated) selected.add(readings[index]);
		}
	}
	return [...selected];
}

export type UnitConsumption = {
	value: number;
	/** Meters whose consumption depends on an estimated reading at either bound. */
	estimatedMeterIds: string[];
	/** Meters without a usable value on a bound; the unit's value is incomplete while any exist. */
	missingMeterIds: string[];
	/** Meters with a reading lower than the one before it in the period (see readingsDecrease). */
	decreasingMeterIds: string[];
	/** The unit of measure of the first meter, '' without meters. */
	unit: string;
};

/** The consumption of a unit summed over the meters selected by its allocation key. */
export function unitConsumption(meters: readonly Meter[], from: IsoDate, to: IsoDate) {
	const result: UnitConsumption = {
		value: 0,
		estimatedMeterIds: [],
		missingMeterIds: [],
		decreasingMeterIds: [],
		unit: meters[0]?.unit ?? ''
	};
	for (const meter of meters) {
		const consumption = meterConsumption(meter, from, to);
		if (consumption.missing) result.missingMeterIds.push(meter.id);
		if (consumption.estimated) result.estimatedMeterIds.push(meter.id);
		if (readingsDecrease(meter, from, to)) result.decreasingMeterIds.push(meter.id);
		result.value += consumption.value;
	}
	return result;
}

/** Whether the meter is in service on the day. */
function inService(meter: Pick<Meter, 'installedAt' | 'removedAt'>, date: IsoDate) {
	const range = lifetime(meter);
	return range.start <= date && date <= range.end;
}

/**
 * Every meter in service at a tenant change needs a Zwischenablesung. A gap between meters
 * also prevents a split by readings, but there is no individual meter to correct in that case.
 */
export function interimReadings(meters: readonly Meter[], dates: readonly IsoDate[]) {
	const missing = new Set<Meter>();
	let gap = false;
	for (const date of dates) {
		const active = meters.filter((meter) => inService(meter, date));
		if (active.length === 0) gap = true;
		for (const meter of active) {
			if (!readingNear(meter.readings, date)) missing.add(meter);
		}
	}
	return { complete: !gap && missing.size === 0, missing: [...missing] };
}
