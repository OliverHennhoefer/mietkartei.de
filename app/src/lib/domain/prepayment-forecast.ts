import { addMonths, daysBetween, daysInclusive, isIsoDate, type DateRange } from '../dates';
import { proRata } from '../money';
import type { HeatingCostModel } from '../server/db/schema';
import { degreeDays } from './degree-days';
import type { CostLine, LeaseStatement } from './statement';

// These are safeguards for extrapolation, not billing rules. Even a high heating share
// concentrated in a few winter days is a poor sample. June through August together account
// for just 40‰: a small measurement error would be multiplied by at least 25.
const MIN_DAYS = 28;
const SUMMER_SHARE = 40;

/** Degree days are sums of fractions with denominators 28, 29, 30 and 31. Their least
 * common multiple restores the exact integer weight, including for partial months.
 * Round the ratio once, since a floating-point divisor can shift a half-cent down. */
function annualConsumption(amount: number, share: number): number {
	const scale = 377580;
	const weight = BigInt(Math.round(share * scale));
	const product = BigInt(Math.abs(amount)) * BigInt(1000 * scale);
	return Math.sign(amount) * Number((product + weight / 2n) / weight);
}

export type PrepaymentStatement = {
	period: DateRange;
	occupancy: LeaseStatement['occupancy'];
	lines: readonly Pick<CostLine, 'amount' | 'heating' | 'heatingSplit' | 'betrkvItem'>[];
};

export type PrepaymentBasis = {
	/** Yearly operating costs and the monthly amount, each rounded only once. */
	yearlyOperating: number | null;
	operating: number | null;
	heating: {
		occupancy: LeaseStatement['occupancy'];
		yearDays: number;
		degreeDays: number;
		consumption: number;
		base: number;
		hotWater: number;
		unsplit: number;
	} | null;
	warning?: string;
};

/** Only the sums needed for the estimate leave the server on the forecast page. */
export function prepaymentBasis(
	{ occupancy, period, lines }: PrepaymentStatement,
	model?: HeatingCostModel,
	expectsHeating = true
): PrepaymentBasis {
	if (
		!isIsoDate(occupancy?.start) ||
		!isIsoDate(occupancy.end) ||
		!isIsoDate(period?.start) ||
		!isIsoDate(period.end) ||
		occupancy.start < period.start ||
		occupancy.end > period.end ||
		period.end >= addMonths(period.start, 12) ||
		occupancy.days <= 0 ||
		occupancy.days !== daysInclusive(occupancy.start, occupancy.end) ||
		!Array.isArray(lines) ||
		lines.some((line) => typeof line.heating !== 'boolean' || !Number.isSafeInteger(line.amount))
	) {
		return {
			operating: null,
			yearlyOperating: null,
			heating: null,
			warning: 'Zeitraum oder Kostenanteile fehlen.'
		};
	}

	const yearDays = daysBetween(period.start, addMonths(period.start, 12));
	let operating: number | null = null;
	let total: number | null = null;
	let consumption = 0;
	let hotWater = 0;
	let unsplit = 0;
	for (const line of lines) {
		if (!line.heating) {
			operating = (operating ?? 0) + line.amount;
			continue;
		}
		total = (total ?? 0) + line.amount;
		if (
			line.heatingSplit &&
			Number.isSafeInteger(line.heatingSplit.consumption) &&
			Number.isSafeInteger(line.heatingSplit.hotWater)
		) {
			consumption += line.heatingSplit.consumption;
			hotWater += line.heatingSplit.hotWater;
		} else if (line.betrkvItem === 5) {
			// A separate hot water bill is unambiguous even on an earlier approval.
			hotWater += line.amount;
		} else {
			unsplit += line.amount;
		}
	}
	const basis = {
		yearlyOperating: operating === null ? null : proRata(operating, yearDays, occupancy.days),
		operating:
			operating === null ? null : Math.max(0, proRata(operating, yearDays, occupancy.days * 12)),
		heating: null
	};
	if ((model && model !== 'prepayment') || (total === null && !expectsHeating)) {
		return operating === null
			? {
					...basis,
					warning: 'Die Abrechnung enthält keine Kosten für die aktuellen Vorauszahlungen.'
				}
			: basis;
	}
	if (total === null || total <= 0) {
		return { ...basis, warning: 'Es fehlen positive Heizkosten für diesen Mietvertrag.' };
	}
	if (occupancy.days < MIN_DAYS) {
		return {
			...basis,
			warning: 'Weniger als 28 Miettage reichen für eine Hochrechnung nicht aus.'
		};
	}
	const base = total - consumption - hotWater - unsplit;
	if (occupancy.days < yearDays && Math.min(base, hotWater, consumption, unsplit) < 0) {
		return {
			...basis,
			warning: 'Gutschriften übersteigen die Kosten einzelner Heizkostenanteile.'
		};
	}
	return {
		...basis,
		heating: {
			occupancy,
			yearDays,
			degreeDays: degreeDays(occupancy),
			consumption,
			base,
			hotWater,
			unsplit
		}
	};
}

/** Optional, local preview only. Both inputs are cents for this lease, not the whole property. */
export type HeatingPreview = {
	/** Consumption-based space heating within an otherwise unclassified amount. */
	consumption?: number;
	/** Known net difference for the coming twelve months, including any price decreases. */
	priceChange?: number;
};

export function projectPrepayments(
	basis: PrepaymentBasis,
	{ consumption, priceChange = 0 }: HeatingPreview = {}
) {
	const { operating, yearlyOperating } = basis;
	const unavailable = (warning?: string) => ({
		operating,
		heating: null,
		breakdown: null,
		yearlyCosts: warning ? null : yearlyOperating,
		warning
	});
	const heat = basis.heating;
	if (!heat) return unavailable(basis.warning);
	const { occupancy, yearDays, degreeDays, base, hotWater, unsplit } = heat;
	const partial = occupancy.days < yearDays;
	let confirmed = 0;
	if (partial && unsplit !== 0) {
		if (consumption === undefined) {
			return unavailable(
				'Der Verbrauchsanteil für Raumwärme fehlt. Prüfe die Aufteilung auf dem Beleg.'
			);
		}
		if (!Number.isSafeInteger(consumption) || consumption < 0 || consumption > unsplit) {
			return unavailable('Gib einen Verbrauchsanteil zwischen null und dem offenen Betrag ein.');
		}
		confirmed = consumption;
	}
	const seasonal = heat.consumption + confirmed;
	if (partial && seasonal && degreeDays <= SUMMER_SHARE) {
		return unavailable('Der Mietzeitraum deckt höchstens 4 % des jährlichen Heizbedarfs ab.');
	}
	const timed = base + hotWater + unsplit - confirmed;
	// A full year's costs already cover all seasons, even across a leap day.
	const yearlyConsumption = partial ? annualConsumption(seasonal, degreeDays) : seasonal;
	const yearlyTimed = partial ? proRata(timed, yearDays, occupancy.days) : timed;
	const yearlyHeating = yearlyConsumption + yearlyTimed + priceChange;
	if (!Number.isSafeInteger(priceChange)) {
		return unavailable(
			'Gib die Preisänderung als Eurobetrag mit höchstens zwei Nachkommastellen ein.'
		);
	}
	if (yearlyHeating <= 0) {
		return unavailable(
			'Die Preisänderung darf die jährlichen Heizkosten nicht auf null oder darunter senken.'
		);
	}
	const heating = proRata(yearlyHeating, 1, 12);
	// The rent form accepts at most twelve digits in cents, including after rounding.
	if (!Number.isSafeInteger(yearlyHeating) || heating >= 1e12) {
		return unavailable('Der Monatsbetrag überschreitet 9.999.999.999,99 €. Prüfe die Eingabe.');
	}
	return {
		operating,
		heating,
		breakdown: { seasonal, timed, yearlyConsumption, yearlyTimed, priceChange, yearlyHeating },
		yearlyCosts: (yearlyOperating ?? 0) + yearlyHeating,
		warning: undefined
	};
}
