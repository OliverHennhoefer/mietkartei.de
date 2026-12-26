import { and, eq, inArray, isNull, or } from 'drizzle-orm';
import { percentOf, SHARE_NOTE, sharesInYear, splitTax, type OwnerTax } from '../domain/ownership';
import { ownershipHistory } from './ownership';
import { formatCsv } from '../csv';
import { formatDate, monthOf, today } from '../dates';
import {
	FORM_YEAR,
	taxOverview,
	type TaxLeaseIncome,
	type TaxLine,
	type TaxOverview
} from '../domain/tax';
import { formatNumber, personName } from '../format';
import { formatCents, formatCentsPlain } from '../money';
import { unitKindLabels } from '../units';
import { addressLines, landlordAddress } from './accounts';
import { auditEntry, type AuditContext } from './audit';
import type { Database } from './db';
import { runBatch, selectInChunks } from './db/batch';
import {
	associationStatements,
	coOwners,
	expenses,
	leaseTenants,
	leases,
	payments,
	properties,
	rentCharges,
	taxYears,
	tenants,
	units
} from './db/schema';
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
	/** The years to choose from, newest first. */
	years: number[];
};

export type TaxPropertyRow = typeof properties.$inferSelect;

/** The years with bookings of the property, plus the current and the last one, newest first. */
function yearsOf(dates: readonly string[], current: number): number[] {
	const years = new Set([current, current - 1]);
	for (const date of dates) years.add(Number(date.slice(0, 4)));
	return [...years].filter((year) => year >= 1900 && year <= current).sort((a, b) => b - a);
}

export async function loadTaxOverview(
	db: Database,
	accountId: string,
	property: TaxPropertyRow,
	year: number,
	includeOwnership = false
): Promise<TaxPage> {
	const unitRows = await db
		.select({ id: units.id, kind: units.kind, name: units.name })
		.from(units)
		.where(and(eq(units.accountId, accountId), eq(units.propertyId, property.id)));
	const unitIds = unitRows.map((unit) => unit.id);
	const leaseRows = await selectInChunks(unitIds, (ids) =>
		db
			.select({ id: leases.id, unitId: leases.unitId })
			.from(leases)
			.where(and(eq(leases.accountId, accountId), inArray(leases.unitId, ids)))
	);
	const leaseIds = leaseRows.map((lease) => lease.id);
	const currentMonth = monthOf(today());
	const lastMonth = `${year}-12`;
	await ensureCharges(db, accountId, leaseIds, lastMonth < currentMonth ? lastMonth : currentMonth);

	const unitIdsOf = db
		.select({ id: units.id })
		.from(units)
		.where(and(eq(units.accountId, accountId), eq(units.propertyId, property.id)));

	const [
		chargeRows,
		paymentRows,
		tenantRows,
		expenseRows,
		portfolioRows,
		statementRows,
		[taxYear],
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
				.select({ leaseId: payments.leaseId, date: payments.date, amount: payments.amount })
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
				.where(inArray(leaseTenants.leaseId, ids))
		),
		db
			.select({
				id: expenses.id,
				date: expenses.date,
				amount: expenses.amount,
				category: expenses.category,
				description: expenses.description
			})
			.from(expenses)
			.where(
				and(
					eq(expenses.accountId, accountId),
					or(eq(expenses.propertyId, property.id), inArray(expenses.unitId, unitIdsOf))
				)
			),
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
					eq(associationStatements.propertyId, property.id)
				)
			),
		db
			.select({ loanInterest: taxYears.loanInterest })
			.from(taxYears)
			.where(
				and(
					eq(taxYears.accountId, accountId),
					eq(taxYears.propertyId, property.id),
					eq(taxYears.year, year)
				)
			),
		includeOwnership ? ownershipHistory(db, accountId, property.id) : []
	]);

	const loanInterest = taxYear?.loanInterest ?? null;
	const overview = taxOverview({
		year,
		property,
		units: unitRows,
		leases: leaseRows,
		charges: chargeRows,
		payments: paymentRows,
		expenses: expenseRows,
		associationStatements: statementRows,
		portfolioExpenses: portfolioRows,
		loanInterest
	});

	const unitName = new Map(unitRows.map((unit) => [unit.id, unit.name]));
	const leaseUnit = new Map(leaseRows.map((lease) => [lease.id, lease.unitId]));
	const names = new Map<string, string[]>();
	for (const row of tenantRows) {
		const list = names.get(row.leaseId);
		if (list) list.push(personName(row));
		else names.set(row.leaseId, [personName(row)]);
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

	const years = yearsOf(
		[
			...paymentRows.map((row) => row.date),
			...expenseRows.map((row) => row.date),
			...portfolioRows.map((row) => row.date),
			String(year),
			...history.map((row) => String(row.fromYear)),
			...(property.acquisitionDate ? [property.acquisitionDate] : [])
		],
		Number(today().slice(0, 4))
	);
	return {
		...overview,
		leases: leaseRowsLabelled,
		loanInterest,
		years,
		...(includeOwnership ? { owners: splitTax(sharesInYear(history, year), overview) } : {})
	};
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
	const summary =
		loanInterest === null
			? `Zinsen ${year} für Objekt ${property.name} entfernt`
			: `Zinsen ${year} für Objekt ${property.name}: ${formatCents(loanInterest)}`;
	await runBatch(db, [
		existing
			? db
					.update(taxYears)
					.set({ loanInterest })
					.where(and(eq(taxYears.accountId, accountId), eq(taxYears.id, id)))
			: db.insert(taxYears).values({ id, accountId, propertyId, year, loanInterest }),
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
	const rows: string[][] = [['Bereich', 'Zeile', 'Bezeichnung', 'Position', 'Betrag in EUR']];
	const lines = (section: string, list: TaxLine[]) => {
		for (const line of list) {
			for (const entry of line.entries) {
				rows.push([
					section,
					String(line.line),
					line.label,
					entry.label,
					formatCentsPlain(entry.amount)
				]);
			}
		}
	};
	lines('Einnahmen', page.income);
	rows.push(['Einnahmen', '32', 'Summe der Einnahmen', '', formatCentsPlain(page.incomeTotal)]);
	lines('Werbungskosten', page.costs);
	rows.push([
		'Werbungskosten',
		'83',
		'Summe der Werbungskosten',
		'',
		formatCentsPlain(page.costsTotal)
	]);
	rows.push(['Ergebnis', '85', 'Überschuss', '', formatCentsPlain(page.result)]);
	for (const item of page.nonDeductible) {
		rows.push(['Nicht abziehbar', '', item.label, item.reason, formatCentsPlain(item.amount)]);
	}
	if (page.owners?.length) {
		rows.push(
			[],
			[SHARE_NOTE],
			['Eigentümer', 'Anteil in %', 'Bereich', 'Zeile', 'Bezeichnung', 'Betrag in EUR']
		);
		for (const owner of page.owners) {
			const prefix = [`Eigentümer: ${owner.name}`, percentOf(owner.basisPoints)];
			for (const line of owner.income)
				rows.push([
					...prefix,
					'Einnahmen',
					String(line.line),
					line.label,
					formatCentsPlain(line.amount)
				]);
			rows.push([
				...prefix,
				'Einnahmen',
				'32',
				'Summe der Einnahmen',
				formatCentsPlain(owner.incomeTotal)
			]);
			for (const line of owner.costs)
				rows.push([
					...prefix,
					'Werbungskosten',
					String(line.line),
					line.label,
					formatCentsPlain(line.amount)
				]);
			rows.push([
				...prefix,
				'Werbungskosten',
				'83',
				'Summe der Werbungskosten',
				formatCentsPlain(owner.costsTotal)
			]);
			rows.push([...prefix, 'Ergebnis', '85', 'Überschuss', formatCentsPlain(owner.result)]);
		}
	}
	const head = [
		[
			`Steuerübersicht ${page.year}`,
			`${property.name}, ${property.street}, ${property.postalCode} ${property.city}`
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

type ReportLine = Pick<TaxLine, 'line' | 'label' | 'amount'> & Partial<Pick<TaxLine, 'entries'>>;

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
			paragraph: `AfA: Anschaffung am ${formatDate(property.acquisitionDate!)}, Anschaffungskosten ${formatCents(property.acquisitionCost!)}, davon Gebäude ${formatNumber(property.buildingShare!)} % = ${formatCents(d.base)}. ${formatNumber(property.depreciationRate!)} % im Jahr = ${formatCents(d.yearly)}; ${page.year} ${d.months} Monate = ${formatCents(d.amount)}. Restwert danach ${formatCents(d.remaining)}.`
		});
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
			...(profile?.client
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
