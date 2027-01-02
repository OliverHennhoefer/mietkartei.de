import { formatNumber } from '../format';
import { formatCents as money } from '../money';
import type { ExpenseCategory, RentChargeKind } from '../server/db/schema';
import type { UnitKind } from '../units';
import {
	allocateTaxCosts,
	type SharedCost,
	type TaxAllocation,
	type TaxSelfUse,
	type TaxTreatment
} from './tax-allocation';

// Die Steuerübersicht: what one property brought in and cost in a calendar year, sorted into the
// lines of the Anlage V (Einkünfte aus Vermietung und Verpachtung). Pure: the server module loads
// the rows, this computes every figure. Income and costs normally count in the year the money moved
// (Zufluss- und Abflussprinzip, § 11 EStG); the AfA spreads the building over its useful life.
// It is an aid for the landlord and their Steuerberater, not tax advice.

/** The form the line numbers follow; other years number some lines differently. */
export const FORM_YEAR = 2025;

/** Lines of the Anlage V 2025 with official Mein ELSTER form references. */
export const taxLines = {
	apartments: {
		line: 15,
		label: 'Mieteinnahmen für Wohnungen (ohne Umlagen)',
		elsterSection: 'Einnahmen',
		elsterField: 'Wohnungen ohne Umlagen (Zeilen 13–15)',
		elsterHint: 'Anlage V 2025 · Einnahmen · Zeile 15 (Wohnungen ohne Umlagen)'
	},
	otherRooms: {
		line: 18,
		label: 'Mieteinnahmen für andere Räume (ohne Umlagen)',
		elsterSection: 'Einnahmen',
		elsterField: 'Andere Räume ohne Umlagen',
		elsterHint: 'Anlage V 2025 · Einnahmen · Zeile 18 (Andere Räume ohne Umlagen)'
	},
	prepayments: {
		line: 20,
		label: 'Umlagen: laufende Neben- und Betriebskosten',
		elsterSection: 'Einnahmen',
		elsterField: 'Vereinnahmte Umlagen (laufend)',
		elsterHint: 'Anlage V 2025 · Einnahmen · Zeile 20 (Vereinnahmte Umlagen)'
	},
	settlements: {
		line: 21,
		label: 'Umlagen: Nachzahlungen und Erstattungen',
		elsterSection: 'Einnahmen',
		elsterField: 'Nachzahlungen / Erstattungen Umlagen',
		elsterHint: 'Anlage V 2025 · Einnahmen · Zeile 21 (Nachzahlungen / Erstattungen)'
	},
	parking: {
		line: 26,
		label: 'Einnahmen aus Garagen und Stellplätzen',
		elsterSection: 'Sonstige Einnahmen',
		elsterField: 'Garagen und Stellplätze',
		elsterHint: 'Anlage V 2025 · Sonstige Einnahmen · Zeile 26 (Garagen/Stellplätze)'
	},
	otherIncome: {
		line: 29,
		label: 'Sonstige Einnahmen',
		elsterSection: 'Sonstige Einnahmen',
		elsterField: 'Weitere Einnahmen (Zeilen 29–31)',
		elsterHint: 'Anlage V 2025 · Sonstige Einnahmen · Zeile 29 (Weitere Einnahmen)'
	},
	depreciation: {
		line: 33,
		label: 'AfA Gebäude',
		elsterSection: 'AfA für Gebäude',
		elsterField: 'Lineare / degressive AfA (Zeilen 33–35)',
		elsterHint: 'Anlage V 2025 · AfA Gebäude · Zeile 33 (Zeilen 33–35)'
	},
	interest: {
		line: 46,
		label: 'Schuldzinsen',
		elsterSection: 'Finanzierung und Lasten',
		elsterField: 'Schuldzinsen ohne Tilgung (Zeilen 46–48)',
		elsterHint: 'Anlage V 2025 · Finanzierung · Zeile 46 (Zeilen 46–48)'
	},
	maintenance: {
		line: 55,
		label: 'Erhaltungsaufwendungen, voll abzuziehen',
		elsterSection: 'Erhaltungsaufwand',
		elsterField: 'Voll abzuziehen (Zeile 55)',
		elsterHint: 'Anlage V 2025 · Erhaltungsaufwand · Zeile 55 (voll abzuziehen)'
	},
	// The form distinguishes the year paid and several previous years. Keep the statutory
	// reference and the original year rather than assigning every instalment to line 55.
	distributedMaintenance: {
		line: '§ 82b',
		label: 'Verteilte Erhaltungsaufwendungen (EStDV)',
		elsterSection: 'Erhaltungsaufwand',
		elsterField: 'Verteilt auf 2–5 Jahre (Zeilen 57–72)',
		elsterHint: 'Anlage V 2025 · Erhaltungsaufwand · Zeilen 57–72 (§ 82b EStDV)'
	},
	allocatedCosts: {
		line: 73,
		label: 'Umgelegte Kosten',
		elsterSection: 'Laufende Kosten',
		elsterField: 'Umgelegte Kosten (Zeilen 73–75)',
		elsterHint: 'Anlage V 2025 · Laufende Kosten · Zeile 73 (Zeilen 73–75)'
	},
	unallocatedCosts: {
		line: 76,
		label: 'Nicht umgelegte Kosten',
		elsterSection: 'Laufende Kosten',
		elsterField: 'Nicht umgelegte Kosten (Zeilen 76–78)',
		elsterHint: 'Anlage V 2025 · Laufende Kosten · Zeile 76 (Zeilen 76–78)'
	},
	otherCosts: {
		line: 80,
		label: 'Sonstige Kosten',
		elsterSection: 'Laufende Kosten',
		elsterField: 'Sonstige Werbungskosten (Zeile 80)',
		elsterHint: 'Anlage V 2025 · Laufende Kosten · Zeile 80 (Sonstige Kosten)'
	}
} as const;

export const summaryElsterHints = {
	incomeTotal: 'Anlage V 2025 · Ergebnis · Zeile 32 (Summe der Einnahmen)',
	costsTotal: 'Anlage V 2025 · Ergebnis · Zeile 83 (Summe der Werbungskosten)',
	result: 'Anlage V 2025 · Ergebnis · Zeile 85 (Überschuss / Verlust)'
} as const;

export type TaxLineKey = keyof typeof taxLines;

export const incomeLineKeys = [
	'apartments',
	'otherRooms',
	'prepayments',
	'settlements',
	'parking',
	'otherIncome'
] as const satisfies readonly TaxLineKey[];

export const costLineKeys = [
	'depreciation',
	'interest',
	'maintenance',
	'distributedMaintenance',
	'allocatedCosts',
	'unallocatedCosts',
	'otherCosts'
] as const satisfies readonly TaxLineKey[];

export type TaxProperty = {
	kind: 'building' | 'condominium';
	acquisitionDate: string | null;
	/** Anschaffungskosten in cents: price plus Nebenkosten. */
	acquisitionCost: number | null;
	/** Percent of the cost that is the building. */
	buildingShare: number | null;
	/** Percent per year. */
	depreciationRate: number | null;
};

export type TaxUnit = { id: string; kind: UnitKind; name?: string; floorArea?: number | null };

export type TaxLease = { id: string; unitId: string };

export type TaxCharge = {
	leaseId: string;
	period: string;
	/** Null while not due, e.g. a Nachzahlung before the statement reached the tenant. */
	dueDate: string | null;
	kind: RentChargeKind;
	baseRent: number;
	/** The part of baseRent for a garage or parking space rented with the unit. */
	parkingRent: number;
	operatingCostPrepayment: number;
	heatingCostPrepayment: number;
	amount: number;
};

export type TaxPayment = {
	taxRentYear?: number | null;
	leaseId: string;
	date: string;
	amount: number;
};

export type TaxExpense = TaxTreatment & {
	id: string;
	unitId?: string | null;
	date: string;
	amount: number;
	category: ExpenseCategory;
	description: string;
};

export type TaxAssociationStatement = TaxTreatment & {
	id?: string;
	periodStart: string;
	allocableCosts: number;
	nonAllocableCosts: number;
	associationIncome: number;
	reserveContribution: number;
	reserveWithdrawal: number;
};

export type TaxInput = {
	year: number;
	property: TaxProperty;
	units: readonly TaxUnit[];
	/** The leases whose main unit belongs to the property. */
	leases: readonly TaxLease[];
	charges: readonly TaxCharge[];
	payments: readonly TaxPayment[];
	/** Every expense of the property and its units, of all years (for the 15 % check). */
	expenses: readonly TaxExpense[];
	associationStatements: readonly TaxAssociationStatement[];
	/**
	 * Expenses booked to the whole portfolio (no property), of all years. They belong in no single
	 * Anlage V, so the overview only points them out.
	 */
	portfolioExpenses: readonly { date: string; amount: number }[];
	/** Schuldzinsen of the year from the Zinsbescheinigung; null = not entered. */
	loanInterest: number | null;
	selfUse?: readonly TaxSelfUse[];
	/** Manually specified percentages of shared costs, keyed by calendar year. */
	rentalShares?: ReadonlyMap<number, number>;
};

/** One amount on a line, with where it comes from. */
export type TaxEntry = { label: string; amount: number };

export type TaxLine = {
	key: TaxLineKey;
	line: number | '§ 82b';
	label: string;
	elsterSection?: string;
	elsterField?: string;
	elsterHint?: string;
	amount: number;
	entries: TaxEntry[];
};

/** What a lease paid in the year and how it was split over the lines. */
export type TaxLeaseIncome = {
	leaseId: string;
	unitKind: UnitKind;
	/** Money received in the year. */
	received: number;
	/** The charges of the year's months. */
	charged: number;
	baseRent: number;
	/** The part of baseRent for a garage or parking space, on the line for parking. */
	parkingRent: number;
	prepayments: number;
	settlements: number;
	other: number;
	/** Received differs from charged, so the split is proportional. */
	prorated: boolean;
};

export type TaxDepreciation = {
	/** Anschaffungskosten of the building alone. */
	base: number;
	/** AfA of a full year. */
	yearly: number;
	/** Months of the year that count. */
	months: number;
	amount: number;
	/** What is left to depreciate after this year. */
	remaining: number;
};

export type TaxNonDeductible = { label: string; amount: number; reason: string };

export type TaxFindingCode =
	| 'rental-share-missing'
	| 'self-use-overlap'
	| 'maintenance-review'
	| 'depreciation-missing'
	| 'interest-missing'
	| 'association-missing'
	| 'association-income'
	| 'january-rent'
	| 'prorated'
	| 'acquisition-related'
	| 'portfolio-expenses';

export type TaxFinding = { code: TaxFindingCode; message: string; blocking?: boolean };

export type TaxOverview = TaxAllocation & {
	year: number;
	income: TaxLine[];
	costs: TaxLine[];
	incomeTotal: number;
	costsTotal: number;
	/** Überschuss: income less costs; negative is a loss. */
	result: number;
	leases: TaxLeaseIncome[];
	depreciation: TaxDepreciation | null;
	nonDeductible: TaxNonDeductible[];
	findings: TaxFinding[];
};

const inYear = (date: string, year: number) => date.slice(0, 4) === String(year);

/** The share `part / whole` of `amount`, rounded to cents; 0 when the whole is 0. */
function share(amount: number, part: number, whole: number): number {
	return whole === 0 ? 0 : Math.round((amount * part) / whole);
}

/**
 * The AfA of the building for `year`: Anschaffungskosten × Gebäudeanteil × rate, in the year of
 * acquisition only for its months from the month of acquisition on (§ 7 Abs. 1 Satz 4 EStG), and
 * never more than is left. Null without the figures it needs.
 */
export function depreciationFor(property: TaxProperty, year: number): TaxDepreciation | null {
	const { acquisitionDate, acquisitionCost, buildingShare, depreciationRate } = property;
	if (!acquisitionDate || !acquisitionCost || !buildingShare || !depreciationRate) return null;
	const base = Math.round((acquisitionCost * buildingShare) / 100);
	const yearly = Math.round((base * depreciationRate) / 100);
	const firstYear = Number(acquisitionDate.slice(0, 4));
	const firstMonths = 13 - Number(acquisitionDate.slice(5, 7));
	let remaining = base;
	for (let current = firstYear; current <= year; current++) {
		const months = current === firstYear ? firstMonths : 12;
		const amount = Math.min(remaining, Math.round((yearly * months) / 12));
		remaining -= amount;
		if (current === year) return { base, yearly, months, amount, remaining };
	}
	return { base, yearly, months: 0, amount: 0, remaining };
}

/** The line a lease's Kaltmiete goes on, by the kind of its main unit. */
function rentLine(kind: UnitKind): TaxLineKey {
	if (kind === 'commercial') return 'otherRooms';
	if (kind === 'parking') return 'parking';
	return 'apartments';
}

/**
 * Whether a charge belongs to the year: a month's rent by its month; a statement result, CO₂
 * credit or adjustment by its due date, since a statement for last year is settled this year.
 */
function chargeInYear(charge: TaxCharge, year: number): boolean {
	if (charge.kind === 'rent') return inYear(charge.period, year);
	return charge.dueDate !== null && inYear(charge.dueDate, year);
}

/** What each lease paid in the year, split like the charges that fell due in it. */
function leaseIncome(input: TaxInput): TaxLeaseIncome[] {
	const unitKind = new Map(input.units.map((unit) => [unit.id, unit.kind]));
	return input.leases.flatMap((lease): TaxLeaseIncome[] => {
		let baseRent = 0;
		let parkingRent = 0;
		let prepayments = 0;
		let settlements = 0;
		let other = 0;
		for (const charge of input.charges) {
			if (charge.leaseId !== lease.id || !chargeInYear(charge, input.year)) continue;
			if (charge.kind === 'rent') {
				baseRent += charge.baseRent;
				parkingRent += charge.parkingRent;
				prepayments += charge.amount - charge.baseRent;
			} else if (charge.kind === 'adjustment') {
				other += charge.amount;
			} else {
				// A statement's Nachzahlung or Guthaben, or the landlord's CO₂ share credited back.
				settlements += charge.amount;
			}
		}
		const received = input.payments
			.filter(
				(payment) =>
					payment.leaseId === lease.id &&
					(payment.taxRentYear ?? Number(payment.date.slice(0, 4))) === input.year
			)
			.reduce((sum, payment) => sum + payment.amount, 0);
		const charged = baseRent + prepayments + settlements + other;
		if (received === 0 && charged === 0) return [];
		const kind = unitKind.get(lease.unitId) ?? 'apartment';
		const row = { leaseId: lease.id, unitKind: kind, received, charged };
		if (received === charged) {
			return [{ ...row, baseRent, parkingRent, prepayments, settlements, other, prorated: false }];
		}
		if (charged === 0) {
			// Money without a charge of the year: back rent, or a Guthaben paid out.
			return [
				{
					...row,
					baseRent: received > 0 ? received : 0,
					parkingRent: 0,
					prepayments: 0,
					settlements: received < 0 ? received : 0,
					other: 0,
					prorated: true
				}
			];
		}
		const components = { baseRent, prepayments, settlements, other };
		const values = Object.values(components);
		const positiveTotal = values.reduce((sum, value) => sum + (value > 0 ? value : 0), 0);
		const negativeTotal = values.reduce((sum, value) => sum + (value < 0 ? value : 0), 0);

		const prorate = (
			basis: typeof components,
			whole: number
		): Omit<TaxLeaseIncome, 'leaseId' | 'unitKind' | 'received' | 'charged' | 'prorated'> => {
			const split = {
				baseRent: share(received, basis.baseRent, whole),
				prepayments: share(received, basis.prepayments, whole),
				settlements: share(received, basis.settlements, whole),
				other: share(received, basis.other, whole)
			};
			const residual =
				received - (split.baseRent + split.prepayments + split.settlements + split.other);
			if (residual !== 0) {
				const keys = ['baseRent', 'prepayments', 'settlements', 'other'] as const;
				let largest: (typeof keys)[number] = 'baseRent';
				let max = -1;
				for (const key of keys) {
					const weight = Math.abs(basis[key]);
					if (weight > max) {
						max = weight;
						largest = key;
					}
				}
				split[largest] += residual;
			}
			const splitParking =
				basis.baseRent > 0 && parkingRent > 0
					? share(split.baseRent, parkingRent, basis.baseRent)
					: 0;
			return { ...split, parkingRent: splitParking };
		};

		if (received === 0) {
			return [
				{
					...row,
					baseRent: 0,
					parkingRent: 0,
					prepayments: 0,
					settlements: 0,
					other: 0,
					prorated: true
				}
			];
		}

		const mixedSigns = positiveTotal > 0 && negativeTotal < 0;
		const oppositeSign = (received > 0 && charged < 0) || (received < 0 && charged > 0);
		if (oppositeSign || (mixedSigns && Math.abs(received) > Math.abs(charged))) {
			// Positive charges and credits cancel in `charged`, so dividing by `charged` would
			// invert signs or amplify amounts. Prorate across the charges of the payment's sign.
			const sameSignTotal = received > 0 ? positiveTotal : negativeTotal;
			if (sameSignTotal === 0) {
				return [
					{
						...row,
						baseRent: received > 0 ? received : 0,
						parkingRent: 0,
						prepayments: 0,
						settlements: received < 0 ? received : 0,
						other: 0,
						prorated: true
					}
				];
			}
			const keep = (value: number) => ((received > 0 ? value > 0 : value < 0) ? value : 0);
			return [
				{
					...row,
					...prorate(
						{
							baseRent: keep(baseRent),
							prepayments: keep(prepayments),
							settlements: keep(settlements),
							other: keep(other)
						},
						sameSignTotal
					),
					prorated: true
				}
			];
		}

		return [
			{
				...row,
				...prorate(components, charged),
				prorated: true
			}
		];
	});
}

export function taxOverview(input: TaxInput): TaxOverview {
	const { year } = input;
	const amounts = new Map<TaxLineKey, TaxEntry[]>();
	const add = (key: TaxLineKey, label: string, amount: number) => {
		if (amount === 0) return;
		const list = amounts.get(key);
		if (list) list.push({ label, amount });
		else amounts.set(key, [{ label, amount }]);
	};
	const nonDeductible: TaxNonDeductible[] = [];
	const findings: TaxFinding[] = [];

	// Income.
	const leases = leaseIncome(input);
	for (const january of [year, year + 1]) {
		const moved = input.payments
			.filter((row) => row.taxRentYear === january)
			.reduce((sum, row) => sum + row.amount, 0);
		if (moved > 0)
			findings.push({
				code: 'january-rent',
				message: `Januarmiete von ${money(moved)} im Dezember ${january - 1} erhalten und nach Prüfung der Zehntagesregel im Steuerjahr ${january} berücksichtigt (§ 11 EStG).`
			});
	}
	const kindLabel = { apartment: 'Wohnungen', commercial: 'Gewerbe', parking: 'Stellplätze' };
	// A garage rented with a flat goes on the parking line with its share of the Kaltmiete.
	const ownLine = (lease: TaxLeaseIncome) =>
		lease.unitKind === 'parking' ? lease.baseRent : lease.baseRent - lease.parkingRent;
	for (const kind of ['apartment', 'commercial', 'parking'] as const) {
		const own = leases.filter((lease) => lease.unitKind === kind);
		add(
			rentLine(kind),
			`Kaltmiete ${kindLabel[kind]}`,
			own.reduce((sum, lease) => sum + ownLine(lease), 0)
		);
	}
	add(
		'parking',
		'Mitvermietete Garagen und Stellplätze (Anteil der Kaltmiete)',
		leases
			.filter((lease) => lease.unitKind !== 'parking')
			.reduce((sum, lease) => sum + lease.parkingRent, 0)
	);
	add(
		'prepayments',
		'Vorauszahlungen auf Betriebs- und Heizkosten',
		leases.reduce((sum, lease) => sum + lease.prepayments, 0)
	);
	add(
		'settlements',
		'Nachzahlungen und Guthaben aus Betriebskostenabrechnungen',
		leases.reduce((sum, lease) => sum + lease.settlements, 0)
	);
	add(
		'otherIncome',
		'Weitere Sollstellungen im Mietkonto',
		leases.reduce((sum, lease) => sum + lease.other, 0)
	);
	const prorated = leases.filter((lease) => lease.prorated);
	if (prorated.length > 0) {
		findings.push({
			code: 'prorated',
			message: `Bei ${prorated.length === 1 ? 'einem Mietvertrag' : `${prorated.length} Mietverträgen`} weichen die Zahlungen ${year} von den Sollstellungen ab. Die Einnahmen sind deshalb anteilig auf Kaltmiete und Umlagen verteilt. Nachzahlungen für frühere Jahre gehören in Zeile 25.`
		});
	}

	// Costs, by category.
	const expenses = input.expenses.filter((expense) => inYear(expense.date, year));
	const sum = (category: ExpenseCategory) =>
		expenses
			.filter((expense) => expense.category === category)
			.reduce((total, expense) => total + expense.amount, 0);

	const shared: SharedCost[] = [];
	const common = (key: TaxLineKey, label: string, amount: number) => {
		if (amount !== 0) shared.push({ key, label, amount });
	};
	const depreciation = depreciationFor(input.property, year);
	if (depreciation) {
		common(
			'depreciation',
			`${formatNumber(input.property.depreciationRate!)} % von ${money(depreciation.base)}${depreciation.months < 12 ? `, ${depreciation.months} Monate` : ''}`,
			depreciation.amount
		);
	} else {
		findings.push({
			code: 'depreciation-missing',
			message:
				'Ohne Kaufdatum, Anschaffungskosten, Gebäudeanteil und AfA-Satz fehlt die Abschreibung des Gebäudes.'
		});
	}

	const loanPayments = sum('loan_payment');
	if (input.loanInterest !== null) {
		common('interest', 'Zinsen laut Zinsbescheinigung', input.loanInterest);
		if (loanPayments !== 0) {
			nonDeductible.push({
				label: 'Tilgung in den Darlehensraten',
				amount: loanPayments - input.loanInterest,
				reason: 'Darlehensraten abzüglich der Zinsen laut Zinsbescheinigung'
			});
		}
	} else if (loanPayments !== 0) {
		nonDeductible.push({
			label: 'Darlehensraten',
			amount: loanPayments,
			reason: 'Die Zinsen daraus zählen erst, wenn du sie laut Zinsbescheinigung einträgst'
		});
		findings.push({
			code: 'interest-missing',
			message: `${year} sind Darlehensraten über ${money(loanPayments)} gebucht. Trag die Zinsen laut Zinsbescheinigung der Bank ein, sonst fehlen sie in Zeile 46.`
		});
	}
	const repayment = sum('loan_repayment');
	if (repayment !== 0) {
		nonDeductible.push({
			label: 'Tilgung',
			amount: repayment,
			reason: 'Tilgung mindert das Darlehen und ist kein Aufwand'
		});
	}

	const levyReserve = sum('special_levy_reserve');
	if (levyReserve !== 0) {
		nonDeductible.push({
			label: 'Sonderumlagen in die Rücklage',
			amount: levyReserve,
			reason: 'Zählen erst, wenn der Verwalter das Geld für eine Maßnahme ausgibt'
		});
	}
	const modernization = sum('modernization');
	if (modernization !== 0) {
		nonDeductible.push({
			label: 'Modernisierung und Anschaffungen',
			amount: modernization,
			reason: 'Herstellungs- oder Anschaffungskosten, über die AfA abzuschreiben'
		});
	}

	// Hausgeld: what was paid less the Zuführung zur Rücklage, split like the Verwalter's costs;
	// what the Verwalter spent from the reserve counts as Erhaltung.
	const fees = sum('association_fee');
	// A Wirtschaftsjahr counts for the calendar year it starts in; two short ones add up.
	const statements = input.associationStatements.filter((row) => inYear(row.periodStart, year));
	if (statements.length > 0) {
		const total = (pick: (row: TaxAssociationStatement) => number) =>
			statements.reduce((sum, row) => sum + pick(row), 0);
		const allocable = total((row) => row.allocableCosts);
		const nonAllocable = total((row) => row.nonAllocableCosts);
		// A WEG credit can mix interest, rental income and other proceeds. The settlement
		// alone provides neither a tax classification nor the date of receipt.
		const credited = total((row) => row.associationIncome);
		if (credited > 0) {
			findings.push({
				code: 'association-income',
				message: `Die Hausgeldabrechnung weist ${money(credited)} Erträge für deine Wohnung aus. Diese Summe ist hier nicht als Einnahme eingerechnet. Prüfe mit den Unterlagen der WEG, welche Beträge du für welches Jahr angeben musst. Zinsen und Mieteinnahmen können steuerlich unterschiedlich behandelt werden.`
			});
		}
		// Only Hausgeld actually paid can have gone into the reserve; an unpaid Zuführung is no refund.
		const reserve = Math.min(
			total((row) => row.reserveContribution),
			Math.max(fees, 0)
		);
		const deductible = fees - reserve;
		const allocated = share(deductible, allocable, allocable + nonAllocable);
		common('allocatedCosts', 'Hausgeld, umlagefähiger Anteil', allocated);
		common('unallocatedCosts', 'Hausgeld, nicht umlagefähiger Anteil', deductible - allocated);
		if (reserve !== 0) {
			nonDeductible.push({
				label: 'Zuführung zur Erhaltungsrücklage',
				amount: reserve,
				reason: 'Zählt erst, wenn der Verwalter das Geld ausgibt'
			});
		}
	} else if (fees !== 0) {
		common('unallocatedCosts', 'Hausgeld', fees);
		findings.push({
			code: 'association-missing',
			message: `Für ${year} ist keine Hausgeldabrechnung erfasst. Das gezahlte Hausgeld fließt deshalb in Zeile 76 ein, ohne die Zuführung zur Erhaltungsrücklage abzuziehen und ohne Aufteilung in umgelegte und nicht umgelegte Kosten.`
		});
	}

	const allocation = allocateTaxCosts(input, shared, add, nonDeductible, findings);

	const portfolio = input.portfolioExpenses.filter((expense) => inYear(expense.date, year));
	const portfolioTotal = portfolio.reduce((total, expense) => total + expense.amount, 0);
	if (portfolioTotal !== 0) {
		findings.push({
			code: 'portfolio-expenses',
			message: `${year} ${portfolio.length === 1 ? 'ist eine Ausgabe' : `sind ${portfolio.length} Ausgaben`} über ${money(portfolioTotal)} für den gesamten Bestand gebucht. Sie stehen in keiner Anlage V. Ordne sie unter Ausgaben einem Objekt zu oder teile sie auf deine Objekte auf.`
		});
	}

	// Anschaffungsnahe Herstellungskosten (§ 6 Abs. 1 Nr. 1a EStG): repairs and modernisation in the
	// first three years after the purchase above 15 % of the building's cost become part of it.
	if (depreciation && input.property.acquisitionDate) {
		const start = input.property.acquisitionDate;
		const end = `${Number(start.slice(0, 4)) + 3}${start.slice(4)}`;
		if (year >= Number(start.slice(0, 4)) && year <= Number(end.slice(0, 4))) {
			const works = input.expenses
				.filter(
					(expense) =>
						expense.date >= start &&
						expense.date < end &&
						(expense.category === 'maintenance' ||
							expense.category === 'modernization' ||
							expense.category === 'special_levy')
				)
				.reduce((total, expense) => total + expense.amount, 0);
			const limit = Math.round(depreciation.base * 0.15);
			if (works > limit) {
				findings.push({
					code: 'acquisition-related',
					message: `In den ersten drei Jahren nach dem Kauf sind Instandhaltung und Modernisierung über ${money(works)} gebucht, mehr als 15 % des Gebäudeanteils (${money(limit)}). Solche Kosten zählen meist als anschaffungsnahe Herstellungskosten und werden über die AfA abgeschrieben statt sofort abgezogen. Lass das von deinem Steuerberater prüfen.`
				});
			}
		}
	}

	const lines = (keys: readonly TaxLineKey[]): TaxLine[] =>
		keys.flatMap((key) => {
			const entries = amounts.get(key);
			if (!entries) return [];
			return [
				{
					key,
					...taxLines[key],
					amount: entries.reduce((total, entry) => total + entry.amount, 0),
					entries
				}
			];
		});
	const income = lines(incomeLineKeys);
	const costs = lines(costLineKeys);
	const incomeTotal = income.reduce((total, line) => total + line.amount, 0);
	const costsTotal = costs.reduce((total, line) => total + line.amount, 0);
	return {
		...allocation,
		year,
		income,
		costs,
		incomeTotal,
		costsTotal,
		result: incomeTotal - costsTotal,
		leases,
		depreciation,
		nonDeductible,
		findings
	};
}
