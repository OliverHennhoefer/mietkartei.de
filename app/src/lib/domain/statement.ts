import { roomReview, reviewedParts, type RoomEvidence, type RoomReview } from './room-evidence';
import {
	personsOn,
	roomVacancy,
	splitRooms,
	type RoomLayout,
	type RoomPart
} from './room-allocation';
import { designatedRent } from './rent-period';
import {
	addDays,
	addMonths,
	daysInclusive,
	formatDate,
	lastOfMonth,
	monthOf,
	monthsInRange,
	overlap,
	overlapDays,
	today as berlinToday,
	type DateRange,
	type IsoDate,
	type IsoMonth
} from '../dates';
import { leaseTenantName, type PartyRoles } from './addressee';
import { keyChangeHint, type KeyChange } from './association-key-review';
import { trackedFrom } from './charges';
import { paymentDestination, type PaymentSource } from './statement-payment';
import { formatArea, formatNumber } from '../format';
import { meterKindLabels } from '../labels';
import { distributeCents, formatCents, proRata } from '../money';
import type {
	AllocationKeyKind,
	AllocationKeyMeterKind,
	BuildingUse,
	Fuel,
	HeatingCostModel,
	LeaseKind,
	LetterLanguage,
	MeterKind,
	OperatingCostModel,
	RentChargeKind,
	TaxReliefKind
} from '../server/db/schema';
import type { UnitKind } from '../units';
import { splitCo2Cost } from './co2';
import { benchmarkOutliers, benchmarkSource } from './cost-benchmark';
import {
	estimatedReadings,
	interimReadings,
	meterConsumption,
	meterPeriod,
	unitConsumption,
	type Meter,
	type UnitConsumption
} from './consumption';
import { enCents, enKeyName, enNumber, wording, type Wording } from './statement-calculations';
import { degreeDays } from './degree-days';
import {
	HeatingError,
	prepareHeating,
	readHeating,
	type HeatingReport,
	type HeatingResult
} from './heating';
import { factSet, type HintFact, type HintIdentity } from './hints';
import { monthlyAmounts, type RentChange } from './rents';
import { prepaymentBasis, projectPrepayments } from './prepayment-forecast';

// The operating cost statement (Betriebskostenabrechnung), pure: everything the computation
// needs is passed in, nothing is read from the database. Step 1 takes each cost item's share of
// the period less the landlord's CO₂ share (CO2KostAufG), steps 2–4 weigh the units by the allocation key and split each unit's share between
// the leases that occupied it in turn, step 5 sets the paid prepayments against each lease's
// costs and step 6 checks the deadline and the HeizKV. The server module freezes the result on
// approval and the PDF prints the per-lease part.

/**
 * A Nachzahlung is due this many days after the statement reached the tenant (decided on
 * 21.10.2026), a Guthaben this many days after the approval.
 */
export const DUE_DAYS = 30;
/** § 556 Abs. 3 BGB: at most one year per statement. */
const MAX_PERIOD_MONTHS = 12;
/** § 556 Abs. 3 BGB: the statement must reach the tenant within a year after the period. */
const DEADLINE_MONTHS = 12;
/** § 556 Abs. 3 Satz 5 BGB: the tenant may object within a year after receiving it. */
const OBJECTION_MONTHS = 12;
/** A WEG share that differs from its key by more than this (cents) is pointed out. */
const ASSOCIATION_TOLERANCE = 100;
/** § 9a Abs. 2 HeizKV: estimated consumption for more than a quarter of the area is a problem. */
const ESTIMATED_AREA_LIMIT = 0.25;
/** §§ 7, 8 HeizKV: the share of heating and hot water cost that must follow consumption. */
const HEIZKV_CONSUMPTION_PERCENT = { min: 50, max: 70 };

// Input

export type StatementProperty = {
	id: string;
	name: string;
	street: string;
	postalCode: string;
	city: string;
	vacancyPersons: number;
	buildingUse: BuildingUse;
};

export type StatementUnit = {
	roomLayout?: RoomLayout;
	id: string;
	name: string;
	kind: UnitKind;
	floorArea: number | null;
	/** The floor area of the heated rooms; null: the floor area. */
	heatedArea: number | null;
};

export type StatementTenant = PartyRoles & {
	/** Links the draft to the tenant whose postal address the letter uses. */
	id?: string;
	salutation: string | null;
	/** A tenant that is a company; first and last name are then its contact person. */
	companyName?: string | null;
	firstName: string;
	lastName: string;
	street: string | null;
	postalCode: string | null;
	city: string | null;
};

export type PersonsEntry = { validFrom: IsoDate; persons: number };

/** A charge on the lease's rent account, as far as the paid prepayments need it. */
export type LedgerCharge = {
	kind: RentChargeKind;
	period: IsoMonth;
	/** Null while not due (a Nachzahlung before its statement reached the tenant). */
	dueDate: IsoDate | null;
	/** Positive = owed, negative = a credit. */
	amount: number;
	/** The prepayments of a `rent` charge (or the Pauschale of a lease without prepayments). */
	operatingCostPrepayment: number;
	heatingCostPrepayment: number;
};

/** A payment on the lease's rent account; positive = received, negative = refunded. */
export type LedgerPayment = { rentPeriod?: IsoMonth | null; date: IsoDate; amount: number };

export type StatementLease = {
	roomId?: string | null;
	/** Each lease can have its own beneficiary. Older inputs use the shared sender. */
	recipient?: Pick<Landlord, 'iban' | 'bankName' | 'paymentHolder'>;
	paymentSource?: PaymentSource;
	id: string;
	kind: LeaseKind;
	startDate: IsoDate;
	endDate: IsoDate | null;
	operatingCostModel: OperatingCostModel;
	heatingCostModel: HeatingCostModel;
	/** Language of generated letters; omitted or `de` prints German only. */
	letterLanguage?: LetterLanguage;
	ledgerStart: IsoDate | null;
	/** The main unit and the extra units, as far as they belong to the property. */
	unitIds: string[];
	/**
	 * The main unit lies in another property. The lease's prepayments are credited once, in the
	 * statement of the main unit's property; this one bills the costs of the extra units alone.
	 */
	prepaymentsElsewhere?: boolean;
	tenants: StatementTenant[];
	persons: PersonsEntry[];
	rentHistory: RentChange[];
	/**
	 * The lease's rent account: every charge but the postings of the statements of this property
	 * and period (a correction replaces them), and every payment. Early statement payouts
	 * and the credits they settled are left out together.
	 */
	charges: LedgerCharge[];
	payments: LedgerPayment[];
};

export type StatementCategory = {
	id: string;
	name: string;
	betrkvItem: number | null;
	allocable: boolean;
	/** Heating, hot water: the HeizKV applies and Pauschale rules treat the item as heating. */
	consumptionBased: boolean;
};

export type StatementKey = {
	id: string;
	name: string;
	kind: AllocationKeyKind;
	meterKind: AllocationKeyMeterKind | null;
	consumptionPercent: number | null;
	/** Area and mixed keys: the area part weighs the heated area (§ 7 Abs. 1 Satz 5 HeizKV). */
	heatedArea: boolean;
	shares: { unitId: string; share: number }[];
};

export type StatementCircle = { id: string; name: string; unitIds: string[] };

export type StatementItem = {
	co2AlreadyDeducted?: boolean;
	id: string;
	invoiceDate?: IsoDate | null;
	description: string;
	supplier: string | null;
	categoryId: string;
	allocationKeyId: string;
	billingCircleId: string | null;
	periodStart: IsoDate;
	periodEnd: IsoDate;
	amount: number;
	allocable: boolean;
	fuel: Fuel | null;
	fuelKwh: number | null;
	co2Kg: number | null;
	co2Cost: number | null;
	/**
	 * For a `direct` key: the amount of each unit, or of each lease in a unit that changed tenants
	 * (the Messdienst's amount per Nutzer); a unit has either.
	 */
	unitAmounts: { unitId: string; leaseId: string | null; amount: number }[];
	/** For a cost of a WEG: how the Verwalter arrived at `amount`. */
	association: AssociationShare | null;
	/** Owner-only checks, never part of a tenant's WEG calculation or disclosure. */
	associationKeyChanges?: KeyChange[];
	/**
	 * § 35a EStG: the kind of the service and the labor cost within `amount`, for the item's whole
	 * period. Absent in the statement tool, which does not ask for it.
	 */
	taxRelief?: { kind: TaxReliefKind; laborCost: number } | null;
};

/**
 * A cost of a WEG from the Hausgeldabrechnung: the cost of the whole WEG and the key the
 * Verwalter split it by, e.g. 4200 € by MEA, 85 of 1000; the item's amount is the property's share.
 * When the lease agrees a different key (§ 556a Abs. 3 BGB), `agreed` holds it and the statement
 * computes the tenant's share from `total` using `agreed` while Hausgeld reconciliation keeps
 * `item.amount`.
 */
export type AssociationShare = {
	/** Cents, for the item's whole period. */
	total: number;
	/** E.g. `MEA`. */
	key: string;
	keyTotal: number;
	keyShare: number;
	/** Optional key agreed in the lease when it differs from the Verwalter's key. */
	agreed?: {
		key: string;
		keyTotal: number;
		keyShare: number;
	};
};

export type Landlord = {
	name: string;
	street: string | null;
	postalCode: string | null;
	city: string | null;
	iban: string | null;
	bankName: string | null;
	paymentHolder?: string | null;
};

export type StatementInput = {
	roomEvidence?: RoomEvidence[];
	/** Optional per-statement heating setup, validated again on every calculation. */
	heating?: string | null;
	property: StatementProperty;
	period: DateRange;
	units: StatementUnit[];
	leases: StatementLease[];
	items: StatementItem[];
	categories: StatementCategory[];
	keys: StatementKey[];
	circles: StatementCircle[];
	meters: Meter[];
	landlord: Landlord;
	/** The property's previous approved statement, for the comparison of the costs; none: no comparison. */
	previous?: PreviousPeriod | null;
};

/** The allocable costs of the previous statement per Kostenart (Gesamtkosten in its period). */
export type PreviousPeriod = {
	/** Remaining lots of the immediately preceding approved period, in consumption order. */
	fuelStocks?: Pick<HeatingReport, 'name' | 'source' | 'circleId' | 'closing'>[];
	/** Saved heating plant configuration of the previous approved statement, for editor carry-over. */
	heating?: string;
	start: IsoDate;
	end: IsoDate;
	categories: { name: string; total: number }[];
};

/**
 * The Gesamtkosten of each Kostenart against the previous statement's (Vorjahresvergleich);
 * null on either side where the Kostenart is missing in that period.
 */
export type CostComparison = {
	previous: { start: IsoDate; end: IsoDate };
	rows: { categoryName: string; previous: number | null; current: number | null }[];
};

export type StatementOptions = {
	/** The current date; defaults to today in Berlin. */
	today?: IsoDate;
};

// Result

export type WarningCode =
	| 'heating_setup'
	| 'heating_co2'
	| 'missing_area'
	| 'co2_missing_area'
	| 'missing_meter'
	| 'missing_reading'
	| 'decreasing_reading'
	| 'estimated_reading'
	| 'estimated_share'
	| 'no_interim_reading'
	| 'room_allocation'
	| 'no_lease'
	| 'vacancy_without_persons'
	| 'heizkv_key'
	| 'missing_share'
	| 'direct_mismatch'
	| 'direct_by_days'
	| 'no_weight'
	| 'flat_lease'
	| 'own_heating_share'
	| 'prepayments_elsewhere'
	| 'deadline_passed'
	| 'unknown_key'
	| 'unknown_category'
	| 'association_mismatch'
	| 'association_key_change'
	| 'above_benchmark';

/** A finding of the computation; the draft page links `href` as the way to fix it. */
export type StatementWarning = {
	code: WarningCode;
	/** Only on the property result. Older frozen warnings retain their text-based keys. */
	identity?: HintIdentity;
	message: string;
	href?: string;
	/** The statement cannot be approved while this stands. */
	blocking: boolean;
	unitId?: string;
	leaseId?: string;
	meterId?: string;
	itemId?: string;
};

export type Co2Disclosure = {
	/** Only the consumed fraction of a delivery is in this statement. */
	fromStock?: boolean;
	fuel: Fuel;
	fuelKwh: number | null;
	/** The kg printed on this bill. */
	co2Kg: number;
	/**
	 * The emissions per year of the circle (or property) the tier is computed from: the kg of all
	 * its fuel bills in the period, scaled to the twelve months from the period start.
	 */
	buildingCo2Kg: number;
	/** The CO₂ cost in the period, cents. */
	co2Cost: number;
	/** Floor area the emissions are measured against (the circle's or the property's), m². */
	area: number;
	kgPerSquareMetre: number;
	alreadyDeducted?: boolean;
	landlordPercent: number;
	landlordAmount: number;
	tenantAmount: number;
};

/** How a unit's consumption was split between the leases that occupied it in turn. */
export type SplitMethod = 'readings' | 'degree_days' | 'days';

/** Original invoice, before proration, heating-system splits or stock consumption. */
export type StatementReceipt = DateRange & {
	amount: number;
	/** Only needed if a derived line has a different description, e.g. operating electricity. */
	description?: string;
	days: number;
	periodDays: number;
};

export type CostLine = {
	itemId: string;
	/** Original cost item when a separately distributed amount shares its receipt. */
	receiptId?: string;
	/** Absent for opening stock and on older statements. */
	receipt?: StatementReceipt;
	/** Only ordinary invoices with the same category, key and circle can share a printed row. */
	costGroup?: (
		| { id: number }
		/** Earlier version 2 approvals stored the grouping key on every line. */
		| { categoryId: string; keyId: string; circleId: string | null }
	) & {
		/** A full-period unit share without the redundant "90 of 90 days" factor. */
		fullShare?: string;
		translatedFullShare?: string;
	};
	description: string;
	supplier: string | null;
	categoryName: string;
	betrkvItem: number | null;
	keyName: string;
	keyKind: AllocationKeyKind;
	/** The item counts as heating cost (Pauschale rules, HeizKV). */
	heating: boolean;
	/** Actual lease shares in cents after allocation. The rest is the base charge.
	 * Absent on older approvals and where the invoice does not distinguish the parts. */
	heatingSplit?: { consumption: number; hotWater: number };
	/**
	 * A heating line split 50–70 % by consumption as §§ 7, 8 HeizKV want, without falling back to
	 * the floor area; false for any other line.
	 */
	heizkv: boolean;
	/** The item's cost in the period (Gesamtkosten). */
	itemTotal: number;
	/** What is allocated to the units: the total after the landlord's CO₂ share. */
	allocated: number;
	/** The key's total, e.g. `184,5 m²`, `1.641 Personentage`, `3 Einheiten`, `2.200 kWh`. */
	keyTotal: string;
	/** The lease's share of the key, e.g. `72,5 m² von 184,5 m² · 365 von 365 Tagen`. */
	share: string;
	/** Frozen with the same weights and amounts as the German key. */
	translatedKey?: { name: string; total: string; share: string };
	/** Set when the unit changed tenants in the period and the item follows consumption. */
	method?: SplitMethod;
	/** The lease's share in cents (Ihr Anteil). */
	amount: number;
	co2?: Co2Disclosure;
	/** For a cost of a WEG: its figures, the total prorated to the period like `itemTotal`. */
	association?: AssociationShare;
	/**
	 * § 35a EStG, residential leases only: the labor cost in the lease's share, in the item's ratio
	 * of labor cost to amount. Absent in results frozen before it existed.
	 */
	taxRelief?: { kind: TaxReliefKind; amount: number };
};

/** A share the lease would have had, kept by the landlord because of a Pauschale. */
export type ExcludedLine = {
	itemId: string;
	description: string;
	categoryName: string;
	amount: number;
	reason: string;
};

export type PrepaymentMonth = {
	period: IsoMonth;
	/** The prepayments charged for the month (Soll). */
	charged: number;
	/** What the tenant paid of them (geleistet), operating and heating cost apart. */
	operatingCostPrepayment: number;
	heatingCostPrepayment: number;
	/** The paid prepayments of the month, the amount the statement credits. */
	amount: number;
	/**
	 * From the rent account, or from the rent history for a month before the rent account starts
	 * (counted as paid; arrears from before are in the opening balance).
	 */
	source: 'ledger' | 'history';
};

export type PersonsPeriod = { from: IsoDate; to: IsoDate; persons: number };

/** The frozen per-lease result (statement_results.result); the PDF prints exactly this. */
export type LeaseStatement = {
	/** Absent on older approvals, whose letters keep one row per item in the original order. */
	costTableVersion?: 2;
	/** The calculation for systems supplying this lease, frozen with its cost lines. */
	heatingNotes?: string[];
	translatedHeatingNotes?: string[];
	leaseId: string;
	leaseKind: LeaseKind;
	/** Language for generated letters; absent or `de` prints German only. */
	letterLanguage?: LetterLanguage;
	/** Lease already ended when computed. Absent on older frozen statements. */
	endedOn?: IsoDate;
	/** The landlord explicitly approved this recipient after the lease ended. */
	recipientConfirmed?: boolean;
	paymentSource?: PaymentSource;
	/** Absent on old letters, whose payment instructions retain the original wording. */
	paymentRoute?: 'manual' | 'transfer';
	property: { name: string; street: string; postalCode: string; city: string };
	period: { start: IsoDate; end: IsoDate; days: number };
	landlord: Landlord;
	tenants: StatementTenant[];
	units: { id: string; name: string; floorArea: number | null }[];
	/** The part of the period the lease ran. */
	occupancy: { start: IsoDate; end: IsoDate; days: number };
	persons: PersonsPeriod[];
	lines: CostLine[];
	excluded: ExcludedLine[];
	/**
	 * The tenant buys gas or heat directly from the supplier (heating cost model tenant_contract),
	 * so the letter says the fuel is not part of it. Absent in results frozen before it existed.
	 */
	ownHeatingContract?: boolean;
	/**
	 * Use the addressing rules frozen with the tenants (explicit roles or legacy family/main).
	 * Results frozen before this flag existed name every tenant.
	 */
	namesOneTenant?: boolean;
	prepayments: PrepaymentMonth[];
	costsTotal: number;
	/** The paid prepayments (geleistete Vorauszahlungen). */
	prepaymentsTotal: number;
	/**
	 * Prepayments charged on the rent account but not paid. The balance contains them, so the
	 * posting of the balance takes them off the rent account, where they would count twice.
	 */
	unpaidPrepayments: number;
	/** costs − paid prepayments; positive = Nachzahlung, negative = Guthaben. */
	balance: number;
	/** § 556 Abs. 3 BGB: the statement must reach the tenant by this day. */
	deadline: IsoDate;
	/** The deadline had passed when the statement was computed (residential leases only). */
	late: boolean;
	warnings: StatementWarning[];
	/** The Kostenarten of the lease's lines against the previous statement. */
	comparison: CostComparison | null;
	/** Set on approval. */
	approvedOn: IsoDate | null;
	/**
	 * Set on approval for a Guthaben (or nothing to pay): 30 days after the approval. A Nachzahlung
	 * is due 30 days after the statement reached the tenant, so it has no date here.
	 */
	dueDate: IsoDate | null;
	/**
	 * Set on approval: what the statement claims, the balance or, after the deadline, less (0 for
	 * a late residential Nachzahlung).
	 */
	posted: number | null;
};

export type PropertyItem = {
	/** Frozen for the overview in the receipt package. */
	receipt?: StatementReceipt;
	/** Link a separately distributed amount back to its sole original receipt. */
	receiptId?: string;
	/** A carried opening balance has no receipt in the current year. */
	opening?: boolean;
	itemId: string;
	description: string;
	categoryName: string;
	keyName: string;
	keyKind: AllocationKeyKind;
	/** Cost in the period. */
	total: number;
	allocable: boolean;
	/**
	 * Distributed over the units: the total less the landlord's CO₂ share and what no weight
	 * carries, or what the amounts of a `direct` key add up to.
	 */
	allocated: number;
	landlordCo2Share: number;
	vacancyShare: number;
	excludedShare: number;
	/**
	 * Not distributed: a `direct` key whose unit amounts do not add up to the item, or a key that
	 * gives no unit (or no lease of a unit) a weight.
	 */
	unallocated: number;
	co2?: Co2Disclosure;
};

export type LeaseTotals = {
	leaseId: string;
	label: string;
	units: string;
	tenants: string;
	costsTotal: number;
	prepaymentsTotal: number;
	balance: number;
};

/** The property-level result (operating_cost_statements.result), frozen on approval. */
export type PropertyResult = {
	roomReviews?: RoomReview[];
	roomParts?: (RoomPart & { itemId: string; description: string; excluded: boolean })[];
	heating?: HeatingReport[];
	hasHeatingItems?: boolean;
	propertyId: string;
	propertyName: string;
	period: { start: IsoDate; end: IsoDate; days: number };
	items: PropertyItem[];
	costsTotal: number;
	allocableTotal: number;
	nonAllocableTotal: number;
	landlordCo2Share: number;
	vacancyShare: number;
	/** Shares kept by the landlord because of Pauschale and Inklusivmiete leases. */
	excludedTotal: number;
	unallocatedTotal: number;
	leases: LeaseTotals[];
	leaseCount: number;
	/** Sum of the positive balances. */
	nachzahlungen: number;
	/** Sum of the negative balances, as a positive number. */
	guthaben: number;
	deadline: IsoDate;
	late: boolean;
	warnings: StatementWarning[];
	/** The allocable Kostenarten against the previous statement. */
	comparison: CostComparison | null;
	approvedOn: IsoDate | null;
};

export type StatementResult = { property: PropertyResult; leases: LeaseStatement[] };

// Small helpers shared with the pages

/**
 * The allocable Gesamtkosten per Kostenart against the previous statement's, in the order of the
 * items, the Kostenarten only the previous period had last. `only` keeps the named Kostenarten,
 * e.g. those of one lease. Null without a previous statement or without a Kostenart to show.
 */
export function costComparison(
	items: readonly Pick<PropertyItem, 'categoryName' | 'total' | 'allocable'>[],
	previous: PreviousPeriod | null | undefined,
	only?: ReadonlySet<string>
): CostComparison | null {
	if (!previous) return null;
	const current = new Map<string, number>();
	for (const item of items) {
		if (item.allocable)
			current.set(item.categoryName, (current.get(item.categoryName) ?? 0) + item.total);
	}
	const before = new Map(previous.categories.map((category) => [category.name, category.total]));
	const names = [...new Set([...current.keys(), ...before.keys()])].filter(
		(name) => !only || only.has(name)
	);
	if (names.length === 0) return null;
	return {
		previous: { start: previous.start, end: previous.end },
		rows: names.map((name) => ({
			categoryName: name,
			previous: before.get(name) ?? null,
			current: current.get(name) ?? null
		}))
	};
}

/**
 * The change from `previous` to `current` in whole percent with its sign: `+12 %`, `−3 %`,
 * `±0 %`; `–` when one side is missing or was zero.
 */
export function changeLabel(previous: number | null, current: number | null): string {
	if (previous === null || current === null || previous === 0) return '–';
	const percent = Math.round(((current - previous) / previous) * 100);
	if (percent === 0) return '±0\u00a0%';
	return `${percent > 0 ? '+' : '−'}${Math.abs(percent)}\u00a0%`;
}

/** The German message when the period is not a valid statement period, else undefined. */
export function validatePeriod(start: IsoDate, end: IsoDate): string | undefined {
	if (end < start) return 'Das Ende des Zeitraums liegt vor dem Beginn.';
	// Prepayments are charged per month; a period that cuts a month would count it in full.
	if (!start.endsWith('-01') || end !== lastOfMonth(monthOf(end))) {
		return 'Der Abrechnungszeitraum muss am Ersten eines Monats beginnen und am Letzten eines Monats enden.';
	}
	if (addMonths(start, MAX_PERIOD_MONTHS) <= end) {
		return `Der Abrechnungszeitraum darf höchstens ${MAX_PERIOD_MONTHS} Monate umfassen (§ 556 Abs. 3 BGB).`;
	}
	return undefined;
}

/**
 * The end of the twelfth month after the day: § 556 Abs. 3 BGB counts both the statement
 * deadline (after the period end) and the Einwendungsfrist (after the receipt) to the end of
 * that month ("bis zum Ablauf des zwölften Monats").
 */
function endOfTwelfthMonth(day: IsoDate, months: number): IsoDate {
	return lastOfMonth(monthOf(addMonths(day, months)));
}

/** § 556 Abs. 3 Satz 2 BGB: the statement must reach the tenant by this day. */
export function statementDeadline(periodEnd: IsoDate): IsoDate {
	return endOfTwelfthMonth(periodEnd, DEADLINE_MONTHS);
}

/** § 556 Abs. 3 Satz 5 BGB: the tenant may object until this day. */
export function objectionDeadline(deliveredOn: IsoDate): IsoDate {
	return endOfTwelfthMonth(deliveredOn, OBJECTION_MONTHS);
}

/** `2025` for a calendar year, else `01.07.2025 – 30.06.2026`. */
export function periodLabel(
	start: IsoDate,
	end: IsoDate,
	date: (value: IsoDate) => string = formatDate
): string {
	if (start.endsWith('-01-01') && end === `${start.slice(0, 4)}-12-31`) return start.slice(0, 4);
	return `${date(start)} – ${date(end)}`;
}

export function balanceLabel(balance: number): 'Nachzahlung' | 'Guthaben' | 'ausgeglichen' {
	return balance > 0 ? 'Nachzahlung' : balance < 0 ? 'Guthaben' : 'ausgeglichen';
}

/**
 * § 560 Abs. 4 BGB: the monthly prepayments the statement suggests, a twelfth of the year's
 * costs, split into operating and heating cost like the two prepayment columns. A lease that ran
 * only part of the period is scaled to a full year. Null for a kind without a line (a Pauschale,
 * or no such cost), so the current prepayment stays.
 */
export function suggestedPrepayments(lease: LeaseStatement): {
	operating: number | null;
	heating: number | null;
} {
	const { operating, heating } = projectPrepayments(prepaymentBasis(lease));
	return { operating, heating };
}

/** The lease's label in the statement: unit names, then the tenants. */
export function leaseLabel(units: { name: string }[], tenants: StatementTenant[]): string {
	const names = leaseTenantName(tenants);
	const unitNames = units.map((unit) => unit.name).join(' + ');
	return names ? `${unitNames} · ${names}` : unitNames;
}

// Occupancy

function term(lease: Pick<StatementLease, 'startDate' | 'endDate'>): DateRange {
	return { start: lease.startDate, end: lease.endDate ?? '9999-12-31' };
}

export { personsOn } from './room-allocation';

/** The persons of the lease as periods within its occupancy, for the statement. */
function personsPeriods(lease: StatementLease, range: DateRange): PersonsPeriod[] {
	const periods: PersonsPeriod[] = [];
	for (let day = range.start; day <= range.end; day = addDays(day, 1)) {
		const persons = personsOn(lease.persons, day);
		const last = periods.at(-1);
		if (last && last.persons === persons) last.to = day;
		else periods.push({ from: day, to: day, persons });
	}
	return periods;
}

type Occupant = { lease: StatementLease; range: DateRange; days: number; personDays: number };

type Segment = { start: IsoDate; end: IsoDate; leaseId: string | null };

type UnitOccupancy = {
	unit: StatementUnit;
	/** In order of their start. */
	leases: Occupant[];
	vacancyDays: number;
	vacancyPersonDays: number;
	hasRoomVacancy: boolean;
	/** The period cut at every lease start and end; each piece has one occupant or none. */
	segments: Segment[];
};

function occupancyOf(
	unit: StatementUnit,
	leases: readonly StatementLease[],
	period: DateRange,
	vacancyPersons: number
): UnitOccupancy {
	const occupants: Occupant[] = [];
	for (const lease of leases) {
		if (!lease.unitIds.includes(unit.id)) continue;
		const range = overlap(period, term(lease));
		if (!range) continue;
		occupants.push({ lease, range, days: daysInclusive(range.start, range.end), personDays: 0 });
	}
	occupants.sort(
		(a, b) => a.range.start.localeCompare(b.range.start) || a.lease.id.localeCompare(b.lease.id)
	);

	let vacancyDays = 0;
	let emptyPersonDays = 0;
	let hasRoomVacancy = false;
	const contracts = occupants.map(({ lease }) =>
		lease.unitIds[0] === unit.id ? lease : { ...lease, roomId: null }
	);
	for (let day = period.start; day <= period.end; day = addDays(day, 1)) {
		let covered = false;
		for (const occupant of occupants) {
			if (occupant.range.start <= day && day <= occupant.range.end) {
				covered = true;
				occupant.personDays += personsOn(occupant.lease.persons, day);
			}
		}
		if (!covered) vacancyDays += 1;
		const vacantRooms = unit.roomLayout && roomVacancy(unit.roomLayout, contracts, day);
		if (vacantRooms) hasRoomVacancy = true;
		emptyPersonDays += vacantRooms ?? (covered ? 0 : vacancyPersons);
	}

	const cuts = new Set<IsoDate>([period.start]);
	for (const occupant of occupants) {
		cuts.add(occupant.range.start);
		const next = addDays(occupant.range.end, 1);
		if (next <= period.end) cuts.add(next);
	}
	const sorted = [...cuts].sort();
	const segments: Segment[] = [];
	sorted.forEach((start, index) => {
		const end = index + 1 < sorted.length ? addDays(sorted[index + 1], -1) : period.end;
		const occupant = occupants.find(
			(candidate) => candidate.range.start <= start && start <= candidate.range.end
		);
		const leaseId = occupant?.lease.id ?? null;
		const last = segments.at(-1);
		if (last && last.leaseId === leaseId) last.end = end;
		else segments.push({ start, end, leaseId });
	});

	return {
		unit,
		leases: occupants,
		vacancyDays,
		// Nobody lives in a parking space: a vacant one counts no persons, only a vacant flat does.
		vacancyPersonDays: unit.kind === 'parking' ? 0 : emptyPersonDays,
		hasRoomVacancy,
		segments
	};
}

// Consumption of a unit and its split between the leases

type UsageSplit = {
	method?: SplitMethod;
	/** One weight per occupant in UnitOccupancy.leases order, then the vacancy. */
	weights: number[];
	/** The consumption or the share attributed to each occupant, for the share text. */
	detail: Wording[];
};

function usageSplit(
	occupancy: UnitOccupancy,
	meters: readonly Meter[],
	method: SplitMethod,
	usage: UnitConsumption,
	period: DateRange
): UsageSplit {
	const occupants = occupancy.leases;
	const index = (leaseId: string | null) =>
		leaseId === null ? occupants.length : occupants.findIndex((o) => o.lease.id === leaseId);
	const weights = new Array<number>(occupants.length + 1).fill(0);

	if (occupancy.segments.length <= 1) {
		weights[index(occupancy.segments[0]?.leaseId ?? null)] = 1;
		return { weights, detail: occupants.map(() => wording('', '')) };
	}

	if (method === 'readings') {
		occupancy.segments.forEach((segment, i) => {
			const next = occupancy.segments[i + 1];
			const to = next ? next.start : period.end;
			let value = 0;
			for (const meter of meters) value += meterConsumption(meter, segment.start, to).value;
			weights[index(segment.leaseId)] += value;
		});
	} else {
		for (const segment of occupancy.segments) {
			weights[index(segment.leaseId)] +=
				method === 'degree_days' ? degreeDays(segment) : daysInclusive(segment.start, segment.end);
		}
	}

	const total = weights.reduce((sum, weight) => sum + weight, 0);
	const detail = occupants.map((occupant, i) => {
		if (method === 'readings') {
			return wording(
				`davon ${formatNumber(weights[i])} ${usage.unit} laut Zwischenablesung`,
				`of which ${enNumber(weights[i])} ${usage.unit} by interim reading`
			);
		}
		if (method === 'degree_days') {
			const percent = total > 0 ? formatNumber((weights[i] / total) * 100, 1) : '0';
			return wording(
				`davon ${percent} % nach Gradtagszahlen`,
				`of which ${percent.replace(',', '.')}% by degree days`
			);
		}
		const days = daysText(occupant, daysInclusive(period.start, period.end));
		return wording('davon ' + days.de, 'of which ' + days.en);
	});
	return { method, weights, detail };
}

// The computation

type Component = {
	/** On a combined bill, retain the warm water subtotal for each lease. */
	water?: boolean;
	amount: number;
	/** Prefix for the share text of a mixed key, e.g. `70 % nach Verbrauch: `; '' otherwise. */
	label: Wording;
	keyTotal: Wording;
	/** One per circle unit; ignored when `direct` is set. */
	weights: number[];
	/** Amounts per circle unit for a `direct` key. */
	direct?: number[];
	unitShare: (unitIndex: number) => Wording;
	splitBy: 'days' | 'persons' | 'consumption';
	/** Per circle unit, when splitBy is consumption. */
	usageSplits?: UsageSplit[];
	/**
	 * Per circle unit, when splitBy is persons: the person-days the unit bears for each of its
	 * occupants (in UnitOccupancy.leases order), then for the vacancy.
	 */
	personSplits?: number[][];
	/** Per circle unit for a `direct` key: the amounts entered per lease, else null. */
	leaseAmounts?: (Map<string, number> | null)[];
	/** A consumption share split by floor area instead (§ 9a Abs. 2 HeizKV). */
	areaFallback?: boolean;
};

type Context = {
	input: StatementInput;
	period: DateRange;
	today: IsoDate;
	warnings: Map<string, { warning: StatementWarning; identity: HintIdentity }>;
	/** The leases that ran in the period. */
	leases: StatementLease[];
	/** Over the whole period, by unit. */
	occupancies: Map<string, UnitOccupancy>;
	/** Over the part of the period an item covers, by unit and range. */
	rangeOccupancies: Map<string, UnitOccupancy>;
	metersByUnit: Map<string, Meter[]>;
	usageCache: Map<string, UnitConsumption>;
	splitCache: Map<string, UsageSplit>;
};

/**
 * § 35a EStG sums per kind (Abs. 2 before Abs. 3) across a lease's lines; empty when none carry
 * labor cost. Used by both the statement letter and the statement page.
 */
export function taxReliefTotals(
	lines: readonly Pick<CostLine, 'taxRelief'>[]
): { kind: TaxReliefKind; amount: number }[] {
	const sums = new Map<TaxReliefKind, number>();
	for (const line of lines) {
		if (!line.taxRelief) continue;
		sums.set(line.taxRelief.kind, (sums.get(line.taxRelief.kind) ?? 0) + line.taxRelief.amount);
	}
	return (['household_service', 'craftsman'] as const)
		.filter((kind) => sums.has(kind))
		.map((kind) => ({ kind, amount: sums.get(kind)! }));
}

/**
 * Each lease's part of an item's § 35a labor cost: the prorated labor cost scaled to what the
 * leases bear of the allocated amount (so vacancy reduces it, while a CO₂ landlord share on fuel
 * does not), capped at what the leases actually pay, and split with `distributeCents` so the
 * certified parts add up.
 */
function taxReliefShares(
	item: StatementItem,
	parts: ReadonlyMap<string, { amount: number }>,
	itemOverlap: number,
	itemDays: number,
	allocated: number
): Map<string, number> {
	const relief = item.taxRelief;
	if (!relief || item.amount <= 0 || allocated <= 0) return new Map();
	const leaseIds = [...parts.keys()];
	const shares = leaseIds.map((leaseId) => Math.max(0, parts.get(leaseId)!.amount));
	const borne = shares.reduce((sum, share) => sum + share, 0);
	const periodLabor = proRata(relief.laborCost, itemOverlap, itemDays);
	const labor = Math.min(borne, periodLabor, Math.round((borne * periodLabor) / allocated));
	const amounts = distributeCents(labor, shares);
	return new Map(leaseIds.map((leaseId, index) => [leaseId, amounts[index]]));
}

function warn(
	ctx: Context,
	{ facts = [], ...warning }: StatementWarning & { facts?: HintFact[] }
): void {
	// Scope supplies the property and period start. The end distinguishes a shorter period.
	// Report a finding once even if several bills trigger it. Never lose an approval blocker.
	const identity: HintIdentity = [
		warning.code,
		ctx.period.end,
		warning.unitId ?? null,
		warning.leaseId ?? null,
		warning.meterId ?? null,
		warning.itemId ?? null,
		...facts
	];
	const key = JSON.stringify(identity);
	const known = ctx.warnings.get(key);
	if (!known || (warning.blocking && !known.warning.blocking)) {
		ctx.warnings.set(key, { warning, identity });
	}
}

function matchesMeterKind(meterKind: MeterKind, keyMeterKind: AllocationKeyMeterKind): boolean {
	return keyMeterKind === 'water'
		? meterKind === 'cold_water' || meterKind === 'hot_water'
		: meterKind === keyMeterKind;
}

function keyMeterKindLabel(kind: AllocationKeyMeterKind): string {
	return kind === 'water' ? 'Wasser' : meterKindLabels[kind];
}

function metersOf(ctx: Context, unitId: string, kind: AllocationKeyMeterKind): Meter[] {
	return (ctx.metersByUnit.get(unitId) ?? []).filter((meter) => matchesMeterKind(meter.kind, kind));
}

function meterLabel(meter: Meter): string {
	return meter.serialNumber
		? `${meterKindLabels[meter.kind]} ${meter.serialNumber}`
		: meterKindLabels[meter.kind];
}

function zaehlerHref(ctx: Context, meterId?: string): string {
	const base = `/objekte/${ctx.input.property.id}/zaehler`;
	return meterId ? `${base}?meter=${meterId}` : base;
}

/** The unit's consumption of a meter kind in the period, with the warnings it raises. */
function usageOf(ctx: Context, unit: StatementUnit, kind: AllocationKeyMeterKind): UnitConsumption {
	const cacheKey = `${unit.id}:${kind}`;
	const cached = ctx.usageCache.get(cacheKey);
	if (cached) return cached;

	const meters = metersOf(ctx, unit.id, kind);
	const usage = unitConsumption(meters, ctx.period.start, ctx.period.end);
	ctx.usageCache.set(cacheKey, usage);

	// A parking space has no meter of its own; its share of a consumption key is 0 without a word.
	if (meters.length === 0 && unit.kind !== 'parking') {
		warn(ctx, {
			code: 'missing_meter',
			facts: [kind],
			blocking: true,
			unitId: unit.id,
			href: zaehlerHref(ctx),
			message: `Die Einheit ${unit.name} hatte im Abrechnungszeitraum keinen Zähler für ${keyMeterKindLabel(kind)}. Ohne Verbrauch kann die Abrechnung nicht freigegeben werden.`
		});
	}
	for (const meterId of usage.missingMeterIds) {
		const meter = meters.find((candidate) => candidate.id === meterId)!;
		warn(ctx, {
			code: 'missing_reading',
			blocking: true,
			unitId: unit.id,
			meterId,
			href: zaehlerHref(ctx, meterId),
			message: `Für den Zähler ${meterLabel(meter)} der Einheit ${unit.name} fehlt ein Zählerstand am Anfang oder Ende des Zeitraums. Erfasse einen Stand oder eine Schätzung.`
		});
	}
	for (const meterId of usage.decreasingMeterIds) {
		const meter = meters.find((candidate) => candidate.id === meterId)!;
		warn(ctx, {
			code: 'decreasing_reading',
			blocking: true,
			unitId: unit.id,
			meterId,
			href: zaehlerHref(ctx, meterId),
			message: `Ein Zählerstand des Zählers ${meterLabel(meter)} der Einheit ${unit.name} ist kleiner als der vorige; korrigiere den Stand, oder trage bei einem Zählertausch den alten Zähler als ausgebaut ein und lege den neuen an.`
		});
	}
	for (const meterId of usage.estimatedMeterIds) {
		const meter = meters.find((candidate) => candidate.id === meterId)!;
		warn(ctx, {
			code: 'estimated_reading',
			facts: [meter.kind, estimatedReadings(meter, ctx.period).map((r) => [r.readAt, r.value])],
			blocking: false,
			unitId: unit.id,
			meterId,
			href: zaehlerHref(ctx, meterId),
			message: `Der Verbrauch der Einheit ${unit.name} am Zähler ${meterLabel(meter)} beruht auf einem geschätzten Zählerstand.`
		});
	}
	return usage;
}

function splitOf(
	ctx: Context,
	unit: StatementUnit,
	kind: AllocationKeyMeterKind,
	usage: UnitConsumption
): UsageSplit {
	const cacheKey = `${unit.id}:${kind}`;
	const cached = ctx.splitCache.get(cacheKey);
	if (cached) return cached;
	const occupancy = ctx.occupancies.get(unit.id)!;
	// The apartment meter cannot identify simultaneous room users. Their periods
	// and actual consumption are reviewed separately on the draft.
	if (occupancy.leases.some((o) => o.lease.roomId && o.lease.unitIds[0] === unit.id)) {
		return { weights: [], detail: [] };
	}
	const meters = metersOf(ctx, unit.id, kind);
	const cuts = occupancy.segments.slice(1).map((segment) => segment.start);
	const interim = interimReadings(meters, cuts);
	const method = interim.complete ? 'readings' : kind === 'heat' ? 'degree_days' : 'days';
	const split = usageSplit(occupancy, meters, method, usage, ctx.period);
	ctx.splitCache.set(cacheKey, split);
	if (!interim.complete && meters.length > 0) {
		// During a gap in service there is no meter to open. Link to the property's meter list.
		for (const meter of interim.missing.length ? interim.missing : [undefined]) {
			const changes = occupancy.segments.slice(1).flatMap(({ start, leaseId }, index) => {
				const at = interimReadings(meter ? [meter] : meters, [start]);
				if (meter ? !at.missing.length : at.complete) return [];
				return [[start, occupancy.segments[index].leaseId, leaseId]];
			});
			warn(ctx, {
				code: 'no_interim_reading',
				facts: [meter?.kind ?? kind, method, changes],
				blocking: false,
				unitId: unit.id,
				meterId: meter?.id,
				href: zaehlerHref(ctx, meter?.id),
				message: `Beim Wechsel in der Einheit ${unit.name} fehlt eine Zwischenablesung für ${meter ? meterLabel(meter) : keyMeterKindLabel(kind)}. Der Verbrauch wird nach ${method === 'degree_days' ? 'Gradtagszahlen' : 'Tagen'} aufgeteilt.`
			});
		}
	}
	return split;
}

/**
 * The unit's occupancy over the part of the period a cost item covers: an item for January to
 * September is shared by the leases (and the vacancy) of those months only, by their days or
 * person-days within them.
 */
function occupancyIn(ctx: Context, unit: StatementUnit, range: DateRange): UnitOccupancy {
	if (range.start === ctx.period.start && range.end === ctx.period.end) {
		return ctx.occupancies.get(unit.id)!;
	}
	const cacheKey = `${unit.id}:${range.start}:${range.end}`;
	const cached = ctx.rangeOccupancies.get(cacheKey);
	if (cached) return cached;
	const occupancy = occupancyOf(unit, ctx.leases, range, ctx.input.property.vacancyPersons);
	ctx.rangeOccupancies.set(cacheKey, occupancy);
	return occupancy;
}

function daysText(occupant: Occupant, rangeDays: number): Wording {
	return wording(
		`${occupant.days} von ${rangeDays} Tagen`,
		`${occupant.days} of ${rangeDays} days`
	);
}

/**
 * Whether the unit counts under the area and the units key of its circle. A parking space is no
 * Einheit and has no Wohnfläche next to flats and commercial units, so it counts only in a circle
 * of parking spaces alone (a Tiefgarage); a lease that rents one with its flat counts once.
 */
function countsByAreaAndUnits(unit: StatementUnit, circleUnits: StatementUnit[]): boolean {
	return unit.kind !== 'parking' || circleUnits.every((other) => other.kind === 'parking');
}

/**
 * The floor area the area key weighs the unit with; see countsByAreaAndUnits. A key by heated
 * area takes the heated area where the unit has one and its floor area otherwise.
 */
function weighedArea(unit: StatementUnit, circleUnits: StatementUnit[], heated = false): number {
	if (!countsByAreaAndUnits(unit, circleUnits)) return 0;
	return (heated ? (unit.heatedArea ?? unit.floorArea) : unit.floorArea) ?? 0;
}

function areaComponent(
	ctx: Context,
	amount: number,
	circleUnits: StatementUnit[],
	label: Wording,
	heated: boolean
): Component {
	const weights = circleUnits.map((unit) => {
		if (
			unit.floorArea === null &&
			(!heated || unit.heatedArea === null) &&
			unit.kind !== 'parking'
		) {
			warn(ctx, {
				code: 'missing_area',
				blocking: true,
				unitId: unit.id,
				href: `/objekte/${ctx.input.property.id}/einheiten/${unit.id}/bearbeiten`,
				message: `Für die Einheit ${unit.name} fehlt die Wohnfläche; ohne sie bekämen die anderen Einheiten ihren Anteil nach Fläche. Trag die Fläche ein, bevor du die Abrechnung freigibst.`
			});
		}
		return weighedArea(unit, circleUnits, heated);
	});
	const total = weights.reduce((sum, weight) => sum + weight, 0);
	return {
		amount,
		label,
		keyTotal: wording(formatArea(total), `${enNumber(total)} m²`),
		weights,
		unitShare: (index) =>
			wording(
				`${formatArea(weights[index])} von ${formatArea(total)}`,
				`${enNumber(weights[index])} m² of ${enNumber(total)} m²`
			),
		splitBy: 'days'
	};
}

function consumptionComponent(
	ctx: Context,
	amount: number,
	circleUnits: StatementUnit[],
	key: StatementKey,
	heating: boolean,
	label: Wording,
	/** The label when § 9a Abs. 2 HeizKV moves the component to the floor area. */
	fallbackLabel: Wording
): Component {
	const kind = key.meterKind ?? 'heat';
	const usages = circleUnits.map((unit) => usageOf(ctx, unit, kind));
	const usageSplits = circleUnits.map((unit, index) => splitOf(ctx, unit, kind, usages[index]));
	const weights = usages.map((usage) => usage.value);
	const total = weights.reduce((sum, weight) => sum + weight, 0);
	const unitOfMeasure = usages.find((usage) => usage.unit)?.unit ?? '';

	// § 9a Abs. 2 HeizKV applies to heating and hot water charges. The same hot water reading
	// can also count towards fresh water or wastewater, which keep their consumption shares.
	const area = (filter: (index: number) => boolean) =>
		circleUnits.reduce(
			(sum, unit, index) =>
				sum + (filter(index) ? weighedArea(unit, circleUnits, key.heatedArea) : 0),
			0
		);
	const estimatedArea = area((index) => usages[index].estimatedMeterIds.length > 0);
	const totalArea = area(() => true);
	if (heating && totalArea > 0 && estimatedArea / totalArea > ESTIMATED_AREA_LIMIT) {
		warn(ctx, {
			code: 'estimated_share',
			facts: [
				kind,
				factSet(
					circleUnits.map((unit, i) => [
						unit.id,
						weighedArea(unit, circleUnits, key.heatedArea),
						[...usages[i].estimatedMeterIds].sort()
					])
				)
			],
			blocking: false,
			href: zaehlerHref(ctx),
			message: `Geschätzte Verbräuche (${keyMeterKindLabel(kind)}) betreffen mehr als 25 % der Fläche; deshalb werden diese Kosten nur nach Fläche verteilt (§ 9a Abs. 2 HeizKV). Prüfe die Zählerstände.`
		});
		return {
			...areaComponent(ctx, amount, circleUnits, fallbackLabel, key.heatedArea),
			areaFallback: true
		};
	}

	return {
		amount,
		label,
		keyTotal: wording(
			`${formatNumber(total)} ${unitOfMeasure}`.trim(),
			`${enNumber(total)} ${unitOfMeasure}`.trim()
		),
		weights,
		unitShare: (index) => {
			const estimated = usages[index].estimatedMeterIds.length > 0;
			return wording(
				`${formatNumber(weights[index])} von ${formatNumber(total)} ${unitOfMeasure}`.trim() +
					(estimated ? ' (geschätzt)' : ''),
				`${enNumber(weights[index])} of ${enNumber(total)} ${unitOfMeasure}`.trim() +
					(estimated ? ' (estimated)' : '')
			);
		},
		splitBy: 'consumption',
		usageSplits
	};
}

function componentsOf(
	ctx: Context,
	item: StatementItem,
	key: StatementKey,
	allocated: number,
	co2LandlordAmount: number,
	circleUnits: StatementUnit[],
	range: DateRange,
	itemDays: number,
	heating: boolean
): Component[] {
	const itemOverlap = daysInclusive(range.start, range.end);
	const occupancy = (unit: StatementUnit) => occupancyIn(ctx, unit, range);
	switch (key.kind) {
		case 'area':
			return [
				areaComponent(
					ctx,
					allocated,
					circleUnits,
					key.heatedArea ? wording('nach beheizter Fläche: ', 'by heated area: ') : wording('', ''),
					key.heatedArea
				)
			];
		case 'persons': {
			// The persons live in the lease, not in each of its units: a lease that rents a parking
			// space with the flat counts its person-days once, on its first unit in the circle (the
			// main unit, when the circle has it).
			const circleUnitIds = new Set(circleUnits.map((unit) => unit.id));
			const bearer = (lease: StatementLease) => lease.unitIds.find((id) => circleUnitIds.has(id));
			const personSplits = circleUnits.map((unit) => {
				const occ = occupancy(unit);
				// The landlord bears the vacancy; counted with no persons, the other tenants would.
				if (
					occ.vacancyDays > 0 &&
					unit.kind !== 'parking' &&
					ctx.input.property.vacancyPersons === 0
				) {
					// Several bills can overlap the same vacancy. Point to the unit once.
					const vacant = ctx.occupancies.get(unit.id)!.segments.filter((s) => !s.leaseId);
					warn(ctx, {
						code: 'vacancy_without_persons',
						facts: [unit.id, vacant.map((s) => [s.start, s.end])],
						blocking: false,
						href: `/objekte/${ctx.input.property.id}/bearbeiten`,
						message: `Beim Umlageschlüssel „Personen“ zählt der Leerstand in der Einheit ${unit.name} mit 0 Personen. So tragen die übrigen Mieter die Kosten des Leerstands. Das Leerstandsrisiko liegt beim Vermieter. Setze „Personen bei Leerstand“ auf mindestens 1.`
					});
				}
				return [
					...occ.leases.map((o) => (bearer(o.lease) === unit.id ? o.personDays : 0)),
					occ.vacancyPersonDays
				];
			});
			const weights = personSplits.map((split) => split.reduce((sum, days) => sum + days, 0));
			const total = weights.reduce((sum, weight) => sum + weight, 0);
			return [
				{
					amount: allocated,
					label: wording('', ''),
					keyTotal: wording(
						`${formatNumber(total)} Personentage`,
						`${enNumber(total)} person-days`
					),
					weights,
					unitShare: (index) =>
						wording(
							`${formatNumber(weights[index])} von ${formatNumber(total)} Personentagen`,
							`${enNumber(weights[index])} of ${enNumber(total)} person-days`
						),
					splitBy: 'persons',
					personSplits
				}
			];
		}
		case 'units': {
			// Parking spaces count only in a circle of their own (countsByAreaAndUnits), so a lease
			// with a flat and a parking space has one share, not two.
			const weights: number[] = circleUnits.map((unit) =>
				countsByAreaAndUnits(unit, circleUnits) ? 1 : 0
			);
			const total = weights.reduce((sum, weight) => sum + weight, 0);
			return [
				{
					amount: allocated,
					label: wording('', ''),
					keyTotal: wording(`${total} Einheiten`, `${total} units`),
					weights,
					unitShare: (index) =>
						wording(
							`${weights[index]} von ${total} Einheiten`,
							`${weights[index]} of ${total} units`
						),
					splitBy: 'days'
				}
			];
		}
		case 'consumption':
			return [
				consumptionComponent(
					ctx,
					allocated,
					circleUnits,
					key,
					heating,
					wording('', ''),
					wording(
						'nach Fläche statt Verbrauch (§ 9a Abs. 2 HeizKV): ',
						'by area in place of consumption (§ 9a (2) HeizKV): '
					)
				)
			];
		case 'mixed': {
			const percent = key.consumptionPercent ?? HEIZKV_CONSUMPTION_PERCENT.max;
			const byConsumption = proRata(allocated, percent, 100);
			const area = key.heatedArea ? 'beheizter Fläche' : 'Fläche';
			const areaEn = key.heatedArea ? 'heated area' : 'floor area';
			return [
				consumptionComponent(
					ctx,
					byConsumption,
					circleUnits,
					key,
					heating,
					wording(`${percent} % nach Verbrauch: `, `${percent}% by consumption: `),
					wording(
						`${percent} % nach ${area} statt Verbrauch (§ 9a Abs. 2 HeizKV): `,
						`${percent}% by ${areaEn} in place of consumption (§ 9a (2) HeizKV): `
					)
				),
				areaComponent(
					ctx,
					allocated - byConsumption,
					circleUnits,
					wording(`${100 - percent} % nach ${area}: `, `${100 - percent}% by ${areaEn}: `),
					key.heatedArea
				)
			];
		}
		case 'custom': {
			const weights = circleUnits.map((unit) => {
				const share = key.shares.find((candidate) => candidate.unitId === unit.id);
				if (!share) {
					warn(ctx, {
						code: 'missing_share',
						facts: [key.id],
						blocking: false,
						unitId: unit.id,
						href: '/betriebskosten/schluessel',
						message: `Der Umlageschlüssel „${key.name}“ hat keinen Anteil für die Einheit ${unit.name}.`
					});
				}
				return share?.share ?? 0;
			});
			const total = weights.reduce((sum, weight) => sum + weight, 0);
			return [
				{
					amount: allocated,
					label: wording('', ''),
					keyTotal: wording(`${formatNumber(total)} Anteile`, `${enNumber(total)} shares`),
					weights,
					unitShare: (index) =>
						wording(
							`${formatNumber(weights[index])} von ${formatNumber(total)} Anteilen`,
							`${enNumber(weights[index])} of ${enNumber(total)} shares`
						),
					splitBy: 'days'
				}
			];
		}
		case 'direct': {
			// The amounts of the Messdienst, prorated like the item (rounded on the running sum, so
			// amounts that add up to the bill still add up to its share of the period); the
			// landlord's CO₂ share is taken off in proportion.
			// Amounts per lease are the Messdienst's per Nutzer after a Zwischenablesung, each for
			// the lease's own days in the item's period: each is prorated to the lease's days in the
			// period too, the unit bears their sum and they split it instead of the days.
			const itemPeriod = { start: item.periodStart, end: item.periodEnd };
			const leaseAmounts = circleUnits.map((unit) => {
				const rows = item.unitAmounts.filter(
					(candidate) => candidate.unitId === unit.id && candidate.leaseId !== null
				);
				if (rows.length === 0) return null;
				return new Map(
					rows.map((row) => {
						const lease = ctx.leases.find((candidate) => candidate.id === row.leaseId);
						const covered = lease && overlap(itemPeriod, term(lease));
						const inRange = lease && overlap(range, term(lease));
						const amount =
							covered && inRange
								? proRata(
										row.amount,
										daysInclusive(inRange.start, inRange.end),
										daysInclusive(covered.start, covered.end)
									)
								: 0;
						return [row.leaseId!, amount];
					})
				);
			});
			const entered = circleUnits.map((unit) =>
				item.unitAmounts
					.filter((candidate) => candidate.unitId === unit.id)
					.reduce((sum, candidate) => sum + candidate.amount, 0)
			);
			// § 9b HeizKV: at a tenant change the heating cost follows the Zwischenablesung; one
			// amount for the unit can only be split by days.
			if (heating) {
				circleUnits.forEach((unit, index) => {
					if (
						leaseAmounts[index] ||
						entered[index] === 0 ||
						occupancy(unit).leases.some((o) => o.lease.roomId && o.lease.unitIds[0] === unit.id)
					)
						return;
					if (occupancy(unit).segments.length <= 1) return;
					warn(ctx, {
						code: 'direct_by_days',
						facts: [
							entered[index],
							occupancy(unit).segments.map((s) => [s.leaseId, s.start, s.end])
						],
						blocking: false,
						itemId: item.id,
						unitId: unit.id,
						href: `/betriebskosten/belege/${item.id}`,
						message: `Beim Beleg „${item.description}“ hat die Einheit ${unit.name} im Zeitraum den Mieter gewechselt oder stand leer; ihr Betrag wird nach Tagen aufgeteilt. Trage die Beträge je Mietvertrag aus der Abrechnung des Messdienstleisters ein (§ 9b HeizKV).`
					});
				});
			}
			const running = entered.reduce((sum, amount) => sum + amount, 0);
			let unitRunning = 0;
			const given = entered.map((amount, index) => {
				const perLease = leaseAmounts[index];
				if (perLease) return [...perLease.values()].reduce((sum, part) => sum + part, 0);
				const before = proRata(unitRunning, itemOverlap, itemDays);
				unitRunning += amount;
				return proRata(unitRunning, itemOverlap, itemDays) - before;
			});
			// A credit note's amounts are negative: weigh by their size, so the landlord's (negative)
			// share of the CO₂ credit comes off in proportion too.
			const deduction = distributeCents(
				co2LandlordAmount,
				co2LandlordAmount < 0 ? given.map((amount) => -amount) : given
			);
			const direct = given.map((amount, index) => amount - deduction[index]);
			const sum = direct.reduce((total, amount) => total + amount, 0);
			if (running > item.amount) {
				// The tenants would pay more than the bill: for a credit note (negative), they would
				// get less of the credit than the landlord received. Amounts beyond a credit only
				// cost the landlord, like amounts below a bill.
				warn(ctx, {
					code: 'direct_mismatch',
					blocking: true,
					itemId: item.id,
					href: `/betriebskosten/belege/${item.id}`,
					message:
						item.amount < 0
							? `Die Beträge je Einheit der Gutschrift „${item.description}“ ergeben ${formatCents(running)}, die Gutschrift ${formatCents(item.amount)}; die Mieter erhielten weniger als die Gutschrift. Korrigiere die Beträge, bevor du die Abrechnung freigibst.`
							: `Die Beträge je Einheit des Belegs „${item.description}“ ergeben ${formatCents(running)}, mehr als der Beleg über ${formatCents(item.amount)}; korrigiere die Beträge, bevor du die Abrechnung freigibst.`
				});
			} else if (sum !== allocated) {
				warn(ctx, {
					code: 'direct_mismatch',
					facts: [
						sum,
						allocated,
						item.amount,
						factSet(item.unitAmounts.map((row) => [row.unitId, row.leaseId, row.amount]))
					],
					blocking: false,
					itemId: item.id,
					href: `/betriebskosten/belege/${item.id}`,
					message: `Die Beträge je Einheit des Belegs „${item.description}“ ergeben ${formatCents(sum)}, der Beleg ${formatCents(allocated)}; die Differenz bleibt beim Vermieter.`
				});
			}
			return [
				{
					amount: sum,
					label: wording('', ''),
					keyTotal: wording('laut Beleg', 'as invoiced'),
					weights: given,
					direct,
					unitShare: () => wording('Betrag laut Beleg', 'Amount as invoiced'),
					splitBy: 'days',
					leaseAmounts
				}
			];
		}
	}
}

/**
 * The lease is settled by a Pauschale for this kind of cost; the share stays with the landlord. A
 * tenant with an own supply contract buys the heat themselves, so what heating cost remains with
 * the landlord (Wartung der Etagenheizung, § 2 Nr. 4d BetrKV) is an operating cost like any other.
 */
function exclusionReason(lease: StatementLease, heating: boolean): string | undefined {
	if (heating && lease.heatingCostModel !== 'tenant_contract') {
		return lease.heatingCostModel === 'prepayment' ? undefined : 'Heizkostenpauschale';
	}
	if (lease.operatingCostModel === 'prepayment') return undefined;
	return lease.operatingCostModel === 'flat' ? 'Betriebskostenpauschale' : 'Inklusivmiete';
}

function billsAnything(lease: StatementLease): boolean {
	return lease.operatingCostModel === 'prepayment' || lease.heatingCostModel === 'prepayment';
}

type LeaseAccumulator = {
	lease: StatementLease;
	units: StatementUnit[];
	range: DateRange;
	lines: CostLine[];
	excluded: ExcludedLine[];
};

/**
 * How much of each month's `rent` charge the tenant has paid by `asOf`, the way the rent account
 * counts it for the Rückstand: payments and due credits settle the oldest charges first.
 */
function paidRent(lease: StatementLease, asOf: IsoDate): Map<IsoMonth, number> {
	const { reserved, total } = designatedRent(lease.charges, lease.payments, asOf, {
		startDate: lease.startDate,
		endDate: lease.endDate,
		ledgerStart: lease.ledgerStart,
		changes: lease.rentHistory
	});
	let available = -total;
	for (const payment of lease.payments) if (payment.date <= asOf) available += payment.amount;
	for (const charge of lease.charges) {
		if (charge.amount < 0 && charge.dueDate !== null && charge.dueDate <= asOf) {
			available -= charge.amount;
		}
	}
	// Oldest due first; charges that are not due yet come last.
	const dueKey = (charge: LedgerCharge) => charge.dueDate ?? '9999-12-31';
	const owed = lease.charges
		.filter((charge) => charge.amount > 0)
		.sort((a, b) => dueKey(a).localeCompare(dueKey(b)) || a.period.localeCompare(b.period));
	const paid = new Map<IsoMonth, number>();
	for (const charge of owed) {
		const designated = charge.kind === 'rent' ? (reserved.get(charge.period) ?? 0) : 0;
		const part = Math.max(0, Math.min(charge.amount - designated, available));
		available -= part;
		if (charge.kind === 'rent') paid.set(charge.period, part + designated);
	}
	return paid;
}

/**
 * Step 5: the prepayments the tenant paid (geleistete Vorauszahlungen), month by month. Once the
 * period is settled the landlord can no longer claim open prepayments on their own; they are part
 * of the Nachzahlung instead, so the statement credits what was paid, not what was charged
 * (decided on 21.10.2026). A payment settles the oldest charges
 * first, and within a month's rent the prepayments before the base rent (§ 366 Abs. 2 BGB: the
 * claim that gives the landlord the least security first). The months before the rent account
 * starts have no charges; their prepayments come from the rent history and count as paid.
 */
function prepaymentsOf(lease: StatementLease, range: DateRange, asOf: IsoDate): PrepaymentMonth[] {
	if (lease.prepaymentsElsewhere) return [];
	const rentByMonth = new Map(
		lease.charges
			.filter((charge) => charge.kind === 'rent')
			.map((charge) => [charge.period, charge])
	);
	const paidByMonth = paidRent(lease, asOf);
	const ledgerStart = trackedFrom(lease);
	return monthsInRange(monthOf(range.start), monthOf(range.end)).map((period) => {
		const charge = rentByMonth.get(period);
		const history = period < monthOf(ledgerStart);
		// A month of the rent account without a charge is not charged yet: nothing to credit.
		const amounts =
			charge ??
			(history
				? monthlyAmounts(
						lease.rentHistory,
						{ startDate: lease.startDate, endDate: lease.endDate },
						period
					)
				: { operatingCostPrepayment: 0, heatingCostPrepayment: 0 });
		// A Pauschale is not a prepayment: it is never settled.
		const operating =
			lease.operatingCostModel === 'prepayment' ? amounts.operatingCostPrepayment : 0;
		const heating = lease.heatingCostModel !== 'flat' ? amounts.heatingCostPrepayment : 0;
		const charged = operating + heating;
		const paid = history ? charged : Math.min(charged, paidByMonth.get(period) ?? 0);
		const [operatingCostPrepayment, heatingCostPrepayment] = distributeCents(paid, [
			operating,
			heating
		]);
		return {
			period,
			charged,
			operatingCostPrepayment,
			heatingCostPrepayment,
			amount: paid,
			source: history ? 'history' : 'ledger'
		};
	});
}

/**
 * Computes the statement for the property and period: the property result with the totals and
 * warnings, and one LeaseStatement per lease that occupied a unit in the period and pays
 * prepayments. Throws when the period is invalid (the form checks it first).
 */
export type ApprovalOptions = {
	recipientConfirmed?: boolean;
	/** The landlord is not to blame for missing the deadline (§ 556 Abs. 3 Satz 3 BGB). */
	lateApprovalJustified?: boolean;
	/** For a correction, the posting from the latest version delivered in time. */
	previousPosting?: number;
};

/**
 * The per-lease result as frozen on approval. The balance credits the paid prepayments only; the
 * unpaid ones are still charged on the rent account. So the posting is the claim less the unpaid
 * prepayments: together they make up the claim (`posted`), and nothing counts twice. § 556 Abs. 3
 * BGB: after the deadline a residential Nachzahlung is excluded, but not as far as it rests on
 * prepayments the tenant did not pay (BGH VIII ZR 261/06). The limit is zero or, for a correction,
 * the posting from the latest version delivered in time. A claim to pay is due 30 days after
 * the statement reached the tenant, so it has no due date yet; a credit is due 30 days after the
 * approval.
 */
export function approvalClaim(lease: LeaseStatement, options: ApprovalOptions = {}): number {
	const excluded =
		lease.late && lease.leaseKind === 'residential' && !options.lateApprovalJustified;
	const due = lease.balance - lease.unpaidPrepayments;
	const posting = excluded ? Math.min(due, options.previousPosting ?? 0) : due;
	return posting + lease.unpaidPrepayments;
}

export function approveLease(
	lease: LeaseStatement,
	approvedOn: IsoDate,
	options: ApprovalOptions = {}
): LeaseStatement {
	const posted = approvalClaim(lease, options);
	return {
		...lease,
		paymentRoute: paymentDestination(lease.landlord, lease.paymentSource).kind,
		paymentSource: undefined,
		// Editing links are for the draft only. A frozen letter is independent of live tenants.
		tenants: lease.tenants.map((tenant) => ({ ...tenant, id: undefined })),
		recipientConfirmed: options.recipientConfirmed || undefined,
		approvedOn,
		dueDate: posted > 0 ? null : addDays(approvedOn, DUE_DAYS),
		posted
	};
}

export function computeStatement(
	input: StatementInput,
	options: StatementOptions = {}
): StatementResult {
	const period = input.period;
	const periodError = validatePeriod(period.start, period.end);
	if (periodError) throw new Error(periodError);
	const today = options.today ?? berlinToday();
	const periodDays = daysInclusive(period.start, period.end);

	const unitById = new Map(input.units.map((unit) => [unit.id, unit]));
	const categoryById = new Map(input.categories.map((category) => [category.id, category]));
	const keyById = new Map(input.keys.map((key) => [key.id, key]));
	const circleById = new Map(input.circles.map((circle) => [circle.id, circle]));
	const metersByUnit = new Map<string, Meter[]>();
	for (const meter of input.meters) {
		if (!meter.unitId || !meterPeriod(meter, period)) continue;
		const list = metersByUnit.get(meter.unitId);
		if (list) list.push(meter);
		else metersByUnit.set(meter.unitId, [meter]);
	}

	const leases = input.leases
		.filter((lease) => overlap(period, term(lease)))
		.sort((a, b) => a.startDate.localeCompare(b.startDate) || a.id.localeCompare(b.id));
	const occupancies = new Map(
		input.units.map((unit) => [
			unit.id,
			occupancyOf(unit, leases, period, input.property.vacancyPersons)
		])
	);
	const ctx: Context = {
		input,
		period,
		today,
		warnings: new Map(),
		leases,
		occupancies,
		rangeOccupancies: new Map(),
		metersByUnit,
		usageCache: new Map(),
		splitCache: new Map()
	};

	for (const occupancy of occupancies.values()) {
		if (occupancy.leases.length === 0) {
			warn(ctx, {
				code: 'no_lease',
				blocking: false,
				unitId: occupancy.unit.id,
				href: `/objekte/${input.property.id}/einheiten/${occupancy.unit.id}`,
				message: `Die Einheit ${occupancy.unit.name} hatte im Zeitraum keinen Mietvertrag; ihr Anteil bleibt als Leerstand beim Vermieter.`
			});
		}
	}

	const accumulators = new Map<string, LeaseAccumulator>();
	for (const lease of leases) {
		const units = lease.unitIds.flatMap((unitId) => unitById.get(unitId) ?? []);
		if (units.length === 0) continue;
		const room = units[0].roomLayout?.rooms.find((r) => r.id === lease.roomId);
		if (room)
			units[0] = {
				...units[0],
				name: units[0].name + ' · ' + room.name,
				floorArea: room.floorArea
			};
		const range = overlap(period, term(lease))!;
		accumulators.set(lease.id, { lease, units, range, lines: [], excluded: [] });
	}

	const translate = input.leases.some((lease) => lease.letterLanguage === 'en');
	const originals = new Map(input.items.map((item) => [item.id, item]));
	// Assign each combination of category, key and circle a number within this statement.
	// Repeating their UUIDs on every line can exceed D1's row limit.
	const costGroups = new Map<string, number>();
	let systems: HeatingResult;
	try {
		const plants = readHeating(input.heating ?? null);
		systems = prepareHeating(input, plants);
		// The editor prefills the lots, but a draft can also be approved without opening it.
		const missingStock = input.previous?.fuelStocks?.filter(
			(stock) =>
				!plants.some(
					(plant) =>
						plant.source === stock.source &&
						plant.circleId === stock.circleId &&
						plant.opening.length
				)
		);
		if (missingStock?.length) {
			warn(ctx, {
				code: 'heating_setup',
				facts: [
					factSet(
						missingStock.map((stock) => [
							stock.source,
							stock.circleId,
							stock.closing.map((lot) => [lot.quantity, lot.cost, lot.co2Kg, lot.co2Cost])
						])
					)
				],
				blocking: false,
				message: `Für ${missingStock.map((stock) => `„${stock.name}“`).join(', ')} gab es am Ende der letzten Abrechnung noch Brennstoff. Prüfe unter „Heizkosten“ den Anfangsbestand. Der Restbestand ist in diesem Entwurf bisher nicht berücksichtigt.`
			});
		}
	} catch (error) {
		if (!(error instanceof HeatingError)) throw error;
		warn(ctx, { code: 'heating_setup', blocking: true, message: error.message });
		systems = prepareHeating(input, []);
	}
	const commonCosts = new Map<HeatingReport, number>();
	const items: PropertyItem[] = [];
	const roomReviews: RoomReview[] = [];
	const roomParts: NonNullable<PropertyResult['roomParts']> = [];
	let nonAllocableTotal = 0;
	let allocableTotal = 0;
	let landlordCo2Share = 0;
	let vacancyShare = 0;
	let excludedTotal = 0;
	let unallocatedTotal = 0;
	let costsTotal = 0;
	/** The allocable costs of the period per § 2 BetrKV item, for the Mieterbund comparison. */
	const byBetrkvItem = new Map<number, number>();

	// Step 1, CO₂: the tier follows the building's emissions per m² and year, so the kg of every
	// fuel bill of a circle (or of the property) are added up first, each prorated to the period.
	const circleUnitsOf = (item: StatementItem): StatementUnit[] => {
		const circle = item.billingCircleId ? circleById.get(item.billingCircleId) : undefined;
		return circle ? input.units.filter((unit) => circle.unitIds.includes(unit.id)) : input.units;
	};
	const co2GroupOf = (item: StatementItem): string =>
		item.billingCircleId && circleById.has(item.billingCircleId) ? item.billingCircleId : '';
	const hasCo2 = (item: StatementItem) =>
		Boolean(item.fuel) && item.co2Kg !== null && item.co2Cost !== null;
	const co2KgByGroup = new Map<string, number>();
	for (const item of systems.items) {
		const category = categoryById.get(item.categoryId);
		if (!hasCo2(item) || !category || !keyById.has(item.allocationKeyId)) continue;
		if (!item.allocable || !category.allocable) continue;
		const itemOverlap = overlapDays(period, { start: item.periodStart, end: item.periodEnd });
		if (itemOverlap === 0) continue;
		const itemDays = daysInclusive(item.periodStart, item.periodEnd);
		const group = co2GroupOf(item);
		co2KgByGroup.set(
			group,
			(co2KgByGroup.get(group) ?? 0) + (item.co2Kg! * itemOverlap) / itemDays
		);
	}
	// A period shorter than twelve months is scaled to the twelve months from its start.
	const yearDays = daysInclusive(period.start, addDays(addMonths(period.start, 12), -1));
	const annualCo2Kg = (item: StatementItem) =>
		Math.round((((co2KgByGroup.get(co2GroupOf(item)) ?? 0) * yearDays) / periodDays) * 10) / 10;

	for (const item of systems.items) {
		const system = systems.shares.get(item.id);
		const itemOverlap = overlapDays(period, { start: item.periodStart, end: item.periodEnd });
		if (itemOverlap === 0) continue;
		// The part of the period the item covers: its cost is shared by who occupied the units then.
		const range = overlap(period, { start: item.periodStart, end: item.periodEnd })!;
		const itemDays = daysInclusive(item.periodStart, item.periodEnd);
		// Step 1: the cost in the period. When the lease agrees a key other than the WEG's
		// (§ 556a Abs. 3 BGB), the tenant's share follows from the WEG total and that key.
		const agreed = item.association?.agreed;
		const effectiveAmount =
			item.association && agreed
				? proRata(item.association.total, agreed.keyShare, agreed.keyTotal)
				: item.amount;
		const total = proRata(effectiveAmount, itemOverlap, itemDays);
		costsTotal += total;
		const category = categoryById.get(item.categoryId);
		const key = keyById.get(item.allocationKeyId);
		const original = system?.opening ? undefined : originals.get(system?.receiptId ?? item.id);
		const summary: PropertyItem = {
			receipt: original && {
				amount: original.amount,
				...(original.description !== item.description && { description: original.description }),
				start: original.periodStart,
				end: original.periodEnd,
				days: daysInclusive(original.periodStart, original.periodEnd),
				periodDays: overlapDays(period, { start: original.periodStart, end: original.periodEnd })
			},
			...(system?.opening && { opening: true }),
			...(system?.receiptId && { receiptId: system.receiptId }),
			itemId: item.id,
			description: item.description,
			categoryName: category?.name ?? '',
			keyName: key?.name ?? '',
			keyKind: key?.kind ?? 'units',
			total,
			allocable: item.allocable && (category?.allocable ?? true),
			allocated: 0,
			landlordCo2Share: 0,
			vacancyShare: 0,
			excludedShare: 0,
			unallocated: 0
		};
		items.push(summary);
		for (const change of item.associationKeyChanges ?? []) {
			warn(ctx, {
				code: 'association_key_change',
				blocking: false,
				itemId: item.id,
				href: '/betriebskosten/belege/' + item.id,
				...keyChangeHint(change, item.description)
			});
		}
		if (!summary.allocable) {
			nonAllocableTotal += total;
			continue;
		}
		if (category?.betrkvItem) {
			byBetrkvItem.set(category.betrkvItem, (byBetrkvItem.get(category.betrkvItem) ?? 0) + total);
		}
		if (!category) {
			warn(ctx, {
				code: 'unknown_category',
				blocking: true,
				itemId: item.id,
				href: `/betriebskosten/belege/${item.id}`,
				message: `Der Beleg „${item.description}“ hat keine gültige Kostenart.`
			});
			continue;
		}
		if (!key) {
			warn(ctx, {
				code: 'unknown_key',
				blocking: true,
				itemId: item.id,
				href: `/betriebskosten/belege/${item.id}`,
				message: `Der Beleg „${item.description}“ hat keinen gültigen Umlageschlüssel.`
			});
			continue;
		}
		allocableTotal += total;
		const heating = category.consumptionBased;
		const fuelBill = item.fuel !== null || key.kind === 'consumption' || key.kind === 'mixed';
		// A delivery still in the tank contributes neither emissions nor a consumption line.
		if (system && total === 0) continue;
		const circleUnits =
			key.kind === 'direct'
				? input.units.filter((unit) => item.unitAmounts.some((entry) => entry.unitId === unit.id))
				: circleUnitsOf(item);
		// Step 6 check hoisted so tenant-contract maintenance bills (Etagenheizung) are not blocked
		// as unsplit connected systems.
		const occupants = circleUnits.flatMap((unit) => occupancyIn(ctx, unit, range).leases);
		const ownHeatingOnly =
			occupants.length > 0 &&
			occupants.every((occupant) => occupant.lease.heatingCostModel === 'tenant_contract');
		const unassignedFuel =
			heating &&
			item.fuel &&
			systems.reports.some((report) => report.circleId === (item.billingCircleId ?? ''));
		const unsplitCombined =
			category.betrkvItem === 6 &&
			!system &&
			!item.association &&
			!ownHeatingOnly &&
			key.kind !== 'direct';
		const consumptionCombined =
			unsplitCombined && (key.kind === 'mixed' || key.kind === 'consumption');
		if (
			(unassignedFuel && !system && key.kind !== 'direct' && !item.association) ||
			consumptionCombined
		) {
			warn(ctx, {
				code: 'heating_setup',
				blocking: true,
				itemId: item.id,
				message: consumptionCombined
					? `„${item.description}“ enthält Heizung und Warmwasser. Teile den Beleg unter „Heizkosten“ auf oder erfasse die Beträge des Messdienstes je Einheit.`
					: `Ordne die Brennstoffrechnung „${item.description}“ unter „Heizkosten“ einer Anlage zu. Prüfe bei einer getrennten Versorgung den Abrechnungskreis.`
			});
			summary.unallocated = total;
			unallocatedTotal += total;
			continue;
		}

		if (
			system?.role === 'fuel' &&
			!hasCo2(item) &&
			(item.fuel === 'gas' ||
				item.fuel === 'oil' ||
				item.fuel === 'lpg' ||
				system.report.source === 'oil' ||
				system.report.source === 'gas')
		) {
			warn(ctx, {
				code: 'heating_co2',
				facts: [
					system.report.source,
					system.report.circleId,
					item.fuel,
					item.fuelKwh,
					item.amount,
					item.co2Kg,
					item.co2Cost
				],
				blocking: false,
				itemId: item.id,
				href: system.opening ? undefined : `/betriebskosten/belege/${item.id}`,
				message: `Für „${item.description}“ fehlen CO₂-Angaben. Prüfe die Menge und die Kosten. Ohne diese Angaben bleibt der Vermieteranteil für diesen Brennstoff unberücksichtigt.`
			});
		}

		if (item.association && item.association.keyTotal > 0) {
			const { total: associationTotal, keyTotal, keyShare, key: keyLabel } = item.association;
			const expected = Math.round((associationTotal * keyShare) / keyTotal);
			if (Math.abs(expected - item.amount) > ASSOCIATION_TOLERANCE) {
				warn(ctx, {
					code: 'association_mismatch',
					facts: [associationTotal, keyTotal, keyShare, item.amount],
					blocking: false,
					itemId: item.id,
					href: `/betriebskosten/belege/${item.id}`,
					message: `Beim Beleg „${item.description}“ ergeben ${formatNumber(keyShare)} von ${formatNumber(keyTotal)} ${keyLabel} der Gesamtkosten der WEG (${formatCents(associationTotal)}) ${formatCents(expected)}, eingetragen sind ${formatCents(item.amount)}; prüfe die Werte aus der Hausgeldabrechnung.`
				});
			}
		}

		// Step 1, CO₂: the landlord's share of the CO₂ cost comes off before anything is allocated.
		let allocated = total;
		let co2: Co2Disclosure | undefined;
		const alreadyDeducted = item.co2AlreadyDeducted && key.kind === 'direct';
		if (
			item.co2AlreadyDeducted &&
			(!alreadyDeducted || !item.fuel || item.co2Kg === null || item.co2Cost === null)
		) {
			warn(ctx, {
				code: 'heating_co2',
				blocking: true,
				itemId: item.id,
				href: '/betriebskosten/belege/' + item.id,
				message:
					'Ein bereits erfolgter CO₂-Abzug setzt Einzelbeträge und vollständige CO₂-Angaben auf dem Beleg voraus.'
			});
		}
		if (item.fuel && item.co2Kg !== null && item.co2Cost !== null) {
			const co2Units = circleUnitsOf(item);
			// The Wohnfläche: a garage's area next to the flats would lower the kg per m² and so the
			// landlord's tier (countsByAreaAndUnits).
			const area = co2Units.reduce((sum, unit) => sum + weighedArea(unit, co2Units), 0);
			// One unit without its area understates the building's area and so overstates the kg
			// per m²: a higher tier would take too much from the tenants. Parking has no area.
			const missingArea = co2Units.filter(
				(unit) => unit.floorArea === null && unit.kind !== 'parking'
			);
			if (missingArea.length > 0) {
				warn(ctx, {
					code: 'co2_missing_area',
					facts: [missingArea.map((unit) => unit.id).sort()],
					blocking: true,
					itemId: item.id,
					href:
						missingArea.length === 1
							? `/objekte/${input.property.id}/einheiten/${missingArea[0].id}/bearbeiten`
							: `/objekte/${input.property.id}`,
					message: `Für die CO₂-Kostenaufteilung des Belegs „${item.description}“ fehlt die Wohnfläche der ${missingArea.length === 1 ? 'Einheit' : 'Einheiten'} ${missingArea.map((unit) => unit.name).join(', ')}; ohne sie lässt sich der Anteil des Vermieters nicht bestimmen.`
				});
			} else if (area <= 0) {
				warn(ctx, {
					code: 'co2_missing_area',
					blocking: true,
					itemId: item.id,
					href: `/objekte/${input.property.id}`,
					message: `Für die CO₂-Kostenaufteilung des Belegs „${item.description}“ fehlt die Wohnfläche der Einheiten; ohne sie lässt sich der Anteil des Vermieters nicht bestimmen.`
				});
			}
			const co2Cost = proRata(item.co2Cost, itemOverlap, itemDays);
			const buildingCo2Kg = annualCo2Kg(item);
			const split = splitCo2Cost({
				co2Kg: buildingCo2Kg,
				co2Cost,
				area,
				use: input.property.buildingUse
			});
			co2 = {
				...(system &&
					system.role === 'fuel' &&
					(system.report.source === 'oil' || system.report.source === 'pellets') && {
						fromStock: true
					}),
				fuel: item.fuel,
				fuelKwh: item.fuelKwh,
				co2Kg: item.co2Kg,
				buildingCo2Kg,
				co2Cost,
				area,
				kgPerSquareMetre: split.kgPerSquareMetre,
				...(alreadyDeducted && { alreadyDeducted: true }),
				landlordPercent: split.landlordPercent,
				landlordAmount: split.landlordAmount,
				tenantAmount: split.tenantAmount
			};
			if (!alreadyDeducted) {
				allocated -= split.landlordAmount;
				landlordCo2Share += split.landlordAmount;
				summary.landlordCo2Share = split.landlordAmount;
			}
			summary.co2 = co2;
		}

		// Step 6: §§ 7, 8 HeizKV want 50–70 % of heating and hot water cost by consumption. Not
		// when every occupant buys the heat themselves (Etagenheizungen with own gas contracts): the
		// landlord supplies no heat, and the item is only the Wartung of their heaters.
		let heizkv = false;
		if (unsplitCombined) {
			warn(ctx, {
				code: 'heating_setup',
				facts: [category.id, key.id, key.kind, item.billingCircleId],
				blocking: false,
				itemId: item.id,
				href: '/betriebskosten/schluessel',
				message: `„${item.description}“ (${category.name}) enthält Heizung und Warmwasser, wird aber nach „${key.name}“ statt nach § 9 HeizkostenV aufgeteilt. Gilt eine Ausnahme (§ 2 oder § 11 HeizkostenV, etwa im selbst bewohnten Zweifamilienhaus), kannst du den Hinweis ausblenden; sonst teile den Beleg unter „Heizkosten“ auf oder erfasse die Beträge des Messdienstes je Einheit – Mieter dürfen ihren Anteil sonst um 15 % kürzen (§ 12 HeizkostenV).`
			});
		} else if (heating && !ownHeatingOnly) {
			const consumptionKey =
				key.kind === 'consumption' || key.kind === 'mixed' || key.kind === 'direct';
			const percent = key.consumptionPercent ?? 0;
			const badPercent =
				key.kind === 'mixed' &&
				(percent < HEIZKV_CONSUMPTION_PERCENT.min || percent > HEIZKV_CONSUMPTION_PERCENT.max);
			heizkv = consumptionKey && !badPercent;
			if (!heizkv) {
				warn(ctx, {
					code: 'heizkv_key',
					facts: [category.id, key.id, key.kind, key.consumptionPercent, item.billingCircleId],
					blocking: false,
					itemId: item.id,
					href: '/betriebskosten/schluessel',
					message: `Der Beleg „${item.description}“ (${category.name}) wird nicht zu 50 bis 70 % nach Verbrauch verteilt (§§ 7, 8 HeizKV); die Mieter dürfen ihren Anteil um 15 % kürzen (§ 12 HeizKV).`
				});
			}
		}

		// Steps 2–4: weights per unit, distribution, split over the leases of each unit.
		// Split the net bill once, retaining one receipt and one CO₂ and § 35a disclosure.
		const componentsFor = (partKey: StatementKey, amount: number) =>
			componentsOf(
				ctx,
				item,
				partKey,
				amount,
				summary.landlordCo2Share,
				circleUnits,
				range,
				itemDays,
				heating
			);
		let components: Component[];
		let translatedName = enKeyName(key.name);
		if (system?.waterKey) {
			const { report, role, waterKey } = system;
			// Round on the running sum, so many small invoices still give the same total
			// as applying the § 9 fraction once to the system's shared cost.
			let water = role === 'water' ? allocated : 0;
			if (role !== 'water' && role !== 'heat') {
				const before = commonCosts.get(report) ?? 0;
				const waterOf = (amount: number) => proRata(amount, report.waterKwh, report.totalKwh);
				water = waterOf(before + allocated) - waterOf(before);
				commonCosts.set(report, before + allocated);
			}
			const heat = allocated - water;
			report.water += water;
			report.heat += heat;
			const parts = [
				{ partKey: key, amount: heat, label: wording('Heizung', 'Heating') },
				{ partKey: waterKey, amount: water, label: wording('Warmwasser', 'Hot water') }
			].filter((part) => part.amount !== 0);
			summary.keyName = parts
				.map(({ partKey, amount }) => `${partKey.name} · ${formatCents(amount)}`)
				.join(' / ');
			translatedName = parts
				.map(({ partKey, amount }) => `${enKeyName(partKey.name)} · ${enCents(amount)}`)
				.join(' / ');
			components = parts.flatMap(({ partKey, amount, label }) =>
				componentsFor(partKey, amount).map((part) => ({
					...part,
					water: partKey === waterKey,
					label: wording(`${label.de} ${part.label.de}`, `${label.en} ${part.label.en}`)
				}))
			);
		} else {
			if (system) system.report.heat += allocated;
			components = componentsFor(key, allocated);
		}
		summary.allocated = components.reduce((sum, component) => sum + component.amount, 0);
		if (components.some((component) => component.areaFallback)) heizkv = false;
		// What no weight carries: distributeCents gives all zeros when every weight is 0.
		let undistributed = 0;
		const sumOf = (amounts: number[]) => amounts.reduce((sum, amount) => sum + amount, 0);

		// A lease's share texts, each with its unit. A unit that bears nothing over all components
		// (the Stellplatz without area next to the flat) only shows when no unit of the lease bears
		// anything; a unit that bears something keeps every component, its 0 kWh too.
		type LeasePart = {
			amount: number;
			water: number;
			consumption: number;
			/** `detail` is the split between the unit's leases, e.g. `365 von 365 Tagen`. */
			shares: { unitId: string; text: Wording; detail: Wording; fullShare?: Wording }[];
			unitAmounts: Map<string, number>;
			method?: SplitMethod;
		};
		function shareOf(
			component: Component,
			unit: StatementUnit,
			index: number,
			detail: Wording,
			fullDays = false
		) {
			const share = component.unitShare(index);
			const text = (lang: LetterLanguage) =>
				component.label[lang] + share[lang] + (detail[lang] ? ' · ' + detail[lang] : '');
			return {
				unitId: unit.id,
				detail,
				text: wording(text('de'), text('en')),
				fullShare: fullDays && !component.label.de ? share : undefined
			};
		}
		const partsByLease = new Map<string, LeasePart>();
		// Record the actual cents for the forecast before the components merge into one line.
		// A mixed key's percentage applies to the whole building, not to an individual lease.
		const addPart = (id: string, unitId: string, component: Component, amount: number) => {
			const part: LeasePart = partsByLease.get(id) ?? {
				amount: 0,
				water: 0,
				consumption: 0,
				shares: [],
				unitAmounts: new Map()
			};
			part.amount += amount;
			if (component.water) part.water += amount;
			else if (component.splitBy === 'consumption') part.consumption += amount;
			part.unitAmounts.set(unitId, (part.unitAmounts.get(unitId) ?? 0) + amount);
			partsByLease.set(id, part);
			return part;
		};
		const separatelyBilled = new Set<string>();
		for (const [componentIndex, component] of components.entries()) {
			const unitAmounts = component.direct ?? distributeCents(component.amount, component.weights);
			undistributed += component.amount - sumOf(unitAmounts);
			circleUnits.forEach((unit, unitIndex) => {
				// HeizKV: consumption is recorded and split at a tenant change over the whole period;
				// the shares by time follow the leases within the part of the period the item covers.
				const occupancy =
					component.splitBy === 'consumption'
						? ctx.occupancies.get(unit.id)!
						: occupancyIn(ctx, unit, range);
				const unitAmount = unitAmounts[unitIndex];
				const contracts = occupancy.leases.map(({ lease }) =>
					lease.unitIds[0] === unit.id ? lease : { ...lease, roomId: null }
				);
				if (contracts.some((lease) => lease.roomId) || occupancy.hasRoomVacancy) {
					const layout = unit.roomLayout;
					const charge = {
						unitId: unit.id,
						area: unit.floorArea,
						leases: contracts,
						range: component.splitBy === 'consumption' ? period : range,
						amount: unitAmount,
						categoryId: category.id,
						vacancyPersons: input.property.vacancyPersons,
						persons: component.splitBy === 'persons'
					};
					let split: ReturnType<typeof splitRooms> = layout
						? splitRooms({ ...charge, layout })
						: { error: 'Die Zimmerzuordnung fehlt.' };
					const requiresProof =
						heating || component.splitBy === 'consumption' || !!component.leaseAmounts?.[unitIndex];
					let review: RoomReview | undefined;
					if (split.parts && requiresProof) {
						review = roomReview({
							itemId: item.id,
							unitId: unit.id,
							component: componentIndex,
							label:
								unit.name +
								' · ' +
								item.description +
								' · ' +
								(component.label.de.trim() || key.name),
							rows: split.parts,
							amount: unitAmount,
							heating,
							heat: !component.water && key.meterKind !== 'hot_water' && category.betrkvItem !== 5,
							consumption: component.splitBy === 'consumption',
							direct: key.kind === 'direct',
							base: key.kind === 'mixed' && component.splitBy === 'days',
							receiptAmounts: component.leaseAmounts?.[unitIndex],
							source: JSON.stringify([
								key.id,
								item.categoryId,
								component.unitShare(unitIndex).de,
								component.keyTotal.de,
								co2,
								total,
								range,
								item.periodStart,
								item.periodEnd
							]),
							proofs: input.roomEvidence ?? []
						});
						roomReviews.push(review);
						split = reviewedParts(review);
					}
					if (!split.parts) {
						warn(ctx, {
							code: 'room_allocation',
							blocking: true,
							unitId: unit.id,
							itemId: item.id,
							href: review
								? '#zimmernachweise'
								: '/objekte/' + input.property.id + '/einheiten/' + unit.id + '/umlage',
							message: unit.name + ' · ' + item.description + ' · ' + split.error
						});
						summary.allocated -= unitAmount;
						return;
					}
					for (const row of split.parts) {
						const acc = row.leaseId ? accumulators.get(row.leaseId) : undefined;
						if (
							heating &&
							fuelBill &&
							acc?.lease.heatingCostModel === 'tenant_contract' &&
							row.amount !== 0
						) {
							warn(ctx, {
								code: 'own_heating_share',
								blocking: true,
								leaseId: acc.lease.id,
								itemId: item.id,
								message: 'Prüfe den Zimmeranteil bei einem eigenen Wärmeliefervertrag.'
							});
						}
						const reason = acc
							? row.billing === 'contract'
								? exclusionReason(acc.lease, heating)
								: row.billing === 'flat'
									? 'Pauschale für ' + category.name
									: undefined
							: undefined;
						roomParts.push({
							...row,
							itemId: item.id,
							description: unit.name + ' · ' + item.description,
							excluded: !!reason
						});
						if (!acc) {
							vacancyShare += row.amount;
							summary.vacancyShare += row.amount;
						} else if (reason) {
							acc.excluded.push({
								itemId: item.id,
								description: item.description,
								categoryName: category.name,
								amount: row.amount,
								reason
							});
							excludedTotal += row.amount;
							summary.excludedShare += row.amount;
						} else {
							const id = acc.lease.id;
							separatelyBilled.add(id);
							const part = addPart(id, unit.id, component, row.amount);
							const detail = wording(
								row.detail + ' · ' + formatCents(row.amount),
								(row.translatedDetail ?? row.detail) + ' · ' + enCents(row.amount)
							);
							part.shares.push(shareOf(component, unit, unitIndex, detail));
						}
					}
					return;
				}
				let weights: number[];
				let method: SplitMethod | undefined;
				let details: Wording[] = [];
				const leaseAmounts = component.leaseAmounts?.[unitIndex];
				if (leaseAmounts) {
					// The amounts are prorated to the leases' days in the range, so the occupants carry
					// all of them; a credit note's (negative) amounts weigh by their size.
					const own = occupancy.leases.map((o) => leaseAmounts.get(o.lease.id) ?? 0);
					const sign = sumOf(own) < 0 ? -1 : 1;
					weights = [...own.map((amount) => amount * sign), 0];
					details = occupancy.leases.map(() =>
						wording(
							'davon Betrag laut Beleg für diesen Mietvertrag',
							'of which the amount invoiced for this lease'
						)
					);
				} else if (component.splitBy === 'days') {
					weights = [...occupancy.leases.map((o) => o.days), occupancy.vacancyDays];
					details = occupancy.leases.map((o) => daysText(o, itemOverlap));
				} else if (component.splitBy === 'persons') {
					weights = component.personSplits![unitIndex];
					// The detail matters only when the unit's person-days are shared.
					if (occupancy.leases.length > 1 || occupancy.vacancyDays > 0) {
						details = occupancy.leases.map((_, i) =>
							wording(
								`davon ${formatNumber(weights[i])} Personentage`,
								`of which ${enNumber(weights[i])} person-days`
							)
						);
					}
				} else {
					const split = component.usageSplits![unitIndex];
					weights = split.weights;
					method = split.method;
					details = split.detail;
				}
				const parts = distributeCents(unitAmount, weights);
				undistributed += unitAmount - sumOf(parts);
				occupancy.leases.forEach((occupant, i) => {
					const part = addPart(occupant.lease.id, unit.id, component, parts[i]);
					if (method) part.method = method;
					if (parts[i] !== 0 || occupancy.leases.length === 1) {
						const fullDays = component.splitBy === 'days' && occupant.days === itemOverlap;
						part.shares.push(
							shareOf(component, unit, unitIndex, details[i] ?? wording('', ''), fullDays)
						);
					}
				});
				const vacancy = parts[occupancy.leases.length];
				vacancyShare += vacancy;
				summary.vacancyShare += vacancy;
			});
		}
		if (undistributed !== 0) {
			// The cost would vanish from every balance while the item counts as allocated.
			warn(ctx, {
				code: 'no_weight',
				blocking: true,
				itemId: item.id,
				href: system ? zaehlerHref(ctx) : `/betriebskosten/belege/${item.id}`,
				message: `Der Beleg „${item.description}“ lässt sich nach dem Umlageschlüssel „${key.name}“ nicht verteilen, weil danach niemand einen Anteil hat (${formatCents(undistributed)}); ergänze die Angaben oder wähle einen anderen Schlüssel, bevor du die Abrechnung freigibst.`
			});
			summary.allocated -= undistributed;
		}
		summary.unallocated = allocated - summary.allocated;
		unallocatedTotal += summary.unallocated;

		// A WEG cost shows how the Verwalter split it first (§ 556a Abs. 3 BGB) — or the key
		// agreed in the lease when that differs from the WEG's key; within a property of one unit,
		// the key of the property only repeats it, so only the split between leases follows.
		const association = item.association
			? { ...item.association, total: proRata(item.association.total, itemOverlap, itemDays) }
			: undefined;
		const displayKey = association?.agreed ?? association;
		const ownKey = !association || circleUnits.length > 1;
		const keyFor = (lang: LetterLanguage) => {
			const name = lang === 'de' ? summary.keyName : translatedName;
			const componentTotal = components.map((c) => c.label[lang] + c.keyTotal[lang]).join(' · ');
			if (!association || !displayKey) return { name, total: componentTotal, prefix: '' };
			const de = lang === 'de';
			const money = de ? formatCents : enCents;
			const number = de ? formatNumber : enNumber;
			const label = de ? displayKey.key : enKeyName(displayKey.key);
			const suffix = association.agreed ? '' : de ? ' der WEG' : ' of the HOA';
			const next = ownKey ? (de ? ', dann ' + key.name : ', then ' + enKeyName(key.name)) : '';
			const weight = number(displayKey.keyTotal);
			const ratio = number(displayKey.keyShare) + (de ? ' von ' : ' of ') + weight;
			return {
				name: label + suffix + next,
				total: ownKey ? weight + ' · ' + componentTotal : weight,
				prefix: [
					(de ? 'Gesamt ' : 'Total ') + money(association.total),
					label + ' ' + ratio,
					(de ? 'Anteil ' : 'Share ') + money(total)
				].join(' · ')
			};
		};
		const germanKey = keyFor('de');
		const englishKey = translate ? keyFor('en') : undefined;
		const shareText = (part: LeasePart, lang: LetterLanguage, prefix: string) => {
			const bearing = part.shares.filter((share) => part.unitAmounts.get(share.unitId) !== 0);
			const shares = bearing.length > 0 ? bearing : part.shares;
			const texts = ownKey
				? shares.map((share) => share.text[lang])
				: [...new Set(shares.map((share) => share.detail[lang]).filter(Boolean))];
			const totals = system?.waterKey
				? wording(
						`Heizung ${formatCents(part.amount - part.water)}, Warmwasser ${formatCents(part.water)}`,
						`Heating ${enCents(part.amount - part.water)}, hot water ${enCents(part.water)}`
					)[lang]
				: '';
			return [prefix, ...texts, totals].filter(Boolean).join(' · ');
		};
		const laborShares = taxReliefShares(item, partsByLease, itemOverlap, itemDays, allocated);
		// Connected systems and both parts of a split electricity bill include
		// calculations and amounts specific to that invoice.
		let groupId: number | undefined;
		if (
			!system &&
			summary.receipt?.amount === item.amount &&
			!association &&
			!co2 &&
			key.kind !== 'direct'
		) {
			const identity = JSON.stringify([category.id, key.id, item.billingCircleId]);
			groupId = costGroups.get(identity) ?? costGroups.size;
			costGroups.set(identity, groupId);
		}
		const hotWater = !system && (category.betrkvItem === 5 || key.meterKind === 'hot_water');
		// An area key determines who pays. Even without fuel data, it does not establish
		// that a heating invoice contains only fixed charges.
		const knownSplit =
			hotWater ||
			(!association &&
				!unsplitCombined &&
				(key.kind === 'mixed' || key.kind === 'consumption') &&
				key.meterKind === 'heat' &&
				!components.some((part) => part.areaFallback));
		for (const [leaseId, part] of partsByLease) {
			const accumulator = accumulators.get(leaseId);
			if (!accumulator) continue;
			const ownContract = accumulator.lease.heatingCostModel === 'tenant_contract';
			// A tenant who buys the heat themselves has no share in the fuel of a central heating:
			// their unit belongs outside the circle of this item.
			if (heating && ownContract && fuelBill && part.amount !== 0) {
				warn(ctx, {
					code: 'own_heating_share',
					facts: [part.amount, factSet([...part.unitAmounts])],
					blocking: !!system,
					itemId: item.id,
					leaseId,
					href: system?.opening
						? undefined
						: `/betriebskosten/belege/${system?.receiptId ?? item.id}`,
					message: `Beim Mietvertrag ${leaseLabel(accumulator.units, accumulator.lease.tenants)} zahlt der Mieter die Heizkosten direkt an den Versorger, er bekommt aber einen Anteil am Beleg „${item.description}“ (${formatCents(part.amount)}). Gehört die Wohnung nicht zur Zentralheizung, nimm sie über einen Abrechnungskreis aus diesem Beleg heraus; sonst stell die Heizkosten im Mietvertrag um.`
				});
			}
			const reason = separatelyBilled.has(leaseId)
				? undefined
				: exclusionReason(accumulator.lease, heating);
			if (reason) {
				accumulator.excluded.push({
					itemId: item.id,
					description: item.description,
					categoryName: category.name,
					amount: part.amount,
					reason
				});
				excludedTotal += part.amount;
				summary.excludedShare += part.amount;
				continue;
			}
			const fullShare = part.shares.length === 1 ? part.shares[0].fullShare : undefined;
			accumulator.lines.push({
				itemId: item.id,
				receipt: summary.receipt,
				costGroup:
					groupId !== undefined && !separatelyBilled.has(leaseId)
						? {
								id: groupId,
								fullShare: fullShare?.de,
								translatedFullShare:
									accumulator.lease.letterLanguage === 'en' ? fullShare?.en : undefined
							}
						: undefined,
				...(summary.receiptId && { receiptId: summary.receiptId }),
				description: item.description,
				supplier: item.supplier,
				categoryName: category.name,
				betrkvItem: category.betrkvItem,
				keyName: germanKey.name,
				...(englishKey &&
					accumulator.lease.letterLanguage === 'en' && {
						translatedKey: {
							name: englishKey.name,
							total: englishKey.total,
							share: shareText(part, 'en', englishKey.prefix)
						}
					}),
				keyKind: key.kind,
				// For an own supply contract the line is an operating cost (see exclusionReason).
				heating: heating && !ownContract,
				...(heating &&
					!ownContract &&
					knownSplit && {
						heatingSplit: {
							consumption: hotWater ? 0 : part.consumption,
							hotWater: hotWater ? part.amount : part.water
						}
					}),
				heizkv: heizkv && !ownContract,
				itemTotal: total,
				allocated,
				keyTotal: germanKey.total,
				share: shareText(part, 'de', germanKey.prefix),
				method: part.method,
				amount: part.amount,
				co2,
				association,
				taxRelief:
					accumulator.lease.kind === 'residential' && item.taxRelief && laborShares.get(leaseId)
						? { kind: item.taxRelief.kind, amount: laborShares.get(leaseId)! }
						: undefined
			});
		}
	}

	// Kostenarten far above the Betriebskostenspiegel: not wrong as such, but what tenants ask about
	// first. Measured against the floor area of the house, none when a unit lacks one.
	// Sum in a fixed order so renaming a unit cannot change a last decimal in the hint key.
	const areas = input.units
		.filter((unit) => unit.kind !== 'parking')
		.map((unit) => unit.floorArea ?? 0);
	const houseArea = areas.every(Boolean)
		? areas.sort((a, b) => a - b).reduce((sum, area) => sum + area, 0)
		: 0;
	for (const { group, perSqm } of benchmarkOutliers(byBetrkvItem, houseArea, periodDays)) {
		warn(ctx, {
			code: 'above_benchmark',
			facts: [
				group.key,
				benchmarkSource.year,
				group.reference,
				group.items.map((number) => byBetrkvItem.get(number) ?? 0),
				houseArea
			],
			blocking: false,
			href: `/auswertung/nebenkosten?jahr=${period.end.slice(0, 4)}&objekt=${input.property.id}`,
			message: `${group.label}: ${formatCents(Math.round(perSqm))} je m² und Monat, der ${benchmarkSource.name} nennt ${formatCents(group.reference)} (bundesweit, ${benchmarkSource.year}). Das ist nicht falsch, aber die Stelle, nach der Mieter zuerst fragen; prüfe Vertrag und Rechnung.`
		});
	}

	// Step 6: the deadline, for residential leases.
	const deadline = statementDeadline(period.end);
	const residential = [...accumulators.values()].some(
		(accumulator) =>
			accumulator.lease.kind === 'residential' &&
			(billsAnything(accumulator.lease) || accumulator.lines.length > 0)
	);
	const late = residential && today > deadline;
	if (late) {
		warn(ctx, {
			code: 'deadline_passed',
			facts: [deadline],
			blocking: false,
			message: `Die Abrechnungsfrist von zwölf Monaten (§ 556 Abs. 3 BGB) ist am ${formatDate(deadline)} abgelaufen; Nachzahlungen von Wohnraummietern sind nur fällig, wenn du die Verspätung nicht zu vertreten hast.`
		});
	}

	// Step 5: per lease.
	const leaseStatements: LeaseStatement[] = [];
	const totals: LeaseTotals[] = [];
	for (const accumulator of accumulators.values()) {
		const { lease, units, range } = accumulator;
		const label = leaseLabel(units, lease.tenants);
		if (!billsAnything(lease) && !accumulator.lines.length) {
			warn(ctx, {
				code: 'flat_lease',
				facts: [lease.operatingCostModel, lease.heatingCostModel, [...lease.unitIds].sort()],
				blocking: false,
				leaseId: lease.id,
				href: `/vertraege/${lease.id}`,
				message: `Der Mietvertrag ${label} erhält keine Abrechnung (${lease.operatingCostModel === 'flat' ? 'Betriebskostenpauschale' : 'Inklusivmiete'}); seine Anteile bleiben beim Vermieter.`
			});
			continue;
		}
		if (accumulator.excluded.length > 0) {
			warn(ctx, {
				code: 'flat_lease',
				facts: [
					lease.operatingCostModel,
					lease.heatingCostModel,
					[...lease.unitIds].sort(),
					factSet(accumulator.excluded.map((line) => [line.itemId, line.amount]))
				],
				blocking: false,
				leaseId: lease.id,
				href: `/vertraege/${lease.id}`,
				message: `Der Mietvertrag ${label} zahlt eine ${accumulator.excluded[0].reason}; diese Anteile bleiben beim Vermieter.`
			});
		}
		if (lease.prepaymentsElsewhere) {
			warn(ctx, {
				code: 'prepayments_elsewhere',
				facts: [[...lease.unitIds].sort()],
				blocking: false,
				leaseId: lease.id,
				href: `/vertraege/${lease.id}`,
				message: `Der Mietvertrag ${label} hat seine Haupteinheit in einem anderen Objekt; seine Vorauszahlungen werden in dessen Abrechnung angerechnet, hier nur die Kosten.`
			});
		}
		const prepayments = prepaymentsOf(lease, range, today);
		const costsTotal = accumulator.lines.reduce((sum, line) => sum + line.amount, 0);
		const prepaymentsTotal = prepayments.reduce((sum, month) => sum + month.amount, 0);
		const unpaidPrepayments = prepayments.reduce(
			(sum, month) => sum + month.charged - month.amount,
			0
		);
		const balance = costsTotal - prepaymentsTotal;
		const leaseLate = late && lease.kind === 'residential';
		const warnings = [...ctx.warnings.values()]
			.map(({ warning }) => warning)
			.filter(
				(warning) =>
					warning.leaseId === lease.id ||
					(warning.unitId !== undefined && lease.unitIds.includes(warning.unitId)) ||
					(warning.code === 'deadline_passed' && leaseLate)
			);
		const suppliedBy = [
			...new Set(accumulator.lines.map((line) => systems.shares.get(line.itemId)?.report))
		].filter((report) => report !== undefined);
		leaseStatements.push({
			costTableVersion: 2,
			...(systems.reports.length && {
				heatingNotes: suppliedBy.flatMap((report) => report.explanation),
				...(lease.letterLanguage === 'en' && {
					translatedHeatingNotes: suppliedBy.flatMap(
						(report) => systems.translatedNotes.get(report) ?? []
					)
				})
			}),
			leaseId: lease.id,
			leaseKind: lease.kind,
			...(lease.letterLanguage && lease.letterLanguage !== 'de'
				? { letterLanguage: lease.letterLanguage }
				: {}),
			endedOn: lease.endDate && lease.endDate < today ? lease.endDate : undefined,
			property: {
				name: input.property.name,
				street: input.property.street,
				postalCode: input.property.postalCode,
				city: input.property.city
			},
			period: { start: period.start, end: period.end, days: periodDays },
			landlord: lease.recipient ? { ...input.landlord, ...lease.recipient } : input.landlord,
			paymentSource: lease.paymentSource,
			tenants: lease.tenants,
			units: units.map((unit) => ({ id: unit.id, name: unit.name, floorArea: unit.floorArea })),
			occupancy: {
				start: range.start,
				end: range.end,
				days: daysInclusive(range.start, range.end)
			},
			persons: personsPeriods(lease, range),
			lines: accumulator.lines,
			excluded: accumulator.excluded,
			ownHeatingContract: lease.heatingCostModel === 'tenant_contract',
			namesOneTenant: true,
			prepayments,
			costsTotal,
			prepaymentsTotal,
			unpaidPrepayments,
			balance,
			deadline,
			late: leaseLate,
			warnings,
			comparison: costComparison(
				items,
				input.previous,
				new Set(accumulator.lines.map((line) => line.categoryName))
			),
			approvedOn: null,
			dueDate: null,
			posted: null
		});
		totals.push({
			leaseId: lease.id,
			label,
			units: units.map((unit) => unit.name).join(' + '),
			tenants: leaseTenantName(lease.tenants),
			costsTotal,
			prepaymentsTotal,
			balance
		});
	}

	const property: PropertyResult = {
		...(roomParts.length && { roomParts }),
		...(roomReviews.length && { roomReviews }),
		...(systems.reports.length && { heating: systems.reports }),
		...((input.previous?.fuelStocks?.length ||
			input.meters.some((m) => m.kind === 'heat') ||
			input.items.some(
				(item) =>
					item.allocable &&
					!item.association &&
					categoryById.get(item.categoryId)?.consumptionBased &&
					keyById.get(item.allocationKeyId)?.kind !== 'direct'
			)) && { hasHeatingItems: true }),
		propertyId: input.property.id,
		propertyName: input.property.name,
		period: { start: period.start, end: period.end, days: periodDays },
		items,
		costsTotal,
		allocableTotal,
		nonAllocableTotal,
		landlordCo2Share,
		vacancyShare,
		excludedTotal,
		unallocatedTotal,
		leases: totals,
		leaseCount: totals.length,
		nachzahlungen: totals.reduce((sum, lease) => sum + Math.max(lease.balance, 0), 0),
		guthaben: totals.reduce((sum, lease) => sum + Math.max(-lease.balance, 0), 0),
		deadline,
		late,
		warnings: [...ctx.warnings.values()].map(({ warning, identity }) => ({ ...warning, identity })),
		comparison: costComparison(items, input.previous),
		approvedOn: null
	};
	return { property, leases: leaseStatements };
}
