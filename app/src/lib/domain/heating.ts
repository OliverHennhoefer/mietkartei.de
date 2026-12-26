import {
	addDays,
	addMonths,
	daysInclusive,
	formatDate,
	isIsoDate,
	overlap,
	type DateRange
} from '../dates';
import { formatNumber } from '../format';
import { formatCents, formatCentsPlain, proRata } from '../money';
import type { StatementItem } from './statement';
import {
	billSource,
	isDelivery,
	stockSource,
	cents,
	heatingKeys,
	heatSources,
	matchesFuel,
	measuredKwh,
	quantity,
	requireValue,
	usesStock,
	type HeatingInput,
	type HeatingReport,
	type HeatingResult,
	type HeatingSystem
} from './heating-input';
import { planHeatingBills } from './heating-periods';

export {
	HeatingError,
	heatingItems,
	heatingKeys,
	heatingRoles,
	heatSources,
	readHeating,
	systemMeters,
	usesStock,
	type BillSplit,
	type HeatGenerator,
	type FuelStock,
	type HeatingBill,
	type HeatingInput,
	type HeatingReport,
	type HeatingResult,
	type HeatingShare,
	type HeatingSystem
} from './heating-input';

function waterEnergy(
	system: HeatingSystem,
	input: HeatingInput,
	area: number,
	explanation: string[]
) {
	if (system.method === 'none') return 0;
	if (system.method === 'meter') {
		if (!system.meterId) {
			const q = quantity(system.waterKwh, 'Wärme für Warmwasser');
			explanation.push(
				`Wärmezähler für Warmwasser (§ 9 Abs. 2 HeizkostenV) · ${formatNumber(q, 3)} kWh.`
			);
			return q;
		}
		const used = measuredKwh(input, system, system.meterId, 'heat');
		explanation.push(
			`Wärmezähler ${used.serial} für Warmwasser (§ 9 Abs. 2 HeizkostenV) · ${formatNumber(used.value, 3)} kWh.`
		);
		return used.value;
	}
	requireValue(
		system.reason.trim(),
		'Bitte begründe, warum die Messung für Warmwasser nicht möglich oder unzumutbar aufwendig ist.'
	);
	let q: number;
	let formula: string;
	if (system.method === 'volume') {
		const v = quantity(system.volume, 'Gemessenes Warmwasservolumen');
		const t = quantity(system.temperature, 'Warmwassertemperatur');
		requireValue(
			t > 10 && t <= 100,
			'Die mittlere Warmwassertemperatur muss über 10 und höchstens 100 °C betragen.'
		);
		q = 2.5 * v * (t - 10);
		formula = `2,5 × ${formatNumber(v, 3)} m³ × (${formatNumber(t, 3)} − 10)`;
	} else {
		requireValue(
			area > 0,
			'Die Flächenformel braucht die Wohn- oder Nutzfläche aller versorgten Einheiten.'
		);
		q = 32 * area;
		formula = `32 × ${formatNumber(area, 3)} m²`;
		// All phases use the same reference year, including a leap day. Never
		// apply the full annual allowance to both sides of a boiler replacement.
		const yearDays = daysInclusive(
			input.period.start,
			addDays(addMonths(input.period.start, 12), -1)
		);
		const days = daysInclusive(system.start, system.end);
		if (days !== yearDays) {
			q *= days / yearDays;
			formula += ` × ${days}/${yearDays} Tage`;
		}
	}
	// § 9 (2) applies these corrections to the two formulas, never to a meter reading.
	if (system.source === 'gas') {
		q *= 1.11;
		formula += ' × 1,11';
	}
	if (system.source === 'district') {
		q /= 1.15;
		formula += ' ÷ 1,15';
	}
	if (system.source === 'pump') {
		q *= 0.3;
		formula += ' × 0,30';
	}
	explanation.push(
		`Ersatzberechnung für Warmwasser (§ 9 Abs. 2 HeizkostenV) · ${formula} = ${formatNumber(q, 3)} kWh. ${system.reason.trim()}`
	);
	return q;
}

/** One common circuit receives the measured thermal output of each generator.
 * Fuel input and a heat pump's electrical input are not comparable heat quantities. */
function hybridEnergy(
	input: HeatingInput,
	system: HeatingSystem,
	notes: string[],
	useMeter: (id: string, range: DateRange) => void
) {
	const generators = system.generators ?? [];
	requireValue(generators.length >= 2, 'Eine Hybridanlage braucht mindestens zwei Wärmeerzeuger.');
	requireValue(
		generators.filter((g) => usesStock(g.source)).length <= 1,
		'Pro Hybridanlage ist ein Brennstofflager möglich.'
	);
	const names = new Set<string>();
	const ids = new Set<string>();
	let total = 0;
	for (const generator of generators) {
		const name = generator.name.trim();
		requireValue(
			generator.id && !ids.has(generator.id) && name && name.length <= 80 && !names.has(name),
			'Gib jedem Wärmeerzeuger einen eigenen Namen mit höchstens 80 Zeichen.'
		);
		names.add(name);
		ids.add(generator.id);
		if (generator.meterId) useMeter(generator.meterId, system);
		const reading = generator.meterId
			? measuredKwh(input, system, generator.meterId, 'heat', 'Wärmezähler für ' + name)
			: undefined;
		const kwh = reading?.value ?? quantity(generator.kwh, 'Abgegebene Wärme von ' + name);
		total += kwh;
		const label = generator.source === 'pump' ? 'Wärmepumpe' : heatSources[generator.source];
		notes.push(
			`${name} · ${label}${reading?.serial ? ' · Zähler ' + reading.serial : ''} · ${formatNumber(kwh, 3)} kWh abgegebene Wärme.`
		);
	}
	notes.push(`Gemeinsamer Heizkreis · insgesamt ${formatNumber(total, 3)} kWh abgegebene Wärme.`);
	if (system.method !== 'none') {
		requireValue(
			system.hybridBasis && system.hybridBasis.trim(),
			'Ergänze die technische Grundlage für die Warmwasseraufteilung der Hybridanlage.'
		);
		notes.push(
			`Aufteilung nach abgegebener Wärme (§ 9 Abs. 1 HeizkostenV) · ${system.hybridBasis.trim()}`
		);
	}
	return total;
}

type Lot = { item: StatementItem; quantity: number; date?: string };

/** Use thousandths of a litre/kg. Subtract the rounded cost of consumption from each lot so
 * both the receipt and its CO₂ cost reconcile to the cent, including partial deliveries. */
function consumeStock(system: HeatingSystem, lots: Lot[], report: HeatingReport) {
	const unit = stockSource(system) === 'oil' ? 'l' : 'kg';
	const hi = quantity(system.heatingValue, 'Heizwert');
	const available = lots.reduce((sum, lot) => sum + lot.quantity, 0);
	const closing = Math.round(quantity(system.closing, 'Endbestand', true) * 1000);
	requireValue(
		closing < available,
		'Der Endbestand muss kleiner als Anfangsbestand und Lieferungen zusammen sein.'
	);
	let left = available - closing;
	report.totalKwh = (left * hi) / 1000;
	report.explanation.push(
		`Brennstoff nach FIFO · (${formatNumber(available / 1000, 3)} − ${formatNumber(closing / 1000, 3)}) ${unit} × ${formatNumber(hi, 3)} kWh/${unit} = ${formatNumber(report.totalKwh, 3)} kWh.`
	);
	for (const { item, quantity, date } of lots) {
		const used = Math.min(left, quantity);
		left -= used;
		const amount = proRata(item.amount, used, quantity);
		const kg =
			item.co2Kg === null ? null : proRata(Math.round(item.co2Kg * 1000), used, quantity) / 1000;
		const co2 = item.co2Cost === null ? null : proRata(item.co2Cost, used, quantity);
		report.explanation.push(
			`${item.description}${date ? ' · ' + formatDate(date) : ''} · ${formatNumber(used / 1000, 3)} von ${formatNumber(quantity / 1000, 3)} ${unit} verbraucht, ${formatCents(amount)} von ${formatCents(item.amount)}.`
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
	const result: HeatingResult = { items: input.items.slice(), shares: new Map(), reports: [] };
	if (!systems.length) return result;

	const served = new Map<string, HeatingSystem[]>();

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
	const { bySystem, replacements } = planHeatingBills(input, systems, useMeter);
	for (const [index, system] of systems.entries()) {
		const { start, end, source, circleId } = system;
		const name = system.name.trim();
		requireValue(
			name && name.length <= 80,
			'Bitte gib der Anlage einen Namen mit höchstens 80 Zeichen.'
		);
		requireValue(
			isIsoDate(start) &&
				isIsoDate(end) &&
				start < end &&
				start >= input.period.start &&
				end <= input.period.end,
			`Prüfe den Zeitraum von „${name}“. Er muss innerhalb der Abrechnung liegen.`
		);
		const circle = input.circles.find((c) => c.id === circleId);
		requireValue(!circleId || circle, `Der Abrechnungskreis von „${name}“ fehlt.`);
		const units = input.units.filter(
			(unit) => unit.kind !== 'parking' && (!circle || circle.unitIds.includes(unit.id))
		);
		requireValue(units.length, `„${name}“ versorgt keine Einheiten.`);
		for (const unit of units) {
			const phases = served.get(unit.id) ?? [];
			requireValue(
				!phases.some((other) => overlap(other, system)),
				`Zwei Anlagen versorgen „${unit.name}“ zur gleichen Zeit. Prüfe Abrechnungskreis und Wechseltermin.`
			);
			phases.push(system);
			served.set(unit.id, phases);
		}
		if (system.method === 'meter' && system.meterId) useMeter(system.meterId, system);
		const heatKey = heatingKeys(input.keys, 'heat').find((k) => k.id === system.heatKey);
		const waterKey =
			system.method === 'none'
				? undefined
				: heatingKeys(input.keys, 'hot_water').find((k) => k.id === system.waterKey);
		requireValue(
			heatKey && (system.method === 'none' || waterKey),
			'Wähle für Heizung und gegebenenfalls Warmwasser je einen passenden Schlüssel mit 50 bis 70 % Verbrauch.'
		);
		const explanation = [
			`${name} · ${circle?.name ?? 'Gesamtes Objekt'} · ${formatDate(start)} bis ${formatDate(end)} · ${heatSources[source]}.`
		];
		const report: HeatingReport = {
			name,
			start,
			end,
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
		const lots: Lot[] = [];
		const stock = stockSource(system);
		if (stock) report.stock = stock;
		const stockFuel = stock === 'oil' ? 'oil' : 'other';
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
				result.shares.set(item.id, { report, role: 'fuel', waterKey, opening: true, stock: true });
				lots.push({ item, quantity: Math.round(quantity(lot.quantity, 'Anfangsbestand') * 1000) });
			}
		}
		const fuels: StatementItem[] = [];
		// Invoices from the same day follow their order on the form.
		const assigned = bySystem.get(system)!;
		for (const { bill, item: original, receiptId, split, explanation: notes } of assigned.sort(
			(a, b) => a.bill.date.localeCompare(b.bill.date)
		)) {
			const description = original.description;
			const category = input.categories.find((c) => c.id === original.categoryId)!;
			explanation.push(...notes);
			if (category.betrkvItem === 11) {
				requireValue(systemCategory, 'Für Betriebsstrom fehlt die umlagefähige Heizkostenart.');
				const item = { ...original, ...base, categoryId: systemCategory.id };
				result.items.push(item);
				result.shares.set(item.id, { report, role: 'power', waterKey, receiptId, split });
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
			const generator = billSource(system, bill);
			requireValue(
				generator,
				'Wähle für „' + description + '“ einen Wärmeerzeuger der Hybridanlage.'
			);
			requireValue(
				matchesFuel(generator, original.fuel),
				`Der Brennstoff von „${description}“ passt nicht zur Wärmeerzeugung von „${name}“.`
			);
			requireValue(
				original.co2Cost === null || (original.co2Cost >= 0 && original.co2Cost <= original.amount),
				`Prüfe die CO₂-Kosten auf „${description}“. Sie dürfen den Rechnungsbetrag nicht überschreiten.`
			);
			const item = { ...original, ...base };
			if (receiptId) result.items.push(item);
			else replacements.set(item.id, item);
			const delivery = isDelivery(system, bill);
			result.shares.set(item.id, {
				report,
				role: bill.role,
				waterKey,
				receiptId,
				split,
				stock: delivery
			});
			if (bill.role === 'power')
				explanation.push(`Betriebsstrom · ${description} · ${formatCents(item.amount)}.`);
			if (bill.role !== 'fuel') continue;
			fuels.push(item);
			if (source === 'hybrid') {
				const name = system.generators!.find((g) => g.id === bill.generatorId)!.name;
				explanation.push(name + ' · ' + description + ' · ' + formatCents(item.amount) + '.');
			}
			if (delivery) {
				// FIFO values the entire delivery once. A receipt crossing a statement
				// boundary would also be prorated as a regular cost in the other period.
				requireValue(
					original.periodStart >= input.period.start && original.periodEnd <= input.period.end,
					`Der Belegzeitraum von „${description}“ reicht über die Abrechnung hinaus. Trage im Beleg als Beginn und Ende den Liefertag ein, damit die Lieferung nur einmal zählt.`
				);
				requireValue(
					isIsoDate(bill.date) &&
						bill.date >= start &&
						bill.date <= end &&
						bill.date >= original.periodStart &&
						bill.date <= original.periodEnd,
					`Prüfe das Lieferdatum von „${description}“. Es muss im Zeitraum von Beleg und Anlage liegen.`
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
		const heatingValue = stock ? consumeStock(system, lots, report) : undefined;
		if (source === 'hybrid') report.totalKwh = hybridEnergy(input, system, explanation, useMeter);
		else if (!stock && waterKey) {
			// A pump's electrical input is not the useful heat supplied by the pump.
			const fromBills = source !== 'pump' && fuels.every((item) => (item.fuelKwh ?? 0) > 0);
			const billTotal = fromBills ? fuels.reduce((sum, item) => sum + item.fuelKwh!, 0) : 0;
			report.totalKwh = system.totalKwh.trim()
				? quantity(system.totalKwh, 'Gesamtverbrauch')
				: billTotal;
			if (fromBills && assigned.some((entry) => entry.split && entry.bill.role === 'fuel')) {
				requireValue(
					Math.abs(billTotal - report.totalKwh) < 0.0005,
					`Für „${name}“ ergeben die aufgeteilten Belege ${formatNumber(billTotal, 3)} kWh. Lasse den Gesamtverbrauch leer, damit der Anteil dieses Zeitraums übernommen wird.`
				);
			}
			requireValue(
				report.totalKwh > 0,
				'Ergänze den Gesamtverbrauch in kWh. Bei einer Wärmepumpe zählt die abgegebene Wärmemenge.'
			);
		}
		if (waterKey) {
			const area = units.every((u) => u.floorArea)
				? units.reduce((sum, u) => sum + u.floorArea!, 0)
				: 0;
			report.waterKwh = waterEnergy(system, input, area, explanation);
			requireValue(
				report.waterKwh < report.totalKwh,
				`Die Wärme für Warmwasser muss bei „${name}“ kleiner als der Gesamtverbrauch sein.`
			);
			if (heatingValue && source !== 'hybrid') {
				const unit = source === 'oil' ? 'l' : 'kg';
				explanation.push(
					`Brennstoff für Warmwasser (§ 9 Abs. 3 HeizkostenV) · ${formatNumber(report.waterKwh, 3)} kWh ÷ ${formatNumber(heatingValue, 3)} kWh/${unit} = ${formatNumber(report.waterKwh / heatingValue, 3)} ${unit}.`
				);
			}
			explanation.push(
				`Warmwasser ${formatNumber(report.waterKwh, 3)} von ${formatNumber(report.totalKwh, 3)} kWh (${formatNumber((100 * report.waterKwh) / report.totalKwh, 3)} %), Heizung ${formatNumber(report.totalKwh - report.waterKwh, 3)} kWh. Die Quote gilt nur für gemeinsame Kosten (§ 9 HeizkostenV).`
			);
		}
	}
	for (const phases of served.values()) {
		phases.sort((a, b) => a.start.localeCompare(b.start));
		for (let i = 1; i < phases.length; i++) {
			requireValue(
				addDays(phases[i - 1].end, 1) === phases[i].start,
				'Zwischen den Anlagenzeiträumen liegt eine Lücke. Prüfe den Tag des Kesseltauschs.'
			);
		}
	}
	result.items = result.items.map((item) => replacements.get(item.id) ?? item);
	return result;
}
