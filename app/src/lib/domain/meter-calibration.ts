import { isIsoDate, type IsoDate } from '../dates';
import { yearOf } from './operating-costs';

// § 34 (1)–(2) MessEV, Anlage 7 nos. 5.5.1, 5.5.2, 7.1 and § 37 MessEG.
// The change on 3 November 2021 falls inside a calendar year. With year precision
// the first unambiguous cohort is 2022. Keep this rule for those years on later changes.
export const regularCalibration2021 = { firstYear: 2022, years: 6 } as const;

/** Entering the year confirms a regular start from the marking, market placement or
 * verification. Neither the installation date nor the kind alone establishes that. */
export function calibrationYearError(
	year: unknown,
	kind: unknown,
	unit: unknown,
	today: IsoDate
): string | undefined {
	if (year == null) return;
	if (typeof year !== 'number' || !Number.isInteger(year) || year > yearOf(today))
		return 'Gib ein vierstelliges Jahr bis einschließlich dieses Jahres ein.';
	if (year < regularCalibration2021.firstYear)
		return 'Für 2021 und früher lass das Jahr leer und trage die Eichfrist laut Nachweis ein.';
	if (kind === 'cold_water' || kind === 'hot_water') {
		if (unit === 'm³' || unit === 'm3') return;
	} else if (kind === 'heat' && (unit === 'kWh' || unit === 'MWh')) return;
	return 'Ein Vorschlag ist nur für Wasserzähler in m³ und Wärmezähler in kWh oder MWh möglich. Lass das Jahr sonst leer.';
}

type Meter = {
	kind: string;
	unit: string;
	calibrationYear: number | null;
	calibrationDueDate: IsoDate | null;
	installedAt: IsoDate | null;
	removedAt: IsoDate | null;
};

/** Keep the recorded end visible even after replacement. Only a meter in service
 * that will still be needed after the last valid day needs a reminder. */
export function calibrationDeadline(meter: Meter, today: IsoDate) {
	const { calibrationYear, calibrationDueDate, installedAt, removedAt } = meter;
	let date = calibrationDueDate;
	if (date === null) {
		if (
			calibrationYear === null ||
			calibrationYearError(calibrationYear, meter.kind, meter.unit, today)
		)
			return null;
		date = `${calibrationYear + regularCalibration2021.years}-12-31`;
	}
	if (!isIsoDate(date)) return null;
	const active =
		(!installedAt || installedAt <= today) &&
		(!removedAt || (removedAt > today && removedAt > date));
	return { date, suggested: calibrationDueDate === null, active };
}
