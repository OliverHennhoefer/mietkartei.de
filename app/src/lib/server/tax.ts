import { and, eq, inArray, isNull, or } from 'drizzle-orm';
import { csvText, formatCsv } from '../csv';
import { formatDate, monthOf, overlap, today } from '../dates';
import { percentOf, SHARE_NOTE, sharesInYear, splitTax, type OwnerTax } from '../domain/ownership';
import { ownershipHistoryForProperties } from './ownership';
import {
	FORM_YEAR,
	summaryElsterHints,
	taxOverview,
	type TaxLeaseIncome,
	type TaxLine,
	type TaxOverview
} from '../domain/tax';
import { shareLabel, usageSummary } from '../domain/tax-allocation';
import { formatNumber, personName } from '../format';
import { formatCents, formatCentsPlain } from '../money';
import { unitKindLabels } from '../units';
import { addressLines, landlordAddress } from './accounts';
import { auditEntry, type AuditContext } from './audit';
import type { Database } from './db';
import { chunk, runBatch, selectInChunks } from './db/batch';
import {
	associationStatements,
	coOwners,
	expenses,
	leaseTenants,
	payments,
	properties,
	rentCharges,
	taxSelfUse,
	taxYears,
	tenants,
	units
} from './db/schema';
import { leaseTermsForUnits } from './leases';
import { ensureCharges } from './ledger';
import type { PdfTable } from '../domain/letters';
import type { Report } from './pdf';
import { setPropertyFields } from './properties';
import { assertQuota } from './quotas';

// Loads the rows of the Steuerübersicht of one property and year and hands them to the domain;
// keeps the figures the bookings do not hold (the AfA basis on the property, the interest of a
// year in tax_years) and builds the CSV and PDF for the Steuerberater.

export const DISCLAIMER =
	'Diese Übersicht ist eine Hilfe zum Ausfüllen der Anlage V und keine Steuerberatung. Sie beruht allein auf den Buchungen in mietkartei und ist vor der Abgabe zu prüfen, am besten mit einem Steuerberater.';

export type TaxLeaseRow = TaxLeaseIncome & { label: string };

export type TaxPage = Omit<TaxOverview, 'leases'> & {
	leases: TaxLeaseRow[];
	/** Only requested by the account owner, absent from regular API responses. */
	owners?: OwnerTax[];
	loanInterest: number | null;
	selfUse: {
		id: string;
		unitId: string;
		startDate: string;
		endDate: string | null;
		conflict: boolean;
	}[];
	/** The years to choose from, newest first. */
	years: number[];
};

export type TaxPropertyRow = typeof properties.$inferSelect;

/** Sparse year list: include cash/event years and active § 82b spread years without filling empty decades. */
function yearsOf(
	dates: readonly string[],
	current: number,
	spreads: readonly {
		date: string;
		maintenanceYears: number | null;
		maintenanceEndYear: number | null;
	}[] = []
): number[] {
	const years = new Set([current, current - 1]);
	for (const date of dates) {
		const year = Number(date.slice(0, 4));
		if (Number.isInteger(year) && year >= 1900 && year <= current) years.add(year);
	}
	for (const row of spreads) {
		const count = row.maintenanceYears;
		if (count === null || ![2, 3, 4, 5].includes(count)) continue;
		const paid = Number(row.date.slice(0, 4));
		if (!Number.isInteger(paid) || paid < 1900) continue;
		const last = Math.min(paid + count - 1, row.maintenanceEndYear ?? paid + count - 1, current);
		for (let y = paid; y <= last; y++) years.add(y);
	}
	return [...years].sort((a, b) => b - a);
}

export async function loadTaxOverview(
	db: Database,
	accountId: string,
	property: TaxPropertyRow,
	year: number,
	includeOwnership = false
): Promise<TaxPage> {
	const [result] = await loadTaxOverviews(db, accountId, [property], year, includeOwnership);
	return result.page;
}

/** Use the same figures for the property page and the annual package. Read related records
 * together, keeping each group small enough for D1 even when a query binds the ids twice. */
export async function loadTaxOverviews(
	db: Database,
	accountId: string,
	objects: readonly TaxPropertyRow[],
	year: number,
	includeOwnership = false
) {
	const reports: { property: TaxPropertyRow; page: TaxPage }[] = [];
	for (const group of chunk(objects, 40)) {
		reports.push(...(await taxGroup(db, accountId, group, year, includeOwnership)));
	}
	return reports;
}

async function taxGroup(
	db: Database,
	accountId: string,
	objects: TaxPropertyRow[],
	year: number,
	includeOwnership = false
) {
	const propertyIds = objects.map((property) => property.id);
	const unitRows = await db
		.select({
			id: units.id,
			kind: units.kind,
			name: units.name,
			propertyId: units.propertyId,
			floorArea: units.floorArea
		})
		.from(units)
		.where(and(eq(units.accountId, accountId), inArray(units.propertyId, propertyIds)))
		.orderBy(units.name);
	const unitIds = unitRows.map((unit) => unit.id);
	const { main: leaseRows, extra } = await leaseTermsForUnits(db, accountId, unitIds);
	const leaseIds = leaseRows.map((lease) => lease.id);
	const currentMonth = monthOf(today());
	const lastMonth = `${year}-12`;
	await ensureCharges(db, accountId, leaseIds, lastMonth < currentMonth ? lastMonth : currentMonth);

	const unitIdsOf = db
		.select({ id: units.id })
		.from(units)
		.where(and(eq(units.accountId, accountId), inArray(units.propertyId, propertyIds)));

	const [
		chargeRows,
		paymentRows,
		tenantRows,
		expenseRows,
		portfolioRows,
		statementRows,
		yearRows,
		periods,
		history
	] = await Promise.all([
		selectInChunks(leaseIds, (ids) =>
			db
				.select({
					leaseId: rentCharges.leaseId,
					period: rentCharges.period,
					dueDate: rentCharges.dueDate,
					kind: rentCharges.kind,
					baseRent: rentCharges.baseRent,
					parkingRent: rentCharges.parkingRent,
					operatingCostPrepayment: rentCharges.operatingCostPrepayment,
					heatingCostPrepayment: rentCharges.heatingCostPrepayment,
					amount: rentCharges.amount
				})
				.from(rentCharges)
				.where(and(eq(rentCharges.accountId, accountId), inArray(rentCharges.leaseId, ids)))
		),
		selectInChunks(leaseIds, (ids) =>
			db
				.select({
					leaseId: payments.leaseId,
					date: payments.date,
					amount: payments.amount,
					taxRentYear: payments.taxRentYear
				})
				.from(payments)
				.where(and(eq(payments.accountId, accountId), inArray(payments.leaseId, ids)))
		),
		selectInChunks(leaseIds, (ids) =>
			db
				.select({
					leaseId: leaseTenants.leaseId,
					companyName: tenants.companyName,
					firstName: tenants.firstName,
					lastName: tenants.lastName
				})
				.from(leaseTenants)
				.innerJoin(tenants, eq(tenants.id, leaseTenants.tenantId))
				.where(and(eq(tenants.accountId, accountId), inArray(leaseTenants.leaseId, ids)))
		),
		db
			.select({
				id: expenses.id,
				propertyId: expenses.propertyId,
				unitId: expenses.unitId,
				taxRentalShare: expenses.taxRentalShare,
				maintenanceYears: expenses.maintenanceYears,
				maintenanceEndYear: expenses.maintenanceEndYear,
				date: expenses.date,
				amount: expenses.amount,
				category: expenses.category,
				description: expenses.description
			})
			.from(expenses)
			.where(
				and(
					eq(expenses.accountId, accountId),
					or(inArray(expenses.propertyId, propertyIds), inArray(expenses.unitId, unitIdsOf))
				)
			)
			.orderBy(expenses.date, expenses.id),
		db
			.select({ date: expenses.date, amount: expenses.amount })
			.from(expenses)
			.where(
				and(eq(expenses.accountId, accountId), isNull(expenses.propertyId), isNull(expenses.unitId))
			),
		db
			.select()
			.from(associationStatements)
			.where(
				and(
					eq(associationStatements.accountId, accountId),
					inArray(associationStatements.propertyId, propertyIds)
				)
			),
		db
			.select({
				propertyId: taxYears.propertyId,
				year: taxYears.year,
				loanInterest: taxYears.loanInterest,
				rentalShare: taxYears.rentalShare
			})
			.from(taxYears)
			.where(and(eq(taxYears.accountId, accountId), inArray(taxYears.propertyId, propertyIds))),
		selectInChunks(unitIds, (ids) =>
			db
				.select({
					id: taxSelfUse.id,
					unitId: taxSelfUse.unitId,
					startDate: taxSelfUse.startDate,
					endDate: taxSelfUse.endDate
				})
				.from(taxSelfUse)
				.where(and(eq(taxSelfUse.accountId, accountId), inArray(taxSelfUse.unitId, ids)))
				.orderBy(taxSelfUse.startDate)
		),
		includeOwnership ? ownershipHistoryForProperties(db, accountId, propertyIds) : []
	]);

	const occupancies = [...leaseRows, ...extra];
	const unitName = new Map(unitRows.map((unit) => [unit.id, unit.name]));
	const leaseUnit = new Map(leaseRows.map((lease) => [lease.id, lease.unitId]));
	const names = new Map<string, string[]>();
	for (const row of tenantRows) {
		const list = names.get(row.leaseId);
		if (list) list.push(personName(row));
		else names.set(row.leaseId, [personName(row)]);
	}
	return objects.map((property) => {
		const ownUnits = unitRows.filter((unit) => unit.propertyId === property.id);
		const ownUnitIds = new Set(ownUnits.map((unit) => unit.id));
		const ownLeases = leaseRows.filter((lease) => ownUnitIds.has(lease.unitId));
		const ownLeaseIds = new Set(ownLeases.map((lease) => lease.id));
		const ownPayments = paymentRows.filter((row) => ownLeaseIds.has(row.leaseId));
		const ownExpenses = expenseRows.filter(
			(row) => row.propertyId === property.id || (row.unitId && ownUnitIds.has(row.unitId))
		);
		const ownStatements = statementRows.filter((row) => row.propertyId === property.id);
		const ownYearRows = yearRows.filter((row) => row.propertyId === property.id);
		const ownPeriods = periods.filter((row) => ownUnitIds.has(row.unitId));
		const loanInterest = ownYearRows.find((row) => row.year === year)?.loanInterest ?? null;
		const overview = taxOverview({
			year,
			property,
			units: ownUnits,
			leases: ownLeases,
			charges: chargeRows.filter((row) => ownLeaseIds.has(row.leaseId)),
			payments: ownPayments,
			expenses: ownExpenses,
			associationStatements: ownStatements,
			portfolioExpenses: portfolioRows,
			loanInterest,
			selfUse: ownPeriods,
			rentalShares: new Map(
				ownYearRows.flatMap((row) =>
					row.rentalShare === null ? [] : [[row.year, row.rentalShare] as const]
				)
			)
		});
		// A later lease can conflict with private use in the report year or in a year
		// whose rental share still determines a § 82b instalment.
		const relevantYears = new Set([
			year,
			...overview.maintenancePlans.map((plan) => plan.startYear)
		]);
		const ranges = Array.from(relevantYears, (y) => ({ start: `${y}-01-01`, end: `${y}-12-31` }));
		const selfUse = ownPeriods.map((period) => ({
			...period,
			conflict: occupancies.some((lease) => {
				if (lease.unitId !== period.unitId) return false;
				const common = overlap(
					{ start: lease.startDate, end: lease.endDate ?? '9999-12-31' },
					{ start: period.startDate, end: period.endDate ?? '9999-12-31' }
				);
				return common && ranges.some((range) => overlap(common, range));
			})
		}));
		if (selfUse.some((period) => period.conflict)) {
			overview.findings.push({
				code: 'self-use-overlap',
				blocking: true,
				message:
					'Eigennutzung und Mietvertrag überschneiden sich. Korrigiere den Zeitraum und prüfe die Vermietungsanteile vor der Abgabe.'
			});
		}
		const leaseRowsLabelled = overview.leases
			.map((lease) => ({
				...lease,
				label: [
					unitName.get(leaseUnit.get(lease.leaseId) ?? ''),
					names.get(lease.leaseId)?.join(', ')
				]
					.filter(Boolean)
					.join(' · ')
			}))
			.sort((a, b) => a.label.localeCompare(b.label, 'de'));

		const ownHistory = includeOwnership
			? history.filter((row) => row.propertyId === property.id)
			: [];
		const years = yearsOf(
			[
				...ownPayments.map((row) => row.date),
				...ownPayments.flatMap((row) => (row.taxRentYear ? [String(row.taxRentYear)] : [])),
				...ownExpenses.map((row) => row.date),
				...ownStatements.map((row) => row.periodStart),
				...ownYearRows.map((row) => String(row.year)),
				...selfUse.map((row) => row.startDate),
				...ownHistory.map((row) => String(row.fromYear)),
				String(year),
				...portfolioRows.map((row) => row.date),
				...(property.acquisitionDate ? [property.acquisitionDate] : [])
			],
			Number(today().slice(0, 4)),
			[
				...ownExpenses,
				...ownStatements.map((row) => ({
					date: row.periodStart,
					maintenanceYears: row.maintenanceYears,
					maintenanceEndYear: row.maintenanceEndYear
				}))
			]
		);
		return {
			property,
			page: {
				...overview,
				leases: leaseRowsLabelled,
				loanInterest,
				selfUse,
				years,
				...(includeOwnership ? { owners: splitTax(sharesInYear(ownHistory, year), overview) } : {})
			}
		};
	});
}

export type DepreciationInput = {
	acquisitionDate: string | null;
	acquisitionCost: number | null;
	buildingShare: number | null;
	depreciationRate: number | null;
};

/** Saves the AfA basis of the property; false when it does not exist in this account. */
export async function saveDepreciation(
	db: Database,
	context: AuditContext,
	propertyId: string,
	input: DepreciationInput
): Promise<boolean> {
	return setPropertyFields(
		db,
		context,
		propertyId,
		input,
		(name) => `Angaben zur AfA für Objekt ${name} geändert`
	);
}

/** Saves the interest of the year from the Zinsbescheinigung; null removes it. */
export async function saveLoanInterest(
	db: Database,
	context: AuditContext,
	propertyId: string,
	year: number,
	loanInterest: number | null
): Promise<boolean> {
	return saveTaxYear(db, context, propertyId, year, { loanInterest });
}

/** Update only the field that the form edited. The other one belongs to a separate form. */
export async function saveTaxYear(
	db: Database,
	context: AuditContext,
	propertyId: string,
	year: number,
	change: { loanInterest: number | null } | { rentalShare: number | null }
): Promise<boolean> {
	const { accountId } = context;
	const [property] = await db
		.select({ name: properties.name })
		.from(properties)
		.where(and(eq(properties.accountId, accountId), eq(properties.id, propertyId)));
	if (!property) return false;
	const [existing] = await db
		.select({ id: taxYears.id })
		.from(taxYears)
		.where(
			and(
				eq(taxYears.accountId, accountId),
				eq(taxYears.propertyId, propertyId),
				eq(taxYears.year, year)
			)
		);
	if (!existing) await assertQuota(db, accountId, 'taxYears');
	const id = existing?.id ?? crypto.randomUUID();
	const field = 'loanInterest' in change ? 'Zinsen' : 'Vermietungsanteil';
	const value =
		'loanInterest' in change
			? change.loanInterest === null
				? 'entfernt'
				: formatCents(change.loanInterest)
			: change.rentalShare === null
				? 'automatisch'
				: `${formatNumber(change.rentalShare)} %`;
	const summary = `${field} ${year} für Objekt ${property.name} · ${value}`;
	await runBatch(db, [
		existing
			? db
					.update(taxYears)
					.set(change)
					.where(and(eq(taxYears.accountId, accountId), eq(taxYears.id, id)))
			: db.insert(taxYears).values({ id, accountId, propertyId, year, ...change }),
		auditEntry(db, context, 'tax_year', id, existing ? 'update' : 'create', summary)
	]);
	return true;
}

/** `Steuer Lindenstraße 12 2025.csv`; the PDF takes the same name. */
export function taxFilename(property: { name: string }, year: number, extension: string): string {
	return `Anlage V ${property.name} ${year}.${extension}`;
}

/**
 * The overview as CSV for the Steuerberater or a spreadsheet: semicolons and decimal commas, as
 * German Excel expects, one row per amount with its line of the Anlage V.
 */
export function taxCsv(property: TaxPropertyRow, page: TaxPage): string {
	const rows: string[][] = [
		['Bereich', 'Zeile', 'Bezeichnung', 'Position', 'Betrag in EUR', 'ELSTER-Feld']
	];
	const lines = (section: string, list: TaxLine[]) => {
		for (const line of list) {
			for (const entry of line.entries) {
				rows.push([
					section,
					String(line.line),
					line.label,
					csvText(entry.label),
					formatCentsPlain(entry.amount),
					line.elsterHint ?? ''
				]);
			}
		}
	};
	lines('Einnahmen', page.income);
	rows.push([
		'Einnahmen',
		'32',
		'Summe der Einnahmen',
		'',
		formatCentsPlain(page.incomeTotal),
		summaryElsterHints.incomeTotal
	]);
	lines('Werbungskosten', page.costs);
	rows.push([
		'Werbungskosten',
		'83',
		'Summe der Werbungskosten',
		'',
		formatCentsPlain(page.costsTotal),
		summaryElsterHints.costsTotal
	]);
	rows.push([
		'Ergebnis',
		'85',
		'Überschuss',
		'',
		formatCentsPlain(page.result),
		summaryElsterHints.result
	]);
	for (const item of page.nonDeductible) {
		rows.push([
			'Nicht abziehbar',
			'',
			csvText(item.label),
			csvText(item.reason),
			formatCentsPlain(item.amount),
			''
		]);
	}
	if (page.usage.manualShare !== null || page.usage.units.some((unit) => unit.privateDays)) {
		rows.push(['Aufteilung', '', usageSummary(page.usage), '', '', '']);
		for (const unit of page.usage.units) {
			rows.push([
				'Aufteilung',
				'',
				csvText(`Einheit ${unit.name}`),
				`${unit.privateDays} von ${page.usage.days} Tagen privat · ${shareLabel(unit.rentalShare)} vermietet`,
				'',
				''
			]);
		}
	}
	for (const item of page.splits) {
		rows.push([
			'Aufteilung',
			'',
			csvText(item.label),
			`${shareLabel(item.share)} von ${formatCents(item.amount)}`,
			item.rentalAmount === null ? '' : formatCentsPlain(item.rentalAmount),
			''
		]);
	}
	for (const plan of page.maintenancePlans) {
		rows.push([
			'§ 82b EStDV',
			'',
			csvText(plan.label),
			`Basis · ${shareLabel(plan.share)} von ${formatCents(plan.amount)}`,
			formatCentsPlain(plan.base),
			''
		]);
		for (const part of plan.instalments) {
			rows.push([
				'§ 82b EStDV',
				'',
				csvText(plan.label),
				`Jahresbetrag ${part.year}`,
				formatCentsPlain(part.amount),
				''
			]);
		}
		rows.push([
			'§ 82b EStDV',
			'',
			csvText(plan.label),
			`Rest nach ${page.year}`,
			formatCentsPlain(plan.remaining),
			''
		]);
	}
	for (const finding of page.findings) {
		rows.push(['Hinweis', '', csvText(finding.message), '', '', '']);
	}
	if (page.owners?.length) {
		rows.push(
			[],
			[SHARE_NOTE],
			['Bereich', 'Zeile', 'Bezeichnung', 'Position', 'Betrag in EUR', 'ELSTER-Feld']
		);
		for (const owner of page.owners) {
			const position = csvText(`Eigentümer: ${owner.name} (${percentOf(owner.basisPoints)} %)`);
			for (const line of owner.income)
				rows.push([
					'Einnahmen',
					String(line.line),
					csvText(line.label),
					position,
					formatCentsPlain(line.amount),
					line.elsterHint ?? ''
				]);
			rows.push([
				'Einnahmen',
				'32',
				'Summe der Einnahmen',
				position,
				formatCentsPlain(owner.incomeTotal),
				summaryElsterHints.incomeTotal
			]);
			for (const line of owner.costs)
				rows.push([
					'Werbungskosten',
					String(line.line),
					csvText(line.label),
					position,
					formatCentsPlain(line.amount),
					line.elsterHint ?? ''
				]);
			rows.push([
				'Werbungskosten',
				'83',
				'Summe der Werbungskosten',
				position,
				formatCentsPlain(owner.costsTotal),
				summaryElsterHints.costsTotal
			]);
			rows.push([
				'Ergebnis',
				'85',
				'Überschuss',
				position,
				formatCentsPlain(owner.result),
				summaryElsterHints.result
			]);
		}
	}
	const head = [
		[
			`Steuerübersicht ${page.year}`,
			csvText(`${property.name}, ${property.street}, ${property.postalCode} ${property.city}`)
		],
		[`Zeilen nach der Anlage V ${FORM_YEAR}`],
		[DISCLAIMER],
		[]
	];
	// A byte order mark, so Excel reads the umlauts as UTF-8.
	return formatCsv([...head, ...rows]);
}

export function csvResponse(text: string, filename: string): Response {
	const fallback = filename.replace(/[^A-Za-z0-9 ._-]/g, '_');
	return new Response(text, {
		headers: {
			'Content-Type': 'text/csv; charset=utf-8',
			'Content-Disposition': `attachment; filename="${fallback}"; filename*=UTF-8''${encodeURIComponent(filename)}`,
			'Cache-Control': 'private, no-store'
		}
	});
}

type ReportLine = Pick<TaxLine, 'line' | 'label' | 'amount'> &
	Partial<Pick<TaxLine, 'entries' | 'elsterHint'>>;

function lineTable(title: string, list: ReportLine[], totalLabel: string, total: number): PdfTable {
	return {
		title,
		columns: [
			{ label: 'Zeile', width: 0.1 },
			{ label: 'Bezeichnung', width: 0.68 },
			{ label: 'Betrag', align: 'right', width: 0.22 }
		],
		rows: list.map((line) => [
			String(line.line),
			[
				line.label,
				...(line.elsterHint ? [line.elsterHint] : []),
				...(line.entries && (line.entries.length > 1 || line.entries[0]?.label !== line.label)
					? line.entries.map((entry) => `${entry.label}: ${formatCents(entry.amount)}`)
					: [])
			].join('\n'),
			formatCents(line.amount)
		]),
		footer: ['', totalLabel, formatCents(total)]
	};
}

/** The overview as a report for the Steuerberater. */
export async function taxReport(
	db: Database,
	accountId: string,
	property: TaxPropertyRow,
	page: TaxPage
): Promise<Report> {
	const landlord = addressLines(await landlordAddress(db, accountId)).join(', ');
	return taxReportFor(property, page, landlord);
}

/** Reuse the same sender for every property in one download. */
export function taxReportFor(property: TaxPropertyRow, page: TaxPage, landlord: string): Report {
	const blocks: Report['blocks'] = [
		{
			table: lineTable('Einnahmen', page.income, 'Summe der Einnahmen (Zeile 32)', page.incomeTotal)
		},
		{
			table: lineTable(
				'Werbungskosten',
				page.costs,
				'Summe der Werbungskosten (Zeile 83)',
				page.costsTotal
			)
		},
		{
			paragraph: `Überschuss (Zeile 85): ${formatCents(page.result)}${page.result < 0 ? ' (Verlust)' : ''}`
		}
	];
	if (page.owners?.length) {
		blocks.push(
			{
				table: {
					title: 'Aufteilung nach Eigentumsanteilen',
					columns: [
						{ label: 'Eigentümer', width: 0.29 },
						{ label: 'Anteil', align: 'right', width: 0.13 },
						{ label: 'Einnahmen', align: 'right', width: 0.19 },
						{ label: 'Werbungskosten', align: 'right', width: 0.2 },
						{ label: 'Ergebnis', align: 'right', width: 0.19 }
					],
					rows: page.owners.map((owner) => [
						owner.name,
						percentOf(owner.basisPoints) + ' %',
						formatCents(owner.incomeTotal),
						formatCents(owner.costsTotal),
						formatCents(owner.result)
					])
				}
			},
			{ paragraph: SHARE_NOTE }
		);
	}
	if (page.depreciation) {
		const d = page.depreciation;
		blocks.push({
			paragraph: `AfA: Anschaffung am ${formatDate(property.acquisitionDate!)}, Anschaffungskosten ${formatCents(property.acquisitionCost!)}, davon Gebäude ${formatNumber(property.buildingShare!)} % = ${formatCents(d.base)}. ${formatNumber(property.depreciationRate!)} % im Jahr = ${formatCents(d.yearly)}. ${page.year} für ${d.months} Monate${page.usage.rentalShare === 100 ? '' : ' vor Aufteilung'} ${formatCents(d.amount)}. Restwert danach ${formatCents(d.remaining)}.`
		});
	}
	if (page.usage.manualShare !== null || page.usage.units.some((unit) => unit.privateDays)) {
		blocks.push(
			{ paragraph: usageSummary(page.usage) },
			{
				table: {
					title: 'Eigennutzung',
					columns: [
						{ label: 'Einheit', width: 0.35 },
						{ label: 'Fläche', width: 0.2 },
						{ label: 'Tage privat', width: 0.2 },
						{ label: 'Vermietung', width: 0.25, align: 'right' }
					],
					rows: page.usage.units.map((unit) => [
						unit.name,
						unit.kind === 'parking' || !unit.floorArea ? '–' : `${formatNumber(unit.floorArea)} m²`,
						`${unit.privateDays} von ${page.usage.days}`,
						shareLabel(unit.rentalShare)
					])
				}
			}
		);
	}
	if (page.splits.length) {
		blocks.push({
			table: {
				title: 'Aufteilung vor einer Verteilung auf mehrere Jahre',
				columns: [
					{ label: 'Position', width: 0.4 },
					{ label: 'Gesamt', width: 0.2, align: 'right' },
					{ label: 'Anteil', width: 0.17, align: 'right' },
					{ label: 'Vermietung', width: 0.23, align: 'right' }
				],
				rows: page.splits.map((item) => [
					item.label,
					formatCents(item.amount),
					shareLabel(item.share),
					item.rentalAmount === null ? 'offen' : formatCents(item.rentalAmount)
				])
			}
		});
	}
	for (const plan of page.maintenancePlans) {
		blocks.push(
			{
				paragraph: `§ 82b EStDV · ${plan.label}. ${shareLabel(plan.share)} von ${formatCents(plan.amount)} = ${formatCents(plan.base)}. Rest nach ${page.year} beläuft sich auf ${formatCents(plan.remaining)}.`
			},
			{
				table: {
					columns: plan.instalments.map((part) => ({
						label: String(part.year),
						width: 1 / plan.instalments.length,
						align: 'right'
					})),
					rows: [plan.instalments.map((part) => formatCents(part.amount))]
				}
			}
		);
	}
	if (page.leases.length > 0) {
		blocks.push({
			table: {
				title: 'Einnahmen je Mietvertrag',
				columns: [
					{ label: 'Mietvertrag', width: 0.34 },
					{ label: 'Eingang', align: 'right', width: 0.16 },
					{ label: 'Kaltmiete', align: 'right', width: 0.16 },
					{ label: 'Umlagen', align: 'right', width: 0.17 },
					{ label: 'Abrechnung', align: 'right', width: 0.17 }
				],
				rows: page.leases.map((lease) => [
					`${lease.label} (${unitKindLabels[lease.unitKind]})${lease.prorated ? ' *' : ''}`,
					formatCents(lease.received),
					formatCents(lease.baseRent),
					formatCents(lease.prepayments),
					formatCents(lease.settlements + lease.other)
				])
			}
		});
	}
	if (page.nonDeductible.length > 0) {
		blocks.push({
			table: {
				title: 'Gebucht, aber nicht sofort abziehbar',
				columns: [
					{ label: 'Position', width: 0.4 },
					{ label: 'Grund', width: 0.4 },
					{ label: 'Betrag', align: 'right', width: 0.2 }
				],
				rows: page.nonDeductible.map((item) => [item.label, item.reason, formatCents(item.amount)])
			}
		});
	}
	for (const finding of page.findings) blocks.push({ paragraph: `Hinweis: ${finding.message}` });
	if (page.leases.some((lease) => lease.prorated)) {
		blocks.push({
			paragraph: '* Zahlungen weichen von den Sollstellungen ab, anteilig aufgeteilt.'
		});
	}
	blocks.push({ paragraph: DISCLAIMER });
	return {
		title: `Steuerübersicht ${page.year}: ${property.name}`,
		subtitle: [
			`${property.street}, ${property.postalCode} ${property.city}`,
			...(landlord ? [`Vermieter: ${landlord}`] : []),
			`Zeilen nach der Anlage V ${FORM_YEAR} · erstellt am ${formatDate(today())}`
		],
		blocks
	};
}

/** One owner's figures for their adviser, without tenants or other owners' data. */
export async function ownerTaxReport(
	db: Database,
	accountId: string,
	property: TaxPropertyRow,
	page: TaxPage,
	owner: OwnerTax
): Promise<Report> {
	const [profile] = await db
		.select({
			taxNumber: coOwners.taxNumber,
			advisor: coOwners.datevAdvisorNumber,
			client: coOwners.datevClientNumber
		})
		.from(coOwners)
		.where(and(eq(coOwners.accountId, accountId), eq(coOwners.id, owner.coOwnerId)));
	return {
		title: `Steuerübersicht ${page.year} · Anteil von ${owner.name}`,
		subtitle: [
			`${property.name}, ${property.street}, ${property.postalCode} ${property.city}`,
			`Eigentumsanteil ${percentOf(owner.basisPoints)} % seit ${owner.fromYear} · Zeilen nach der Anlage V ${FORM_YEAR}`,
			...(profile?.taxNumber ? [`Steuernummer: ${profile.taxNumber}`] : []),
			...(profile?.advisor && profile?.client
				? [`DATEV-Beraternummer ${profile.advisor} · Mandantennummer ${profile.client}`]
				: [])
		],
		blocks: [
			{
				table: lineTable(
					'Einnahmen',
					owner.income,
					'Anteilige Einnahmen (Zeile 32)',
					owner.incomeTotal
				)
			},
			{
				table: lineTable(
					'Werbungskosten',
					owner.costs,
					'Anteilige Werbungskosten (Zeile 83)',
					owner.costsTotal
				)
			},
			{ paragraph: `Anteiliges Ergebnis (Zeile 85): ${formatCents(owner.result)}` },
			...(page.findings.length
				? [
						{
							paragraph:
								'In der Steuerübersicht zum Objekt gibt es Hinweise. Bitte prüfe sie vor der Abgabe.'
						}
					]
				: []),
			{ paragraph: SHARE_NOTE },
			{ paragraph: DISCLAIMER }
		]
	};
}
