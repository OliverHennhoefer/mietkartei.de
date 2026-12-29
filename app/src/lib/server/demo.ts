import { and, count, eq, inArray, isNull, sql, type Table } from 'drizzle-orm';
import {
	addDays,
	addMonths,
	addMonthsToMonth,
	firstOfMonth,
	formatDate,
	lastOfMonth,
	monthOf,
	monthsInRange,
	today,
	type IsoDate,
	type IsoMonth
} from '../dates';
import { fingerprintRows, formatIban, type BankRow } from '../domain/bank-matching';
import { co2KgFromKwh } from '../domain/co2';
import {
	cappingBase,
	comparativeEffectiveFrom,
	comparativeLetterRows,
	comparativeLetterText,
	type ComparativeDemand
} from '../domain/comparative-rent';
import {
	settlementFigures,
	settlementRows as depositSettlementRows,
	settlementText
} from '../domain/deposit-settlement';
import { defaultKeys, defaultRooms } from '../domain/handover';
import { effectiveFrom } from '../domain/index-rent';
import { contraAccountFor, splitPayment } from '../domain/contra-accounts';
import { monthlyAmounts, total, unitRent, type RentChange } from '../domain/rents';
import { formatCents } from '../money';
import type { UnitKind } from '../units';
import { nthWorkingDay, type GermanState } from '../working-days';
import { addressLines, landlordAddress } from './accounts';
import { actorName, auditEntry, type AuditContext } from './audit';
import { generateToken, hashToken } from './auth';
import { createCo2Split } from './co2';
import { addressKey } from './geocoding';
import type { Database } from './db';
import { chunk, chunkIds, rowsPerStatement, runBatch } from './db/batch';
import { deleteWithDependents } from './db/dependents';
import {
	allocationKeys,
	applicants,
	billingCircleUnits,
	billingCircles,
	costCategories,
	associationStatements,
	auditLog,
	lettings,
	bankAccounts,
	bankImports,
	bankTransactions,
	contraAccounts,
	otherBookings,
	serviceProviders,
	costItems,
	costItemUnitAmounts,
	depositSettlements,
	depositTransactions,
	documents,
	equipment,
	handoverProtocols,
	expenses,
	insurancePolicies,
	leasePersons,
	leaseTenants,
	leases,
	matchingRules,
	meterReadings,
	meters,
	operatingCostStatements,
	payments,
	properties,
	rentChanges,
	rentCharges,
	statementResults,
	tasks,
	taxYears,
	tenantMeterReports,
	tenantPortals,
	tenants,
	units,
	viewingSlots,
	type ContraAccountKind,
	type ExpenseCategory,
	type RentChangeReason,
	type TaxReliefKind
} from './db/schema';
import { signedDepositAmount } from './deposits';
import { deleteDocument, storeDocument } from './documents';
import { newLeaseStatements, type LeaseInput } from './leases';
import { ensureDefaults, listCategories, listKeys, meterLabel } from './operating-costs';
import { assertQuota, type QuotaKind } from './quotas';
import { renderLetter } from './pdf';
import { postCharge } from './ledger';
import { createReminder, reminderLetter, updateReminderText } from './reminders';
import { dismissHints, hintKey, statementHintScope } from './hints';
import { DUE_DAYS } from '../domain/statement';
import { damageNote } from '../domain/tenant-portal';
import { formatNumber } from '../format';
import { approveStatement, getStatement } from './statements';
import type { Storage } from './storage';
import type { TenantInput } from './tenants';

// Demo data for an empty account: a small portfolio that touches every feature with as few rows
// as it takes, but with eight years of history, so the Auswertung, the tax overview and the tenant
// dossiers have something to show. A Mehrfamilienhaus in Berlin (three flats and two parking spaces,
// central gas heating with heat meters) and two Eigentumswohnungen in a WEG, in Potsdam and in
// Munich, with their Hausgeld and the Verwalter's Hausgeldabrechnungen. The leases include a fixed rent
// with a rise to the Mietspiegel, an index rent, a Staffelmiete, a parking space let to a company, one two months in arrears with a
// Zahlungserinnerung and a Mahnung, and a tenant change in the history of every flat, the former
// tenants archived with their new address and their deposit settled. The next change is under way:
// the tenant in Potsdam gave notice this month, and the new tenant's lease starts after it. The properties carry their
// position, so the map shows them without asking the geocoder. Values follow German averages of the years (Kaltmiete per m²,
// Betriebskosten, gas prices, CO₂ price, interest rates); they are made up, but plausible.
//
// Dates are relative to the current year, so the demo never ages. Price tables are keyed by the
// calendar year they describe and fall back to the nearest year they know.
//
// The rows are written in one batch, with the audit lines the features' own functions write, so
// a failure leaves the account empty. The operating cost statements of past years, the letters to
// the tenant in arrears and the CO₂ split are then made by the features' own functions, as a
// landlord would have made them on their day. Nothing marks the rows as demo rows; the landlord
// deletes them with the reset to factory settings (Einstellungen → Konto).

/**
 * `statementId` is the newest approved Betriebskostenabrechnung of the Mehrfamilienhaus, which
 * /demo?ziel=abrechnung opens first.
 */
export type DemoResult =
	{ ok: true; leases: number; statementId: string } | { ok: false; reason: 'not-empty' };

/** Years of history before the current one, from 1 January. */
const HISTORY_YEARS = 8;

// Each key has one plan below, in the order the demo books the leases.
const LEASE_KEYS = [
	'kraus',
	'hartmann',
	'schulze',
	'lorenz',
	'fischer',
	'schmidt',
	'yilmaz',
	'berger',
	'hartwig',
	'nowak',
	'weber',
	'krueger'
] as const;

export const DEMO_DESCRIPTION =
	'Dein Beispielbestand umfasst ein Mehrfamilienhaus und zwei Eigentumswohnungen. ' +
	`Du siehst insgesamt ${LEASE_KEYS.length} Mietverträge, darunter auch beendete und künftige. ` +
	`Dazu kommen Mietzahlungen aus den letzten ${HISTORY_YEARS} Jahren, offene Bankumsätze, ` +
	'Betriebskostenabrechnungen der Vorjahre und Aufgaben.';

// Price tables by calendar year, from 2018 on.

/** Erdgas for a small building, cents per kWh gross. */
const GAS_PRICE: Record<number, number> = {
	2018: 6.1,
	2019: 6.3,
	2020: 6.4,
	2021: 6.8,
	2022: 11.9,
	2023: 13.4,
	2024: 11.2,
	2025: 10.6,
	2026: 10.2
};
/** Gas the Mehrfamilienhaus used, kWh (weather and the savings of 2022). */
const GAS_KWH: Record<number, number> = {
	2018: 31_200,
	2019: 32_900,
	2020: 32_400,
	2021: 31_800,
	2022: 27_900,
	2023: 28_600,
	2024: 27_400,
	2025: 29_100,
	2026: 28_800
};
/** Prices of services and supplies against 2021. */
const COST_INDEX: Record<number, number> = {
	2018: 0.95,
	2019: 0.97,
	2020: 0.98,
	2021: 1,
	2022: 1.05,
	2023: 1.11,
	2024: 1.15,
	2025: 1.18,
	2026: 1.21
};
/** CO₂ price under the BEHG, euro per tonne. */
const CO2_PRICE: Record<number, number> = { 2023: 30, 2024: 45, 2025: 55, 2026: 60 };
/** Verbraucherpreisindex (2020 = 100) in September. */
const VPI_SEPTEMBER: Record<number, number> = {
	2018: 98.4,
	2019: 99.9,
	2020: 99.6,
	2021: 103.2,
	2022: 112.7,
	2023: 117.8,
	2024: 119.7,
	2025: 122.6,
	2026: 124.9
};
/** Interest on a Mietkautionskonto, percent per year. */
const DEPOSIT_RATE: Record<number, number> = {
	2018: 0.01,
	2019: 0.01,
	2020: 0.01,
	2021: 0.01,
	2022: 0.05,
	2023: 0.75,
	2024: 1.25,
	2025: 0.9,
	2026: 0.75
};
/** Premium of the Wohngebäudeversicherung for the insurance year starting in the year, cents. */
const BUILDING_PREMIUM: Record<number, number> = {
	2018: 89_000,
	2019: 93_000,
	2020: 98_000,
	2021: 104_000,
	2022: 112_000,
	2023: 128_000,
	2024: 141_000,
	2025: 149_000,
	2026: 155_000
};

/** The table's value for the year, or the nearest year's when the table does not reach it. */
function byYear(table: Record<number, number>, year: number): number {
	if (table[year] !== undefined) return table[year];
	const years = Object.keys(table).map(Number);
	const nearest = year < Math.min(...years) ? Math.min(...years) : Math.max(...years);
	// Beyond the table prices keep rising by 2 % a year.
	return table[nearest] * 1.02 ** Math.max(0, year - nearest);
}

function tenant(
	salutation: string,
	firstName: string,
	lastName: string,
	email: string | null,
	phone: string | null = null,
	/** The new address of a tenant who moved out; a current tenant gets letters at the unit. */
	address: [street: string, postalCode: string, city: string] | null = null
): TenantInput {
	return {
		salutation,
		companyName: null,
		firstName,
		lastName,
		birthDate: null,
		email,
		phone,
		street: address?.[0] ?? null,
		postalCode: address?.[1] ?? null,
		city: address?.[2] ?? null,
		notes: null
	};
}

function lease(unitId: string, tenantIds: string[], overrides: Partial<LeaseInput>): LeaseInput {
	return {
		unitId,
		extraUnitIds: [],
		tenantIds,
		startDate: '2024-01-01',
		endDate: null,
		kind: 'residential',
		rentModel: 'fixed',
		operatingCostModel: 'prepayment',
		heatingCostModel: 'prepayment',
		baseRent: 65000,
		parkingRent: 0,
		operatingCostPrepayment: 14000,
		heatingCostPrepayment: 6000,
		securityDeposit: 195000,
		persons: 2,
		rentDueDay: 3,
		ledgerStart: null,
		indexBaseMonth: null,
		indexBaseValue: null,
		indexBaseYear: '2020',
		terminatedAt: null,
		terminatedBy: null,
		notes: null,
		...overrides
	};
}

/** A change of the rent after the initial one; amounts left out stay as they were. */
type DemoRentChange = {
	validFrom: IsoDate;
	reason: Exclude<RentChangeReason, 'initial'>;
	baseRent?: number;
	parkingRent?: number;
	operatingCostPrepayment?: number;
	heatingCostPrepayment?: number;
	note?: string;
	indexMonth?: IsoMonth;
	indexValue?: number;
	deliveredOn?: IsoDate;
	/** A § 558 increase: the Mietspiegel and its field the Vergleichsmiete comes from. */
	comparison?: DemoComparison;
};

type DemoComparison = { index: string; field: string };

/** An annuity loan: the monthly rate and its interest, booked from the month after acquisition. */
type Loan = { principal: number; ratePercent: number; payment: number; lender: string };

/** The interest of each calendar year of the loan, paid at the end of each month. */
function loanInterestByYear(loan: Loan, firstMonth: IsoMonth, lastMonth: IsoMonth) {
	const interest = new Map<number, number>();
	let balance = loan.principal;
	for (const month of monthsInRange(firstMonth, lastMonth)) {
		const part = Math.round((balance * loan.ratePercent) / 100 / 12);
		balance -= loan.payment - part;
		const year = Number(month.slice(0, 4));
		interest.set(year, (interest.get(year) ?? 0) + part);
	}
	return interest;
}

/** Rounds up to whole 5 euros, as a Wirtschaftsplan sets the Hausgeld. */
const ceilToFive = (amount: number) => Math.ceil(amount / 500) * 500;

/** Whether the account holds no property yet; the demo button is only offered then. */
export async function isEmptyAccount(db: Database, accountId: string): Promise<boolean> {
	const [row] = await db
		.select({ count: count() })
		.from(properties)
		.where(eq(properties.accountId, accountId));
	return row.count === 0;
}

export async function createDemoData(
	db: Database,
	context: AuditContext,
	options?: { storage?: Storage }
): Promise<DemoResult> {
	const { accountId } = context;
	if (!(await isEmptyAccount(db, accountId))) return { ok: false, reason: 'not-empty' };
	const date = today();
	const Y = Number(date.slice(0, 4));
	/** A day in the year `offset` years from now, e.g. at(-2, '05-12'). */
	const at = (offset: number, monthDay: string): IsoDate => `${Y + offset}-${monthDay}`;
	const currentMonth = monthOf(date);
	const lastMonth = addMonthsToMonth(currentMonth, -1);
	const firstYear = Y - HISTORY_YEARS;
	const firstBookedMonth = `${firstYear}-01`;
	const historyYears = Array.from({ length: HISTORY_YEARS }, (_, index) => firstYear + index);
	/** This month's bookings happen by today at the latest, whatever day of the month it is. */
	const soFar = (day: IsoDate) => (day < date ? day : date);

	// Reads and idempotent seeding first; everything else is written in one batch below, so a
	// failure leaves the account empty and the button offers the demo again.
	await ensureDefaults(db, accountId);
	// The Protokoll names who made a change as they were named then, like auditEntry.
	const ownerName = actorName(context.userId);
	const categories = await listCategories(db, accountId);
	const keys = await listKeys(db, accountId);
	const categoryId = (name: string) => categories.find((row) => row.name === name)!.id;
	const keyId = (name: string) => keys.find((row) => row.name === name)!.id;
	const defaultKeyId = (category: string) =>
		categories.find((row) => row.name === category)?.allocationKeyId ?? keyId('Wohnfläche');

	// Properties and units.
	const lindenId = crypto.randomUUID();
	const parkId = crypto.randomUUID();
	const rosenheimId = crypto.randomUUID();
	const stateOf: Record<string, GermanState> = {
		[lindenId]: 'BE',
		[parkId]: 'BB',
		[rosenheimId]: 'BY'
	};
	const acquisition = {
		[lindenId]: at(-12, '03-01'),
		[parkId]: at(-11, '04-01'),
		[rosenheimId]: at(-9, '10-01')
	};
	const propertyRows = [
		{
			id: lindenId,
			accountId,
			name: 'Lindenstraße 12',
			street: 'Lindenstraße 12',
			postalCode: '10969',
			city: 'Berlin',
			kind: 'building' as const,
			state: 'BE' as const,
			cappingPercent: 15 as const,
			acquisitionDate: acquisition[lindenId],
			// 640.000 € plus Grunderwerbsteuer, Notar, Grundbuch and Makler.
			acquisitionCost: 736_000_00,
			// The principal of the loans booked below.
			loanAmount: 400_000_00,
			buildingShare: 70,
			// Built 1906: 2.5 % (§ 7 Abs. 4 Nr. 2 b EStG).
			depreciationRate: 2.5,
			notes: 'Altbau von 1906, Zentralheizung Gas, Wärmemengenzähler je Wohnung.',
			latitude: 52.50215,
			longitude: 13.39508
		},
		{
			id: parkId,
			accountId,
			name: 'Parkallee 8, Wohnung 14',
			street: 'Parkallee 8',
			postalCode: '14469',
			city: 'Potsdam',
			kind: 'condominium' as const,
			associationManager: 'Havelland Hausverwaltung GmbH',
			ownershipShare: 71.3,
			ownershipShareTotal: 1000,
			state: 'BB' as const,
			cappingPercent: 15 as const,
			acquisitionDate: acquisition[parkId],
			acquisitionCost: 274_400_00,
			loanAmount: 150_000_00,
			buildingShare: 80,
			depreciationRate: 2,
			notes: 'WEG mit 14 Einheiten, Baujahr 1996, Aufzug, Zentralheizung.',
			latitude: 52.41372,
			longitude: 13.04466
		},
		{
			id: rosenheimId,
			accountId,
			name: 'Rosenheimer Straße 104, Wohnung 9',
			street: 'Rosenheimer Straße 104',
			postalCode: '81669',
			city: 'München',
			kind: 'condominium' as const,
			associationManager: 'Isar Immobilienverwaltung KG',
			ownershipShare: 48.6,
			ownershipShareTotal: 1000,
			state: 'BY' as const,
			cappingPercent: 15 as const,
			acquisitionDate: acquisition[rosenheimId],
			acquisitionCost: 471_300_00,
			loanAmount: 300_000_00,
			buildingShare: 45,
			depreciationRate: 2,
			notes: 'WEG mit 21 Einheiten, Baujahr 1972, Gasetagenheizung je Wohnung.',
			latitude: 48.12384,
			longitude: 11.60036
		}
	].map((row) => ({ ...row, geocodedAddress: addressKey(row) }));
	const unitRows = [
		{
			propertyId: lindenId,
			name: 'Wohnung EG links',
			kind: 'apartment',
			floorArea: 62,
			// The heated Hobbyraum in the cellar counts for the heating, not for the Wohnfläche.
			heatedArea: 74,
			floor: 'EG',
			rooms: 2,
			notes: 'Beheizter Hobbyraum im Keller (12 m²), nicht in der Wohnfläche.'
		},
		{
			propertyId: lindenId,
			name: 'Wohnung EG rechts',
			kind: 'apartment',
			floorArea: 58,
			floor: 'EG',
			rooms: 2
		},
		{
			propertyId: lindenId,
			name: 'Wohnung 1. OG',
			kind: 'apartment',
			floorArea: 76,
			// The unheated Wintergarten counts half for the Wohnfläche (§ 4 WoFlV), not for the heating.
			heatedArea: 70,
			floor: '1. OG',
			rooms: 3,
			notes: 'Unbeheizter Wintergarten, zur Hälfte (6 m²) in der Wohnfläche.'
		},
		{
			propertyId: lindenId,
			name: 'Stellplatz 1',
			kind: 'parking',
			floorArea: null,
			floor: null,
			rooms: null
		},
		{
			propertyId: lindenId,
			name: 'Stellplatz 2',
			kind: 'parking',
			floorArea: null,
			floor: null,
			rooms: null
		},
		{
			propertyId: parkId,
			name: 'Wohnung 14',
			kind: 'apartment',
			floorArea: 68,
			floor: '3. OG',
			rooms: 3
		},
		{
			propertyId: rosenheimId,
			name: 'Wohnung 9',
			kind: 'apartment',
			floorArea: 54,
			floor: '2. OG',
			rooms: 2
		}
	].map((row) => ({ id: crypto.randomUUID(), accountId, ...row, kind: row.kind as UnitKind }));
	const unitId = (name: string) => unitRows.find((row) => row.name === name)!.id;
	const unitOf = (id: string) => unitRows.find((row) => row.id === id)!;

	// Gegenkonten: the landlord's chart of accounts in the style of a DATEV SKR, so the bank
	// transactions are booked like in a bookkeeping program and the DATEV export has numbers.
	// Rent and Nebenkosten per property, the costs by kind, Kapitalerträge and Privatentnahmen.
	const contraRows: (typeof contraAccounts.$inferInsert & { id: string })[] = [];
	const contra = (
		number: string,
		name: string,
		kind: ContraAccountKind,
		propertyId: string | null = null,
		expenseCategory: ExpenseCategory | null = null
	) => {
		const id = crypto.randomUUID();
		contraRows.push({ id, accountId, number, name, kind, propertyId, expenseCategory });
		return id;
	};
	const contraIds = {
		privat: contra('1800', 'Privatentnahmen allgemein', 'private'),
		capital: contra('1890', 'Kapitalerträge', 'capital_income'),
		deposits: contra('3790', 'Mietkautionen', 'deposit'),
		propertyTax: contra('4401', 'Grundsteuer', 'expense', null, 'operating_costs'),
		gas: contra('4402', 'Gas Heizung Lindenstraße', 'expense', lindenId, 'operating_costs'),
		water: contra('4403', 'Stadtwerke Wasser/Müll', 'expense', lindenId, 'operating_costs'),
		caretaker: contra('4409', 'Hausordnung + Winterdienst', 'expense', lindenId, 'operating_costs'),
		garden: contra('4410', 'Gartenarbeiten', 'expense', lindenId, 'operating_costs'),
		management: contra('4411', 'Hausverwaltung und Beratung', 'expense', null, 'management'),
		costsLinden: contra('4412', 'Kosten Lindenstraße', 'expense', lindenId, 'maintenance'),
		insurance: contra('4413', 'Versicherungen', 'expense', null, 'operating_costs'),
		costsPark: contra('4414', 'Kosten Parkallee', 'expense', parkId, 'maintenance'),
		membership: contra('4415', 'Haus + Grund', 'expense', null, 'other'),
		costsRosenheim: contra(
			'4418',
			'Kosten Rosenheimer Straße',
			'expense',
			rosenheimId,
			'maintenance'
		),
		hausgeld: contra('4420', 'Hausgeld WEG', 'expense', null, 'association_fee'),
		loans: contra('4430', 'Darlehensraten', 'expense', null, 'loan_payment'),
		rentLinden: contra('8000', 'Mieteinnahmen Lindenstraße', 'rent', lindenId),
		costsIncomeLinden: contra('8001', 'Nebenkosten Lindenstraße', 'operating_costs', lindenId),
		previousLinden: contra(
			'8002',
			'Nebenkosten Vorjahr Lindenstraße',
			'statement_balance',
			lindenId
		),
		rentPark: contra('8005', 'Mieten Parkallee', 'rent', parkId),
		costsIncomePark: contra('8006', 'NK Parkallee', 'operating_costs', parkId),
		rentRosenheim: contra('8008', 'Mieten Rosenheimer Straße', 'rent', rosenheimId),
		costsIncomeRosenheim: contra('8009', 'NK Rosenheimer Straße', 'operating_costs', rosenheimId)
	};
	const contraRefs = contraRows.map((row) => ({
		id: row.id,
		kind: row.kind,
		propertyId: row.propertyId ?? null
	}));

	// Tenants. Those who moved out are archived, with the address they moved to; the current ones
	// get letters at the rented unit, and one new tenant still waits for her lease.
	const tenantInputs = {
		schmidt: tenant('Herr', 'Armin', 'Schmidt', 'armin.schmidt@example.org', '0170 2345678'),
		kraus: tenant('Frau', 'Helga', 'Kraus', null, '030 6912345', [
			'Wilhelmsaue 41',
			'10713',
			'Berlin'
		]),
		hartmann: tenant('Herr', 'Peter', 'Hartmann', 'p.hartmann@example.org', null, [
			'Karl-Liebknecht-Straße 18',
			'04107',
			'Leipzig'
		]),
		dieterSchulze: tenant('Herr', 'Dieter', 'Schulze', 'schulze.familie@example.org', null, [
			'Am Gutspark 7',
			'14612',
			'Falkensee'
		]),
		monikaSchulze: tenant('Frau', 'Monika', 'Schulze', null, '030 7854120', [
			'Am Gutspark 7',
			'14612',
			'Falkensee'
		]),
		lorenz: tenant('Frau', 'Sabine', 'Lorenz', 'sabine.lorenz@example.org', null, [
			'Brandenburger Straße 31',
			'14467',
			'Potsdam'
		]),
		fischer: tenant('Herr', 'Markus', 'Fischer', 'markus.fischer@example.org', '0176 4410982', [
			'Eppendorfer Weg 140',
			'20253',
			'Hamburg'
		]),
		yilmaz: tenant('Herr', 'Murat', 'Yılmaz', 'murat.yilmaz@example.org'),
		berger: tenant('Frau', 'Lena', 'Berger', 'lena.berger@example.org', '0151 9876543'),
		nowak: tenant('Herr', 'Tomasz', 'Nowak', 'tomasz.nowak@example.org'),
		weber: tenant('Frau', 'Julia', 'Weber', 'julia.weber@example.org'),
		sophieWeber: tenant('Frau', 'Sophie', 'Weber', 'sophie.weber@example.org', null, [
			'Leopoldstraße 58',
			'80802',
			'München'
		]),
		albrecht: tenant('Herr', 'Jonas', 'Albrecht', 'jonas.albrecht@example.org'),
		krueger: tenant('Frau', 'Miriam', 'Krüger', 'miriam.krueger@example.org', '0160 3318274'),
		// A company: the Stellplatz for the van of an electrician's shop, its owner the contact.
		hartwig: {
			...tenant('Herr', 'Uwe', 'Hartwig', 'buero@elektro-hartwig.example.org', '030 4429170', [
				'Gürtelstraße 12',
				'10409',
				'Berlin'
			]),
			companyName: 'Elektro Hartwig GmbH'
		},
		// Just entered, the lease still to come: she gets letters at her current flat until then.
		brandt: {
			...tenant('Frau', 'Clara', 'Brandt', 'clara.brandt@example.org', '0172 5540318', [
				'Kantstraße 92',
				'10627',
				'Berlin'
			]),
			notes: 'Hat die Selbstauskunft abgegeben; der Mietvertrag folgt nach der Unterschrift.'
		}
	};
	const archived: Partial<Record<keyof typeof tenantInputs, IsoDate>> = {
		kraus: at(-4, '12-01'),
		hartmann: at(-6, '07-01'),
		dieterSchulze: at(-7, '03-01'),
		monikaSchulze: at(-7, '03-01'),
		lorenz: at(-7, '06-01'),
		fischer: at(-5, '01-15'),
		sophieWeber: at(-3, '04-15')
	};
	// Most tenants gave their birth date with the Selbstauskunft; the oldest leases lack it.
	const birthDates: Partial<Record<keyof typeof tenantInputs, IsoDate>> = {
		schmidt: '1958-04-23',
		hartmann: '1979-11-02',
		dieterSchulze: '1949-06-17',
		monikaSchulze: '1952-01-30',
		lorenz: '1986-09-12',
		fischer: '1983-03-05',
		yilmaz: '1990-07-28',
		berger: '1995-02-14',
		nowak: '1988-12-09',
		weber: '1972-05-19',
		sophieWeber: '1999-10-03',
		albrecht: '1993-08-21',
		krueger: '1991-04-07',
		brandt: '1997-06-25'
	};
	const tenantRows = Object.entries(tenantInputs).map(([key, input]) => ({
		id: crypto.randomUUID(),
		accountId,
		...input,
		birthDate: birthDates[key as keyof typeof tenantInputs] ?? null,
		archivedAt: archived[key as keyof typeof tenantInputs] ?? null
	}));
	const tenantIds = Object.fromEntries(
		Object.keys(tenantInputs).map((key, index) => [key, tenantRows[index].id])
	) as Record<keyof typeof tenantInputs, string>;

	// Leases with their rent history. Nowak gave notice early this month (by the third working day,
	// § 573c BGB), so the lease ends with the second month after it; Krüger moves in the day after.
	const noticeDay = soFar(nthWorkingDay(currentMonth, 2, 'BB'));
	const moveOutDay = lastOfMonth(addMonthsToMonth(currentMonth, 2));
	const vpi = (year: number) => Math.round(byYear(VPI_SEPTEMBER, year) * 10) / 10;
	const indexed = (base: number, from: number, to: number) =>
		Math.round((base * vpi(to)) / vpi(from));
	const yilmazBase = 69000;
	const yilmazFirst = indexed(yilmazBase, Y - 4, Y - 3);
	const yilmazSecond = indexed(yilmazFirst, Y - 3, Y - 1);
	const yilmazPlanned = at(-1, '10-30');
	const sophieLeft = at(-3, '03-31');
	const yilmazDelivery = at(-1, '11-03');
	const staffel = (step: number) => 92900 + 2300 * step;
	type LeasePlan = {
		state: GermanState;
		input: LeaseInput;
		changes: DemoRentChange[];
		/** Months left unpaid at the end: the arrears. */
		unpaidMonths?: number;
		/** An ended lease: the deposit settled that day, less what was withheld and why. */
		moveOut?: { day: IsoDate; withheld?: [amount: number, note: string] };
		/** A § 558 demand the tenant has not consented to yet. */
		demand?: { deliveredOn: IsoDate; baseRent: number; comparison: DemoComparison };
		/** Who the rent comes from, as the bank shows it; only for leases paying on the bank account. */
		bank?: { payer: string; iban: string; purpose: (month: IsoMonth) => string };
	};
	const plansByKey: Record<(typeof LEASE_KEYS)[number], LeasePlan> = {
		kraus: {
			state: 'BE',
			input: lease(unitId('Wohnung EG rechts'), [tenantIds.kraus], {
				startDate: '2012-09-01',
				endDate: at(-4, '08-31'),
				baseRent: 45800,
				operatingCostPrepayment: 11000,
				heatingCostPrepayment: 6500,
				securityDeposit: 137400,
				persons: 1,
				terminatedAt: at(-4, '05-27'),
				terminatedBy: 'tenant',
				notes: 'Ausgezogen ins betreute Wohnen.'
			}),
			changes: [
				{
					validFrom: at(-6, '03-01'),
					reason: 'comparative',
					baseRent: 52200,
					comparison: { index: 'Berliner Mietspiegel', field: 'Feld E3' }
				}
			],
			moveOut: {
				day: at(-4, '10-20'),
				withheld: [38000, 'Reparatur Badtür und Herd laut Abnahmeprotokoll']
			}
		},
		hartmann: {
			state: 'BE',
			input: lease(unitId('Wohnung EG links'), [tenantIds.hartmann], {
				startDate: at(-15, '06-01'),
				endDate: at(-6, '03-31'),
				baseRent: 41000,
				operatingCostPrepayment: 10500,
				heatingCostPrepayment: 6000,
				securityDeposit: 123000,
				persons: 2,
				terminatedAt: at(-7, '12-20'),
				terminatedBy: 'tenant',
				notes: 'Beruflich nach Leipzig gezogen.'
			}),
			changes: [
				{
					validFrom: at(-9, '05-01'),
					reason: 'comparative',
					baseRent: 47100,
					comparison: { index: 'Berliner Mietspiegel', field: 'Feld E3' }
				}
			],
			moveOut: { day: at(-6, '05-18') }
		},
		schulze: {
			state: 'BE',
			input: lease(unitId('Wohnung 1. OG'), [tenantIds.dieterSchulze, tenantIds.monikaSchulze], {
				extraUnitIds: [unitId('Stellplatz 1')],
				startDate: at(-21, '05-01'),
				endDate: at(-8, '12-31'),
				baseRent: 61000,
				parkingRent: 3500,
				operatingCostPrepayment: 15000,
				heatingCostPrepayment: 8500,
				securityDeposit: 165000,
				persons: 3,
				terminatedAt: at(-8, '09-25'),
				terminatedBy: 'tenant',
				notes: 'Ins eigene Haus in Falkensee gezogen. Kaltmiete inklusive Stellplatz.'
			}),
			changes: [
				{
					validFrom: at(-14, '01-01'),
					reason: 'manual',
					baseRent: 61500,
					parkingRent: 4000,
					note: 'Stellplatzmiete nach Vereinbarung mit Familie Schulze auf 40 € erhöht.'
				},
				{
					validFrom: at(-10, '04-01'),
					reason: 'comparative',
					baseRent: 69000,
					comparison: { index: 'Berliner Mietspiegel', field: 'Feld E3' }
				}
			],
			moveOut: {
				day: at(-7, '02-20'),
				withheld: [25000, 'Schönheitsreparaturen Küche laut Abnahmeprotokoll']
			}
		},
		lorenz: {
			state: 'BB',
			input: lease(unitId('Wohnung 14'), [tenantIds.lorenz], {
				startDate: at(-13, '08-01'),
				endDate: at(-7, '03-31'),
				baseRent: 52000,
				operatingCostPrepayment: 14000,
				heatingCostPrepayment: 9000,
				securityDeposit: 156000,
				persons: 1,
				terminatedAt: at(-8, '12-28'),
				terminatedBy: 'tenant',
				notes: 'Vom Voreigentümer übernommen.'
			}),
			changes: [
				{
					validFrom: at(-9, '08-01'),
					reason: 'comparative',
					baseRent: 58500,
					comparison: {
						index: 'Mietspiegel der Landeshauptstadt Potsdam',
						field: 'Spalte 3, Zeile 5'
					}
				}
			],
			moveOut: { day: at(-7, '05-27') }
		},
		fischer: {
			state: 'BY',
			input: lease(unitId('Wohnung 9'), [tenantIds.fischer], {
				startDate: at(-12, '02-01'),
				endDate: at(-6, '10-31'),
				baseRent: 76000,
				operatingCostPrepayment: 11000,
				heatingCostModel: 'tenant_contract',
				heatingCostPrepayment: 0,
				securityDeposit: 228000,
				persons: 1,
				terminatedAt: at(-6, '07-30'),
				terminatedBy: 'tenant',
				notes: 'Vom Voreigentümer übernommen. Eigener Gasvertrag für die Etagenheizung.'
			}),
			changes: [
				{
					validFrom: at(-8, '03-01'),
					reason: 'comparative',
					baseRent: 84500,
					comparison: { index: 'Mietspiegel für München', field: 'Wohnlage gut, Baujahr bis 1949' }
				}
			],
			moveOut: {
				day: at(-6, '12-14'),
				withheld: [42000, 'Bohrlöcher im Bad und fehlender Kellerschlüssel']
			}
		},

		schmidt: {
			state: 'BE',
			input: lease(unitId('Wohnung EG links'), [tenantIds.schmidt], {
				startDate: at(-6, '04-01'),
				baseRent: 69400,
				operatingCostPrepayment: 13000,
				heatingCostPrepayment: 7000,
				securityDeposit: 208200,
				persons: 2
			}),
			changes: [
				{
					validFrom: at(-3, '08-01'),
					reason: 'comparative',
					baseRent: 76000,
					comparison: { index: 'Berliner Mietspiegel', field: 'Feld E3' }
				},
				{
					validFrom: at(-2, '07-01'),
					reason: 'statement',
					operatingCostPrepayment: 13500,
					heatingCostPrepayment: 10500
				},
				{ validFrom: at(-1, '07-01'), reason: 'statement', heatingCostPrepayment: 9500 }
			],
			demand: {
				deliveredOn: addDays(date, -20),
				baseRent: 82500,
				comparison: { index: 'Berliner Mietspiegel', field: 'Feld E3' }
			},
			bank: {
				payer: 'Armin Schmidt',
				iban: 'DE80100500001062734591',
				purpose: (month) => `Miete ${month} Lindenstr. 12 EG links`
			}
		},
		yilmaz: {
			state: 'BE',
			input: lease(unitId('Wohnung EG rechts'), [tenantIds.yilmaz], {
				startDate: at(-4, '10-01'),
				rentModel: 'indexed',
				indexBaseMonth: `${Y - 4}-09`,
				indexBaseValue: vpi(Y - 4),
				baseRent: yilmazBase,
				operatingCostPrepayment: 12500,
				heatingCostPrepayment: 8500,
				securityDeposit: 207000,
				persons: 1
			}),
			changes: [
				{
					validFrom: effectiveFrom(at(-3, '10-16')),
					deliveredOn: at(-3, '10-16'),
					reason: 'indexed',
					baseRent: yilmazFirst,
					indexMonth: `${Y - 3}-09`,
					indexValue: vpi(Y - 3)
				},
				{ validFrom: at(-2, '07-01'), reason: 'statement', heatingCostPrepayment: 10000 },
				{
					validFrom: at(-1, '07-01'),
					reason: 'statement',
					operatingCostPrepayment: 13000,
					heatingCostPrepayment: 9000
				},
				// Sent at the end of October, the letter arrived on 3 November: the delivery date was
				// corrected afterwards, so the new rent is due from January, not December.
				{
					validFrom: effectiveFrom(yilmazDelivery),
					deliveredOn: yilmazDelivery,
					reason: 'indexed',
					baseRent: yilmazSecond,
					indexMonth: `${Y - 1}-09`,
					indexValue: vpi(Y - 1)
				}
			],
			bank: {
				payer: 'Murat Yilmaz',
				iban: 'DE11120300001027384650',
				purpose: () => 'Miete EG rechts'
			}
		},
		berger: {
			state: 'BE',
			input: lease(unitId('Wohnung 1. OG'), [tenantIds.berger], {
				extraUnitIds: [unitId('Stellplatz 1')],
				startDate: at(-7, '01-01'),
				baseRent: 84800,
				parkingRent: 5000,
				operatingCostPrepayment: 16000,
				heatingCostPrepayment: 9000,
				securityDeposit: 254400,
				persons: 3,
				notes: 'Kaltmiete inklusive 50 € für den Stellplatz.'
			}),
			changes: [
				{
					validFrom: at(-4, '06-01'),
					reason: 'comparative',
					baseRent: 92000,
					comparison: { index: 'Berliner Mietspiegel', field: 'Feld E3' }
				},
				{
					validFrom: at(-2, '07-01'),
					reason: 'statement',
					operatingCostPrepayment: 16500,
					heatingCostPrepayment: 13500
				},
				{ validFrom: at(-1, '07-01'), reason: 'statement', heatingCostPrepayment: 12500 }
			],
			unpaidMonths: 2,
			bank: {
				payer: 'Lena Berger',
				iban: 'DE18100700240584221300',
				purpose: (month) => `Miete ${month} Berger 1.OG + Stellplatz`
			}
		},
		hartwig: {
			state: 'BE',
			input: lease(unitId('Stellplatz 2'), [tenantIds.hartwig], {
				kind: 'parking',
				startDate: at(-5, '04-01'),
				operatingCostModel: 'inclusive',
				heatingCostModel: 'flat',
				baseRent: 6000,
				operatingCostPrepayment: 0,
				heatingCostPrepayment: 0,
				securityDeposit: 0,
				persons: 0,
				notes: 'Stellplatz für den Firmenwagen; Betriebskosten in der Miete enthalten.'
			}),
			changes: [{ validFrom: at(-2, '04-01'), reason: 'manual', baseRent: 6500 }],
			bank: {
				payer: 'Elektro Hartwig GmbH',
				iban: 'DE93100500000190667788',
				purpose: (month) => `Stellplatz 2 Lindenstr. ${month}`
			}
		},
		nowak: {
			state: 'BB',
			input: lease(unitId('Wohnung 14'), [tenantIds.nowak], {
				startDate: at(-7, '05-01'),
				endDate: moveOutDay,
				baseRent: 66600,
				operatingCostPrepayment: 15000,
				heatingCostPrepayment: 10000,
				securityDeposit: 199800,
				persons: 2,
				terminatedAt: noticeDay,
				terminatedBy: 'tenant',
				notes: 'Gekündigt: Jobwechsel nach Hamburg.'
			}),
			changes: [
				{
					validFrom: at(-3, '05-01'),
					reason: 'comparative',
					baseRent: 73500,
					comparison: {
						index: 'Mietspiegel der Landeshauptstadt Potsdam',
						field: 'Spalte 3, Zeile 5'
					}
				},
				{ validFrom: at(-2, '08-01'), reason: 'statement', heatingCostPrepayment: 15000 },
				{ validFrom: at(-1, '08-01'), reason: 'statement', operatingCostPrepayment: 16000 }
			],
			bank: {
				payer: 'Tomasz Nowak',
				iban: 'DE54500105175419038277',
				purpose: (month) => `Miete ${month} Parkallee 8 Whg 14`
			}
		},
		weber: {
			state: 'BY',
			// Julia Weber rented with her sister Sophie; Jonas Albrecht took Sophie's place in the
			// lease by a Nachtrag on 1 April three years ago.
			input: lease(
				unitId('Wohnung 9'),
				[tenantIds.weber, tenantIds.sophieWeber, tenantIds.albrecht],
				{
					startDate: at(-6, '12-01'),
					rentModel: 'graduated',
					baseRent: staffel(0),
					operatingCostPrepayment: 12000,
					// Gasetagenheizung: the tenants have their own gas contract.
					heatingCostModel: 'tenant_contract',
					heatingCostPrepayment: 0,
					securityDeposit: 278700,
					persons: 2,
					notes: 'Staffelmiete, jährlich zum 1. Dezember. Eigener Gasvertrag für die Etagenheizung.'
				}
			),
			changes: [
				...[1, 2, 3, 4, 5, 6].map((step) => ({
					validFrom: at(-6 + step, '12-01'),
					reason: 'graduated' as const,
					baseRent: staffel(step)
				})),
				{ validFrom: at(-1, '08-01'), reason: 'statement', operatingCostPrepayment: 13000 }
			],
			bank: {
				payer: 'Julia Weber',
				iban: 'DE36120300001044198277',
				purpose: (month) => `Miete ${month} Rosenheimer Str 104 WE 9 Weber/Albrecht`
			}
		},
		krueger: {
			state: 'BB',
			input: lease(unitId('Wohnung 14'), [tenantIds.krueger], {
				startDate: addDays(moveOutDay, 1),
				baseRent: 81500,
				operatingCostPrepayment: 16000,
				heatingCostPrepayment: 14000,
				securityDeposit: 244500,
				persons: 1,
				notes: 'Neuvermietung nach Herrn Nowak; Übergabe am Tag nach seinem Auszug.'
			}),
			changes: []
		}
	};
	const plans = LEASE_KEYS.map((key) => ({ key, ...plansByKey[key] }));
	// Only the history years are booked: an older lease starts its ledger there.
	for (const { input, changes } of plans) {
		changes.sort((a, b) => (a.validFrom < b.validFrom ? -1 : 1));
		if (monthOf(input.startDate) < firstBookedMonth)
			input.ledgerStart = firstOfMonth(firstBookedMonth);
	}
	const leaseEntries = plans.map((plan) => ({ ...plan, id: crypto.randomUUID() }));
	const leaseId = (key: string) => leaseEntries.find((entry) => entry.key === key)!.id;

	// The full history of each lease, for the rows and for what the tenants paid.
	const historyOf = (plan: (typeof plans)[number]): RentChange[] => {
		let current = {
			baseRent: plan.input.baseRent,
			parkingRent: plan.input.parkingRent,
			operatingCostPrepayment: plan.input.operatingCostPrepayment,
			heatingCostPrepayment: plan.input.heatingCostPrepayment
		};
		const history: RentChange[] = [
			{ validFrom: plan.input.startDate, status: 'approved', ...current }
		];
		for (const change of plan.changes) {
			current = {
				baseRent: change.baseRent ?? current.baseRent,
				parkingRent: change.parkingRent ?? current.parkingRent,
				operatingCostPrepayment: change.operatingCostPrepayment ?? current.operatingCostPrepayment,
				heatingCostPrepayment: change.heatingCostPrepayment ?? current.heatingCostPrepayment
			};
			history.push({ validFrom: change.validFrom, status: 'approved', ...current });
		}
		return history;
	};
	// A § 558 increase: demanded three weeks into the third month before it is due, consented to
	// three weeks later, the Vergleichsmiete just above the new rent, within the Kappungsgrenze of
	// 15 % that Berlin, Potsdam and Munich set.
	const comparativeFields = (
		entry: (typeof leaseEntries)[number],
		history: RentChange[],
		position: number,
		deliveredOn: IsoDate,
		comparison: DemoComparison
	) => {
		const floorArea = unitOf(entry.input.unitId).floorArea!;
		const oldRent = history[position - 1];
		const newRent = history[position];
		const raised = entry.changes.filter(
			(change, index) => index < position - 1 && change.reason !== 'statement' && change.baseRent
		);
		const comparativeRent = Math.ceil(unitRent(newRent) / floorArea / 10) * 10 + 20;
		const year = deliveredOn.slice(0, 4);
		const demand: ComparativeDemand = {
			deliveredOn,
			baseRent: newRent.baseRent,
			comparativeRent,
			cappingPercent: 15,
			comparisonSource: 'rent_index',
			comparisonDetails:
				`${comparison.index} ${year}, ${comparison.field}, Spanne ` +
				`${formatCents(comparativeRent - 140)} bis ${formatCents(comparativeRent + 160)} je m²`
		};
		const content = {
			unitName: unitOf(entry.input.unitId).name,
			floorArea,
			tenants: entry.input.tenantIds.map((id) => tenantRows.find((row) => row.id === id)!),
			oldRent,
			newRent,
			capBase: cappingBase(history.slice(0, position), newRent.validFrom),
			lastChange: raised.at(-1)?.validFrom ?? entry.input.startDate,
			deliveredOn,
			demand
		};
		return {
			deliveredOn,
			comparativeRent,
			comparisonSource: demand.comparisonSource,
			comparisonDetails: demand.comparisonDetails,
			cappingPercent: demand.cappingPercent,
			letterText: comparativeLetterText(content),
			letterTable: comparativeLetterRows(content)
		};
	};
	const rentChangeRows = leaseEntries.flatMap((entry) => {
		const history = historyOf(entry);
		const rows = entry.changes.map((change, index) => {
			const amounts = history[index + 1];
			const deliveredOn = change.comparison
				? addDays(addMonths(change.validFrom, -3), 20)
				: change.deliveredOn;
			return {
				id: crypto.randomUUID(),
				accountId,
				leaseId: entry.id,
				validFrom: change.validFrom,
				baseRent: amounts.baseRent,
				parkingRent: amounts.parkingRent,
				operatingCostPrepayment: amounts.operatingCostPrepayment,
				heatingCostPrepayment: amounts.heatingCostPrepayment,
				reason: change.reason,
				status: 'approved' as const,
				note: change.note ?? null,
				indexMonth: change.indexMonth ?? null,
				indexValue: change.indexValue ?? null,
				deliveredOn: deliveredOn ?? null,
				...(change.comparison && {
					...comparativeFields(entry, history, index + 1, deliveredOn!, change.comparison),
					consentedOn: addDays(deliveredOn!, 21)
				}),
				createdBy: context.userId
			};
		});
		if (!entry.demand) return rows;
		// The pending demand is not part of what the tenants paid: it ends the history only here.
		const { deliveredOn, baseRent, comparison } = entry.demand;
		const last = entry.changes.findLast((change) => change.reason === 'comparative')!;
		const validFrom = comparativeEffectiveFrom(deliveredOn, last.validFrom);
		const demanded = { ...history.at(-1)!, validFrom, baseRent, status: 'proposed' as const };
		const extended = [...history, demanded];
		return [
			...rows,
			{
				id: crypto.randomUUID(),
				accountId,
				leaseId: entry.id,
				...demanded,
				reason: 'comparative' as const,
				note: null,
				...comparativeFields(entry, extended, extended.length - 1, deliveredOn, comparison),
				createdBy: context.userId
			}
		];
	});
	const personsRows = [
		{
			id: crypto.randomUUID(),
			accountId,
			leaseId: leaseId('berger'),
			validFrom: at(-2, '03-01'),
			persons: 4,
			note: 'Geburt des zweiten Kindes'
		}
	];

	// The bank account. Its last three months and this month are on it; rent of those months came
	// in there and was assigned, Hausgeld, Darlehensraten and Abschläge went out from there.
	const bankAccount = {
		id: crypto.randomUUID(),
		accountId,
		name: 'Mietkonto Berliner Sparkasse',
		iban: 'DE63100500006600099110',
		bic: 'BELADEBEXXX',
		holder: 'Katrin Hoffmann',
		ledgerNumber: '1200'
	};
	const bankFrom = addMonthsToMonth(lastMonth, -2);
	type DemoTransaction = { id: string; status: 'matched' | 'unmatched'; row: BankRow };
	const transactions: DemoTransaction[] = [];
	const bankTransaction = (
		day: IsoDate,
		amount: number,
		counterpartName: string,
		counterpartIban: string | null,
		purpose: string,
		status: 'matched' | 'unmatched' = 'matched'
	) => {
		const id = crypto.randomUUID();
		transactions.push({
			id,
			status,
			row: {
				bookingDate: day,
				valueDate: day,
				amount,
				counterpartName,
				counterpartIban,
				purpose,
				externalId: null
			}
		});
		return id;
	};
	const onBank = (month: IsoMonth) => month >= bankFrom;

	// Rent paid month by month, a day before it is due. Berger stopped paying two months ago:
	// the arrears tile and the letters below. Nowak and Weber/Albrecht have paid this month too,
	// assigned on import by their rules; Schmidt and Yılmaz are open on the bank account.
	const paymentRows: (typeof payments.$inferInsert)[] = [];
	const reductionMonth = monthOf(at(-2, '02-01'));
	for (const entry of leaseEntries) {
		const history = historyOf(entry);
		const from =
			monthOf(entry.input.startDate) > firstBookedMonth
				? monthOf(entry.input.startDate)
				: firstBookedMonth;
		const to =
			entry.input.endDate && monthOf(entry.input.endDate) < lastMonth
				? monthOf(entry.input.endDate)
				: lastMonth;
		let months = monthsInRange(from, to).slice(
			0,
			entry.unpaidMonths ? -entry.unpaidMonths : undefined
		);
		const autoAssigned = entry.key === 'nowak' || entry.key === 'weber';
		if (autoAssigned) months = [...months, currentMonth];
		for (const month of months) {
			const amounts = monthlyAmounts(history, entry.input, month);
			// Nowak kept back the Mietminderung booked below from the February rent.
			const amount =
				total(amounts) - (entry.key === 'nowak' && month === reductionMonth ? 8500 : 0);
			const day = soFar(nthWorkingDay(month, 2, entry.state));
			const bankTransactionId =
				onBank(month) && entry.bank
					? bankTransaction(
							day,
							amount,
							entry.bank.payer,
							entry.bank.iban,
							entry.bank.purpose(month)
						)
					: null;
			// A transfer booked from the bank goes to the property's Gegenkonten, Kaltmiete and
			// Nebenkosten apart, as the bank page books it; earlier payments were entered by hand.
			const propertyId = unitOf(entry.input.unitId).propertyId;
			const parts = bankTransactionId
				? splitPayment(amount, {
						monthly: {
							amount: total(amounts),
							operatingCostPrepayment: amounts.operatingCostPrepayment,
							heatingCostPrepayment: amounts.heatingCostPrepayment
						},
						statementBalances: [],
						accounts: {
							rent: contraAccountFor(contraRefs, 'rent', propertyId),
							operating_costs: contraAccountFor(contraRefs, 'operating_costs', propertyId)
						}
					})
				: [{ amount, contraAccountId: null }];
			for (const part of parts) {
				paymentRows.push({
					id: crypto.randomUUID(),
					accountId,
					leaseId: entry.id,
					date: day,
					amount: part.amount,
					source: bankTransactionId ? 'bank' : 'manual',
					bankTransactionId,
					contraAccountId: part.contraAccountId,
					note: `Miete ${month}`
				});
			}
		}
	}
	// Schmidt transferred the June rent of two years ago twice; the landlord paid the second
	// transfer back: a Rückzahlung, which the Mietkonto shows in Soll.
	{
		const entry = leaseEntries.find((candidate) => candidate.key === 'schmidt')!;
		const month = monthOf(at(-2, '06-01'));
		const amount = total(monthlyAmounts(historyOf(entry), entry.input, month));
		const twice = addDays(nthWorkingDay(month, 2, entry.state), 6);
		for (const [day, signed, note] of [
			[twice, amount, 'Miete Juni doppelt überwiesen'],
			[addDays(twice, 8), -amount, 'Rückzahlung der doppelten Überweisung']
		] as const) {
			paymentRows.push({
				id: crypto.randomUUID(),
				accountId,
				leaseId: entry.id,
				date: day,
				amount: signed,
				source: 'manual',
				bankTransactionId: null,
				note
			});
		}
	}
	for (const key of ['schmidt', 'yilmaz'] as const) {
		const entry = leaseEntries.find((candidate) => candidate.key === key)!;
		const { payer, iban, purpose } = entry.bank!;
		const amount = total(monthlyAmounts(historyOf(entry), entry.input, currentMonth));
		bankTransaction(
			soFar(nthWorkingDay(currentMonth, 2, 'BE')),
			amount,
			payer,
			iban,
			purpose(currentMonth),
			'unmatched'
		);
	}

	// Rules: the two tenants whose rent is assigned on import, a suggestion not confirmed yet, the
	// Hausgeld of both Verwalter booked to its Gegenkonto on import, and the gas supplier, whose
	// Abschlag of this month is still open with the rule as a suggestion.
	const ruleRows = [
		{
			name: 'Miete Nowak',
			leaseId: leaseId('nowak'),
			field: 'counterpartIban' as const,
			pattern: 'DE54500105175419038277',
			confirmed: true
		},
		{
			name: 'Miete Weber/Albrecht',
			leaseId: leaseId('weber'),
			field: 'purpose' as const,
			pattern: 'WE 9',
			confirmed: true
		},
		{
			name: 'Miete Berger',
			leaseId: leaseId('berger'),
			field: 'counterpartName' as const,
			pattern: 'Berger',
			confirmed: false
		},
		{
			name: 'Hausgeld Havelland',
			contraAccountId: contraIds.hausgeld,
			field: 'counterpartName' as const,
			pattern: 'Havelland Hausverwaltung',
			confirmed: true
		},
		{
			name: 'Hausgeld Isar',
			contraAccountId: contraIds.hausgeld,
			field: 'counterpartName' as const,
			pattern: 'Isar Immobilienverwaltung',
			confirmed: true
		},
		{
			name: 'GASAG Abschlag',
			contraAccountId: contraIds.gas,
			field: 'counterpartIban' as const,
			pattern: 'DE54100500006603058742',
			confirmed: false
		},
		{
			// Schmidt pays his rent from this IBAN too; the rule takes only what he is paid.
			name: 'Hausordnung Schmidt',
			contraAccountId: contraIds.caretaker,
			field: 'counterpartIban' as const,
			pattern: 'DE80100500001062734591',
			direction: 'outgoing' as const,
			confirmed: false
		},
		{
			name: 'Einkommensteuer',
			contraAccountId: contraIds.privat,
			field: 'counterpartIban' as const,
			pattern: 'DE94100500006600046463',
			direction: 'outgoing' as const,
			confirmed: false
		}
	].map((row) => ({
		id: crypto.randomUUID(),
		accountId,
		leaseId: null,
		contraAccountId: null,
		// Rent comes in; the Gegenkonten here are all paid out.
		direction: row.leaseId ? ('incoming' as const) : ('outgoing' as const),
		...row
	}));

	// Deposits: received at the start, interest on the Mietkautionskonto at every year end, and
	// settled with the former tenants after moving out, less the cost of repairs they owed.
	const depositRows: (typeof depositTransactions.$inferInsert)[] = [];
	const settlementRows: (typeof depositSettlements.$inferInsert)[] = [];
	const deposit = (
		leaseKey: string,
		day: IsoDate,
		kind: 'received' | 'interest' | 'returned' | 'withheld',
		amount: number,
		note: string,
		settlementId: string | null = null
	) =>
		depositRows.push({
			id: crypto.randomUUID(),
			accountId,
			leaseId: leaseId(leaseKey),
			date: day,
			kind,
			amount: signedDepositAmount(kind, amount),
			note,
			bankTransactionId: null,
			settlementId
		});
	for (const entry of leaseEntries) {
		deposit(
			entry.key,
			soFar(entry.input.startDate),
			'received',
			entry.input.securityDeposit,
			'Überweisung auf das Mietkautionskonto'
		);
		let balance = entry.input.securityDeposit;
		const startYear = Math.max(Number(entry.input.startDate.slice(0, 4)), firstYear);
		const endYear = entry.input.endDate
			? Math.min(Number(entry.input.endDate.slice(0, 4)) - 1, Y - 1)
			: Y - 1;
		for (let year = startYear; year <= endYear; year += 1) {
			const interest = Math.round((balance * byYear(DEPOSIT_RATE, year)) / 100);
			if (interest <= 0) continue;
			balance += interest;
			deposit(entry.key, `${year}-12-31`, 'interest', interest, `Zinsen Mietkautionskonto ${year}`);
		}
		if (entry.moveOut) {
			// The Kautionsabrechnung after moving out: interest of the last months, the repairs
			// withheld, the rest paid back.
			const { day, withheld } = entry.moveOut;
			const endDate = entry.input.endDate!;
			const months = Number(endDate.slice(5, 7));
			const endYear = Number(endDate.slice(0, 4));
			const interest = Math.round((balance * byYear(DEPOSIT_RATE, endYear) * months) / 100 / 12);
			const settled = settlementFigures(
				{
					received: entry.input.securityDeposit,
					interest: balance - entry.input.securityDeposit,
					returned: 0,
					withheld: 0,
					held: balance
				},
				{
					date: day,
					interest,
					deductions: withheld ? [{ label: withheld[1], amount: withheld[0] }] : [],
					offsetArrears: false
				},
				0
			);
			if (!settled.ok) throw new Error(settled.message);
			const { figures } = settled;
			const settlementId = crypto.randomUUID();
			settlementRows.push({
				id: settlementId,
				accountId,
				leaseId: leaseId(entry.key),
				date: day,
				payout: figures.payout,
				remaining: 0,
				items: depositSettlementRows(figures),
				letterText: settlementText({
					tenants: entry.input.tenantIds.map((id) => tenantRows.find((row) => row.id === id)!),
					unitName: unitOf(entry.input.unitId).name,
					endDate,
					figures,
					iban: null
				})
			});
			if (interest > 0) {
				deposit(
					entry.key,
					day,
					'interest',
					interest,
					'Zinsen bis zur Kautionsabrechnung',
					settlementId
				);
			}
			if (withheld) {
				deposit(entry.key, day, 'withheld', withheld[0], `Einbehalt: ${withheld[1]}`, settlementId);
			}
			deposit(
				entry.key,
				day,
				'returned',
				figures.payout,
				'Auszahlung laut Kautionsabrechnung',
				settlementId
			);
		}
	}

	// Übergabeprotokolle: each move-in within the history years and each move-out, the damage
	// the Kautionsabrechnung withheld for marked in its room.
	const handoverRows: (typeof handoverProtocols.$inferInsert)[] = [];
	for (const entry of leaseEntries) {
		const rooms = defaultRooms(unitOf(entry.input.unitId).rooms);
		const names = entry.input.tenantIds
			.map((id) => tenantRows.find((row) => row.id === id)!)
			.map((tenant) => `${tenant.firstName} ${tenant.lastName}`);
		const handover = {
			accountId,
			leaseId: entry.id,
			attendees: ['Vermieterin', ...names].join(', '),
			readings: [],
			notes: null
		};
		const { startDate, endDate } = entry.input;
		if (startDate >= firstBookedMonth && startDate <= date) {
			handoverRows.push({
				...handover,
				kind: 'move_in',
				date: startDate,
				rooms: rooms.map((room) =>
					room.name === 'Wohnzimmer'
						? { ...room, condition: 'worn', note: 'Leichte Kratzer im Parkett vor dem Fenster' }
						: room
				),
				keys: defaultKeys
			});
		}
		if (entry.moveOut && endDate) {
			const damage = entry.moveOut.withheld?.[1];
			const damaged = damage?.includes('Küche')
				? 'Küche'
				: damage?.includes('Bad')
					? 'Bad'
					: 'Flur';
			handoverRows.push({
				...handover,
				kind: 'move_out',
				date: endDate,
				rooms: rooms.map((room) =>
					damage && room.name === damaged ? { ...room, condition: 'damaged', note: damage } : room
				),
				keys: defaultKeys.map((key) =>
					damage?.includes('Kellerschlüssel') && key.label === 'Keller' ? { ...key, count: 0 } : key
				)
			});
		}
	}

	// Belege: every history year of every property. The Mehrfamilienhaus gets its bills itself;
	// the Eigentumswohnungen get theirs from the Hausgeldabrechnung, with the WEG's figures.
	type CostItemRow = typeof costItems.$inferInsert;
	const costItemRows: CostItemRow[] = [];
	const unitAmountRows: (typeof costItemUnitAmounts.$inferInsert)[] = [];
	const expenseRows: (typeof expenses.$inferInsert)[] = [];
	const expense = (
		day: IsoDate,
		amount: number,
		category: ExpenseCategory,
		description: string,
		propertyId: string | null,
		unit: string | null = null,
		bankTransactionId: string | null = null
	) => {
		const id = crypto.randomUUID();
		expenseRows.push({
			id,
			accountId,
			propertyId,
			unitId: unit ? unitId(unit) : null,
			date: day,
			amount,
			category,
			description,
			bankTransactionId
		});
		return id;
	};
	// Dienstleister: the trades of the Reparaturen, the Hausmeisterdienst and the Schornsteinfeger of
	// the Mehrfamilienhaus. Many expenses name the one who was paid; the rest stay "unbekannt".
	const serviceProvider = (name: string, service: string, phone: string, email: string | null) => ({
		id: crypto.randomUUID(),
		accountId,
		name,
		service,
		phone,
		email,
		note: null
	});
	const plumber = serviceProvider(
		'Sanitär Wendt GmbH',
		'Sanitär',
		'030 4471 2290',
		'info@sanitaer-wendt.de'
	);
	const heating = serviceProvider(
		'Heizungsbau Aydin',
		'Heizung',
		'0331 280 9915',
		'service@heizung-aydin.de'
	);
	const electrician = serviceProvider('Elektro Lindner', 'Elektro', '030 9182 4410', null);
	const painter = serviceProvider(
		'Malerbetrieb Brandt',
		'Maler',
		'030 6123 7780',
		'brandt@maler-brandt.de'
	);
	const roofer = serviceProvider('Dachdeckerei Seifert', 'Dach', '030 3349 0021', null);
	const caretaker = serviceProvider(
		'Hausmeisterservice Krüger',
		'Hausmeisterdienst',
		'030 6950 3318',
		'kontakt@hausmeister-krueger.de'
	);
	const chimneySweep = serviceProvider(
		'Bezirksschornsteinfeger Lehmann',
		'Schornsteinfeger',
		'030 2214 8806',
		null
	);
	const cleaner = serviceProvider(
		'Glanz & Co. Gebäudeservice',
		'Gebäudereinigung',
		'030 6187 2240',
		'auftrag@glanz-gebaeudeservice.de'
	);
	const gardener = serviceProvider(
		'Grünwerk Kreuzberg',
		'Garten- und Landschaftsbau',
		'030 6912 5573',
		'hallo@gruenwerk-kreuzberg.de'
	);
	const serviceProviderRows = [
		plumber,
		heating,
		electrician,
		painter,
		roofer,
		caretaker,
		chimneySweep,
		cleaner,
		gardener
	];
	/** The Dienstleister of the Mehrfamilienhaus's yearly bills, by supplier. */
	const providerOfSupplier = new Map(
		[caretaker, chimneySweep, cleaner, gardener].map((provider) => [provider.name, provider.id])
	);
	/** Names the Dienstleister on the expense. */
	const paidTo = (expenseId: string, provider: { id: string }) => {
		const row = expenseRows.find((candidate) => candidate.id === expenseId)!;
		row.serviceProviderId = provider.id;
		return row;
	};

	const costItem = (row: Omit<CostItemRow, 'id' | 'accountId'>) => {
		const id = crypto.randomUUID();
		costItemRows.push({ id, accountId, ...row });
		return id;
	};
	/**
	 * § 35a EStG: the kind and the labor share of the bills of a Kostenart, as the service firms
	 * and the Verwalter print them, so the statements certify each tenant's share.
	 */
	const laborShares: Record<string, [TaxReliefKind, number]> = {
		'Gebäudereinigung und Ungezieferbekämpfung': ['household_service', 0.9],
		Gartenpflege: ['household_service', 0.8],
		Hauswart: ['household_service', 0.95],
		Schornsteinreinigung: ['craftsman', 1],
		Aufzug: ['craftsman', 0.45]
	};
	const relief = (kind: TaxReliefKind, amount: number, share: number) => ({
		taxRelief: kind,
		laborCost: Math.round(amount * share)
	});
	const yearItem = (
		propertyId: string,
		year: number,
		category: string,
		description: string,
		supplier: string,
		amount: number,
		extra: Partial<CostItemRow> = {}
	) =>
		costItem({
			propertyId,
			categoryId: categoryId(category),
			allocationKeyId: extra.allocationKeyId ?? defaultKeyId(category),
			billingCircleId: null,
			description,
			supplier,
			invoiceDate: `${year}-12-10`,
			periodStart: `${year}-01-01`,
			periodEnd: `${year}-12-31`,
			amount,
			allocable: true,
			...(laborShares[category] ? relief(...laborShares[category], amount) : {}),
			...extra
		});

	// Grundsteuer: quarterly to the city, from the reform of 2025 on a new assessment.
	const grundsteuer = {
		[lindenId]: [61200, 72400],
		[parkId]: [31200, 28800],
		[rosenheimId]: [19800, 21600]
	};
	const cities = {
		[lindenId]: 'Finanzamt Friedrichshain-Kreuzberg',
		[parkId]: 'Landeshauptstadt Potsdam',
		[rosenheimId]: 'Landeshauptstadt München'
	};
	const grundsteuerOf = (propertyId: string, year: number) =>
		grundsteuer[propertyId][year >= 2025 ? 1 : 0];
	/** The Lindenstraße's Grundsteuer Belege by year; the Bescheid is stored as their receipt. */
	const lindenGrundsteuer = new Map<number, string>();
	for (const propertyId of [lindenId, parkId, rosenheimId]) {
		for (const year of [...historyYears, Y]) {
			const amount = grundsteuerOf(propertyId, year);
			if (year < Y) {
				const id = yearItem(
					propertyId,
					year,
					'Grundsteuer',
					`Grundsteuer ${year}`,
					cities[propertyId],
					amount,
					{ invoiceDate: `${year}-01-20` }
				);
				if (propertyId === lindenId) lindenGrundsteuer.set(year, id);
			}
			for (const day of ['02-15', '05-15', '08-15', '11-15']) {
				if (`${year}-${day}` <= date)
					expense(
						`${year}-${day}`,
						amount / 4,
						'operating_costs',
						`Grundsteuer ${year}`,
						propertyId
					);
			}
		}
	}

	// The Lindenstraße splits the Grundkosten of its heating by the heated area (§ 7 Abs. 1 Satz 5
	// HeizKV): a heated Hobbyraum and an unheated Wintergarten differ from the Wohnfläche.
	const lindenHeatingKey = {
		id: crypto.randomUUID(),
		accountId,
		propertyId: lindenId,
		name: 'Heizung 70/30 nach beheizter Fläche',
		kind: 'mixed' as const,
		meterKind: 'heat' as const,
		consumptionPercent: 70,
		heatedArea: true
	};

	// The Lindenstraße's two Stellplätze share the upkeep of their gate and lights: an
	// Abrechnungskreis of their own, and a Kostenart that starts its Belege on it.
	const parkingCircle = {
		id: crypto.randomUUID(),
		accountId,
		propertyId: lindenId,
		name: 'Stellplätze'
	};
	const parkingCircleUnits = ['Stellplatz 1', 'Stellplatz 2'].map((name) => ({
		accountId,
		circleId: parkingCircle.id,
		unitId: unitId(name)
	}));
	const parkingCategory = {
		id: crypto.randomUUID(),
		accountId,
		name: 'Stellplätze: Tor und Beleuchtung',
		betrkvItem: 17,
		allocable: true,
		consumptionBased: false,
		allocationKeyId: keyId('Einheiten'),
		billingCircleId: parkingCircle.id,
		sortOrder: 17
	};

	// The Mehrfamilienhaus: the bills of the year, paid when they came.
	const lindenBills: [string, string, string, number, string?][] = [
		['Wasserversorgung', 'Frischwasser', 'Berliner Wasserbetriebe', 52000, 'Personen'],
		[
			'Entwässerung',
			'Schmutz- und Niederschlagswasser',
			'Berliner Wasserbetriebe',
			61000,
			'Personen'
		],
		[
			'Straßenreinigung und Müllbeseitigung',
			'Müllabfuhr und Straßenreinigung',
			'Berliner Stadtreinigung',
			54000
		],
		[
			'Gebäudereinigung und Ungezieferbekämpfung',
			'Treppenhausreinigung',
			'Glanz & Co. Gebäudeservice',
			46800
		],
		['Gartenpflege', 'Pflege von Hof und Vorgarten', 'Grünwerk Kreuzberg', 21600],
		['Beleuchtung', 'Allgemeinstrom Treppenhaus und Keller', 'Vattenfall', 14500],
		[
			'Schornsteinreinigung',
			'Abgasmessung und Feuerstättenschau',
			'Bezirksschornsteinfeger Lehmann',
			9800
		],
		['Hauswart', 'Hausmeisterdienst', 'Hausmeisterservice Krüger', 72000],
		['Heizung', 'Wartung der Heizung, Miete und Ablesung der Zähler', 'ista SE', 61000]
	];
	const gasCost = (year: number) => Math.round(byYear(GAS_KWH, year) * byYear(GAS_PRICE, year));
	/** The Lindenstraße's gas bills by year; the GASAG Jahresabrechnung is stored as their receipt. */
	const lindenGas = new Map<number, { id: string; kwh: number; co2Kg: number; co2Cost?: number }>();
	for (const year of historyYears) {
		const index = byYear(COST_INDEX, year);
		for (const [category, description, supplier, base, key] of lindenBills) {
			const amount = Math.round(base * index);
			yearItem(
				lindenId,
				year,
				category,
				`${description} ${year}`,
				supplier,
				amount,
				key
					? { allocationKeyId: keyId(key) }
					: category === 'Heizung'
						? // The Wartung part of the meter service's bill is a Handwerkerleistung.
							{ allocationKeyId: lindenHeatingKey.id, ...relief('craftsman', amount, 0.35) }
						: {}
			);
			const id = expense(
				`${year}-12-10`,
				amount,
				'operating_costs',
				`${description} ${year}`,
				lindenId
			);
			const provider = providerOfSupplier.get(supplier);
			if (provider) paidTo(id, { id: provider });
		}
		// The gate and the lights of the Stellplätze: only the two Stellplätze pay for them.
		const parkingAmount = Math.round(16800 * index);
		costItem({
			propertyId: lindenId,
			categoryId: parkingCategory.id,
			allocationKeyId: parkingCategory.allocationKeyId,
			billingCircleId: parkingCircle.id,
			description: `Wartung Rolltor und Beleuchtung Stellplätze ${year}`,
			supplier: 'Torservice Spree GmbH',
			invoiceDate: `${year}-11-20`,
			periodStart: `${year}-01-01`,
			periodEnd: `${year}-12-31`,
			amount: parkingAmount,
			allocable: true,
			...relief('craftsman', parkingAmount, 0.7)
		});
		expense(
			`${year}-11-20`,
			parkingAmount,
			'operating_costs',
			`Wartung Rolltor und Beleuchtung Stellplätze ${year}`,
			lindenId
		);
		// The gas bill: CO₂ on the invoice since the CO2KostAufG (2023), split before allocating.
		const kwh = byYear(GAS_KWH, year);
		const co2Kg = co2KgFromKwh('gas', kwh)!;
		const co2 =
			year >= 2023
				? {
						fuel: 'gas' as const,
						fuelKwh: kwh,
						co2Kg,
						co2Cost: Math.round((co2Kg / 1000) * byYear(CO2_PRICE, year) * 1.19 * 100)
					}
				: { fuel: 'gas' as const, fuelKwh: kwh };
		const gasId = yearItem(lindenId, year, 'Heizung', `Erdgas ${year}`, 'GASAG', gasCost(year), {
			allocationKeyId: lindenHeatingKey.id,
			invoiceDate: `${year + 1}-01-25`,
			...co2
		});
		lindenGas.set(year, {
			id: gasId,
			kwh,
			co2Kg,
			co2Cost: 'co2Cost' in co2 ? co2.co2Cost : undefined
		});
		yearItem(
			lindenId,
			year,
			'Verwaltungskosten (nicht umlagefähig)',
			`Kontoführung Mietkonto ${year}`,
			'Berliner Sparkasse',
			9600,
			{ allocable: false }
		);
	}
	// Gas: monthly Abschläge by last year's bill and the Jahresabrechnung in February.
	for (const month of monthsInRange(firstBookedMonth, currentMonth)) {
		const year = Number(month.slice(0, 4));
		const advance = Math.round(gasCost(year - 1) / 12);
		const day = soFar(addDays(firstOfMonth(month), 14));
		const transaction = onBank(month)
			? bankTransaction(
					day,
					-advance,
					'GASAG AG',
					'DE54100500006603058742',
					`Abschlag Erdgas Lindenstr. 12 ${month}`,
					month === currentMonth ? 'unmatched' : 'matched'
				)
			: null;
		if (month !== currentMonth || !transaction)
			expense(day, advance, 'operating_costs', 'Abschlag Erdgas', lindenId, null, transaction);
		// This month's Abschlag was entered by hand before the statement came; under Bank the
		// open transaction offers to match it instead of booking it twice.
		else {
			// On the first day of a month, in particular 1 January, the hand
			// entry must not slip onto the previous gas bill.
			const enteredOn = day === firstOfMonth(month) ? day : addDays(day, -1);
			expense(enteredOn, advance, 'operating_costs', 'Abschlag Erdgas', lindenId);
		}
		if (month.endsWith('-02') && year - 1 >= firstYear && addDays(day, 5) <= date) {
			const settlement = gasCost(year - 1) - 12 * Math.round(gasCost(year - 2) / 12);
			expense(
				addDays(firstOfMonth(month), 19),
				settlement,
				'operating_costs',
				`Jahresabrechnung Erdgas ${year - 1}`,
				lindenId
			);
		}
	}

	// Insurances of the Mehrfamilienhaus; their years run from 1 March. The legal expenses
	// insurance renews on 1 February, so its notice deadline is at the end of October.
	const buildingPolicy = {
		id: crypto.randomUUID(),
		accountId,
		propertyId: lindenId,
		kind: 'building' as const,
		insurer: 'Allianz',
		policyNumber: 'GV-4471-0921',
		annualPremium: Math.round(byYear(BUILDING_PREMIUM, Y)),
		renewalDate: acquisition[lindenId],
		noticeMonths: 3,
		note: 'Gleitender Neuwert, inklusive Elementarschäden.'
	};
	const liabilityPolicy = {
		id: crypto.randomUUID(),
		accountId,
		propertyId: lindenId,
		kind: 'liability' as const,
		insurer: 'HUK-COBURG',
		policyNumber: 'HG 553 120 7',
		annualPremium: 17800,
		renewalDate: acquisition[lindenId],
		noticeMonths: 3,
		note: null
	};
	const legalPolicy = {
		id: crypto.randomUUID(),
		accountId,
		propertyId: lindenId,
		kind: 'legal' as const,
		insurer: 'ARAG',
		policyNumber: 'VR-208 334',
		annualPremium: 34900,
		renewalDate: at(-4, '02-01'),
		noticeMonths: 3,
		note: 'Vermieter-Rechtsschutz für alle drei Objekte.'
	};
	for (let offset = -HISTORY_YEARS - 1; offset <= 0; offset += 1) {
		const start = at(offset, '03-01');
		const end = addDays(at(offset + 1, '03-01'), -1);
		const premiums: [typeof buildingPolicy | typeof liabilityPolicy, number][] = [
			[buildingPolicy, Math.round(byYear(BUILDING_PREMIUM, Y + offset))],
			[liabilityPolicy, offset < -2 ? 16500 : 17800]
		];
		for (const [policy, amount] of premiums) {
			const description = `${policy.kind === 'building' ? 'Wohngebäudeversicherung' : 'Haus- und Grundbesitzerhaftpflicht'} ${formatDate(start)} – ${formatDate(end)}`;
			costItem({
				propertyId: lindenId,
				categoryId: categoryId('Sach- und Haftpflichtversicherung'),
				allocationKeyId: defaultKeyId('Sach- und Haftpflichtversicherung'),
				billingCircleId: null,
				description,
				supplier: policy.insurer,
				invoiceDate: addDays(start, -30),
				periodStart: start,
				periodEnd: end,
				amount,
				allocable: true,
				insurancePolicyId: policy.id
			});
			if (start >= firstOfMonth(firstBookedMonth))
				expense(start, amount, 'operating_costs', description, lindenId);
		}
	}
	for (let year = Y - 4; year <= Y; year += 1) {
		expense(
			`${year}-02-01`,
			legalPolicy.annualPremium,
			'other',
			`Vermieter-Rechtsschutz ${year}`,
			lindenId
		);
	}

	// Heat meters of the flats, read on 31 December, and between the tenants of EG rechts.
	const meterRows: (typeof meters.$inferInsert)[] = [];
	const readingRows: (typeof meterReadings.$inferInsert)[] = [];
	const heatWeights: [string, number, string][] = [
		['Wohnung EG links', 62, 'WMZ 4471 0021'],
		['Wohnung EG rechts', 58 * 0.92, 'WMZ 4471 0022'],
		['Wohnung 1. OG', 76 * 1.08, 'WMZ 4471 0023']
	];
	const weightTotal = heatWeights.reduce((sum, [, weight]) => sum + weight, 0);
	/** Readings between tenants: the day, and the share of the year's heat used by then. */
	const changeovers: [unit: string, readAt: IsoDate, part: number, note: string][] = [
		['Wohnung EG links', at(-6, '03-31'), 0.62, 'Zwischenablesung bei Mieterwechsel'],
		['Wohnung EG rechts', at(-4, '08-31'), 0.7, 'Zwischenablesung bei Auszug'],
		['Wohnung EG rechts', at(-4, '09-30'), 0.71, 'Zwischenablesung bei Einzug']
	];
	for (const [name, weight, serialNumber] of heatWeights) {
		const id = crypto.randomUUID();
		meterRows.push({
			id,
			accountId,
			propertyId: lindenId,
			unitId: unitId(name),
			kind: 'heat',
			serialNumber,
			unit: 'kWh',
			location: 'Flur, Heizkreisverteiler',
			installedAt: at(-12, '09-15'),
			removedAt: null
		});
		let value = 18_000 + Math.round(weight * 50);
		const reading = (readAt: IsoDate, note: string | null = null) =>
			readingRows.push({
				id: crypto.randomUUID(),
				accountId,
				meterId: id,
				readAt,
				value,
				estimated: false,
				note
			});
		reading(at(-HISTORY_YEARS - 1, '12-31'));
		for (const year of historyYears) {
			// Four fifths of the gas reaches the flats; the rest stays in boiler and pipes.
			const used = Math.round((byYear(GAS_KWH, year) * 0.8 * weight) / weightTotal);
			const start = value;
			for (const [unit, readAt, part, note] of changeovers) {
				if (unit !== name || Number(readAt.slice(0, 4)) !== year) continue;
				value = start + Math.round(used * part);
				reading(readAt, note);
			}
			value = start + used;
			reading(`${year}-12-31`);
		}
	}

	// The Eigentumswohnungen: the WEG's costs of each year, the flat's share by MEA and, for the
	// heating, by the meter service's units. The Verwalter's Hausgeldabrechnung sums them up.
	type WegCost = [category: string, description: string, total2021: number];
	const wegs = [
		{
			propertyId: parkId,
			unit: 'Wohnung 14',
			share: 71.3,
			manager: 'Havelland Hausverwaltung GmbH',
			managerIban: 'DE14160500001000123459',
			costs: [
				['Wasserversorgung', 'Wasser und Abwasser', 520000],
				['Straßenreinigung und Müllbeseitigung', 'Müllabfuhr', 270000],
				['Gebäudereinigung und Ungezieferbekämpfung', 'Treppenhausreinigung', 230000],
				['Gartenpflege', 'Gartenpflege und Winterdienst', 150000],
				['Beleuchtung', 'Allgemeinstrom', 90000],
				['Aufzug', 'Aufzug: Wartung, Notruf und TÜV', 260000],
				['Sach- und Haftpflichtversicherung', 'Gebäude- und Haftpflichtversicherung', 330000],
				['Hauswart', 'Hausmeister', 360000]
			] as WegCost[],
			heating: { total2021: 1_650_000, keyTotal: 100_000, shares: [7450, 7120, 6980, 7210, 7300] },
			nonAllocable2021: 48000,
			reserve: (year: number) => (year >= 2024 ? 81600 : 65280),
			withdrawal: { [Y - 2]: 185000 } as Record<number, number>
		},
		{
			propertyId: rosenheimId,
			unit: 'Wohnung 9',
			share: 48.6,
			manager: 'Isar Immobilienverwaltung KG',
			managerIban: 'DE72701500001009876543',
			costs: [
				['Wasserversorgung', 'Wasser und Abwasser', 610000],
				['Straßenreinigung und Müllbeseitigung', 'Müllabfuhr und Straßenreinigung', 340000],
				['Gebäudereinigung und Ungezieferbekämpfung', 'Treppenhausreinigung', 300000],
				['Gartenpflege', 'Gartenpflege', 190000],
				['Beleuchtung', 'Allgemeinstrom', 110000],
				['Sach- und Haftpflichtversicherung', 'Gebäude- und Haftpflichtversicherung', 420000],
				['Hauswart', 'Hausmeister', 440000]
			] as WegCost[],
			heating: null,
			nonAllocable2021: 51600,
			reserve: (year: number) => (year >= 2024 ? 77760 : 71280),
			withdrawal: {} as Record<number, number>
		}
	];
	const heatingFactor = (year: number) =>
		0.3 + (0.7 * byYear(GAS_PRICE, year)) / byYear(GAS_PRICE, 2021);
	const associationRows: (typeof associationStatements.$inferInsert)[] = [];
	for (const weg of wegs) {
		/** The flat's share of the WEG's costs of a year, allocable and not. */
		const figures = (year: number) => {
			const index = byYear(COST_INDEX, year);
			const items = weg.costs.map(([category, description, total2021]) => {
				const associationTotal = Math.round(total2021 * index);
				return {
					category,
					description,
					associationTotal,
					amount: Math.round((associationTotal * weg.share) / 1000)
				};
			});
			const heatingShare =
				weg.heating?.shares[(year + weg.heating.shares.length) % weg.heating.shares.length];
			const heatingTotal = weg.heating
				? Math.round(weg.heating.total2021 * heatingFactor(year))
				: 0;
			const heatingAmount = weg.heating
				? Math.round((heatingTotal * heatingShare!) / weg.heating.keyTotal)
				: 0;
			const allocable = items.reduce((sum, item) => sum + item.amount, 0) + heatingAmount;
			const nonAllocable = Math.round(weg.nonAllocable2021 * index);
			return {
				items,
				heatingShare,
				heatingTotal,
				heatingAmount,
				allocable,
				nonAllocable,
				reserve: weg.reserve(year)
			};
		};
		const costsOf = (year: number) => {
			const f = figures(year);
			return f.allocable + f.nonAllocable + f.reserve;
		};
		/** The Hausgeld of the Wirtschaftsplan: last year's costs, rounded up. */
		const hausgeld = (year: number) => ceilToFive(costsOf(year - 1) / 12);
		for (const year of historyYears) {
			const f = figures(year);
			const statementDate = `${year + 1}-04-28`;
			for (const item of f.items) {
				yearItem(
					weg.propertyId,
					year,
					item.category,
					`${item.description} ${year} (Hausgeldabrechnung)`,
					weg.manager,
					item.amount,
					{
						invoiceDate: statementDate,
						associationTotal: item.associationTotal,
						associationKey: 'MEA',
						associationKeyTotal: 1000,
						associationKeyShare: weg.share
					}
				);
			}
			if (weg.heating) {
				const id = yearItem(
					weg.propertyId,
					year,
					'Verbundene Heizungs- und Warmwasserversorgung',
					`Heizung und Warmwasser ${year} (Heizkostenabrechnung Techem)`,
					weg.manager,
					f.heatingAmount,
					{
						allocationKeyId: keyId('Beträge je Einheit'),
						invoiceDate: statementDate,
						associationTotal: f.heatingTotal,
						associationKey: 'Verbrauchseinheiten',
						associationKeyTotal: weg.heating.keyTotal,
						associationKeyShare: f.heatingShare!
					}
				);
				unitAmountRows.push({
					accountId,
					costItemId: id,
					unitId: unitId(weg.unit),
					amount: f.heatingAmount
				});
			}
			const feesDue = 12 * hausgeld(year);
			associationRows.push({
				id: crypto.randomUUID(),
				accountId,
				propertyId: weg.propertyId,
				periodStart: `${year}-01-01`,
				periodEnd: `${year}-12-31`,
				allocableCosts: f.allocable,
				nonAllocableCosts: f.nonAllocable,
				reserveContribution: f.reserve,
				reserveWithdrawal: weg.withdrawal[year] ?? 0,
				feesDue,
				statedBalance: f.allocable + f.nonAllocable + f.reserve - feesDue,
				note: weg.withdrawal[year] ? 'Dachsanierung aus der Erhaltungsrücklage bezahlt.' : null
			});
		}
		// Hausgeld on the first working day of every month.
		for (const month of monthsInRange(firstBookedMonth, currentMonth)) {
			const day = soFar(nthWorkingDay(month, 1, stateOf[weg.propertyId]));
			const amount = hausgeld(Number(month.slice(0, 4)));
			const transaction = onBank(month)
				? bankTransaction(
						day,
						-amount,
						weg.manager,
						weg.managerIban,
						`Hausgeld ${month} ${propertyRows.find((row) => row.id === weg.propertyId)!.name}`
					)
				: null;
			expense(day, amount, 'association_fee', 'Hausgeld', weg.propertyId, null, transaction);
		}
	}
	// What the Eigentumswohnungen cost the owner directly.
	for (const year of historyYears) {
		yearItem(
			rosenheimId,
			year,
			'Schornsteinreinigung',
			`Schornsteinfeger Gastherme ${year}`,
			'Kaminkehrer Huber',
			Math.round(7500 * byYear(COST_INDEX, year)),
			{
				invoiceDate: `${year}-09-20`
			}
		);
		expense(
			`${year}-09-20`,
			Math.round(7500 * byYear(COST_INDEX, year)),
			'operating_costs',
			`Schornsteinfeger Gastherme ${year}`,
			rosenheimId
		);
		// The tenants buy the gas themselves; the Wartung of their Etagenheizung is an operating
		// cost (§ 2 Nr. 4d BetrKV) that the statement passes on with the Betriebskosten.
		const wartung = Math.round(16500 * byYear(COST_INDEX, year));
		yearItem(rosenheimId, year, 'Heizung', `Wartung Gastherme ${year}`, heating.name, wartung, {
			allocationKeyId: keyId('Einheiten'),
			invoiceDate: `${year}-10-05`,
			...relief('craftsman', wartung, 0.7)
		});
		paidTo(
			expense(
				`${year}-10-05`,
				wartung,
				'operating_costs',
				`Wartung Gastherme ${year}`,
				rosenheimId,
				'Wohnung 9'
			),
			heating
		);
	}
	expense(at(-2, '09-01'), 380000, 'special_levy', 'Sonderumlage Fassadensanierung', rosenheimId);
	expense(
		at(-1, '03-01'),
		150000,
		'special_levy_reserve',
		'Sonderumlage zur Aufstockung der Erhaltungsrücklage',
		parkId
	);
	// The membership of the Eigentümerverein is paid once for the whole portfolio. Last year's is
	// still booked to it, so the Steuerübersicht points out that no Anlage V holds it.
	for (let offset = -HISTORY_YEARS; offset <= -1; offset++) {
		expense(
			at(offset, '02-15'),
			offset === -1 ? 21000 : 19800,
			'management',
			`Haus & Grund Mitgliedsbeitrag ${Y + offset}`,
			offset === -1 ? null : lindenId
		);
	}

	// Darlehensraten: annuity loans from the month after acquisition, interest per year as the
	// bank's Zinsbescheinigung states it.
	const loans: [string, Loan, string | null][] = [
		[
			lindenId,
			{ principal: 400_000_00, ratePercent: 1.65, payment: 1_383_33, lender: 'Berliner Sparkasse' },
			null
		],
		[
			parkId,
			{
				principal: 150_000_00,
				ratePercent: 1.35,
				payment: 543_75,
				lender: 'Mittelbrandenburgische Sparkasse'
			},
			'DE08160500003502219846'
		],
		[
			rosenheimId,
			{
				principal: 300_000_00,
				ratePercent: 1.05,
				payment: 762_50,
				lender: 'Stadtsparkasse München'
			},
			'DE75701500001002783946'
		]
	];
	const taxYearRows: (typeof taxYears.$inferInsert)[] = [];
	for (const [propertyId, loan, iban] of loans) {
		const first = addMonthsToMonth(monthOf(acquisition[propertyId]), 1);
		const interest = loanInterestByYear(loan, first, lastMonth);
		for (const year of historyYears) {
			taxYearRows.push({
				id: crypto.randomUUID(),
				accountId,
				propertyId,
				year,
				loanInterest: interest.get(year) ?? 0
			});
		}
		for (const month of monthsInRange(firstBookedMonth, lastMonth)) {
			const day = lastOfMonth(month);
			const transaction = onBank(month)
				? bankTransaction(day, -loan.payment, loan.lender, iban, `Darlehensrate ${month}`)
				: null;
			expense(
				day,
				loan.payment,
				'loan_payment',
				`Darlehensrate ${loan.lender}`,
				propertyId,
				null,
				transaction
			);
		}
	}

	// This year's bills of the Hausmeisterdienst and the Treppenhausreinigung (each quarter), the
	// Gartenpflege and the Schornsteinfeger so far; the Belege for the Betriebskostenabrechnung
	// follow once the year is over.
	const thisYearIndex = byYear(COST_INDEX, Y - 1);
	for (const [index, day] of ['03-31', '06-30', '09-30', '12-31'].entries()) {
		const quarterEnd = at(0, day);
		if (quarterEnd >= date) break;
		paidTo(
			expense(
				quarterEnd,
				Math.round((72000 * thisYearIndex) / 4),
				'operating_costs',
				`Hausmeisterdienst ${index + 1}. Quartal ${Y}`,
				lindenId
			),
			caretaker
		);
		paidTo(
			expense(
				quarterEnd,
				Math.round((46800 * thisYearIndex) / 4),
				'operating_costs',
				`Treppenhausreinigung ${index + 1}. Quartal ${Y}`,
				lindenId
			),
			cleaner
		);
	}
	if (at(0, '05-20') < date) {
		paidTo(
			expense(
				at(0, '05-20'),
				Math.round(21600 * thisYearIndex),
				'operating_costs',
				`Pflege von Hof und Vorgarten ${Y}`,
				lindenId
			),
			gardener
		);
	}
	if (at(0, '03-18') < date) {
		paidTo(
			expense(
				at(0, '03-18'),
				Math.round(9800 * thisYearIndex),
				'operating_costs',
				`Abgasmessung und Feuerstättenschau ${Y}`,
				lindenId
			),
			chimneySweep
		);
	}

	// Repairs, modernisation and the costs of managing the portfolio. The repairs are paid for
	// the Reparaturen among the tasks below.
	const painting = expense(
		at(-4, '09-22'),
		485000,
		'maintenance',
		'Malerarbeiten und neuer Bodenbelag nach Auszug',
		lindenId,
		'Wohnung EG rechts'
	);
	const circulationPump = expense(
		at(-3, '02-14'),
		124000,
		'maintenance',
		'Heizungsreparatur: Umwälzpumpe getauscht',
		lindenId
	);
	paidTo(
		expense(
			at(-3, '10-10'),
			89000,
			'modernization',
			'Funk-Rauchwarnmelder, alle Wohnungen',
			lindenId
		),
		electrician
	);
	paidTo(
		expense(
			at(-8, '09-03'),
			214000,
			'modernization',
			'Klingel- und Gegensprechanlage erneuert',
			lindenId
		),
		electrician
	);
	paidTo(
		expense(at(-5, '07-14'), 156000, 'maintenance', 'Hofpflaster ausgebessert', lindenId),
		gardener
	);
	expense(
		at(-7, '04-12'),
		412000,
		'maintenance',
		'Renovierung vor Neuvermietung: Böden, Malerarbeiten, Badfliesen',
		parkId,
		'Wohnung 14'
	);
	paidTo(
		expense(
			at(-6, '11-15'),
			268000,
			'maintenance',
			'Malerarbeiten und Kleinreparaturen vor Neuvermietung',
			rosenheimId,
			'Wohnung 9'
		),
		painter
	);
	const waterDamage = expense(
		at(-1, '06-18'),
		318000,
		'maintenance',
		'Wasserschaden Bad',
		lindenId,
		'Wohnung 1. OG'
	);
	const waterDamageDrying = expense(
		at(-1, '07-02'),
		76000,
		'maintenance',
		'Bautrocknung nach Wasserschaden',
		lindenId,
		'Wohnung 1. OG'
	);
	const gutter = expense(
		at(-1, '04-09'),
		89000,
		'maintenance',
		'Dachrinne und Fallrohr erneuert',
		lindenId
	);
	const tap = expense(
		at(-2, '11-12'),
		34000,
		'maintenance',
		'Badarmatur getauscht',
		parkId,
		'Wohnung 14'
	);
	const heatExchanger = expense(
		at(-1, '09-03'),
		61000,
		'maintenance',
		'Gastherme: Wärmetauscher repariert',
		rosenheimId,
		'Wohnung 9'
	);
	// Repairs of this year, so the comparison of the leases has unit costs in the last twelve
	// months too: the flat of the tenant in arrears also needed work.
	const mould = expense(
		addDays(date, -64),
		98000,
		'maintenance',
		'Schimmelsanierung Schlafzimmer',
		lindenId,
		'Wohnung 1. OG'
	);
	expense(
		addDays(date, -131),
		142000,
		'maintenance',
		'Wohnzimmerfenster erneuert',
		lindenId,
		'Wohnung EG links'
	);
	for (const year of historyYears) {
		expense(
			`${year}-05-20`,
			Math.round(69000 * byYear(COST_INDEX, year)),
			'management',
			`Steuerberatung Anlage V ${year - 1}`,
			null
		);
		expense(`${year}-01-15`, 9800, 'other', `Mitgliedsbeitrag Haus & Grund ${year}`, null);
	}

	// What the landlord took out of the Mietkonto for themselves: a Privatentnahme each month the
	// bank account shows, booked to 1800.
	const otherRows: (typeof otherBookings.$inferInsert)[] = [];
	for (const month of monthsInRange(bankFrom, lastMonth)) {
		const day = soFar(nthWorkingDay(month, 10, 'BE'));
		const amount = -150000;
		const bankTransactionId = bankTransaction(
			day,
			amount,
			'Katrin Hoffmann',
			'DE44100110012620873944',
			`Entnahme ${month}`
		);
		otherRows.push({
			id: crypto.randomUUID(),
			accountId,
			kind: 'private',
			contraAccountId: contraIds.privat,
			propertyId: null,
			date: day,
			amount,
			description: 'Privatentnahme',
			bankTransactionId
		});
	}

	// Armin Schmidt, tenant in the Lindenstraße, does the Hausordnung (bins and stairwell) for 25 €
	// a month, paid from the Mietkonto to the IBAN he pays his rent from: an expense, not rent. The
	// rule for his outgoing money only leaves his rent alone; this month's payment is still open.
	const schmidtIban = 'DE80100500001062734591';
	for (const month of monthsInRange(`${Y - 4}-01`, currentMonth)) {
		const day = soFar(`${month}-15`);
		const purpose = `Hausordnung ${month.slice(5)}/${month.slice(0, 4)}`;
		if (!onBank(month)) {
			expense(day, 2500, 'operating_costs', `${purpose} Armin Schmidt`, lindenId);
			continue;
		}
		const open = month === currentMonth;
		const bankTransactionId = bankTransaction(
			day,
			-2500,
			'Armin Schmidt',
			schmidtIban,
			purpose,
			open ? 'unmatched' : 'matched'
		);
		if (!open) {
			expense(
				day,
				2500,
				'operating_costs',
				`${purpose} Armin Schmidt`,
				lindenId,
				null,
				bankTransactionId
			);
		}
	}

	// The Einkommensteuer-Vorauszahlung, paid to the Finanzamt from the Mietkonto each quarter: a
	// Privatentnahme, not an expense of the rentals (the Grundsteuer is one). The latest is open.
	const taxMonths = monthsInRange(bankFrom, currentMonth).filter(
		(month) => ['03', '06', '09', '12'].includes(month.slice(5)) && `${month}-10` <= date
	);
	for (const month of taxMonths) {
		const day = `${month}-10` as IsoDate;
		const amount = -96000;
		const open = month === taxMonths[taxMonths.length - 1];
		const purpose = `ESt-Vorauszahlung ${Number(month.slice(5)) / 3}. Quartal ${month.slice(0, 4)} StNr 27/512/04418`;
		const bankTransactionId = bankTransaction(
			day,
			amount,
			'Finanzamt Charlottenburg',
			'DE94100500006600046463',
			purpose,
			open ? 'unmatched' : 'matched'
		);
		if (open) continue;
		otherRows.push({
			id: crypto.randomUUID(),
			accountId,
			kind: 'private',
			contraAccountId: contraIds.privat,
			propertyId: null,
			date: day,
			amount,
			description: 'Einkommensteuer-Vorauszahlung',
			bankTransactionId
		});
	}

	// The Gegenkonten of the expenses, by what they paid for, over the whole history: what the
	// landlord would have booked them to.
	const contraOfExpense = (row: (typeof expenseRows)[number]): string | null => {
		const text = row.description.toLowerCase();
		if (row.category === 'association_fee') return contraIds.hausgeld;
		if (row.category === 'loan_payment') return contraIds.loans;
		if (row.category === 'management') return contraIds.management;
		if (text.includes('haus & grund')) return contraIds.membership;
		if (/versicherung|rechtsschutz|haftpflicht/.test(text)) return contraIds.insurance;
		if (row.category === 'operating_costs') {
			if (text.includes('grundsteuer')) return contraIds.propertyTax;
			if (/erdgas|heizung/.test(text)) return contraIds.gas;
			if (/wasser|abwasser|müll|abfall|straßenreinigung/.test(text)) return contraIds.water;
			if (/hausmeister|hausordnung|winterdienst|treppenhaus|reinigung/.test(text))
				return contraIds.caretaker;
			if (/garten|grün/.test(text)) return contraIds.garden;
			return null;
		}
		if (['maintenance', 'modernization', 'special_levy'].includes(row.category)) {
			if (row.propertyId === lindenId) return contraIds.costsLinden;
			if (row.propertyId === parkId) return contraIds.costsPark;
			if (row.propertyId === rosenheimId) return contraIds.costsRosenheim;
		}
		return null;
	};
	for (const row of expenseRows) row.contraAccountId = contraOfExpense(row);

	// The Belege the expenses paid: the Grundsteuer instalments and the insurance premiums carry
	// their Beleg's name; the gas Abschläge of a year and the Nachzahlung in the next February pay
	// that year's bill (3.000 € + 400 € = 3.400 €). The Abschläge of the running year wait for
	// their bill, and so does a Beleg still unpaid.
	const itemByName = new Map(
		costItemRows.map((item) => [`${item.propertyId}|${item.description}`, item.id!])
	);
	for (const row of expenseRows) {
		if (row.category !== 'operating_costs' || !row.propertyId) continue;
		const gasYear =
			row.description === 'Abschlag Erdgas'
				? Number(row.date.slice(0, 4))
				: /^Jahresabrechnung Erdgas (\d{4})$/.exec(row.description)?.[1];
		row.costItemId =
			(gasYear ? lindenGas.get(Number(gasYear))?.id : undefined) ??
			itemByName.get(`${row.propertyId}|${row.description}`) ??
			null;
	}

	const fingerprinted = await fingerprintRows(transactions.map((entry) => entry.row));
	const transactionRows = fingerprinted.map((row, index) => ({
		id: transactions[index].id,
		accountId,
		bankAccountId: bankAccount.id,
		importId: null as string | null,
		status: transactions[index].status as 'matched' | 'unmatched' | 'ignored',
		...row
	}));

	// The Rücklagenkonto: the monthly transfer to the Instandhaltungsrücklage for two years, but its
	// statements were last loaded two months ago, so the task list asks for them.
	const reserveAccount = {
		id: crypto.randomUUID(),
		accountId,
		name: 'Rücklagenkonto DKB',
		iban: 'DE02120300000000202051',
		bic: 'BYLADEM1001',
		holder: 'Katrin Hoffmann',
		ledgerNumber: '1210'
	};
	const reserveRows = await fingerprintRows(
		monthsInRange(addMonthsToMonth(lastMonth, -24), addMonthsToMonth(lastMonth, -1)).map(
			(month): BankRow => ({
				bookingDate: `${month}-05`,
				valueDate: `${month}-05`,
				amount: 25000,
				counterpartName: 'Katrin Hoffmann',
				counterpartIban: bankAccount.iban,
				purpose: `Übertrag Instandhaltungsrücklage ${month}`,
				externalId: null
			})
		)
	);
	transactionRows.push(
		...reserveRows.map((row) => ({
			id: crypto.randomUUID(),
			accountId,
			bankAccountId: reserveAccount.id,
			importId: null,
			status: 'ignored' as const,
			...row
		}))
	);
	// Interest on the Rücklagenkonto at every quarter end, booked to 1890 Kapitalerträge.
	const interestRows = await fingerprintRows(
		monthsInRange(addMonthsToMonth(lastMonth, -24), addMonthsToMonth(lastMonth, -1))
			.filter((month) => ['03', '06', '09', '12'].includes(month.slice(5)))
			.map((month, index): BankRow => ({
				bookingDate: lastOfMonth(month),
				valueDate: lastOfMonth(month),
				// The balance grows by 250 € a month at about 1.5 % a year.
				amount: Math.round((index * 3 + 1.5) * 25000 * 0.015 * 0.25),
				counterpartName: 'DKB AG',
				counterpartIban: null,
				purpose: `Zinsen ${month.slice(0, 4)} Quartal ${Math.ceil(Number(month.slice(5)) / 3)}`,
				externalId: null
			}))
	);
	for (const row of interestRows) {
		const id = crypto.randomUUID();
		transactionRows.push({
			id,
			accountId,
			bankAccountId: reserveAccount.id,
			importId: null,
			status: 'matched' as const,
			...row
		});
		otherRows.push({
			id: crypto.randomUUID(),
			accountId,
			kind: 'capital_income',
			contraAccountId: contraIds.capital,
			propertyId: null,
			date: row.bookingDate,
			amount: row.amount,
			description: row.purpose,
			bankTransactionId: id
		});
	}

	// The statements were imported a month at a time, a day or two after their last booking; the
	// Rücklagenkonto's last one two months ago. Each import holds the transactions it brought.
	const statementFile = (bankAccountId: string, month: string, lastDay: IsoDate) =>
		bankAccountId === bankAccount.id
			? `${lastDay.replaceAll('-', '')}-6600099110-umsatz.CSV`
			: `DKB_Umsaetze_${month}.csv`;
	const latestImport = Date.now() - 60 * 60 * 1000;
	const statements = new Map<string, typeof transactionRows>();
	for (const row of transactionRows) {
		const key = `${row.bankAccountId} ${monthOf(row.bookingDate)}`;
		statements.set(key, [...(statements.get(key) ?? []), row]);
	}
	const importRows = [...statements.values()].map((rows) => {
		const lastDay = rows.map((row) => row.bookingDate).reduce((a, b) => (a > b ? a : b));
		const id = crypto.randomUUID();
		for (const row of rows) row.importId = id;
		return {
			id,
			accountId,
			bankAccountId: rows[0].bankAccountId,
			fileName: statementFile(rows[0].bankAccountId, monthOf(lastDay), lastDay),
			rowCount: rows.length,
			importedCount: rows.length,
			duplicateCount: 0,
			importedBy: context.userId,
			createdAt: new Date(
				Math.min(new Date(`${addDays(lastDay, 2)}T17:40:00Z`).getTime(), latestImport)
			)
		};
	});

	// Drafts of the Betriebskostenabrechnungen of every history year but the last, approved below.
	// Last year's of the Lindenstraße went out three weeks ago (in January: on the 2nd), and its
	// Guthaben were transferred since but not assigned yet; the Eigentumswohnungen's are still to do.
	const recentApproval = soFar(
		[addDays(date, -21), `${Y}-01-02` as IsoDate].reduce((a, b) => (a > b ? a : b))
	);
	const drafts = [
		...historyYears.slice(0, -1).flatMap((year) =>
			[
				[lindenId, `${year + 1}-05-12`],
				// The Eigentumswohnungen after the Verwalter's Hausgeldabrechnung of late April.
				[parkId, `${year + 1}-06-10`],
				[rosenheimId, `${year + 1}-06-10`]
			].map(([propertyId, approvedOn]) => ({
				id: crypto.randomUUID(),
				propertyId,
				year,
				approvedOn
			}))
		),
		{ id: crypto.randomUUID(), propertyId: lindenId, year: Y - 1, approvedOn: recentApproval }
	];
	const draftRows = drafts.map((draft) => ({
		id: draft.id,
		accountId,
		propertyId: draft.propertyId,
		periodStart: `${draft.year}-01-01`,
		periodEnd: `${draft.year}-12-31`,
		version: 1,
		status: 'draft' as const
	}));

	// Tasks: two repeating, one for the tenant in arrears, the handover of the flat being re-let, one
	// overdue (so the start page shows how it marks one), one done.
	// The Reparaturen the Dienstleister did, with the expenses that paid for them.
	const expenseDay = (expenseId: string) => expenseRows.find((row) => row.id === expenseId)!.date;
	/** A Reparatur done a few days before its bill, with the bill linked to it. */
	const repair = (
		title: string,
		by: { id: string },
		propertyId: string,
		bills: string[],
		note: string | null = null
	) => {
		const id = crypto.randomUUID();
		const billed = soFar(expenseDay(bills[0]));
		for (const bill of bills) paidTo(bill, by).taskId = id;
		return {
			id,
			accountId,
			title,
			category: 'repair' as const,
			dueDate: addDays(billed, -10),
			done: true,
			doneAt: new Date(`${addDays(billed, -3)}T15:00:00Z`),
			propertyId,
			leaseId: null,
			serviceProviderId: by.id,
			note
		};
	};
	const boiler = {
		id: crypto.randomUUID(),
		accountId,
		propertyId: rosenheimId,
		unitId: unitId('Wohnung 9'),
		kind: 'heating' as const,
		name: 'Gastherme',
		location: 'Bad',
		serialNumber: 'GT-104-09',
		serviceProviderId: heating.id,
		contractNumber: 'W-104-09',
		contractReviewOn: addMonths(date, 5)
	};
	const alarms = {
		id: crypto.randomUUID(),
		accountId,
		propertyId: lindenId,
		kind: 'smoke_alarm' as const,
		name: 'Funk-Rauchwarnmelder',
		location: 'Alle Wohnungen',
		serviceProviderId: electrician.id
	};
	const repairRows = [
		repair('Malerarbeiten und Boden nach Auszug EG rechts', painter, lindenId, [painting]),
		repair('Heizung ohne Wärme: Umwälzpumpe tauschen', heating, lindenId, [circulationPump]),
		repair(
			'Wasserschaden im Bad 1. OG beheben',
			plumber,
			lindenId,
			[waterDamage, waterDamageDrying],
			'Undichte Leitung hinter der Vorwand; Bautrocknung drei Wochen. Schaden der Gebäudeversicherung gemeldet.'
		),
		repair('Dachrinne und Fallrohr Hofseite erneuern', roofer, lindenId, [gutter]),
		repair('Tropfende Badarmatur Wohnung 14', plumber, parkId, [tap]),
		{
			...repair('Gastherme Wohnung 9 heizt nicht', heating, rosenheimId, [heatExchanger]),
			equipmentId: boiler.id,
			performedOn: addDays(soFar(expenseDay(heatExchanger)), -3),
			report: 'Wärmetauscher erneuert. Probelauf ohne Störung.'
		},
		repair(
			'Schimmel im Schlafzimmer 1. OG beseitigen',
			painter,
			lindenId,
			[mould],
			'Feuchte Außenwand hinter dem Schrank; Anstrich mit Schimmelschutz, Lüften mit Frau Berger besprochen.'
		),
		{
			id: crypto.randomUUID(),
			accountId,
			title: 'Außenbeleuchtung im Hof defekt',
			category: 'repair' as const,
			dueDate: addDays(date, 10),
			propertyId: lindenId,
			leaseId: null,
			serviceProviderId: electrician.id,
			note: 'Bewegungsmelder am Hofeingang schaltet nicht mehr; Herr Lindner kommt nächste Woche.'
		},
		{
			id: crypto.randomUUID(),
			accountId,
			title: 'Kellerfenster schließt nicht',
			category: 'repair' as const,
			dueDate: addDays(date, -2),
			propertyId: parkId,
			leaseId: null,
			serviceProviderId: null,
			note: 'Hinweis von der Hausverwaltung der WEG; Angebot einholen.'
		}
	];

	const taskRows = [
		{
			id: crypto.randomUUID(),
			accountId,
			title: 'Rauchwarnmelder prüfen lassen',
			equipmentId: alarms.id,
			orderedOn: addDays(date, -4),
			category: 'inspection' as const,
			dueDate: addMonths(date, 1),
			repeatMonths: 12,
			repeatAnchor: addMonths(date, 1),
			propertyId: lindenId,
			leaseId: null,
			serviceProviderId: electrician.id,
			note: 'Jährliche Funktionsprüfung, alle Wohnungen.'
		},
		{
			id: crypto.randomUUID(),
			accountId,
			title: 'Wartung der Gastherme beauftragen',
			equipmentId: boiler.id,
			category: 'maintenance' as const,
			dueDate: addDays(date, 21),
			repeatMonths: 12,
			repeatAnchor: addDays(date, 21),
			propertyId: rosenheimId,
			leaseId: null,
			serviceProviderId: heating.id,
			note: 'Termin mit Frau Weber abstimmen.'
		},
		{
			id: crypto.randomUUID(),
			accountId,
			title: 'Feuerstättenschau und Abgasmessung',
			category: 'inspection' as const,
			dueDate: addMonths(date, 4),
			repeatMonths: 12,
			repeatAnchor: addMonths(date, 4),
			propertyId: lindenId,
			leaseId: null,
			serviceProviderId: chimneySweep.id,
			note: 'Termin eine Woche vorher per Aushang im Treppenhaus ankündigen.'
		},
		{
			id: crypto.randomUUID(),
			accountId,
			title: 'Winterdienst und Streugut vorbereiten',
			category: 'maintenance' as const,
			dueDate: addDays(date, 14),
			repeatMonths: 12,
			repeatAnchor: addDays(date, 14),
			propertyId: lindenId,
			leaseId: null,
			serviceProviderId: caretaker.id,
			note: 'Räumplan für Gehweg und Hof mit dem Hausmeisterdienst abstimmen.'
		},
		{
			id: crypto.randomUUID(),
			accountId,
			title: 'Fristlose Kündigung prüfen',
			dueDate: addDays(date, 7),
			propertyId: null,
			leaseId: leaseId('berger'),
			note: 'Zwei Monatsmieten offen (§ 543 Abs. 2 Nr. 3 BGB); Mahnung ist verschickt.'
		},
		{
			id: crypto.randomUUID(),
			accountId,
			title: 'Wohnungsübergabe Wohnung 14 mit Abnahmeprotokoll',
			dueDate: moveOutDay,
			propertyId: null,
			leaseId: leaseId('nowak'),
			note: 'Zählerstände ablesen, Schlüssel an Frau Krüger übergeben.'
		},
		{
			id: crypto.randomUUID(),
			accountId,
			title: 'Angebote für die Treppenhausreinigung einholen',
			dueDate: addDays(date, -3),
			propertyId: lindenId,
			leaseId: null,
			serviceProviderId: cleaner.id,
			note: 'Der Vertrag mit Glanz & Co. läuft zum Jahresende aus.'
		},
		{
			id: crypto.randomUUID(),
			accountId,
			title: 'Eigentümerversammlung Parkallee: Vollmacht schicken',
			dueDate: addDays(date, -12),
			done: true,
			doneAt: new Date(`${addDays(date, -14)}T09:00:00Z`),
			propertyId: parkId,
			leaseId: null,
			note: null
		},
		...repairRows
	];

	// Mieterportal: the three flats of the Lindenstraße got their link two years ago. Their tenants
	// sent Schadensmeldungen through it since, which became Reparaturen, and Schmidt read his heat
	// meter this week; the reading waits on the lease's Mieterportal tab to be taken over.
	const portalLeases: [key: string, unit: string, created: IsoDate][] = [
		['berger', 'Wohnung 1. OG', at(-2, '02-14')],
		['schmidt', 'Wohnung EG links', at(-2, '02-14')],
		['yilmaz', 'Wohnung EG rechts', at(-2, '03-02')]
	];
	const lindenName = propertyRows.find((row) => row.id === lindenId)!.name;
	const portalRows = await Promise.all(
		portalLeases.map(async ([key, unit, created]) => ({
			unit,
			id: crypto.randomUUID(),
			accountId,
			leaseId: leaseId(key),
			// The demo's links are never shown, so nobody knows their tokens.
			tokenHash: await hashToken(generateToken()),
			createdAt: new Date(`${soFar(created)}T10:00:00Z`)
		}))
	);
	const reported = (
		key: string,
		title: string,
		description: string,
		reporter: string,
		phone: string | null,
		day: IsoDate,
		done: boolean
	) => ({
		id: crypto.randomUUID(),
		accountId,
		title: `Schaden: ${title}`,
		category: 'repair' as const,
		dueDate: day,
		done,
		doneAt: done ? new Date(`${addDays(day, 6)}T15:00:00Z`) : null,
		propertyId: lindenId,
		leaseId: leaseId(key),
		serviceProviderId: null,
		note: damageNote({ description, reporter, phone, reportedOn: formatDate(day) }),
		reportedByTenant: true,
		createdAt: new Date(`${day}T18:20:00Z`)
	});
	const portalDamageRows = [
		reported(
			'berger',
			'Gegensprechanlage ohne Ton',
			'Man hört an der Gegensprechanlage niemanden, der Türöffner funktioniert aber.',
			'Lena Berger',
			'0151 9876543',
			soFar(at(-2, '06-09')),
			true
		),
		reported(
			'schmidt',
			'Spülkasten im Bad läuft nach',
			'Nach dem Spülen läuft das Wasser minutenlang weiter in die Schüssel.',
			'Armin Schmidt',
			'0170 2345678',
			soFar(at(-1, '01-23')),
			true
		),
		reported(
			'yilmaz',
			'Rollladen im Wohnzimmer klemmt',
			'Der Rollladen am großen Fenster lässt sich nur noch halb hochziehen, der Gurt hakt.',
			'Murat Yılmaz',
			null,
			addDays(date, -3),
			false
		)
	];
	const schmidtHeat = meterRows.find(
		(meter) => meter.unitId === unitId('Wohnung EG links') && meter.kind === 'heat'
	)!;
	const lastHeat = readingRows
		.filter((reading) => reading.meterId === schmidtHeat.id)
		.reduce((last, reading) => (reading.readAt > last.readAt ? reading : last));
	const meterReportRows = [
		{
			id: crypto.randomUUID(),
			accountId,
			leaseId: leaseId('schmidt'),
			meterId: schmidtHeat.id!,
			readAt: addDays(date, -2),
			value: lastHeat.value + 3_940,
			note: 'Abgelesen für die Zwischenabrechnung, wie besprochen.',
			documentId: null,
			createdAt: new Date(`${addDays(date, -2)}T19:05:00Z`)
		}
	];

	// The audit lines the features' own functions write.
	const audit = (entity: string, entityId: string, summary: string) => ({
		id: crypto.randomUUID(),
		accountId,
		userId: context.userId as string | null,
		actorName: null as string | null,
		entity,
		entityId,
		action: 'create' as const,
		summary
	});
	const auditRows = [
		audit(
			'bankAccount',
			bankAccount.id,
			`Bankverbindung „${bankAccount.name}“ (${formatIban(bankAccount.iban)}) angelegt`
		),
		audit(
			'bankAccount',
			reserveAccount.id,
			`Bankverbindung „${reserveAccount.name}“ (${formatIban(reserveAccount.iban)}) angelegt`
		),
		...costItemRows.map((item) =>
			audit(
				'cost_item',
				item.id!,
				`Beleg ${item.description} (${formatCents(item.amount)}) angelegt`
			)
		),
		...taskRows.map((task) =>
			audit('task', task.id, `Aufgabe „${task.title}“ (bis ${formatDate(task.dueDate)}) angelegt`)
		),
		...portalRows.map((row) => ({
			...audit(
				'tenant_portal',
				row.id,
				`Link zum Mieterportal für ${row.unit} · ${lindenName} erstellt`
			),
			at: row.createdAt
		})),
		...portalDamageRows.map((task) => ({
			...audit('task', task.id, `Aufgabe „${task.title}“ über das Mieterportal gemeldet`),
			userId: null,
			at: task.createdAt
		})),
		...meterReportRows.map((report) => ({
			...audit(
				'tenant_meter_report',
				report.id,
				`Zählerstand ${formatNumber(report.value)} kWh am ${formatDate(report.readAt)} für Zähler ${meterLabel({ kind: 'heat', serialNumber: schmidtHeat.serialNumber ?? null })} über das Mieterportal gemeldet`
			),
			userId: null,
			at: report.createdAt
		})),
		{
			...audit(
				'lease',
				leaseId('yilmaz'),
				`Zugang der Indexanpassung am ${formatDate(yilmazDelivery)} eingetragen; die Kaltmiete von ${formatCents(yilmazSecond)} gilt ab ${formatDate(effectiveFrom(yilmazDelivery))} statt ab ${formatDate(effectiveFrom(yilmazPlanned))}`
			),
			action: 'update',
			at: new Date(`${addDays(yilmazDelivery, 1)}T08:30:00Z`)
		},
		{
			...audit(
				'lease',
				leaseId('weber'),
				`Sophie Weber: ausgetreten zum ${formatDate(sophieLeft)}`
			),
			action: 'update',
			at: new Date(`${addDays(sophieLeft, 1)}T09:00:00Z`)
		},
		{
			...audit(
				'lease',
				leaseId('weber'),
				`Jonas Albrecht ab ${formatDate(addDays(sophieLeft, 1))} in den Mietvertrag eingetreten`
			),
			action: 'update',
			at: new Date(`${addDays(sophieLeft, 1)}T09:05:00Z`)
		},
		// Changes of a Mitverwalterin who helped for a few years and has been removed since: the
		// Protokoll still names her.
		...[
			[-4, '03-14', 'schmidt', 'Telefonnummer der Mieter geändert'],
			[-4, '09-02', 'fischer', 'Bankverbindung für die Lastschrift eingetragen'],
			[-3, '05-21', 'schmidt', 'Hinweis zur Wohnungsübergabe ergänzt']
		].map(([offset, monthDay, key, change]) => ({
			...audit('lease', leaseId(key as string), `Mietvertrag: ${change}`),
			userId: null,
			actorName: 'Petra Lindner',
			action: 'update' as const,
			at: new Date(`${at(offset as number, monthDay as string)}T10:15:00Z`)
		}))
	];

	// Neuvermietung of Wohnung 14 after Nowak's notice: six Mietinteressenten, viewings in the days
	// after (three evenings of half-hour slots, most of them booked through the booking link),
	// Selbstauskünfte through the link, and the Zusage to Miriam Krüger, whose lease follows his. The others got the Absage that day; all of it is deleted three months later. Earlier
	// lettings are gone that way, and only their lines in the Protokoll remain.
	const lettingId = crypto.randomUUID();
	const decisionDay = soFar(addDays(noticeDay, 8));
	const lettingRow = {
		id: lettingId,
		accountId,
		unitId: unitId('Wohnung 14'),
		availableFrom: addDays(moveOutDay, 1),
		baseRent: 81500,
		operatingCostPrepayment: 16000,
		heatingCostPrepayment: 14000,
		securityDeposit: 244500,
		notes: 'Inserat auf zwei Portalen; Besichtigungen nach Absprache mit Herrn Nowak.',
		closedAt: decisionDay,
		createdAt: new Date(`${noticeDay}T16:00:00Z`)
	};
	/** The n-th day after the notice, capped at the decision, at the hour given. */
	const lettingDay = (days: number) => {
		const day = addDays(noticeDay, days);
		return day < decisionDay ? day : decisionDay;
	};
	const viewing = (days: number, time: string) => `${lettingDay(days)}T${time}`;
	const slotRows = (
		[
			[2, '17:00'],
			[2, '17:30'],
			[2, '18:00'],
			[3, '17:00'],
			[3, '17:30'],
			[4, '18:00'],
			[4, '18:30']
		] as const
	).map(([days, time]) => ({
		id: crypto.randomUUID(),
		accountId,
		lettingId,
		startsAt: viewing(days, time),
		minutes: 30,
		capacity: 1,
		createdAt: new Date(`${lettingDay(1)}T08:00:00Z`)
	}));
	const slotAt = (days: number, time: string) =>
		slotRows.find((slot) => slot.startsAt === viewing(days, time))!.id;
	// The links of applicants who booked themselves; they no longer open anything.
	const bookedSelf = async () => ({ bookingTokenHash: await hashToken(generateToken()) });
	const submitted = (days: number) => new Date(`${lettingDay(days)}T19:30:00Z`);
	const applicantBase = {
		accountId,
		lettingId,
		salutation: null,
		email: null,
		phone: null,
		street: null,
		postalCode: null,
		city: null,
		birthDate: null,
		adults: null,
		children: null,
		occupation: null,
		employer: null,
		netIncome: null,
		pets: null,
		insolvency: null,
		hasWbs: null,
		moveInDate: null,
		coFirstName: null,
		coLastName: null,
		coBirthDate: null,
		coOccupation: null,
		coEmployer: null,
		message: null,
		notes: null,
		rating: null,
		idCheckedOn: null,
		creditProofOn: null,
		incomeProofOn: null,
		wbsProofOn: null,
		disclosureTokenHash: null,
		disclosureExpiresAt: null,
		disclosureSubmittedAt: null,
		viewingSlotId: null,
		bookingTokenHash: null,
		tenantId: null
	};
	const applicantRows = (
		[
			{
				...applicantBase,
				id: crypto.randomUUID(),
				status: 'accepted',
				salutation: 'Frau',
				firstName: 'Miriam',
				lastName: 'Krüger',
				email: 'miriam.krueger@example.org',
				phone: '0160 3318274',
				street: 'Gutenbergstraße 71',
				postalCode: '14467',
				city: 'Potsdam',
				birthDate: '1991-04-07',
				viewingAt: viewing(2, '17:30'),
				viewingSlotId: slotAt(2, '17:30'),
				...(await bookedSelf()),
				adults: 1,
				children: 0,
				occupation: 'Bauingenieurin',
				employer: 'Ingenieurbüro Havelland GmbH',
				netIncome: 429000,
				insolvency: false,
				moveInDate: addDays(moveOutDay, 1),
				message: 'Ich arbeite in Potsdam und suche eine ruhige Wohnung mit Balkon.',
				notes: 'Pünktlich, hat nach dem Zählerstand und der Hausordnung gefragt.',
				rating: 5,
				idCheckedOn: lettingDay(2),
				creditProofOn: lettingDay(6),
				incomeProofOn: lettingDay(6),
				disclosureSubmittedAt: submitted(3),
				decidedOn: decisionDay,
				tenantId: tenantIds.krueger
			},
			{
				...applicantBase,
				id: crypto.randomUUID(),
				status: 'rejected',
				salutation: 'Herr',
				firstName: 'Daniel',
				lastName: 'Hoffmann',
				email: 'd.hoffmann@example.org',
				viewingAt: viewing(2, '18:00'),
				viewingSlotId: slotAt(2, '18:00'),
				adults: 2,
				children: 2,
				occupation: 'Erzieher',
				employer: 'Kita Sonnenhof',
				netIncome: 352000,
				pets: 'ein kleiner Hund',
				insolvency: false,
				moveInDate: addDays(moveOutDay, 1),
				coFirstName: 'Sarah',
				coLastName: 'Hoffmann',
				coOccupation: 'Pflegefachfrau',
				coEmployer: 'Klinikum Ernst von Bergmann',
				notes: 'Sehr nett; für vier Personen sind drei Zimmer knapp.',
				rating: 4,
				idCheckedOn: lettingDay(2),
				disclosureSubmittedAt: submitted(2),
				decidedOn: decisionDay
			},
			{
				...applicantBase,
				id: crypto.randomUUID(),
				status: 'rejected',
				salutation: 'Frau',
				firstName: 'Aylin',
				lastName: 'Demir',
				email: 'aylin.demir@example.org',
				viewingAt: viewing(3, '17:00'),
				viewingSlotId: slotAt(3, '17:00'),
				...(await bookedSelf()),
				adults: 1,
				children: 0,
				occupation: 'Softwareentwicklerin',
				employer: 'Datenwerk Potsdam GmbH',
				netIncome: 398000,
				insolvency: false,
				moveInDate: addDays(moveOutDay, 15),
				rating: 4,
				idCheckedOn: lettingDay(3),
				creditProofOn: lettingDay(5),
				disclosureSubmittedAt: submitted(4),
				decidedOn: decisionDay
			},
			{
				...applicantBase,
				id: crypto.randomUUID(),
				status: 'rejected',
				salutation: 'Herr',
				firstName: 'Paul',
				lastName: 'Neumann',
				email: 'paul.neumann@example.org',
				viewingAt: viewing(3, '17:30'),
				viewingSlotId: slotAt(3, '17:30'),
				...(await bookedSelf()),
				adults: 1,
				children: 0,
				occupation: 'Student',
				netIncome: 140000,
				insolvency: false,
				message: 'Meine Eltern würden eine Bürgschaft übernehmen.',
				rating: 3,
				disclosureSubmittedAt: submitted(3),
				decidedOn: decisionDay
			},
			{
				...applicantBase,
				id: crypto.randomUUID(),
				status: 'withdrawn',
				salutation: 'Herr',
				firstName: 'Thomas',
				lastName: 'Richter',
				phone: '0171 2209318',
				viewingAt: viewing(4, '18:30'),
				notes: 'Hat abgesagt, eine andere Wohnung gefunden.',
				decidedOn: lettingDay(4)
			},
			{
				...applicantBase,
				id: crypto.randomUUID(),
				status: 'rejected',
				salutation: 'Frau',
				firstName: 'Lea',
				lastName: 'Schwarz',
				email: 'lea.schwarz@example.org',
				notes: 'Anfrage über das Portal, zur Besichtigung nicht erschienen.',
				decidedOn: decisionDay
			}
		] satisfies (typeof applicants.$inferInsert)[]
	).map((row, index) => ({
		...row,
		createdAt: new Date(
			`${lettingDay(index < 4 ? 1 : 2)}T${String(9 + index).padStart(2, '0')}:00:00Z`
		)
	}));
	const lettingLabelOf = 'Wohnung 14 · Parkallee 8, Wohnung 14';
	auditRows.push(
		{
			...audit('letting', lettingId, `Neuvermietung ${lettingLabelOf} angelegt`),
			at: new Date(`${noticeDay}T16:00:00Z`)
		},
		{
			...audit(
				'letting',
				lettingId,
				`Neuvermietung ${lettingLabelOf}: ${slotRows.length} Besichtigungstermine angelegt`
			),
			action: 'update' as const,
			at: slotRows[0].createdAt
		},
		{
			...audit(
				'letting',
				lettingId,
				`Neuvermietung ${lettingLabelOf}: Link zur Terminbuchung erstellt`
			),
			action: 'update' as const,
			at: slotRows[0].createdAt
		},
		...applicantRows.map((row) => ({
			...audit(
				'applicant',
				row.id!,
				row.bookingTokenHash
					? `Mietinteressent ${row.firstName} ${row.lastName} hat für ${lettingLabelOf} eine Besichtigung gebucht`
					: `Mietinteressent ${row.firstName} ${row.lastName} für ${lettingLabelOf} angelegt`
			),
			...(row.bookingTokenHash ? { userId: null } : {}),
			at: row.createdAt
		})),
		{
			...audit('letting', lettingId, `Neuvermietung ${lettingLabelOf}: Zusage an Miriam Krüger`),
			action: 'update' as const,
			at: new Date(`${decisionDay}T11:00:00Z`)
		}
	);
	// The lettings before the current leases, long deleted; their lines in the Protokoll stay.
	const earlier: [unit: string, property: string, leaseStart: IsoDate, people: number][] = [
		['Wohnung 1. OG', 'Lindenstraße 12', at(-7, '01-01'), 7],
		['Wohnung 14', 'Parkallee 8, Wohnung 14', at(-7, '05-01'), 5],
		['Wohnung EG links', 'Lindenstraße 12', at(-6, '04-01'), 4],
		['Wohnung 9', 'Rosenheimer Straße 104, Wohnung 9', at(-6, '12-01'), 9],
		['Wohnung EG rechts', 'Lindenstraße 12', at(-4, '10-01'), 6]
	];
	for (const [unit, property, leaseStart, people] of earlier) {
		const id = crypto.randomUUID();
		const opened = addDays(leaseStart, -75);
		const closed = addDays(leaseStart, -40);
		auditRows.push(
			{
				...audit('letting', id, `Neuvermietung ${unit} · ${property} angelegt`),
				at: new Date(`${opened}T10:00:00Z`)
			},
			{
				...audit('letting', id, `Neuvermietung ${unit} · ${property} abgeschlossen`),
				action: 'update' as const,
				at: new Date(`${closed}T10:00:00Z`)
			},
			{
				...audit(
					'letting',
					id,
					`${people - 1} Mietinteressenten und eine abgeschlossene Neuvermietung nach Ablauf der Frist gelöscht`
				),
				userId: null,
				action: 'delete' as const,
				at: new Date(`${addMonths(closed, 3)}T03:00:00Z`)
			}
		);
	}

	// Without a property the account has no units, leases or cost items, but it may hold tenants,
	// bank accounts and tasks up to their limits.
	const adding: [QuotaKind, number][] = [
		['tenants', tenantRows.length],
		['bankAccounts', 2],
		['bankTransactions', transactionRows.length],
		['matchingRules', ruleRows.length],
		['contraAccounts', contraRows.length],
		['otherBookings', otherRows.length],
		['expenses', expenseRows.length],
		['tasks', taskRows.length + portalDamageRows.length],
		['serviceProviders', serviceProviderRows.length],
		['costCategories', 1],
		['billingCircles', 1],
		['applicants', applicantRows.length],
		['viewingSlots', slotRows.length]
	];
	for (const [kind, rows] of adding) await assertQuota(db, accountId, kind, rows);

	// The change of parties on the Weber lease (newLeaseStatements adds every tenant from the start).
	const partyStatements = [
		db
			.update(leaseTenants)
			.set({ leftOn: sophieLeft })
			.where(
				and(
					eq(leaseTenants.leaseId, leaseId('weber')),
					eq(leaseTenants.tenantId, tenantIds.sophieWeber)
				)
			),
		db
			.update(leaseTenants)
			.set({ joinedOn: addDays(sophieLeft, 1) })
			.where(
				and(
					eq(leaseTenants.leaseId, leaseId('weber')),
					eq(leaseTenants.tenantId, tenantIds.albrecht)
				)
			)
	];
	const insert = <T extends Table>(table: T, rows: T['$inferInsert'][]) =>
		chunk(rows, rowsPerStatement(table)).map((group) => db.insert(table).values(group));
	try {
		await runBatch(db, [
			...insert(bankAccounts, [bankAccount, reserveAccount]),
			...insert(
				properties,
				propertyRows.map((row) => ({ ...row, rentBankAccountId: bankAccount.id }))
			),
			...insert(contraAccounts, contraRows),
			...insert(units, unitRows),
			...insert(tenants, tenantRows),
			...insert(lettings, [lettingRow]),
			...insert(viewingSlots, slotRows),
			...insert(applicants, applicantRows),
			...newLeaseStatements(db, context, leaseEntries),
			...partyStatements,
			...insert(rentChanges, rentChangeRows),
			...insert(leasePersons, personsRows),
			...insert(depositSettlements, settlementRows),
			...insert(depositTransactions, depositRows),
			...insert(handoverProtocols, handoverRows),
			...insert(bankImports, importRows),
			...insert(bankTransactions, transactionRows),
			...insert(payments, paymentRows),
			...insert(matchingRules, ruleRows),
			...insert(insurancePolicies, [buildingPolicy, liabilityPolicy, legalPolicy]),
			...insert(allocationKeys, [lindenHeatingKey]),
			...insert(billingCircles, [parkingCircle]),
			...insert(billingCircleUnits, parkingCircleUnits),
			...insert(costCategories, [parkingCategory]),
			...insert(costItems, costItemRows),
			...insert(costItemUnitAmounts, unitAmountRows),
			...insert(meters, meterRows),
			...insert(meterReadings, readingRows),
			...insert(associationStatements, associationRows),
			...insert(operatingCostStatements, draftRows),
			...insert(serviceProviders, serviceProviderRows),
			...insert(equipment, [alarms, boiler]),
			// Before the expenses that paid for them.
			...insert(tasks, [...taskRows, ...portalDamageRows]),
			...insert(
				tenantPortals,
				portalRows.map((row) => ({
					id: row.id,
					accountId: row.accountId,
					leaseId: row.leaseId,
					tokenHash: row.tokenHash,
					createdAt: row.createdAt
				}))
			),
			...insert(tenantMeterReports, meterReportRows),
			...insert(expenses, expenseRows),
			...insert(otherBookings, otherRows),
			...insert(taxYears, taxYearRows),
			...insert(
				auditLog,
				auditRows.map((row) => ({
					...row,
					// The owner's name is read in the insert (an SQL value), like auditEntry does.
					actorName: (row.userId ? ownerName : row.actorName) as string | null
				}))
			),
			// The last line is also the guard against a second run at the same time (a double
			// click): both pass isEmptyAccount, but once one batch is in, the other sees three
			// properties, the summary is NULL and its whole batch is rolled back.
			db.insert(auditLog).values({
				accountId,
				userId: context.userId,
				actorName: ownerName,
				entity: 'account',
				entityId: accountId,
				action: 'create',
				summary: sql`(select case when count(*) = ${propertyRows.length} then ${'Demodaten angelegt'} end from ${properties} where ${properties.accountId} = ${accountId})`
			})
		]);
	} catch (error) {
		if (!(await isEmptyAccount(db, accountId))) return { ok: false, reason: 'not-empty' };
		throw error;
	}

	// The landlord's year, made with the features' own functions on the day it happened.
	// A failure from here on takes the demo's rows out again, so the account is empty and the
	// button offers the demo again; rows the account held before stay.
	const documentIds: string[] = [];
	/**
	 * The landlord's transfers of a recent statement's Guthaben, imported but not assigned yet: the
	 * Umsätze offer the lease, since the amount is exactly the open Guthaben. To the IBAN the rent
	 * comes from, else to the first tenant.
	 */
	const guthabenPayouts = async (
		results: readonly { leaseId: string; balance: number }[],
		day: IsoDate,
		year: number
	) => {
		const rows = await fingerprintRows(
			results.map((result): BankRow => {
				const entry = leaseEntries.find((candidate) => candidate.id === result.leaseId)!;
				const tenant = tenantRows.find((row) => row.id === entry.input.tenantIds[0])!;
				return {
					bookingDate: day,
					valueDate: day,
					amount: result.balance,
					counterpartName: entry.bank?.payer ?? `${tenant.firstName} ${tenant.lastName}`,
					counterpartIban: entry.bank?.iban ?? null,
					purpose: `Guthaben Betriebskostenabrechnung ${year}`,
					externalId: null
				};
			})
		);
		return rows.map((row) => ({
			id: crypto.randomUUID(),
			accountId,
			bankAccountId: bankAccount.id,
			// In the statement file of its month, which counts it below.
			importId: statements.get(`${bankAccount.id} ${monthOf(day)}`)![0].importId,
			status: 'unmatched' as const,
			...row
		}));
	};
	try {
		// Betriebskostenabrechnungen of the past years, each approved in the spring after and delivered
		// two days later; the tenants paid a Nachzahlung three weeks later, a Guthaben went back after
		// two. Last year's are still to do: the deadline in the Fristen.
		for (const draft of drafts) {
			const approval = await approveStatement(
				db,
				context,
				draft.id,
				{ lateApprovalJustified: false, note: null },
				{ today: draft.approvedOn }
			);
			if (!approval.ok) throw new Error(approval.message);
			const recent = draft.approvedOn === recentApproval;
			const deliveredOn = recent
				? soFar(addDays(draft.approvedOn, 2))
				: addDays(draft.approvedOn, 2);
			const results = await db
				.select({ leaseId: statementResults.leaseId, balance: statementResults.balance })
				.from(statementResults)
				.where(
					and(eq(statementResults.accountId, accountId), eq(statementResults.statementId, draft.id))
				);
			// Of the recent one, the Nachzahlungen were paid within ten days; the Guthaben went out by
			// transfer (below).
			const settled = (result: { balance: number }) => !recent || result.balance > 0;
			const settlements = results
				.filter((result) => result.balance !== 0 && settled(result))
				.map((result) => ({
					id: crypto.randomUUID(),
					accountId,
					leaseId: result.leaseId,
					date: recent
						? soFar(addDays(deliveredOn, 10))
						: addDays(deliveredOn, result.balance > 0 ? 21 : 14),
					amount: result.balance,
					source: 'manual' as const,
					bankTransactionId: null,
					note:
						result.balance > 0
							? `Nachzahlung Betriebskosten ${draft.year}`
							: `Guthaben Betriebskosten ${draft.year} erstattet`
				}));
			const recentPayouts = async () => {
				if (!recent) return [];
				const rows = await guthabenPayouts(
					results.filter((result) => result.balance < 0),
					soFar(addDays(deliveredOn, 14)),
					draft.year
				);
				return [
					...insert(bankTransactions, rows),
					...rows.map((row) =>
						db
							.update(bankImports)
							.set({
								rowCount: sql`${bankImports.rowCount} + 1`,
								importedCount: sql`${bankImports.importedCount} + 1`
							})
							.where(eq(bankImports.id, row.importId!))
					)
				];
			};
			// What setDelivered records for a delivery within the deadline, for all leases at once: the
			// date, and the Nachzahlungen fall due 30 days later.
			await runBatch(db, [
				db
					.update(statementResults)
					.set({ deliveredOn })
					.where(
						and(
							eq(statementResults.accountId, accountId),
							eq(statementResults.statementId, draft.id)
						)
					),
				db
					.update(rentCharges)
					.set({ dueDate: addDays(deliveredOn, DUE_DAYS) })
					.where(
						and(
							eq(rentCharges.accountId, accountId),
							eq(rentCharges.referenceId, draft.id),
							isNull(rentCharges.dueDate)
						)
					),
				...insert(payments, settlements),
				...(await recentPayouts()),
				auditEntry(
					db,
					context,
					'statement',
					draft.id,
					'update',
					`Betriebskostenabrechnung ${draft.year} am ${formatDate(deliveredOn)} allen Mietern zugestellt`
				)
			]);
		}

		// Berger: a Zahlungserinnerung after the first missed rent, a Mahnung with Verzugszinsen after
		// the second, each on the tenth working day of the month.
		for (const [level, month, days] of [
			[1, addMonthsToMonth(lastMonth, -1), 14],
			[2, lastMonth, 10]
		] as const) {
			const letterDate = nthWorkingDay(month, 10, 'BE');
			const reminder = await createReminder(
				db,
				context,
				leaseId('berger'),
				{
					level,
					date: soFar(letterDate),
					paymentDeadline: addDays(soFar(letterDate), days)
				},
				undefined,
				soFar(letterDate)
			);
			if (!reminder?.ok) throw new Error(reminder?.message ?? 'Mahnung nicht erstellt');
			if (level === 2) {
				// The landlord added a line to the Mahnung after a call, on its sheet in the preview.
				const { letter } = (await reminderLetter(db, accountId, leaseId('berger'), reminder.id))!;
				const paragraphs = letter.blocks!.flatMap((block) =>
					'paragraph' in block ? [block.paragraph] : []
				);
				paragraphs.splice(
					3,
					0,
					'Wie am Telefon besprochen, können Sie den Betrag auch in zwei Raten zahlen: die Hälfte bis zur genannten Frist, den Rest bis zum Monatsende.'
				);
				const edited = await updateReminderText(
					db,
					context,
					leaseId('berger'),
					reminder.id,
					paragraphs
				);
				if (!edited?.ok) throw new Error('Text der Mahnung nicht geändert');
			}
		}

		// Nowak's heating failed for a week two winters ago: the landlord booked the Mietminderung
		// by hand, a correction to open and change on the Mietkonto tab.
		const reduction = await postCharge(db, context, {
			leaseId: leaseId('nowak'),
			kind: 'adjustment',
			period: reductionMonth,
			dueDate: at(-2, '02-01'),
			amount: -8500,
			note: 'Mietminderung Heizungsausfall 12.–19. Januar'
		});
		if (!reduction) throw new Error('Korrektur nicht gebucht');

		// Weber and Albrecht heat with their own gas contract and claimed the landlord's CO₂ share of
		// last year (§ 6 CO2KostAufG).
		const weberKwh = 7900;
		const weberCo2 = co2KgFromKwh('gas', weberKwh)!;
		const split = await createCo2Split(db, context, leaseId('weber'), {
			year: Y - 1,
			fuel: 'gas',
			fuelKwh: weberKwh,
			co2Kg: weberCo2,
			co2Cost: Math.round((weberCo2 / 1000) * byYear(CO2_PRICE, Y - 1) * 1.19 * 100),
			area: unitOf(unitId('Wohnung 9')).floorArea!,
			invoiceDate: soFar(at(0, '02-24')),
			claimedOn: soFar(at(0, '04-14'))
		});
		if (!split.ok) throw new Error(`CO₂-Kostenaufteilung: ${split.reason}`);

		// Documents to open in the preview: Berger's signed Mietvertrag and Übergabeprotokoll, and
		// the Grundsteuerbescheid and the gas bill of every past year as the receipts of the
		// Lindenstraße's Belege, so each statement has a Belegpaket; the craftsmen's invoices as the
		// receipts of their Ausgaben; two letters in the inbox of unassigned documents.
		const landlord = addressLines(await landlordAddress(db, accountId));
		const berger = ['Frau Lena Berger', 'Lindenstraße 12', '10969 Berlin'];
		const moveIn = at(-7, '01-01');
		const letter = (
			sender: string[],
			recipient: string[],
			day: IsoDate,
			subject: string,
			paragraphs: string[]
		) =>
			renderLetter({
				sender,
				recipient,
				date: `Berlin, ${formatDate(day)}`,
				subject,
				paragraphs,
				closing: ['Mit freundlichen Grüßen', '', sender[0]]
			});
		const files = [
			{
				name: 'Mietvertrag Berger (unterschrieben).pdf',
				links: { leaseId: leaseId('berger') },
				bytes: await letter(
					landlord,
					berger,
					at(-8, '11-24'),
					'Mietvertrag über die Wohnung 1. OG und Stellplatz 1',
					[
						`Mietbeginn ist der ${formatDate(moveIn)}. Die Kaltmiete beträgt 848,00 € einschließlich 50,00 € für den Stellplatz, dazu Vorauszahlungen von 160,00 € auf die Betriebskosten und 90,00 € auf die Heizkosten.`,
						'Die Kaution beträgt 2.544,00 € und kann in drei Raten gezahlt werden (§ 551 BGB).',
						'Beide Seiten haben den Vertrag am selben Tag unterschrieben; das Original liegt im Ordner der Lindenstraße 12.'
					]
				)
			},
			{
				name: 'Übergabeprotokoll Einzug Berger.pdf',
				links: { leaseId: leaseId('berger') },
				bytes: await letter(landlord, berger, moveIn, 'Übergabeprotokoll Wohnung 1. OG', [
					'Übergeben wurden drei Wohnungsschlüssel, zwei Haustürschlüssel, ein Briefkastenschlüssel und eine Fernbedienung für den Stellplatz.',
					'Zählerstände bei Übergabe: Strom 18.342 kWh, Wasser kalt 412,6 m³, Wasser warm 198,3 m³.',
					'Die Wohnung ist frisch renoviert; im Bad ist eine kleine Absplitterung an der Wanne vermerkt.'
				])
			},
			...(await Promise.all(
				[...lindenGrundsteuer].map(async ([year, costItemId]) => ({
					name: `Grundsteuerbescheid ${year} Lindenstraße 12.pdf`,
					links: { propertyId: lindenId, costItemId },
					bytes: await letter(
						[cities[lindenId], 'Steuerverwaltung', '10958 Berlin'],
						landlord,
						at(year - Y, '01-10'),
						`Grundsteuerbescheid ${year} für das Grundstück Lindenstraße 12`,
						[
							`Die Grundsteuer für ${year} wird auf ${formatCents(grundsteuerOf(lindenId, year))} festgesetzt.`,
							'Sie ist zu je einem Viertel am 15.02., 15.05., 15.08. und 15.11. fällig.'
						]
					)
				}))
			)),
			...(await Promise.all(
				[...lindenGas].map(async ([year, gas]) => ({
					name: `Gas-Jahresabrechnung ${year} GASAG Lindenstraße 12.pdf`,
					links: { propertyId: lindenId, costItemId: gas.id },
					bytes: await letter(
						['GASAG AG', 'Henriette-Herz-Platz 4', '10178 Berlin'],
						landlord,
						at(year + 1 - Y, '01-25'),
						`Jahresabrechnung Erdgas ${year}, Lindenstraße 12, Zentralheizung`,
						[
							`Abrechnungszeitraum 01.01.${year} – 31.12.${year}. Verbrauch ${new Intl.NumberFormat('de-DE').format(gas.kwh)} kWh, Rechnungsbetrag ${formatCents(gasCost(year))} einschließlich Umsatzsteuer.`,
							gas.co2Cost === undefined
								? 'Die Angaben zum CO2-Ausstoß nach dem CO2-Kostenaufteilungsgesetz enthält die Rechnung erst ab dem Jahr 2023.'
								: `CO2-Angaben nach § 3 CO2KostAufG: Emissionsfaktor Erdgas 0,201 kg CO2 je kWh, Ausstoß ${new Intl.NumberFormat('de-DE').format(gas.co2Kg)} kg, CO2-Kosten ${formatCents(gas.co2Cost)} einschließlich Umsatzsteuer.`,
							'Ihre Abschläge haben wir verrechnet; der neue Abschlag steht im beiliegenden Plan.'
						]
					)
				}))
			)),
			// The craftsmen's invoices of the repairs and modernisations, as receipts of their
			// Ausgaben, back to the oldest one.
			...(await Promise.all(
				expenseRows
					.filter(
						(row) =>
							(row.category === 'maintenance' || row.category === 'modernization') &&
							row.serviceProviderId &&
							row.date < date
					)
					.map(async (row) => {
						const provider = serviceProviderRows.find((p) => p.id === row.serviceProviderId)!;
						return {
							name: `Rechnung ${provider.name} ${formatDate(row.date)}.pdf`,
							links: {
								expenseId: row.id!,
								propertyId: row.propertyId ?? null,
								unitId: row.unitId ?? null
							},
							bytes: await letter(
								[provider.name, provider.service, `Tel. ${provider.phone}`],
								landlord,
								row.date,
								`Rechnung: ${row.description}`,
								[
									`Für die ausgeführten Arbeiten berechnen wir ${formatCents(row.amount)} einschließlich 19 % Umsatzsteuer.`,
									'Der Betrag ist innerhalb von 14 Tagen ohne Abzug fällig.'
								]
							)
						};
					})
			)),
			// The inbox: two letters a document archive such as Paperless-ngx handed over through
			// the API, not yet assigned to anything.
			{
				name: `Feuerstättenbescheid ${Y}.pdf`,
				links: {},
				bytes: await letter(
					[chimneySweep.name, chimneySweep.service, `Tel. ${chimneySweep.phone}`],
					landlord,
					soFar(at(0, '03-18')),
					'Feuerstättenbescheid Lindenstraße 12',
					[
						'Für die Gaszentralheizung im Keller sind jährlich eine Abgasmessung und alle zwei Jahre eine Feuerstättenschau durchzuführen.',
						'Die nächste Feuerstättenschau ist bis zum 30.06. des übernächsten Jahres fällig.'
					]
				)
			},
			{
				name: `Angebot Winterdienst ${Y}-${Y + 1}.pdf`,
				links: {},
				bytes: await letter(
					[caretaker.name, caretaker.service, `Tel. ${caretaker.phone}`],
					landlord,
					soFar(at(0, '10-02')),
					'Angebot Winterdienst Lindenstraße 12',
					[
						`Für Räumen und Streuen des Gehwegs und des Hofs vom 1. November bis 31. März bieten wir eine Pauschale von ${formatCents(Math.round(54000 * thisYearIndex))} an.`,
						'Bei Auftrag bis Ende Oktober ist der Winterdienst ab dem ersten Schneefall eingeplant.'
					]
				)
			}
		];
		for (const file of files) {
			const stored = await storeDocument(
				db,
				context,
				{ ...file, mimeType: 'application/pdf' },
				options
			);
			if (!stored.ok) throw new Error(`Dokument ${file.name}: ${stored.reason}`);
			documentIds.push(stored.id);
		}
		// Berger sees her lease and the Übergabeprotokoll in the Mieterportal.
		await db
			.update(documents)
			.set({ sharedWithTenant: true })
			.where(and(eq(documents.accountId, accountId), eq(documents.leaseId, leaseId('berger'))));
	} catch (error) {
		for (const id of documentIds) {
			await deleteDocument(db, context, id, { ...options, permanently: true });
		}
		const ids = (rows: { id?: string }[]) => chunkIds(rows.map((row) => row.id!));
		const propertyIds = propertyRows.map((row) => row.id);
		await runBatch(db, [
			...deleteWithDependents(
				db,
				operatingCostStatements,
				inArray(operatingCostStatements.propertyId, propertyIds)
			),
			...ids(expenseRows).flatMap((group) =>
				deleteWithDependents(db, expenses, inArray(expenses.id, group))
			),
			...ids(otherRows).map((group) =>
				db.delete(otherBookings).where(inArray(otherBookings.id, group))
			),
			...deleteWithDependents(
				db,
				leases,
				inArray(
					leases.id,
					leaseEntries.map((entry) => entry.id)
				)
			),
			...deleteWithDependents(
				db,
				tenants,
				inArray(
					tenants.id,
					tenantRows.map((row) => row.id)
				)
			),
			...deleteWithDependents(
				db,
				bankAccounts,
				inArray(bankAccounts.id, [bankAccount.id, reserveAccount.id])
			),
			db.delete(tasks).where(
				inArray(
					tasks.id,
					[...taskRows, ...portalDamageRows].map((row) => row.id)
				)
			),
			db.delete(serviceProviders).where(
				inArray(
					serviceProviders.id,
					serviceProviderRows.map((row) => row.id)
				)
			),
			// After the bookings on them and their rules, which go with the leases and bank accounts.
			...deleteWithDependents(
				db,
				contraAccounts,
				inArray(
					contraAccounts.id,
					contraRows.map((row) => row.id)
				)
			),
			...deleteWithDependents(db, properties, inArray(properties.id, propertyIds)),
			db.delete(costCategories).where(eq(costCategories.id, parkingCategory.id))
		]);
		throw error;
	}

	// The landlord read the Hinweise of an early Abrechnung back then and closed one with its x, so
	// that Abrechnung offers to show it again; last year's still show theirs.
	const userId = context.userId;
	for (const draft of userId ? drafts.filter((draft) => draft.year < historyYears.at(-2)!) : []) {
		const view = await getStatement(db, accountId, draft.id);
		const hint = view?.result.property.warnings.find((warning) => !warning.blocking);
		if (!view || !hint) continue;
		const scope = statementHintScope(view.property.id, view.statement.periodStart);
		await dismissHints(db, { id: userId!, accountId }, [await hintKey(scope, hint.message)]);
		break;
	}

	const statementId = drafts.filter((draft) => draft.propertyId === lindenId).at(-1)!.id;
	return { ok: true, leases: plans.length, statementId };
}
