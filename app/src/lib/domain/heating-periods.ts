import {
	addDays,
	daysBetween,
	daysInclusive,
	formatDate,
	isIsoDate,
	overlap,
	type DateRange
} from '../dates';
import { formatNumber } from '../format';
import { formatCents, parseCents, proRata } from '../money';
import { co2KgFromKwh } from './co2';
import { readingsDecrease } from './consumption';
import {
	billSource,
	heatingItems,
	isDelivery,
	measuredKwh,
	quantity,
	requireValue,
	systemMeters,
	type HeatingBill,
	type HeatingInput,
	type HeatingSystem
} from './heating-input';
import type { StatementItem } from './statement';

type UseMeter = (id: string, range: DateRange) => void;
type Phase = { system: HeatingSystem; range: DateRange };
type AssignedBill = {
	bill: HeatingBill;
	item: StatementItem;
	receiptId?: string;
	split?: boolean;
	explanation: string[];
};

export function spansPeriods(item: StatementItem, system: HeatingSystem) {
	return item.periodStart < system.start || item.periodEnd > system.end;
}

/** Never infer the fuel consumed by a boiler from a flat's radiator readings. */
export function supplyMeters(
	input: HeatingInput,
	item: StatementItem,
	system: HeatingSystem,
	bill: HeatingBill
) {
	const source = billSource(system, bill);
	return systemMeters(input).filter((meter) => {
		if (bill.role === 'power' || source === 'pump') return meter.kind === 'electricity';
		if (item.fuel === 'gas' || source === 'gas') return meter.kind === 'gas';
		if (item.fuel === 'district_heating' || source === 'district') return meter.kind === 'heat';
		return meter.kind === 'heat' || meter.kind === 'gas';
	});
}

export function billPhases(item: StatementItem, systems: HeatingSystem[]): Phase[] {
	const invoice = { start: item.periodStart, end: item.periodEnd };
	return systems
		.flatMap((system) => {
			if (
				system.circleId !== (item.billingCircleId ?? '') ||
				!isIsoDate(system.start) ||
				!isIsoDate(system.end)
			)
				return [];
			const range = overlap(invoice, system);
			return range ? [{ system, range }] : [];
		})
		.sort((a, b) => a.range.start.localeCompare(b.range.start));
}

// One reading closes the old boiler's period and opens the new one. The final reading
// on the receipt can be outside this statement's period.
function until(item: StatementItem, range: DateRange) {
	return range.end < item.periodEnd ? addDays(range.end, 1) : item.periodEnd;
}

export function readingDates(item: StatementItem, phases: Phase[]) {
	return [
		...new Set([
			item.periodStart,
			...phases.flatMap(({ range }) => [range.start, until(item, range)]),
			item.periodEnd
		])
	].sort();
}

function readSupply(
	input: HeatingInput,
	original: StatementItem,
	bill: HeatingBill,
	phases: Phase[],
	useMeter: UseMeter,
	lighting: boolean
) {
	const { periodStart: start, periodEnd: end, description } = original;
	const split = bill.split;
	const id = lighting ? bill.powerMeterId : split?.meterId;
	const meter = id
		? supplyMeters(input, original, phases[0].system, bill).find((m) => m.id === id)
		: undefined;
	if (id) {
		requireValue(
			meter &&
				(!meter.installedAt || meter.installedAt <= start) &&
				(!meter.removedAt || meter.removedAt >= end) &&
				phases.every(({ system }) =>
					supplyMeters(input, original, system, bill).some((m) => m.id === id)
				),
			`Wähle für „${description}“ einen passenden Hauszähler für den gesamten Rechnungszeitraum.`
		);
		// Service charges can use the same readings as weights without buying energy twice.
		if (bill.role === 'fuel' || bill.role === 'power') useMeter(id, { start, end });
		requireValue(
			!readingsDecrease(meter, start, end),
			`Der Zählerstand für „${description}“ sinkt. Prüfe die Ablesungen.`
		);
	}
	const unit = meter?.unit ?? (lighting ? 'kWh' : (split?.unit ?? 'kWh'));
	requireValue(
		unit.toLowerCase() === 'kwh' ||
			(!lighting &&
				bill.role !== 'power' &&
				phases.every(({ system }) => {
					const source = billSource(system, bill);
					return (
						source === 'gas' || (source === 'boiler' && (!original.fuel || original.fuel === 'gas'))
					);
				})),
		'Kubikmeter sind bei der Aufteilung nur für Gas geeignet.'
	);
	const values = new Map<string, number>();
	let last = 0;
	for (const date of readingDates(original, phases)) {
		let value: number;
		const label = date === start ? 'Anfangsstand' : date === end ? 'Endstand' : 'Zwischenablesung';
		const missing = `Für „${description}“ fehlt der gemessene Wert am ${formatDate(date)} (${label}). Prüfe den Anlagenzeitraum und die Ablesungen.`;
		if (meter) {
			// A closing reading recorded on the last day of the old boiler also serves
			// as the next opening. Do not interpolate or substitute estimates at a cut.
			const reading =
				meter.readings.find((r) => r.readAt === date) ??
				meter.readings.find((r) => r.readAt === addDays(date, date === end ? 1 : -1));
			requireValue(reading && !reading.estimated && Number.isFinite(reading.value), missing);
			value = reading.value;
		} else {
			const raw = split?.readings[date];
			requireValue(raw && raw.trim(), missing);
			value = quantity(raw, label + ' am ' + formatDate(date), true);
		}
		const scaled = Math.round(value * 1000);
		requireValue(
			Number.isSafeInteger(scaled) && scaled >= last,
			`Die Zählerstände für „${description}“ müssen aufeinander aufbauen. Prüfe ${formatDate(date)}.`
		);
		last = scaled;
		values.set(date, scaled);
	}
	const at = (day: string) => values.get(day)!;
	const total = at(end) - at(start);
	requireValue(
		total > 0,
		`Für „${description}“ wurde kein Verbrauch gemessen. Prüfe Anfangs- und Endstand.`
	);
	return { at, total, unit, serial: meter?.serialNumber };
}

type Supply = ReturnType<typeof readSupply>;

/** Cumulative rounding preserves the original cents, including a bill crossing two
 * successive statements. The fixed charge follows days, emissions follow consumption. */
function partOfBill(item: StatementItem, supply: Supply, phase: Phase, fixed: number) {
	const { range, system } = phase;
	const { at, total, unit, serial } = supply;
	const from = at(range.start),
		to = at(until(item, range));
	const before = from - at(item.periodStart);
	const measured = (amount: number) =>
		proRata(amount, before + to - from, total) - proRata(amount, before, total);
	const days = daysInclusive(item.periodStart, item.periodEnd);
	const offset = daysBetween(item.periodStart, range.start);
	const count = daysInclusive(range.start, range.end);
	const baseBefore = proRata(fixed, offset, days);
	const base = proRata(fixed, offset + count, days) - baseBefore;
	const amount = measured(item.amount - fixed) + base;
	// Labor follows the euros billed, including fixed charges, not the metered units alone.
	const billedBefore = proRata(item.amount - fixed, before, total) + baseBefore;
	const laborShare = (labor: number) =>
		proRata(labor, billedBefore + amount, item.amount) - proRata(labor, billedBefore, item.amount);
	const fractional = (value: number | null) =>
		value === null ? null : measured(Math.round(value * 1000)) / 1000;
	const part = {
		...item,
		amount,
		description: item.description + ' · ' + system.name.trim(),
		periodStart: range.start,
		periodEnd: range.end,
		fuelKwh: fractional(item.fuelKwh),
		co2Kg: fractional(item.co2Kg),
		co2Cost: item.co2Cost === null ? null : measured(item.co2Cost),
		taxRelief: item.taxRelief
			? { ...item.taxRelief, laborCost: laborShare(item.taxRelief.laborCost) }
			: null
	};
	const q = (v: number) => formatNumber(v / 1000, 3);
	const explanation =
		`${item.description} · Zähler${serial ? ' ' + serial : ''} vom ${formatDate(range.start)} bis ${formatDate(range.end)} · ${q(to)} − ${q(from)} = ${q(to - from)} von ${q(total)} ${unit}. ` +
		(fixed
			? `Verbrauchspreis ${formatCents(measured(item.amount - fixed))}, Grundpreis ${formatCents(base)} für ${count} von ${days} Tagen. `
			: '') +
		`Anteil ${formatCents(amount)} von ${formatCents(item.amount)}.`;
	return { part, explanation };
}

/** Expand a single invoice assignment before the CO₂ tier and the per-plant § 9 calculation.
 * Exactly one row keeps the original id for the document package and the accountant. */
export function planHeatingBills(
	input: HeatingInput,
	systems: HeatingSystem[],
	useMeter: UseMeter
) {
	const available = new Map(heatingItems(input).map((item) => [item.id, item]));
	const assigned = new Set<string>();
	const replacements = new Map<string, StatementItem>();
	const bySystem = new Map(systems.map((system) => [system, [] as AssignedBill[]]));
	for (const system of systems)
		for (const bill of system.bills) {
			const original = available.get(bill.itemId);
			requireValue(
				original,
				`Wähle für „${system.name}“ einen vorhandenen, umlagefähigen Heizkostenbeleg ohne Direktbeträge oder WEG-Anteile.`
			);
			const { id, description, periodStart: start, periodEnd: end } = original;
			requireValue(!assigned.has(id), `Der Beleg „${description}“ ist mehrfach zugeordnet.`);
			assigned.add(id);
			requireValue(
				(original.billingCircleId ?? '') === system.circleId,
				`„${description}“ gehört zu einem anderen Abrechnungskreis.`
			);
			const lighting =
				input.categories.find((c) => c.id === original.categoryId)?.betrkvItem === 11;
			const delivery = isDelivery(system, bill);
			const split = spansPeriods(original, system) && !delivery;
			const phases = split ? billPhases(original, systems) : [{ system, range: { start, end } }];
			let supply: Supply | undefined;
			if (split) {
				const shared = overlap({ start, end }, input.period);
				requireValue(
					shared &&
						phases.some((p) => p.system === system) &&
						phases[0].range.start === shared.start &&
						phases.at(-1)!.range.end === shared.end &&
						phases.every(
							(p, i) =>
								!isDelivery(p.system, bill) &&
								(i === 0 || addDays(phases[i - 1].range.end, 1) === p.range.start)
						),
					`„${description}“ reicht über den Anlagenzeitraum hinaus. Ergänze den Nachfolgekessel und prüfe, ob die Zeiträume lückenlos anschließen.`
				);
				supply = readSupply(input, original, bill, phases, useMeter, lighting);
			}
			let item = original;
			const notes: string[] = [];
			if (supply && bill.role === 'fuel') {
				// Derive emissions once for the invoice, just as on the receipt form.
				const energy = bill.split?.energyKwh?.trim();
				let fuelKwh = original.fuelKwh;
				if (!fuelKwh && supply.unit.toLowerCase() === 'kwh') fuelKwh = supply.total / 1000;
				if (!fuelKwh && energy) fuelKwh = quantity(energy, 'Energie laut Rechnung');
				item = {
					...original,
					fuelKwh,
					co2Kg: original.co2Kg ?? co2KgFromKwh(original.fuel, fuelKwh)
				};
			}
			if (lighting) {
				requireValue(
					bill.role === 'power' && !original.fuel && !original.taxRelief && original.amount > 0,
					'Verwende für die Stromaufteilung einen Beleuchtungsbeleg ohne Arbeitskosten.'
				);
				const total = quantity(bill.electricityKwh ?? '', 'Stromverbrauch laut Rechnung');
				if (!split && bill.powerMeterId) useMeter(bill.powerMeterId, { start, end });
				const power = supply
					? supply.total / 1000
					: bill.powerMeterId
						? measuredKwh(input, { start, end }, bill.powerMeterId, 'electricity').value
						: quantity(bill.powerKwh ?? '', 'Betriebsstrom');
				requireValue(
					power < total,
					'Der Betriebsstrom muss unter dem Gesamtverbrauch liegen. Erfasse reinen Betriebsstrom als Heizkostenbeleg.'
				);
				const amount = proRata(original.amount, power, total);
				const rest = original.amount - amount;
				replacements.set(id, { ...original, amount: rest });
				item = {
					...original,
					description: 'Betriebsstrom · ' + description,
					amount,
					id: 'power-' + id
				};
				notes.push(
					`Betriebsstrom · ${description} · ${formatNumber(power, 3)} von ${formatNumber(total, 3)} kWh ergeben ${formatCents(amount)} von ${formatCents(original.amount)}. Für Beleuchtung bleiben ${formatCents(rest)}.`
				);
			}
			const fixed =
				split && !lighting && bill.split?.fixed.trim() ? parseCents(bill.split.fixed) : 0;
			requireValue(
				fixed !== undefined && fixed >= 0 && fixed <= Math.abs(item.amount),
				`Der Grundpreis für „${description}“ muss zwischen null und dem Rechnungsbetrag liegen.`
			);
			for (const [i, phase] of phases.entries()) {
				const portion = supply
					? partOfBill(item, supply, phase, fixed * Math.sign(item.amount))
					: null;
				const row = portion?.part ?? item;
				bySystem.get(phase.system)!.push({
					bill,
					item: i === 0 ? row : { ...row, id: `period-${i}-${row.id}` },
					receiptId: lighting || i > 0 ? id : undefined,
					split,
					explanation: portion
						? [
								...notes,
								portion.explanation +
									(bill.role === 'fuel' && row.fuelKwh && item.fuelKwh
										? ` Energieanteil ${formatNumber(row.fuelKwh, 3)} von ${formatNumber(item.fuelKwh, 3)} kWh.`
										: '')
							]
						: notes
				});
			}
		}
	return { bySystem, replacements };
}
