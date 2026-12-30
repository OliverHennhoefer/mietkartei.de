import {
	addDays,
	addMonths,
	daysInclusive,
	formatDate,
	isIsoDate,
	overlap,
	type DateRange
} from '../dates';
import { formatNumber, parseDecimal } from '../format';
import {
	formatCents,
	formatCentsPlain,
	parseAmount,
	parseCents,
	proRata,
	type AmountInput
} from '../money';
import {
	enCents,
	enDate,
	enEnergy,
	enHeatSources,
	wording,
	type Wording
} from './statement-calculations';
import { meterConsumption, readingsDecrease } from './consumption';
import type { StatementInput, StatementItem, StatementKey } from './statement';

// One system serves one billing circle for the entire statement period (mid-year boiler changeover
// and hybrid plants follow in a separate extension without schema changes). Receipts stay intact
// for payments, taxes and inspection. Only the statement uses the consumed part of a delivery and
// the two different allocation keys of a connected system.
export const heatSources = {
	boiler: 'Heizkessel mit Abrechnung in kWh',
	gas: 'Erdgas mit Brennwertabrechnung',
	oil: 'Heizöl mit Tank',
	pellets: 'Holzpellets mit Lager',
	district: 'Gewerbliche Wärmelieferung',
	pump: 'Monovalente Wärmepumpe'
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
};

// Keep separate lots across the turn of the year. Combining their unit prices would break FIFO.
export type FuelStock = { quantity: string; cost: string; co2Kg: string; co2Cost: string };

export type HeatingSystem = {
	name: string;
	circleId: string;
	source: keyof typeof heatSources;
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

export type HeatingReport = {
	name: string;
	circleId: string;
	source: HeatingSystem['source'];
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
};

export type HeatingResult = {
	items: StatementItem[];
	shares: Map<string, HeatingShare>;
	reports: HeatingReport[];
	/** Kept outside the German property report. Only the supplied leases get these notes. */
	translatedNotes: Map<HeatingReport, string[]>;
};

export class HeatingError extends Error {}

function requireValue(test: unknown, message: string): asserts test {
	if (!test) throw new HeatingError(message);
}

export function usesStock(source: HeatingSystem['source']) {
	return source === 'oil' || source === 'pellets';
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
				['none', 'meter', 'volume', 'area'].includes(system.method) &&
				Array.isArray(system.opening) &&
				system.opening.every((lot) => fields(lot, ['quantity', 'cost', 'co2Kg', 'co2Cost'])) &&
				Array.isArray(system.bills) &&
				system.bills.every(
					(bill) =>
						fields(bill, ['itemId', 'role', 'date', 'quantity']) &&
						[bill.electricityKwh, bill.powerKwh, bill.powerMeterId].every(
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
	}
	return systems as HeatingSystem[];
}

function quantity(text: string, label: string, zero = false): number {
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

function cents(text: string): number {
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
			!m.unitId && (m.kind === 'heat' || m.kind === 'electricity') && m.unit.toLowerCase() === 'kwh'
	);
}

function measuredKwh(
	input: HeatingInput,
	range: DateRange,
	id: string,
	kind: 'heat' | 'electricity'
) {
	const meter = systemMeters(input).find((m) => m.kind === kind && m.id === id);
	const label = kind === 'heat' ? 'Wärmezähler für Warmwasser' : 'Stromzähler für die Heizung';
	requireValue(
		meter &&
			(!meter.installedAt || meter.installedAt <= range.start) &&
			(!meter.removedAt || meter.removedAt >= range.end),
		`Wähle einen ${label} für den gesamten Zeitraum.`
	);
	const used = meterConsumption(meter, range.start, range.end);
	requireValue(
		!used.missing &&
			!used.estimated &&
			used.exact &&
			used.value > 0 &&
			!readingsDecrease(meter, range.start, range.end),
		`Prüfe die Ablesungen am ${label} zu Beginn und Ende des Zeitraums.`
	);
	return { value: used.value, serial: meter.serialNumber ?? '' };
}

function waterEnergy(
	system: HeatingSystem,
	input: HeatingInput,
	area: number,
	explain: (note: Wording) => void
) {
	if (system.method === 'none') return 0;
	if (system.method === 'meter') {
		if (!system.meterId) {
			const q = quantity(system.waterKwh, 'Wärme für Warmwasser');
			explain(
				wording(
					`Wärmezähler für Warmwasser (§ 9 Abs. 2 HeizkostenV) · ${formatNumber(q, 3)} kWh.`,
					`Heat meter for hot water (§ 9 (2) HeizkostenV) · ${enEnergy(q)} kWh.`
				)
			);
			return q;
		}
		const used = measuredKwh(input, input.period, system.meterId, 'heat');
		explain(
			wording(
				`Wärmezähler ${used.serial} für Warmwasser (§ 9 Abs. 2 HeizkostenV) · ${formatNumber(used.value, 3)} kWh.`,
				`Heat meter ${used.serial} for hot water (§ 9 (2) HeizkostenV) · ${enEnergy(used.value)} kWh.`
			)
		);
		return used.value;
	}
	requireValue(
		system.reason.trim(),
		'Bitte begründe, warum die Messung für Warmwasser nicht möglich oder unzumutbar aufwendig ist.'
	);
	let q: number;
	let formula: string;
	let formulaEn: string;
	if (system.method === 'volume') {
		const v = quantity(system.volume, 'Gemessenes Warmwasservolumen');
		const t = quantity(system.temperature, 'Warmwassertemperatur');
		requireValue(
			t > 10 && t <= 100,
			'Die mittlere Warmwassertemperatur muss über 10 und höchstens 100 °C betragen.'
		);
		q = 2.5 * v * (t - 10);
		formulaEn = `2.5 × ${enEnergy(v)} m³ × (${enEnergy(t)} − 10)`;
		formula = `2,5 × ${formatNumber(v, 3)} m³ × (${formatNumber(t, 3)} − 10)`;
	} else {
		requireValue(
			area > 0,
			'Die Flächenformel braucht die Wohn- oder Nutzfläche aller versorgten Einheiten.'
		);
		q = 32 * area;
		formulaEn = `32 × ${enEnergy(area)} m²`;
		formula = `32 × ${formatNumber(area, 3)} m²`;
		const yearDays = daysInclusive(
			input.period.start,
			addDays(addMonths(input.period.start, 12), -1)
		);
		const days = daysInclusive(input.period.start, input.period.end);
		if (days !== yearDays) {
			q *= days / yearDays;
			formula += ` × ${days}/${yearDays} Tage`;
			formulaEn += ` × ${days}/${yearDays} days`;
		}
	}
	// § 9 (2) applies these corrections to the two formulas, never to a meter reading.
	if (system.source === 'gas') {
		q *= 1.11;
		formula += ' × 1,11';
		formulaEn += ' × 1.11';
	}
	if (system.source === 'district') {
		q /= 1.15;
		formula += ' ÷ 1,15';
		formulaEn += ' ÷ 1.15';
	}
	if (system.source === 'pump') {
		q *= 0.3;
		formula += ' × 0,30';
		formulaEn += ' × 0.30';
	}
	const energyUnit = system.source === 'pump' ? 'kWh Strom' : 'kWh';
	explain(
		wording(
			`Ersatzberechnung für Warmwasser (§ 9 Abs. 2 HeizkostenV) · ${formula} = ${formatNumber(q, 3)} ${energyUnit}. ${system.reason.trim()}`,
			`Alternative calculation for hot water (§ 9 (2) HeizkostenV) · ${formulaEn} = ${enEnergy(q)} ${energyUnit === 'kWh' ? 'kWh' : 'kWh of electricity'}. ${system.reason.trim()}`
		)
	);
	return q;
}

function matchesFuel(source: HeatingSystem['source'], fuel: StatementItem['fuel']) {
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
	}
}

/** Move only the metered fraction of a shared lighting receipt to Betriebsstrom. The rest keeps
 * the original lighting key, receipt and service dates without copying a tax certificate. */
function splitLightingPower(
	input: HeatingInput,
	original: StatementItem,
	bill: HeatingBill,
	useMeter: (id: string, range: DateRange) => void
) {
	requireValue(
		bill.role === 'power' && !original.fuel && !original.taxRelief && original.amount > 0,
		'Verwende für die Stromaufteilung einen Beleuchtungsbeleg ohne Arbeitskosten und eine umlagefähige Heizkostenart.'
	);
	const total = quantity(bill.electricityKwh ?? '', 'Stromverbrauch laut Rechnung');
	const range = { start: original.periodStart, end: original.periodEnd };
	if (bill.powerMeterId) useMeter(bill.powerMeterId, range);
	const power = bill.powerMeterId
		? measuredKwh(input, range, bill.powerMeterId, 'electricity').value
		: quantity(bill.powerKwh ?? '', 'Betriebsstrom');
	requireValue(
		power < total,
		'Der Betriebsstrom muss unter dem Gesamtverbrauch liegen. Erfasse reinen Betriebsstrom als Heizkostenbeleg.'
	);
	const amount = proRata(original.amount, power, total);
	const rest = original.amount - amount;
	return {
		rest: { ...original, amount: rest },
		powerItem: {
			...original,
			id: `power-${original.id}`,
			description: `Betriebsstrom · ${original.description}`,
			amount
		},
		note: wording(
			`Betriebsstrom · ${original.description} · ${formatNumber(power, 3)} von ${formatNumber(total, 3)} kWh ergeben ${formatCents(amount)} von ${formatCents(original.amount)}. Für Beleuchtung bleiben ${formatCents(rest)}.`,
			`Operating electricity · ${original.description} · ${enEnergy(power)} of ${enEnergy(total)} kWh account for ${enCents(amount)} of ${enCents(original.amount)}. The remaining ${enCents(rest)} is for lighting.`
		)
	};
}

type Lot = { item: StatementItem; quantity: number; date?: string };

/** Use thousandths of a litre/kg. Subtract the rounded cost of consumption from each lot so
 * both the receipt and its CO₂ cost reconcile to the cent, including partial deliveries. */
function consumeStock(
	system: HeatingSystem,
	lots: Lot[],
	report: HeatingReport,
	explain: (note: Wording) => void
) {
	const unit = system.source === 'oil' ? 'l' : 'kg';
	const hi = quantity(system.heatingValue, 'Heizwert');
	const available = lots.reduce((sum, lot) => sum + lot.quantity, 0);
	const closing = Math.round(quantity(system.closing, 'Endbestand', true) * 1000);
	requireValue(
		closing < available,
		'Der Endbestand muss kleiner als Anfangsbestand und Lieferungen zusammen sein.'
	);
	let left = available - closing;
	report.totalKwh = (left * hi) / 1000;
	explain(
		wording(
			`Brennstoff nach FIFO · (${formatNumber(available / 1000, 3)} − ${formatNumber(closing / 1000, 3)}) ${unit} × ${formatNumber(hi, 3)} kWh/${unit} = ${formatNumber(report.totalKwh, 3)} kWh.`,
			`Fuel used (FIFO) · (${enEnergy(available / 1000)} − ${enEnergy(closing / 1000)}) ${unit} × ${enEnergy(hi)} kWh/${unit} = ${enEnergy(report.totalKwh)} kWh.`
		)
	);
	for (const { item, quantity, date } of lots) {
		const used = Math.min(left, quantity);
		left -= used;
		const amount = proRata(item.amount, used, quantity);
		const kg =
			item.co2Kg === null ? null : proRata(Math.round(item.co2Kg * 1000), used, quantity) / 1000;
		const co2 = item.co2Cost === null ? null : proRata(item.co2Cost, used, quantity);
		explain(
			wording(
				`${item.description}${date ? ' · ' + formatDate(date) : ''} · ${formatNumber(used / 1000, 3)} von ${formatNumber(quantity / 1000, 3)} ${unit} verbraucht, ${formatCents(amount)} von ${formatCents(item.amount)}.`,
				`${item.description}${date ? ' · ' + enDate(date) : ''} · ${enEnergy(used / 1000)} of ${enEnergy(quantity / 1000)} ${unit} used, ${enCents(amount)} of ${enCents(item.amount)}.`
			)
		);
		if (used < quantity)
			report.closing.push({
				quantity: String((quantity - used) / 1000).replace('.', ','),
				cost: formatCentsPlain(item.amount - amount),
				co2Kg:
					kg === null ? '' : String(Math.round((item.co2Kg! - kg) * 1000) / 1000).replace('.', ','),
				co2Cost: co2 === null ? '' : formatCentsPlain(item.co2Cost! - co2)
			});
		item.amount = amount;
		item.fuelKwh = (used * hi) / 1000;
		item.co2Kg = kg;
		item.co2Cost = co2;
	}
	return hi;
}

/** Prepare copies for the annual CO₂ tier and the subsequent allocation. A missing or
 * reclassified receipt must stop approval even when it disappeared after saving the draft. */
export function prepareHeating(input: HeatingInput, systems: HeatingSystem[]): HeatingResult {
	const result: HeatingResult = {
		items: input.items.slice(),
		shares: new Map(),
		reports: [],
		translatedNotes: new Map()
	};
	if (!systems.length) return result;
	const { start, end } = input.period;
	const available = new Map(heatingItems(input).map((item) => [item.id, item]));
	const served = new Set<string>();
	const replacements = new Map<string, StatementItem>();
	const meterUses = new Map<string, DateRange[]>();
	function useMeter(id: string, range: DateRange) {
		const uses = meterUses.get(id) ?? [];
		requireValue(
			!uses.some((other) => overlap(other, range)),
			'Dieser Zähler wird im selben Zeitraum bereits verwendet.'
		);
		uses.push(range);
		meterUses.set(id, uses);
	}
	for (const [index, system] of systems.entries()) {
		const { source, circleId } = system;
		const name = system.name.trim();
		requireValue(
			name && name.length <= 80,
			'Bitte gib der Anlage einen Namen mit höchstens 80 Zeichen.'
		);
		const circle = input.circles.find((c) => c.id === circleId);
		requireValue(!circleId || circle, `Der Abrechnungskreis von „${name}“ fehlt.`);
		const units = input.units.filter(
			(unit) => unit.kind !== 'parking' && (!circle || circle.unitIds.includes(unit.id))
		);
		requireValue(units.length, `„${name}“ versorgt keine Einheiten.`);
		for (const unit of units) {
			requireValue(
				!served.has(unit.id),
				`Zwei Anlagen versorgen „${unit.name}“ zur gleichen Zeit. Prüfe den Abrechnungskreis.`
			);
			served.add(unit.id);
		}
		if (system.method === 'meter' && system.meterId) useMeter(system.meterId, input.period);
		const heatKey = heatingKeys(input.keys, 'heat').find((k) => k.id === system.heatKey);
		const waterKey =
			system.method === 'none'
				? undefined
				: heatingKeys(input.keys, 'hot_water').find((k) => k.id === system.waterKey);
		requireValue(
			heatKey && (system.method === 'none' || waterKey),
			'Wähle für Heizung und gegebenenfalls Warmwasser je einen passenden Schlüssel mit 50 bis 70 % Verbrauch.'
		);
		const explanation: string[] = [];
		const translated: string[] = [];
		const explain = (note: Wording) => {
			explanation.push(note.de);
			translated.push(note.en);
		};
		explain(
			wording(
				`${name} · ${circle?.name ?? 'Gesamtes Objekt'} · ${formatDate(start)} bis ${formatDate(end)} · ${heatSources[source]}.`,
				`${name} · ${circle?.name ?? 'Entire property'} · ${enDate(start)} to ${enDate(end)} · ${enHeatSources[source]}.`
			)
		);
		const report: HeatingReport = {
			name,
			source,
			circleId,
			explanation,
			closing: [],
			totalKwh: 0,
			waterKwh: 0,
			heat: 0,
			water: 0
		};
		result.reports.push(report);
		result.translatedNotes.set(report, translated);
		const lots: Lot[] = [];
		const stock = usesStock(source);
		const stockFuel = source === 'oil' ? 'oil' : 'other';
		const base = {
			billingCircleId: circleId || null,
			periodStart: start,
			periodEnd: end,
			allocationKeyId: heatKey.id
		};
		const systemCategory = input.categories.find(
			(c) => c.betrkvItem === (waterKey ? 6 : 4) && c.allocable && c.consumptionBased
		);
		if (stock && system.opening.length) {
			requireValue(
				systemCategory,
				'Für den Anfangsbestand fehlt die passende Kostenart für Heizung bzw. verbundene Anlagen.'
			);
			for (const [i, lot] of system.opening.entries()) {
				const amount = cents(lot.cost);
				const co2Kg = lot.co2Kg ? quantity(lot.co2Kg, 'CO₂ des Anfangsbestands', true) : null;
				const co2Cost = lot.co2Cost ? cents(lot.co2Cost) : null;
				requireValue(
					(co2Kg === null) === (co2Cost === null) && (co2Cost ?? 0) <= amount,
					'Gib beim Anfangsbestand CO₂-Menge und CO₂-Kosten gemeinsam an. Die CO₂-Kosten dürfen den Wert nicht übersteigen.'
				);
				const item: StatementItem = {
					...base,
					id: `opening-${index}-${i}`,
					description: `Anfangsbestand ${name} · ${i + 1}`,
					supplier: null,
					categoryId: systemCategory.id,
					allocable: true,
					amount,
					fuel: stockFuel,
					fuelKwh: null,
					co2Kg,
					co2Cost,
					unitAmounts: [],
					association: null
				};
				result.items.push(item);
				result.shares.set(item.id, { report, role: 'fuel', waterKey, opening: true });
				lots.push({ item, quantity: Math.round(quantity(lot.quantity, 'Anfangsbestand') * 1000) });
			}
		}
		const fuels: StatementItem[] = [];
		// Invoices from the same day follow their order on the form.
		for (const bill of [...system.bills].sort((a, b) => a.date.localeCompare(b.date))) {
			const original = available.get(bill.itemId);
			requireValue(
				original,
				`Wähle für „${name}“ einen vorhandenen, umlagefähigen Heizkostenbeleg ohne Direktbeträge oder WEG-Anteile.`
			);
			const description = original.description;
			requireValue(
				!replacements.has(original.id),
				`Der Beleg „${description}“ ist mehrfach zugeordnet.`
			);
			requireValue(
				(original.billingCircleId ?? '') === circleId,
				`„${description}“ gehört zu einem anderen Abrechnungskreis.`
			);
			const delivery = stock && bill.role === 'fuel';
			requireValue(
				original.periodStart >= start && original.periodEnd <= end,
				delivery
					? `Der Belegzeitraum von „${description}“ reicht über die Abrechnung hinaus. Trage im Beleg als Beginn und Ende den Liefertag ein, damit die Lieferung nur einmal zählt.`
					: `„${description}“ reicht über den Abrechnungszeitraum hinaus. Trenne die Kosten an der Abrechnungsgrenze.`
			);
			const category = input.categories.find((c) => c.id === original.categoryId)!;
			if (category.betrkvItem === 11) {
				requireValue(
					systemCategory,
					'Verwende für die Stromaufteilung einen Beleuchtungsbeleg ohne Arbeitskosten und eine umlagefähige Heizkostenart.'
				);
				const split = splitLightingPower(input, original, bill, useMeter);
				replacements.set(original.id, split.rest);
				result.items.push({ ...split.powerItem, ...base, categoryId: systemCategory.id });
				result.shares.set(split.powerItem.id, {
					report,
					role: 'power',
					waterKey,
					receiptId: original.id
				});
				explain(split.note);
				continue;
			}
			requireValue(
				waterKey ||
					(bill.role !== 'water' && category.betrkvItem !== 6 && category.betrkvItem !== 5),
				`„${description}“ benötigt die Warmwasseraufteilung.`
			);
			requireValue(
				bill.role === 'fuel' || !original.fuel,
				`Ordne „${description}“ als Brennstoff oder Wärme zu.`
			);
			requireValue(
				category.betrkvItem !== 5 || bill.role === 'water',
				`Wähle für den Warmwasserbeleg „${description}“ die Verwendung „Nur Warmwasser“.`
			);
			requireValue(
				matchesFuel(source, original.fuel),
				`Der Brennstoff von „${description}“ passt nicht zur Wärmeerzeugung von „${name}“.`
			);
			requireValue(
				original.co2Cost === null || (original.co2Cost >= 0 && original.co2Cost <= original.amount),
				`Prüfe die CO₂-Kosten auf „${description}“. Sie dürfen den Rechnungsbetrag nicht überschreiten.`
			);
			const item = { ...original, ...base };
			replacements.set(item.id, item);
			result.shares.set(item.id, { report, role: bill.role, waterKey });
			if (bill.role === 'power')
				explain(
					wording(
						`Betriebsstrom · ${description} · ${formatCents(item.amount)}.`,
						`Operating electricity · ${description} · ${enCents(item.amount)}.`
					)
				);
			if (bill.role !== 'fuel') continue;
			fuels.push(item);
			if (delivery) {
				requireValue(
					isIsoDate(bill.date) &&
						bill.date >= original.periodStart &&
						bill.date <= original.periodEnd,
					`Prüfe das Lieferdatum von „${description}“. Es muss im Belegzeitraum liegen.`
				);
				requireValue(
					item.amount > 0 && !item.taxRelief,
					`„${description}“ muss eine passende Brennstofflieferung mit positivem Betrag ohne Arbeitskosten sein.`
				);
				lots.push({
					item,
					date: bill.date,
					quantity: Math.round(quantity(bill.quantity, `Liefermenge für ${description}`) * 1000)
				});
			}
		}
		requireValue(
			fuels.length || lots.length,
			`Ordne „${name}“ eine Brennstoff- oder Wärmerechnung zu oder erfasse einen Anfangsbestand.`
		);
		const heatingValue = stock ? consumeStock(system, lots, report, explain) : undefined;
		if (!stock && waterKey) {
			// A heat pump with a hot-water heat meter needs thermal output, not electrical input.
			// § 9 Abs. 2 S. 6 Nr. 3 substitute formulas (× 0,30) apply to the electrical input instead.
			const pumpThermal = source === 'pump' && system.method === 'meter';
			const fromBills = !pumpThermal && fuels.every((item) => (item.fuelKwh ?? 0) > 0);
			const billTotal = fromBills ? fuels.reduce((sum, item) => sum + item.fuelKwh!, 0) : 0;
			report.totalKwh = system.totalKwh.trim()
				? quantity(system.totalKwh, pumpThermal ? 'Abgegebene Wärme' : 'Gesamtverbrauch')
				: billTotal;
			requireValue(
				report.totalKwh > 0,
				pumpThermal
					? 'Ergänze die insgesamt abgegebene Wärmemenge der Wärmepumpe in kWh.'
					: 'Ergänze den Gesamtverbrauch in kWh.'
			);
		}
		if (waterKey) {
			const area = units.every((u) => u.floorArea)
				? units.reduce((sum, u) => sum + u.floorArea!, 0)
				: 0;
			report.waterKwh = waterEnergy(system, input, area, explain);
			requireValue(
				report.waterKwh < report.totalKwh,
				`Die Wärme für Warmwasser muss bei „${name}“ kleiner als der Gesamtverbrauch sein.`
			);
			if (heatingValue) {
				const unit = source === 'oil' ? 'l' : 'kg';
				explain(
					wording(
						`Brennstoff für Warmwasser (§ 9 Abs. 3 HeizkostenV) · ${formatNumber(report.waterKwh, 3)} kWh ÷ ${formatNumber(heatingValue, 3)} kWh/${unit} = ${formatNumber(report.waterKwh / heatingValue, 3)} ${unit}.`,
						`Fuel for hot water (§ 9 (3) HeizkostenV) · ${enEnergy(report.waterKwh)} kWh ÷ ${enEnergy(heatingValue)} kWh/${unit} = ${enEnergy(report.waterKwh / heatingValue)} ${unit}.`
					)
				);
			}
			const energyUnit = source === 'pump' && system.method !== 'meter' ? 'kWh Strom' : 'kWh';
			const englishUnit = energyUnit === 'kWh' ? 'kWh' : 'kWh of electricity';
			explain(
				wording(
					`Warmwasser ${formatNumber(report.waterKwh, 3)} von ${formatNumber(report.totalKwh, 3)} ${energyUnit} (${formatNumber((100 * report.waterKwh) / report.totalKwh, 3)} %), Heizung ${formatNumber(report.totalKwh - report.waterKwh, 3)} ${energyUnit}. Die Quote gilt nur für gemeinsame Kosten (§ 9 HeizkostenV).`,
					`Hot water ${enEnergy(report.waterKwh)} of ${enEnergy(report.totalKwh)} ${englishUnit} (${enEnergy((100 * report.waterKwh) / report.totalKwh)}%), space heating ${enEnergy(report.totalKwh - report.waterKwh)} ${englishUnit}. This ratio applies only to shared costs (§ 9 HeizkostenV).`
				)
			);
		}
	}
	result.items = result.items.map((item) => replacements.get(item.id) ?? item);
	return result;
}
