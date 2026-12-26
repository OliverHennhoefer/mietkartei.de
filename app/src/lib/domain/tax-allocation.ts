import { daysInclusive, formatDate, overlap } from '../dates';
import { formatNumber } from '../format';
import { distributeCents } from '../money';
import type { ExpenseCategory } from '../server/db/schema';
import type { TaxExpense, TaxFinding, TaxInput, TaxLineKey, TaxNonDeductible } from './tax';

export type TaxSelfUse = {
	unitId: string;
	startDate: string;
	endDate: string | null;
};

export type TaxTreatment = {
	taxRentalShare?: number | null;
	maintenanceYears?: number | null;
	maintenanceEndYear?: number | null;
};

/** A tax choice belongs to the original source and payment year. */
export function taxTreatmentOnEdit(
	previousDate: string,
	date: string,
	sourceChanged = false
): TaxTreatment {
	if (!sourceChanged && previousDate.slice(0, 4) === date.slice(0, 4)) return {};
	return { taxRentalShare: null, maintenanceYears: null, maintenanceEndYear: null };
}

export type SharedCost = { key: TaxLineKey; label: string; amount: number };

const categories = {
	loan_interest: ['interest', 'Darlehenszinsen'],
	maintenance: ['maintenance', 'Instandhaltung und Reparaturen'],
	special_levy: ['maintenance', 'Sonderumlagen für Erhaltung'],
	operating_costs: ['allocatedCosts', 'Betriebskosten'],
	management: ['unallocatedCosts', 'Verwaltung, Beratung und Gebühren'],
	other: ['otherCosts', 'Sonstiges'],
	withdrawal: ['maintenance', 'Entnahme aus der Erhaltungsrücklage']
} as const satisfies Partial<Record<ExpenseCategory | 'withdrawal', [TaxLineKey, string]>>;

export function isTaxCost(category: string): category is keyof typeof categories {
	return Object.hasOwn(categories, category);
}

export function canSpread(category: string, amount: number): boolean {
	return amount > 0 && isTaxCost(category) && categories[category][0] === 'maintenance';
}

type Source = Omit<TaxExpense, 'category'> & { category: keyof typeof categories };

export type TaxCost = Source & {
	defaultShare: number | null;
	rentalAmount: number | null;
	unitName: string | null;
};

export type TaxSplit = {
	label: string;
	amount: number;
	share: number | null;
	rentalAmount: number | null;
};

export type MaintenancePlan = {
	id: string;
	category: Source['category'];
	label: string;
	startYear: number;
	years: number;
	amount: number;
	share: number;
	base: number;
	instalments: { year: number; amount: number }[];
	current: number;
	remaining: number;
};

export type TaxAllocation = {
	usage: ReturnType<typeof usageForYear>;
	costSources: TaxCost[];
	splits: TaxSplit[];
	maintenancePlans: MaintenancePlan[];
};

export function shareLabel(share: number | null): string {
	return share === null ? 'offen' : `${formatNumber(share, 4)} %`;
}

export function usageSummary(usage: TaxAllocation['usage']): string {
	const basis = usage.manualShare !== null ? 'manuelle Angabe' : 'nach Fläche und Tagen';
	return `Vermietungsanteil für gemeinsame Kosten ab ${formatDate(usage.start)} · ${shareLabel(usage.rentalShare)} (${basis}).`;
}

/** Count only explicit private use. A vacant unit may still be intended for letting. */
export function usageForYear(input: TaxInput, year: number) {
	const purchase = input.property.acquisitionDate;
	const start = purchase?.startsWith(`${year}-`) ? purchase : `${year}-01-01`;
	const end = `${year}-12-31`;
	const days = daysInclusive(start, end);
	const byUnit = new Map<string, number>();
	// Also count overlapping periods just once when reading a restored backup.
	const through = new Map<string, string>();
	for (const period of [...(input.selfUse ?? [])].sort((a, b) =>
		a.startDate.localeCompare(b.startDate)
	)) {
		const part = overlap({ start, end }, { start: period.startDate, end: period.endDate ?? end });
		if (!part) continue;
		const last = through.get(period.unitId);
		if (last && last >= part.end) continue;
		const count =
			daysInclusive(part.start, part.end) -
			(last && last >= part.start ? daysInclusive(part.start, last) : 0);
		byUnit.set(period.unitId, (byUnit.get(period.unitId) ?? 0) + count);
		through.set(period.unitId, part.end);
	}
	const units = input.units.map((unit) => {
		const privateDays = byUnit.get(unit.id) ?? 0;
		return {
			...unit,
			name: unit.name ?? unit.id,
			privateDays,
			rentalShare: ((days - privateDays) * 100) / days
		};
	});
	const rooms = units.filter((unit) => unit.kind !== 'parking');
	// For one unit, or when all units have the same share, the areas cancel out.
	const first = rooms[0]?.rentalShare ?? 100;
	let calculatedShare: number | null = first;
	if (rooms.some((unit) => unit.rentalShare !== first)) {
		const total = rooms.reduce((sum, unit) => sum + (unit.floorArea ?? 0), 0);
		calculatedShare = rooms.every((unit) => (unit.floorArea ?? 0) > 0)
			? rooms.reduce((sum, unit) => sum + unit.floorArea! * unit.rentalShare, 0) / total
			: null;
	}
	const manualShare = input.rentalShares?.get(year) ?? null;
	return {
		start,
		days,
		units,
		calculatedShare,
		manualShare,
		rentalShare: manualShare ?? calculatedShare
	};
}

/** Split on the source first. A refund unwinds exactly the same cents as the payment. */
function rentalPart(amount: number, share: number | null): number | null {
	if (share === null) return null;
	if (share === 100) return amount;
	const absolute = Math.abs(amount);
	const cents = Math.round((absolute * share) / 100 + absolute * Number.EPSILON);
	return cents === 0 ? 0 : Math.sign(amount) * cents;
}

/** The original share is used once, never reapplied to a later year's instalment. */
export function maintenanceInstalments(
	base: number,
	startYear: number,
	years: number,
	endYear?: number | null
) {
	const parts = distributeCents(base, Array<number>(years).fill(1));
	if (endYear != null && endYear >= startYear && endYear < startYear + years - 1) {
		const rest = parts.splice(endYear - startYear);
		parts.push(rest.reduce((sum, part) => sum + part, 0));
	}
	return parts.map((amount, index) => ({ year: startYear + index, amount }));
}

function* sources(input: TaxInput): Generator<Source> {
	for (const row of input.expenses) {
		if (isTaxCost(row.category)) yield { ...row, category: row.category };
	}
	for (const row of input.associationStatements) {
		if (!row.reserveWithdrawal) continue;
		yield {
			id: row.id ?? row.periodStart,
			category: 'withdrawal',
			description: categories.withdrawal[1],
			date: row.periodStart,
			amount: row.reserveWithdrawal,
			taxRentalShare: row.taxRentalShare,
			maintenanceYears: row.maintenanceYears,
			maintenanceEndYear: row.maintenanceEndYear
		};
	}
}

export function allocateTaxCosts(
	input: TaxInput,
	shared: SharedCost[],
	add: (key: TaxLineKey, label: string, amount: number) => void,
	nonDeductible: TaxNonDeductible[],
	findings: TaxFinding[]
): TaxAllocation {
	const { year } = input;
	const usage = usageForYear(input, year);
	// At most four previous payment years can still contribute a § 82b instalment.
	function indexUsage(paid: number) {
		const data = paid === year ? usage : usageForYear(input, paid);
		return {
			rentalShare: data.rentalShare,
			byUnit: new Map(data.units.map((unit) => [unit.id, unit]))
		};
	}
	const history = new Map<number, ReturnType<typeof indexUsage>>();
	const costSources: TaxCost[] = [];
	const splits: TaxSplit[] = [];
	const maintenancePlans: MaintenancePlan[] = [];
	const incomplete = new Set<number>();
	const totals = new Map<Source['category'], number>();
	const instalments = new Map<number, number>();
	const record = (
		label: string,
		amount: number,
		share: number | null,
		rentalAmount: number | null,
		manual = false
	) => {
		if (share !== 100 || manual) splits.push({ label, amount, share, rentalAmount });
		if (share === null) incomplete.add(year);
	};
	for (const source of sources(input)) {
		const paid = Number(source.date.slice(0, 4));
		const years =
			canSpread(source.category, source.amount) &&
			source.maintenanceYears &&
			Number.isInteger(source.maintenanceYears) &&
			source.maintenanceYears >= 2 &&
			source.maintenanceYears <= 5
				? source.maintenanceYears
				: null;
		if (
			paid > year ||
			paid + (years ?? 1) <= year ||
			(years && (source.maintenanceEndYear ?? year) < year)
		)
			continue;
		if (!history.has(paid)) history.set(paid, indexUsage(paid));
		const original = history.get(paid)!;
		const unit = source.unitId ? original.byUnit.get(source.unitId) : undefined;
		const defaultShare = unit?.rentalShare ?? original.rentalShare;
		const share = source.taxRentalShare ?? defaultShare;
		const rentalAmount = rentalPart(source.amount, share);
		const label = [formatDate(source.date), unit?.name, source.description]
			.filter(Boolean)
			.join(' · ');
		if (paid === year) {
			costSources.push({ ...source, defaultShare, rentalAmount, unitName: unit?.name ?? null });
			record(label, source.amount, share, rentalAmount, source.taxRentalShare != null);
		}
		if (share === null || rentalAmount === null) {
			incomplete.add(paid);
			continue;
		}
		if (!years) {
			totals.set(source.category, (totals.get(source.category) ?? 0) + rentalAmount);
			continue;
		}
		const schedule = maintenanceInstalments(rentalAmount, paid, years, source.maintenanceEndYear);
		const current = schedule[year - paid].amount;
		const remaining = schedule.slice(year - paid + 1).reduce((sum, item) => sum + item.amount, 0);
		maintenancePlans.push({
			id: source.id,
			category: source.category,
			label,
			startYear: paid,
			years,
			amount: source.amount,
			share,
			base: rentalAmount,
			instalments: schedule,
			current,
			remaining
		});
		instalments.set(paid, (instalments.get(paid) ?? 0) + current);
	}
	for (const [category, total] of totals) {
		const [key, label] = categories[category];
		add(key, label, total);
	}
	for (const [paid, amount] of instalments) {
		add('distributedMaintenance', `Anteil aus ${paid}`, amount);
	}
	for (const { key, label, amount } of shared) {
		const part = rentalPart(amount, usage.rentalShare);
		record(label, amount, usage.rentalShare, part);
		if (part !== null) {
			const detail =
				usage.rentalShare === 100
					? label
					: `${label} · davon ${shareLabel(usage.rentalShare)} für die Vermietung`;
			add(key, detail, part);
		}
	}
	const privateTotal = splits.reduce(
		(sum, item) => sum + (item.rentalAmount === null ? 0 : item.amount - item.rentalAmount),
		0
	);
	if (privateTotal)
		nonDeductible.push({
			label: 'Privatanteil',
			amount: privateTotal,
			reason: 'Entfällt auf die private Nutzung'
		});
	for (const missing of incomplete) {
		findings.push({
			code: 'rental-share-missing',
			blocking: true,
			message: `Für ${missing} fehlen Flächen. Gemeinsame Kosten ohne Vermietungsanteil und daraus folgende Jahresbeträge fehlen im Ergebnis. Ergänze die Flächen oder gib den Anteil für ${missing} ein.`
		});
	}
	if (
		maintenancePlans.some(
			(plan) => plan.startYear < year && usage.rentalShare === 0 && plan.remaining > 0
		)
	) {
		findings.push({
			code: 'maintenance-review',
			message:
				'Prüfe bei Ende der Vermietung, ob der Restbetrag nach § 82b Abs. 2 EStDV in diesem Jahr anzusetzen ist. Das Ende trägst du im Zahlungsjahr ein.'
		});
	}
	return { usage, costSources, splits, maintenancePlans };
}
