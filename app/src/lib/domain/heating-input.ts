import { addDays, isIsoDate, type DateRange } from '../dates';
import { parseDecimal } from '../format';
import { formatCentsPlain, parseAmount, parseCents, type AmountInput } from '../money';
import { meterConsumption, readingsDecrease } from './consumption';
import type { StatementInput, StatementItem, StatementKey } from './statement';

// One system serves one billing circle for a period. A boiler replacement is two consecutive
// periods. Receipts stay intact for payments, taxes and inspection. Only the statement uses the
// consumed part of a delivery and the two different allocation keys of a connected system.
export const heatSources = {
	boiler: 'Heizkessel mit Abrechnung in kWh',
	gas: 'Erdgas mit Brennwertabrechnung',
	oil: 'Heizöl mit Tank',
	pellets: 'Holzpellets mit Lager',
	district: 'Gewerbliche Wärmelieferung',
	pump: 'Monovalente Wärmepumpe',
	hybrid: 'Hybridanlage mit gemeinsamem Heizkreis'
};

export const heatingRoles = {
	fuel: 'Brennstoff oder Wärme',
	power: 'Betriebsstrom',
	common: 'Gemeinsame Betriebskosten',
	heat: 'Nur Heizung',
	water: 'Nur Warmwasser'
};

export type HeatingBill = {
	itemId: string;
	role: keyof typeof heatingRoles;
	/** Delivery date and quantity for a tank or store. */
	date: string;
	quantity: string;
	/** When the lighting bill also covers the boiler's electricity. */
	electricityKwh?: string;
	powerKwh?: string;
	powerMeterId?: string;
	/** A single assignment drives all periods of a continuous supply invoice. */
	split?: BillSplit;
	/** Stable within this hybrid system, even when a generator is removed. */
	generatorId?: string;
};

export type BillSplit = {
	meterId: string;
	unit: 'kWh' | 'm³';
	readings: Record<string, string>;
	fixed: string;
	/** Whole-invoice energy when the gas meter records cubic metres. */
	energyKwh?: string;
};

export type HeatGenerator = {
	id: string;
	name: string;
	source: Exclude<keyof typeof heatSources, 'hybrid'>;
	meterId: string;
	kwh: string;
};

// Keep separate lots across the turn of the year. Combining their unit prices would break FIFO.
export type FuelStock = { quantity: string; cost: string; co2Kg: string; co2Cost: string };

export type HeatingSystem = DateRange & {
	name: string;
	circleId: string;
	source: keyof typeof heatSources;
	generators?: HeatGenerator[];
	/** Engineering basis for pooling the measured outputs in a connected hybrid plant. */
	hybridBasis?: string;
	heatKey: string;
	waterKey: string;
	totalKwh: string;
	method: 'none' | 'meter' | 'volume' | 'area';
	meterId: string;
	waterKwh: string;
	volume: string;
	temperature: string;
	reason: string;
	heatingValue: string;
	opening: FuelStock[];
	closing: string;
	bills: HeatingBill[];
};

export type HeatingInput = Pick<
	StatementInput,
	'period' | 'keys' | 'units' | 'circles' | 'items' | 'categories' | 'meters'
>;

export type HeatingReport = DateRange & {
	name: string;
	circleId: string;
	source: HeatingSystem['source'];
	stock?: 'oil' | 'pellets';
	/** Frozen explanation for the landlord and the leases supplied by this system only. */
	explanation: string[];
	closing: FuelStock[];
	totalKwh: number;
	waterKwh: number;
	/** Cents after the landlord's CO₂ deduction, populated during allocation. */
	heat: number;
	water: number;
};

export type HeatingShare = {
	report: HeatingReport;
	role: HeatingBill['role'];
	waterKey?: StatementKey;
	opening?: boolean;
	receiptId?: string;
	split?: boolean;
	stock?: boolean;
};

export type HeatingResult = {
	items: StatementItem[];
	shares: Map<string, HeatingShare>;
	reports: HeatingReport[];
};

export class HeatingError extends Error {}

export function requireValue(test: unknown, message: string): asserts test {
	if (!test) throw new HeatingError(message);
}

export function usesStock(source: HeatingSystem['source']) {
	return source === 'oil' || source === 'pellets';
}

export function stockSource(system: HeatingSystem) {
	if (usesStock(system.source)) return system.source;
	if (system.source !== 'hybrid') return undefined;
	return system.generators?.map((g) => g.source).find(usesStock);
}

export function billSource(system: HeatingSystem, bill: HeatingBill) {
	if (system.source !== 'hybrid' || bill.role !== 'fuel') return system.source;
	return system.generators?.find((g) => g.id === bill.generatorId)?.source;
}

export function isDelivery(system: HeatingSystem, bill: HeatingBill) {
	const source = billSource(system, bill);
	return bill.role === 'fuel' && !!source && usesStock(source);
}

function validSplit(split: BillSplit) {
	return (
		split &&
		typeof split === 'object' &&
		typeof split.meterId === 'string' &&
		split.meterId.length <= 100 &&
		typeof split.fixed === 'string' &&
		split.fixed.length <= 100 &&
		(split.energyKwh === undefined ||
			(typeof split.energyKwh === 'string' && split.energyKwh.length <= 100)) &&
		['kWh', 'm³'].includes(split.unit) &&
		split.readings &&
		typeof split.readings === 'object' &&
		!Array.isArray(split.readings) &&
		Object.entries(split.readings).every(
			([day, value]) => isIsoDate(day) && typeof value === 'string' && value.length <= 100
		)
	);
}

/** Check the shape of the submitted form and of restored JSON before using it. */
export function readHeating(raw: string | null, style: AmountInput = 'comma'): HeatingSystem[] {
	if (raw === null) return [];
	const invalid = 'Die Angaben zur Heizanlage sind unvollständig. Bitte prüfe die Eingaben.';
	requireValue(typeof raw === 'string' && raw.length <= 100000, invalid);
	let systems: unknown;
	try {
		systems = JSON.parse(raw);
	} catch {
		throw new HeatingError(invalid);
	}
	const fields = (value: unknown, keys: string[]) =>
		value !== null &&
		typeof value === 'object' &&
		keys.every((key) => {
			const field = (value as Record<string, unknown>)[key];
			return typeof field === 'string' && field.length <= 300;
		});
	requireValue(Array.isArray(systems) && systems.length <= 50, invalid);
	// A draft can be reopened by a user with a different input preference. Keep
	// the decimal comma explicit, and leave invalid input for the field checks.
	const euros = (text: string) => {
		const amount = parseAmount(text, style);
		return amount === undefined ? text : formatCentsPlain(amount);
	};
	for (const system of systems as HeatingSystem[]) {
		requireValue(
			fields(system, [
				'name',
				'circleId',
				'start',
				'end',
				'heatKey',
				'waterKey',
				'totalKwh',
				'waterKwh',
				'volume',
				'temperature',
				'reason',
				'source',
				'method',
				'meterId',
				'heatingValue',
				'closing'
			]) &&
				Object.hasOwn(heatSources, system.source) &&
				(system.hybridBasis === undefined || fields(system, ['hybridBasis'])) &&
				(system.generators === undefined ||
					(Array.isArray(system.generators) &&
						system.generators.length <= 50 &&
						system.generators.every(
							(g) =>
								fields(g, ['id', 'name', 'source', 'meterId', 'kwh']) &&
								Object.hasOwn(heatSources, g.source) &&
								(g.source as string) !== 'hybrid'
						))) &&
				['none', 'meter', 'volume', 'area'].includes(system.method) &&
				Array.isArray(system.opening) &&
				system.opening.every((lot) => fields(lot, ['quantity', 'cost', 'co2Kg', 'co2Cost'])) &&
				Array.isArray(system.bills) &&
				system.bills.every(
					(bill) =>
						fields(bill, ['itemId', 'role', 'date', 'quantity']) &&
						(bill.split === undefined || validSplit(bill.split)) &&
						[bill.electricityKwh, bill.powerKwh, bill.powerMeterId, bill.generatorId].every(
							(field) => field === undefined || (typeof field === 'string' && field.length <= 100)
						) &&
						Object.hasOwn(heatingRoles, bill.role)
				),
			invalid
		);
		for (const lot of system.opening) {
			lot.cost = euros(lot.cost);
			lot.co2Cost = euros(lot.co2Cost);
		}
		for (const bill of system.bills) {
			if (bill.split) bill.split.fixed = euros(bill.split.fixed);
		}
	}
	return systems as HeatingSystem[];
}

export function quantity(text: string, label: string, zero = false): number {
	const raw = text.trim();
	// German thousands separators as in money inputs, including 2.500 kWh.
	const grouped = /^[1-9]\d{0,2}(\.\d{3})+(,\d{1,3})?$/.test(raw);
	const value = parseDecimal(grouped ? raw.replaceAll('.', '') : raw);
	requireValue(
		(grouped || /^\d+([,.]\d{1,3})?$/.test(raw)) &&
			value !== null &&
			value <= 1e9 &&
			(zero ? value >= 0 : value > 0),
		`Bitte prüfe „${label}“. Gib eine ${zero ? 'nicht negative' : 'positive'} Zahl mit höchstens drei Nachkommastellen ein.`
	);
	return value;
}

export function cents(text: string): number {
	const value = parseCents(text);
	requireValue(
		value !== undefined && value >= 0 && value <= 1e12,
		'Bitte prüfe die Eurobeträge des Anfangsbestands.'
	);
	return value;
}

export function heatingKeys(keys: StatementKey[], kind: 'heat' | 'hot_water') {
	return keys.filter(
		(key) =>
			key.kind === 'mixed' &&
			key.meterKind === kind &&
			key.consumptionPercent !== null &&
			key.consumptionPercent >= 50 &&
			key.consumptionPercent <= 70 &&
			(kind === 'heat' || !key.heatedArea)
	);
}

export function heatingItems(input: HeatingInput) {
	const categoryIds = new Set(
		input.categories
			.filter((c) => c.allocable && (c.consumptionBased || c.betrkvItem === 11))
			.map((c) => c.id)
	);
	const keyIds = new Set(input.keys.filter((k) => k.kind !== 'direct').map((k) => k.id));
	return input.items.filter(
		(item) =>
			item.allocable &&
			categoryIds.has(item.categoryId) &&
			keyIds.has(item.allocationKeyId) &&
			!item.association &&
			!item.unitAmounts.length
	);
}

export function systemMeters(input: HeatingInput) {
	return input.meters.filter(
		(m) =>
			!m.unitId &&
			(((m.kind === 'heat' || m.kind === 'electricity' || m.kind === 'gas') &&
				m.unit.toLowerCase() === 'kwh') ||
				(m.kind === 'gas' && ['m³', 'm3'].includes(m.unit.toLowerCase())))
	);
}

export function measuredKwh(
	input: HeatingInput,
	range: DateRange,
	id: string,
	kind: 'heat' | 'electricity',
	label = kind === 'heat' ? 'Wärmezähler für Warmwasser' : 'Stromzähler für die Heizung'
) {
	const meter = systemMeters(input).find((m) => m.kind === kind && m.id === id);
	requireValue(
		meter &&
			(!meter.installedAt || meter.installedAt <= range.start) &&
			(!meter.removedAt || meter.removedAt >= range.end),
		`Wähle einen ${label} für den gesamten Zeitraum.`
	);
	// A continuing meter closes one plant period at the same reading that opens the next.
	const end = range.end < input.period.end ? addDays(range.end, 1) : range.end;
	const used = meterConsumption(meter, range.start, end);
	requireValue(
		!used.missing &&
			!used.estimated &&
			used.exact &&
			used.value > 0 &&
			!readingsDecrease(meter, range.start, end),
		`Prüfe die Ablesungen am ${label} zu Beginn und Ende des Zeitraums.`
	);
	return { value: used.value, serial: meter.serialNumber ?? '' };
}

export function matchesFuel(source: HeatingSystem['source'], fuel: StatementItem['fuel']) {
	if (!fuel) return true;
	switch (source) {
		case 'gas':
		case 'oil':
			return fuel === source;
		case 'pump':
		case 'pellets':
			return fuel === 'other';
		case 'district':
			return fuel === 'district_heating';
		case 'boiler':
			return fuel !== 'district_heating';
		case 'hybrid':
			return false;
	}
}
