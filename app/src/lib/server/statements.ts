import { parseRoomEvidence, reviewedParts, type RoomEvidence } from '../domain/room-evidence';
import { roomLayouts } from './room-plans';
import { leaseParty, partyColumns } from './lease-parties';
import { rentAccounts, resolveRentAccount } from './bank/rent-account';
import { mainFirst } from '../domain/addressee';
import { and, asc, desc, eq, gte, inArray, isNull, lt, lte, or, sql, sum } from 'drizzle-orm';
import { alias } from 'drizzle-orm/sqlite-core';
import {
	HeatingError,
	heatingItems,
	heatingKeys,
	systemMeters,
	prepareHeating,
	readHeating,
	type HeatingInput,
	type HeatingSystem
} from '../domain/heating';
import { currentParties } from '../domain/lease-parties';
import { rentOn } from '../domain/rents';
import type { BatchItem } from 'drizzle-orm/batch';
import { addDays, formatDate, monthOf, today, type DateRange, type IsoDate } from '../dates';
import type { Meter, Reading } from '../domain/consumption';
import {
	approvalClaim,
	approveLease,
	computeStatement,
	DUE_DAYS,
	leaseLabel,
	objectionDeadline,
	periodLabel,
	validatePeriod,
	type LeaseStatement,
	type LedgerCharge,
	type PreviousPeriod,
	type PropertyResult,
	type StatementInput,
	type StatementLease,
	type StatementOptions,
	type StatementResult,
	type StatementWarning
} from '../domain/statement';
import type { PrintableLeaseStatement } from '../domain/statement-letter';
import { reconcileStatementCredits } from '../domain/statement-payouts';
import { paymentDestination, type PaymentPreview } from '../domain/statement-payment';
import { statementRecipient, type StatementRecipient } from '../domain/statement-recipient';
import { sha256Hex } from '../encoding';
import { pluralize } from '../format';
import { formatCents, type AmountInput } from '../money';
import { landlordAddress } from './accounts';
import { associationKeyChanges } from './association-keys';
import { auditEntry, type AuditContext } from './audit';
import type { Database } from './db';
import { overlapsOtherPeriod } from './integrity';
import { chunk, rowsPerStatement, runBatch, selectInChunks } from './db/batch';
import { deleteWithDependents } from './db/dependents';
import {
	allocationKeyShares,
	allocationKeys,
	billingCircleUnits,
	billingCircles,
	costCategories,
	costItemUnitAmounts,
	costItems,
	leasePersons,
	leaseTenants,
	leaseUnits,
	leases,
	meterReadings,
	meters,
	operatingCostStatements,
	payments,
	properties,
	rentCharges,
	rentChanges,
	statementResults,
	tenants,
	units
} from './db/schema';
import { chargeEntry, ensureCharges } from './ledger';
import { assertQuota } from './quotas';

// The operating cost statements (Betriebskostenabrechnungen): loading everything the pure
// computation needs with a fixed number of queries, the draft → approved → corrected life cycle,
// and the letter printed from a frozen per-lease result. Drafts are recomputed on every view; an
// approved statement is never changed again, a correction is a new version.

type Statement = BatchItem<'sqlite'>;

export type StatementRow = typeof operatingCostStatements.$inferSelect;

/**
 * When the claim of an approved statement is due: a Nachzahlung 30 days after the statement
 * reached the tenant (not due before), a Guthaben on the date set on approval.
 */
function claimDueDate(
	lease: LeaseStatement,
	deliveredOn: IsoDate | null,
	claim: number
): IsoDate | null {
	if (claim === 0) return null;
	if (claim < 0)
		return lease.dueDate ?? (lease.approvedOn ? addDays(lease.approvedOn, DUE_DAYS) : null);
	return deliveredOn ? addDays(deliveredOn, DUE_DAYS) : null;
}

/** The horizon for the rent charges: the period end, but never beyond the current month. */
function chargeHorizon(period: DateRange): string {
	const current = monthOf(today());
	const end = monthOf(period.end);
	return end < current ? end : current;
}

/**
 * Everything the computation needs for the property and period, read with a fixed number of
 * queries (one per table, `inArray` over ids in chunks). Queries that do not wait for each other
 * run side by side: first what depends on the property alone, then what hangs on its units, cost
 * items, circles and meters, then the leases renting one of its units only as an extra, then what
 * hangs on the leases while their rent charges are synced, and last the charges, so the paid
 * prepayments are current. Undefined when the property is not in the account.
 */
export async function loadStatementInput(
	db: Database,
	accountId: string,
	propertyId: string,
	period: DateRange
): Promise<StatementInput | undefined> {
	const [
		layouts,
		[property],
		unitRows,
		itemRows,
		circleRows,
		meterRows,
		categoryRows,
		keyRows,
		shareRows,
		versions,
		landlord,
		banks,
		previous
	] = await Promise.all([
		roomLayouts(db, accountId, propertyId),
		db
			.select()
			.from(properties)
			.where(and(eq(properties.accountId, accountId), eq(properties.id, propertyId))),
		db
			.select()
			.from(units)
			.where(and(eq(units.accountId, accountId), eq(units.propertyId, propertyId)))
			.orderBy(asc(units.name)),
		db
			.select()
			.from(costItems)
			.where(
				and(
					eq(costItems.accountId, accountId),
					eq(costItems.propertyId, propertyId),
					lte(costItems.periodStart, period.end),
					gte(costItems.periodEnd, period.start)
				)
			)
			.orderBy(asc(costItems.periodStart), asc(costItems.createdAt)),
		db
			.select()
			.from(billingCircles)
			.where(
				and(eq(billingCircles.accountId, accountId), eq(billingCircles.propertyId, propertyId))
			),
		db
			.select()
			.from(meters)
			.where(and(eq(meters.accountId, accountId), eq(meters.propertyId, propertyId))),
		db.select().from(costCategories).where(eq(costCategories.accountId, accountId)),
		db.select().from(allocationKeys).where(eq(allocationKeys.accountId, accountId)),
		db.select().from(allocationKeyShares).where(eq(allocationKeyShares.accountId, accountId)),
		// The versions of this statement: a correction replaces their postings.
		db
			.select({ id: operatingCostStatements.id })
			.from(operatingCostStatements)
			.where(
				and(
					eq(operatingCostStatements.accountId, accountId),
					eq(operatingCostStatements.propertyId, propertyId),
					eq(operatingCostStatements.periodStart, period.start),
					eq(operatingCostStatements.periodEnd, period.end)
				)
			),
		landlordAddress(db, accountId, propertyId),
		rentAccounts(db, accountId),
		previousPeriod(db, accountId, propertyId, period.start)
	]);
	if (!property) return undefined;
	const unitIds = unitRows.map((unit) => unit.id);
	const unitIdSet = new Set(unitIds);
	const versionIds = new Set(versions.map((version) => version.id));

	// Leases whose main unit is in the property, plus leases renting one of its units as an extra.
	const [mainLeases, extraLinks, unitAmountRows, circleUnitRows, readingRows, keyChanges] =
		await Promise.all([
			selectInChunks(unitIds, (ids) =>
				db
					.select()
					.from(leases)
					.where(and(eq(leases.accountId, accountId), inArray(leases.unitId, ids)))
			),
			selectInChunks(unitIds, (ids) =>
				db
					.select()
					.from(leaseUnits)
					.where(and(eq(leaseUnits.accountId, accountId), inArray(leaseUnits.unitId, ids)))
			),
			selectInChunks(
				itemRows.map((item) => item.id),
				(ids) =>
					db
						.select()
						.from(costItemUnitAmounts)
						.where(
							and(
								eq(costItemUnitAmounts.accountId, accountId),
								inArray(costItemUnitAmounts.costItemId, ids)
							)
						)
			),
			selectInChunks(
				circleRows.map((circle) => circle.id),
				(ids) =>
					db
						.select()
						.from(billingCircleUnits)
						.where(
							and(
								eq(billingCircleUnits.accountId, accountId),
								inArray(billingCircleUnits.circleId, ids)
							)
						)
			),
			selectInChunks(
				meterRows.map((meter) => meter.id),
				(ids) =>
					db
						.select()
						.from(meterReadings)
						.where(and(eq(meterReadings.accountId, accountId), inArray(meterReadings.meterId, ids)))
						.orderBy(asc(meterReadings.readAt))
			),
			associationKeyChanges(db, accountId, property, itemRows)
		]);
	const mainIds = new Set(mainLeases.map((lease) => lease.id));
	const extraOnlyIds = [...new Set(extraLinks.map((link) => link.leaseId))].filter(
		(id) => !mainIds.has(id)
	);
	const extraLeases = await selectInChunks(extraOnlyIds, (ids) =>
		db
			.select()
			.from(leases)
			.where(and(eq(leases.accountId, accountId), inArray(leases.id, ids)))
	);
	const leaseRows = [...mainLeases, ...extraLeases].filter(
		(lease) =>
			lease.startDate <= period.end && (lease.endDate === null || lease.endDate >= period.start)
	);
	const leaseIds = leaseRows.map((lease) => lease.id);

	// The sync runs alongside the reads it does not change; the charges are read once it is done.
	const [, tenantRows, personRows, changeRows, paymentRows] = await Promise.all([
		ensureCharges(db, accountId, leaseIds, chargeHorizon(period)),
		selectInChunks(leaseIds, (ids) =>
			db
				.select({
					leaseId: leaseTenants.leaseId,
					...partyColumns
				})
				.from(leaseTenants)
				.innerJoin(tenants, eq(leaseTenants.tenantId, tenants.id))
				.where(and(eq(tenants.accountId, accountId), inArray(leaseTenants.leaseId, ids)))
				.orderBy(asc(tenants.lastName), asc(tenants.firstName))
		),
		selectInChunks(leaseIds, (ids) =>
			db
				.select()
				.from(leasePersons)
				.where(and(eq(leasePersons.accountId, accountId), inArray(leasePersons.leaseId, ids)))
		),
		selectInChunks(leaseIds, (ids) =>
			db
				.select()
				.from(rentChanges)
				.where(
					and(
						eq(rentChanges.accountId, accountId),
						inArray(rentChanges.leaseId, ids),
						eq(rentChanges.status, 'approved')
					)
				)
		),
		selectInChunks(leaseIds, (ids) =>
			db
				.select({
					leaseId: payments.leaseId,
					date: payments.date,
					amount: payments.amount,
					rentPeriod: payments.rentPeriod
				})
				.from(payments)
				.where(and(eq(payments.accountId, accountId), inArray(payments.leaseId, ids)))
		)
	]);
	// The whole rent account of each lease: payments settle the oldest charges first.
	const chargeRows = await selectInChunks(leaseIds, (ids) =>
		db
			.select()
			.from(rentCharges)
			.where(and(eq(rentCharges.accountId, accountId), inArray(rentCharges.leaseId, ids)))
	);

	// Match before excluding earlier versions of this statement. Their payouts must not
	// reduce the prepayments when the landlord opens a correction.
	function ledgerFor(leaseId: string) {
		const remaining = reconcileStatementCredits(
			chargeRows.filter((row) => row.leaseId === leaseId),
			paymentRows.filter((row) => row.leaseId === leaseId)
		);
		return {
			charges: remaining.charges
				.filter((row) => !(row.referenceId && versionIds.has(row.referenceId)))
				.map((row): LedgerCharge => ({
					kind: row.kind,
					period: row.period,
					dueDate: row.dueDate,
					amount: row.amount,
					operatingCostPrepayment: row.operatingCostPrepayment,
					heatingCostPrepayment: row.heatingCostPrepayment
				})),
			payments: remaining.payments.map((row) => ({
				date: row.date,
				amount: row.amount,
				rentPeriod: row.rentPeriod
			}))
		};
	}

	const statementLeases: StatementLease[] = leaseRows.map((lease) => ({
		id: lease.id,
		...resolveRentAccount(banks, property, lease),
		kind: lease.kind,
		roomId: unitIdSet.has(lease.unitId) ? lease.roomId : null,
		startDate: lease.startDate,
		endDate: lease.endDate,
		operatingCostModel: lease.operatingCostModel,
		heatingCostModel: lease.heatingCostModel,
		letterLanguage: lease.letterLanguage,
		ledgerStart: lease.ledgerStart,
		unitIds: [
			...(unitIdSet.has(lease.unitId) ? [lease.unitId] : []),
			...extraLinks.filter((link) => link.leaseId === lease.id).map((link) => link.unitId)
		],
		prepaymentsElsewhere: !unitIdSet.has(lease.unitId),
		// The statement goes to the parties of today, not to a co-tenant who left the lease.
		tenants: currentParties(
			lease,
			mainFirst(
				tenantRows.filter((row) => row.leaseId === lease.id).map(leaseParty),
				lease.mainTenantId,
				(row) => row.tenant.id
			)
		).map((tenant) => ({
			id: tenant.id,
			isMainTenant: tenant.isMainTenant,
			isContact: tenant.isContact,
			salutation: tenant.salutation,
			companyName: tenant.companyName,
			firstName: tenant.firstName,
			lastName: tenant.lastName,
			street: tenant.street,
			postalCode: tenant.postalCode,
			city: tenant.city
		})),
		persons: personRows
			.filter((row) => row.leaseId === lease.id)
			.map((row) => ({ validFrom: row.validFrom, persons: row.persons })),
		rentHistory: changeRows
			.filter((row) => row.leaseId === lease.id)
			.map((row) => ({
				validFrom: row.validFrom,
				baseRent: row.baseRent,
				parkingRent: row.parkingRent,
				operatingCostPrepayment: row.operatingCostPrepayment,
				heatingCostPrepayment: row.heatingCostPrepayment,
				status: row.status
			})),
		...ledgerFor(lease.id)
	}));

	const statementMeters: Meter[] = meterRows.map((meter) => ({
		id: meter.id,
		unitId: meter.unitId,
		kind: meter.kind,
		unit: meter.unit,
		serialNumber: meter.serialNumber,
		installedAt: meter.installedAt,
		removedAt: meter.removedAt,
		readings: readingRows
			.filter((row) => row.meterId === meter.id)
			.map((row): Reading => ({ readAt: row.readAt, value: row.value, estimated: row.estimated }))
	}));

	return {
		property: {
			id: property.id,
			name: property.name,
			street: property.street,
			postalCode: property.postalCode,
			city: property.city,
			vacancyPersons: property.vacancyPersons,
			buildingUse: property.buildingUse
		},
		period,
		units: unitRows.map((unit) => ({
			...(layouts.has(unit.id) && { roomLayout: layouts.get(unit.id) }),
			id: unit.id,
			name: unit.name,
			kind: unit.kind,
			floorArea: unit.floorArea,
			heatedArea: unit.heatedArea
		})),
		leases: statementLeases,
		items: itemRows.map((item) => ({
			associationKeyChanges: keyChanges.get(item.id),
			id: item.id,
			invoiceDate: item.invoiceDate,
			description: item.description,
			supplier: item.supplier,
			categoryId: item.categoryId,
			allocationKeyId: item.allocationKeyId,
			billingCircleId: item.billingCircleId,
			periodStart: item.periodStart,
			periodEnd: item.periodEnd,
			amount: item.amount,
			allocable: item.allocable,
			fuel: item.fuel,
			fuelKwh: item.fuelKwh,
			co2Kg: item.co2Kg,
			co2Cost: item.co2Cost,
			...(item.co2AlreadyDeducted && { co2AlreadyDeducted: true }),
			unitAmounts: unitAmountRows
				.filter((row) => row.costItemId === item.id)
				.map((row) => ({ unitId: row.unitId, leaseId: row.leaseId, amount: row.amount })),
			association:
				item.associationTotal !== null &&
				item.associationKeyTotal !== null &&
				item.associationKeyShare !== null
					? {
							total: item.associationTotal,
							key: item.associationKey ?? 'MEA',
							keyTotal: item.associationKeyTotal,
							keyShare: item.associationKeyShare,
							...(item.agreedKey !== null &&
								item.agreedKeyTotal !== null &&
								item.agreedKeyShare !== null && {
									agreed: {
										key: item.agreedKey,
										keyTotal: item.agreedKeyTotal,
										keyShare: item.agreedKeyShare
									}
								})
						}
					: null,
			taxRelief:
				item.taxRelief !== null && item.laborCost !== null
					? { kind: item.taxRelief, laborCost: item.laborCost }
					: null
		})),
		categories: categoryRows.map((category) => ({
			id: category.id,
			name: category.name,
			betrkvItem: category.betrkvItem,
			allocable: category.allocable,
			consumptionBased: category.consumptionBased
		})),
		keys: keyRows
			.filter((key) => key.propertyId === null || key.propertyId === propertyId)
			.map((key) => ({
				id: key.id,
				name: key.name,
				kind: key.kind,
				meterKind: key.meterKind,
				consumptionPercent: key.consumptionPercent,
				heatedArea: key.heatedArea,
				shares: shareRows
					.filter((row) => row.keyId === key.id)
					.map((row) => ({ unitId: row.unitId, share: row.share }))
			})),
		circles: circleRows.map((circle) => ({
			id: circle.id,
			name: circle.name,
			unitIds: circleUnitRows.filter((row) => row.circleId === circle.id).map((row) => row.unitId)
		})),
		meters: statementMeters,
		landlord: {
			name: landlord.name,
			street: landlord.street,
			postalCode: landlord.postalCode,
			city: landlord.city,
			iban: null,
			bankName: null
		},
		previous
	};
}

/**
 * The allocable Gesamtkosten per Kostenart of the property's last approved statement that ends
 * before `start` (its newest version), for the Vorjahresvergleich; undefined when there is none.
 */
async function previousPeriod(
	db: Database,
	accountId: string,
	propertyId: string,
	start: IsoDate
): Promise<PreviousPeriod | undefined> {
	const [row] = await db
		.select({
			periodStart: operatingCostStatements.periodStart,
			periodEnd: operatingCostStatements.periodEnd,
			result: operatingCostStatements.result,
			heating: operatingCostStatements.heating
		})
		.from(operatingCostStatements)
		.where(
			and(
				eq(operatingCostStatements.accountId, accountId),
				eq(operatingCostStatements.propertyId, propertyId),
				eq(operatingCostStatements.status, 'approved'),
				lt(operatingCostStatements.periodEnd, start)
			)
		)
		.orderBy(desc(operatingCostStatements.periodEnd), desc(operatingCostStatements.version))
		.limit(1);
	if (!row?.result) return undefined;
	const totals = new Map<string, number>();
	const result = JSON.parse(row.result) as PropertyResult;
	for (const item of result.items) {
		if (item.allocable)
			totals.set(item.categoryName, (totals.get(item.categoryName) ?? 0) + item.total);
	}
	const fuelStocks =
		addDays(row.periodEnd, 1) === start
			? result.heating
					?.filter((system) => system.closing.length)
					.map(({ name, source, circleId, closing }) => ({ name, source, circleId, closing }))
			: undefined;
	return {
		...(fuelStocks?.length && { fuelStocks }),
		...(row.heating && { heating: row.heating }),
		start: row.periodStart,
		end: row.periodEnd,
		categories: [...totals].map(([name, total]) => ({ name, total }))
	};
}

// Listing

export type StatementListEntry = {
	id: string;
	propertyId: string;
	propertyName: string;
	periodStart: IsoDate;
	periodEnd: IsoDate;
	periodLabel: string;
	version: number;
	status: StatementRow['status'];
	correctsId: string | null;
	/** An approved correction of this statement exists. */
	superseded: boolean;
	costsTotal: number;
	allocableTotal: number;
	leaseCount: number;
	nachzahlungen: number;
	guthaben: number;
	approvedAt: Date | null;
	createdAt: Date;
};

export type StatementGroup = {
	property: { id: string; name: string };
	statements: StatementListEntry[];
};

function parseProperty(row: Pick<StatementRow, 'result'>): PropertyResult | undefined {
	if (!row.result) return undefined;
	return JSON.parse(row.result) as PropertyResult;
}

/** The statements of the account grouped by property, newest period and version first. */
export async function listStatements(
	db: Database,
	accountId: string,
	propertyId?: string
): Promise<StatementGroup[]> {
	const rows = await db
		.select({ statement: operatingCostStatements, propertyName: properties.name })
		.from(operatingCostStatements)
		.innerJoin(properties, eq(operatingCostStatements.propertyId, properties.id))
		.where(
			and(
				eq(operatingCostStatements.accountId, accountId),
				propertyId ? eq(operatingCostStatements.propertyId, propertyId) : undefined
			)
		)
		.orderBy(
			asc(properties.name),
			asc(properties.id),
			desc(operatingCostStatements.periodStart),
			desc(operatingCostStatements.version)
		);
	const supersededIds = new Set(
		rows
			.filter((row) => row.statement.status === 'approved' && row.statement.correctsId)
			.map((row) => row.statement.correctsId!)
	);
	// A draft is computed from the current inputs, as its page shows it; only an approved statement
	// has a stored result.
	const drafts = new Map(
		await Promise.all(
			rows
				.filter((row) => row.statement.status === 'draft')
				.map(
					async ({ statement }) =>
						[statement.id, (await computeDraft(db, accountId, statement))?.property] as const
				)
		)
	);
	const groups: StatementGroup[] = [];
	for (const { statement, propertyName } of rows) {
		const result =
			statement.status === 'draft' ? drafts.get(statement.id) : parseProperty(statement);
		const entry: StatementListEntry = {
			id: statement.id,
			propertyId: statement.propertyId,
			propertyName,
			periodStart: statement.periodStart,
			periodEnd: statement.periodEnd,
			periodLabel: periodLabel(statement.periodStart, statement.periodEnd),
			version: statement.version,
			status: statement.status,
			correctsId: statement.correctsId,
			superseded: supersededIds.has(statement.id),
			costsTotal: result?.costsTotal ?? 0,
			allocableTotal: result?.allocableTotal ?? 0,
			leaseCount: result?.leaseCount ?? 0,
			nachzahlungen: result?.nachzahlungen ?? 0,
			guthaben: result?.guthaben ?? 0,
			approvedAt: statement.approvedAt,
			createdAt: statement.createdAt
		};
		const group = groups.at(-1);
		if (group && group.property.id === statement.propertyId) group.statements.push(entry);
		else
			groups.push({
				property: { id: statement.propertyId, name: propertyName },
				statements: [entry]
			});
	}
	return groups;
}

/** The properties of the account, with whether cost items exist for them (the form needs one). */
export async function listPropertiesForStatements(
	db: Database,
	accountId: string
): Promise<{ id: string; name: string; hasCostItems: boolean }[]> {
	const [propertyRows, itemRows] = await Promise.all([
		db
			.select({ id: properties.id, name: properties.name })
			.from(properties)
			.where(eq(properties.accountId, accountId))
			.orderBy(asc(properties.name)),
		db
			.selectDistinct({ propertyId: costItems.propertyId })
			.from(costItems)
			.where(eq(costItems.accountId, accountId))
	]);
	const withItems = new Set(itemRows.map((row) => row.propertyId));
	return propertyRows.map((property) => ({
		...property,
		hasCostItems: withItems.has(property.id)
	}));
}

// One statement

export type LeaseResultRow = {
	leaseId: string;
	heatingCostModel?: StatementLease['heatingCostModel'];
	/** Whether today's approved rent includes a heating advance. */
	expectsHeating: boolean;
	balance: number;
	deliveredOn: IsoDate | null;
	/**
	 * When the claim is due: a Nachzahlung 30 days after the delivery (null before it), a Guthaben
	 * 30 days after the approval.
	 */
	dueDate: IsoDate | null;
	/** § 556 Abs. 3 Satz 5 BGB: the end of the twelfth month after the delivery. */
	objectionDeadline: IsoDate | null;
	/** The Nachzahlung taken back because the statement reached the tenant too late, cents. */
	reversedOnDelivery: number;
	/** The lease still runs (or ends in the future), so a prepayment adjustment makes sense. */
	active: boolean;
};

export type StatementView = {
	statement: StatementRow;
	property: { id: string; name: string };
	periodLabel: string;
	/** Recomputed for a draft, the frozen one for an approved statement. */
	result: StatementResult;
	/** Exactly one recipient block per lease, keyed by lease id. */
	recipients: Record<string, StatementRecipient>;
	recipientVersion: string | null;
	/** Amounts and destinations shown before approval, keyed by lease id. */
	paymentPreviews: Record<string, PaymentPreview>;
	/** The statement_results rows of an approved statement (empty for a draft). */
	leaseResults: LeaseResultRow[];
	/** The warnings that stop the approval. */
	blocking: StatementWarning[];
	/** The correction of this statement, when one exists (draft or approved). */
	correctedBy: { id: string; version: number; status: StatementRow['status'] } | null;
	/** The statement this one corrects. */
	corrects: { id: string; version: number } | null;
	/** A late correction will lock a predecessor with unrecorded delivery dates. */
	reviewPreviousDelivery: boolean;
	superseded: boolean;
};

/** Whether the statement exists in the account; the page actions answer 404 otherwise. */
export async function statementExists(
	db: Database,
	accountId: string,
	id: string
): Promise<boolean> {
	return Boolean(await statementRow(db, accountId, id));
}

async function statementRow(db: Database, accountId: string, id: string) {
	const [row] = await db
		.select()
		.from(operatingCostStatements)
		.where(
			and(eq(operatingCostStatements.accountId, accountId), eq(operatingCostStatements.id, id))
		);
	return row;
}

type ChargeRow = typeof rentCharges.$inferSelect;

/** Every ledger posting that carries the statement's id as its reference. */
async function chargesOfStatement(
	db: Database,
	accountId: string,
	statementId: string
): Promise<ChargeRow[]> {
	return db
		.select()
		.from(rentCharges)
		.where(and(eq(rentCharges.accountId, accountId), eq(rentCharges.referenceId, statementId)));
}

/**
 * The statement's own balance postings, and the reversals of them made because the statement
 * reached the tenant after the deadline. A correction's reversals of its predecessor's postings
 * carry the correction's id too, but reverse postings of another statement.
 */
function splitCharges(rows: readonly ChargeRow[]) {
	const originals = rows.filter((row) => row.reversesChargeId === null);
	// A corrected date reverses the last delivery adjustment. Include every link
	// within this version, never a reversal of a predecessor.
	const ownIds = new Set(rows.map((row) => row.id));
	const deliveryReversals = rows.filter(
		(row) => row.reversesChargeId !== null && ownIds.has(row.reversesChargeId)
	);
	return { originals, deliveryReversals };
}

async function deliveryReversals(
	db: Database,
	accountId: string,
	statementId: string
): Promise<ChargeRow[]> {
	return splitCharges(await chargesOfStatement(db, accountId, statementId)).deliveryReversals;
}

/**
 * The claim in a statementResults row, including unpaid prepayments already on the ledger.
 * Approval can limit it. A late delivery can reduce it again, whereas a correction reverses
 * another statement's charge and must not be subtracted from this one.
 */
export function statementClaim(db: Database) {
	const original = alias(rentCharges, 'original');
	const reversals = db
		.select({ amount: sum(rentCharges.amount) })
		.from(rentCharges)
		.innerJoin(original, eq(original.id, rentCharges.reversesChargeId))
		.where(
			and(
				eq(rentCharges.accountId, statementResults.accountId),
				eq(rentCharges.leaseId, statementResults.leaseId),
				eq(rentCharges.referenceId, statementResults.statementId),
				eq(original.accountId, statementResults.accountId),
				eq(original.leaseId, statementResults.leaseId),
				eq(original.referenceId, statementResults.statementId)
			)
		);
	return sql<number>`coalesce(json_extract(${statementResults.result}, '$.posted'), ${statementResults.balance}) + coalesce(${reversals}, 0)`;
}

/** The latest version received in time sets each residential lease's limit.
 * Use the same signed posting for approval, the PDF and later delivery. */
async function priorDeliveries(
	db: Database,
	accountId: string,
	row: Pick<StatementRow, 'propertyId' | 'periodStart' | 'periodEnd' | 'version' | 'correctsId'>,
	deadline: IsoDate,
	leaseId?: string
) {
	const limits = new Map<string, number>();
	if (!row.correctsId) return { limits, missing: false };
	const rows = await db
		.select({
			leaseId: statementResults.leaseId,
			deliveredOn: statementResults.deliveredOn,
			posting: sql<number>`${statementClaim(db)} - coalesce(json_extract(${statementResults.result}, '$.unpaidPrepayments'), 0)`
		})
		.from(statementResults)
		.innerJoin(
			operatingCostStatements,
			eq(statementResults.statementId, operatingCostStatements.id)
		)
		.where(
			and(
				eq(statementResults.accountId, accountId),
				leaseId ? eq(statementResults.leaseId, leaseId) : undefined,
				eq(operatingCostStatements.accountId, accountId),
				eq(operatingCostStatements.propertyId, row.propertyId),
				eq(operatingCostStatements.periodStart, row.periodStart),
				eq(operatingCostStatements.periodEnd, row.periodEnd),
				eq(operatingCostStatements.status, 'approved'),
				lt(operatingCostStatements.version, row.version),
				sql`json_extract(${statementResults.result}, '$.leaseKind') = 'residential'`,
				or(
					lte(statementResults.deliveredOn, deadline),
					and(
						eq(statementResults.statementId, row.correctsId),
						isNull(statementResults.deliveredOn),
						sql`json_extract(${statementResults.result}, '$.approvedOn') <= ${deadline}`
					)
				)
			)
		)
		.orderBy(desc(operatingCostStatements.version));
	let missing = false;
	for (const prior of rows) {
		if (!prior.deliveredOn) missing = true;
		else if (!limits.has(prior.leaseId)) limits.set(prior.leaseId, prior.posting);
	}
	return { limits, missing };
}

async function correctionOf(db: Database, accountId: string, id: string) {
	const [row] = await db
		.select({
			id: operatingCostStatements.id,
			version: operatingCostStatements.version,
			status: operatingCostStatements.status
		})
		.from(operatingCostStatements)
		.where(
			and(
				eq(operatingCostStatements.accountId, accountId),
				eq(operatingCostStatements.correctsId, id)
			)
		)
		.orderBy(desc(operatingCostStatements.version));
	return row ?? null;
}

async function computeDraft(
	db: Database,
	accountId: string,
	row: StatementRow,
	options: StatementOptions = {}
): Promise<StatementResult | undefined> {
	const input = await loadStatementInput(db, accountId, row.propertyId, {
		start: row.periodStart,
		end: row.periodEnd
	});
	return (
		input &&
		computeStatement(
			{ ...input, heating: row.heating, roomEvidence: readRoomEvidence(row.roomEvidence) },
			options
		)
	);
}

function carryHeating(previous: StatementInput['previous'], input: HeatingInput): HeatingSystem[] {
	if (!previous?.heating) return [];
	let prior: HeatingSystem[];
	try {
		prior = readHeating(previous.heating);
	} catch {
		return [];
	}
	const circleIds = new Set(input.circles.map((circle) => circle.id));
	const heatKeyIds = new Set(heatingKeys(input.keys, 'heat').map((key) => key.id));
	const waterKeyIds = new Set(heatingKeys(input.keys, 'hot_water').map((key) => key.id));
	const heatMeterIds = new Set(
		input.meters.filter((meter) => meter.kind === 'heat').map((meter) => meter.id)
	);
	const seenCircles = new Set<string>();
	const carried: HeatingSystem[] = [];
	for (const system of prior) {
		const circleId = system.circleId && circleIds.has(system.circleId) ? system.circleId : '';
		if (seenCircles.has(circleId)) continue;
		seenCircles.add(circleId);
		// Only consecutive periods have fuelStocks. A deleted circle must never
		// transfer its tank to the whole property.
		const stock = previous.fuelStocks?.find(
			(lot) =>
				lot.circleId === circleId && circleId === system.circleId && lot.source === system.source
		);
		carried.push({
			name: system.name,
			circleId,
			source: system.source,
			method: system.method,
			meterId: system.meterId && heatMeterIds.has(system.meterId) ? system.meterId : '',
			waterKwh: '',
			totalKwh: '',
			volume: '',
			temperature: system.temperature,
			reason: system.reason,
			heatKey: heatKeyIds.has(system.heatKey) ? system.heatKey : '',
			waterKey: waterKeyIds.has(system.waterKey) ? system.waterKey : '',
			heatingValue: system.heatingValue,
			opening: stock?.closing.map((lot) => ({ ...lot })) ?? [],
			closing: '',
			bills: []
		});
	}
	return carried;
}

/** Only the information the editor needs. In particular no tenant or rent account details. */
export async function heatingDraft(db: Database, accountId: string, id: string) {
	const row = await statementRow(db, accountId, id);
	if (!row || row.status !== 'draft') return undefined;
	const data = await loadStatementInput(db, accountId, row.propertyId, {
		start: row.periodStart,
		end: row.periodEnd
	});
	if (!data) return undefined;
	const { period, keys, units, circles, categories } = data;
	const input: HeatingInput = {
		period,
		keys,
		units,
		circles,
		categories,
		items: heatingItems(data),
		meters: systemMeters(data)
	};
	let systems: ReturnType<typeof readHeating>;
	try {
		systems = readHeating(row.heating);
	} catch (error) {
		if (!(error instanceof HeatingError)) throw error;
		// A malformed restored configuration must remain replaceable.
		systems = [];
	}
	const carriedSystems = systems.length ? [] : carryHeating(data.previous, input);
	const carriedFrom =
		carriedSystems.length && data.previous
			? { start: data.previous.start, end: data.previous.end }
			: null;
	return {
		input,
		systems,
		carriedSystems,
		carriedFrom,
		previous: row.heating,
		stocks: data.previous?.fuelStocks ?? [],
		propertyName: data.property.name
	};
}

// Like the period guard on creation, fail the entire batch on a race. A concurrent edit must
// never freeze an older computation alongside newer heating inputs.
function guardDraft(
	db: Database,
	accountId: string,
	id: string,
	previous: string | null,
	roomEvidence?: string | null
) {
	const table = operatingCostStatements;
	return db.insert(table).select(
		db
			.select()
			.from(table)
			.where(
				and(
					eq(table.accountId, accountId),
					eq(table.id, id),
					or(
						eq(table.status, 'approved'),
						sql`${table.heating} is not ${previous}`,
						roomEvidence === undefined
							? undefined
							: sql`${table.roomEvidence} is not ${roomEvidence}`
					)
				)
			)
	);
}

const staleDraft = {
	ok: false as const,
	message:
		'Dieser Entwurf wurde inzwischen geändert oder freigegeben. Bitte lade die Abrechnung neu.'
};

async function commitDraft(
	db: Database,
	accountId: string,
	id: string,
	previous: string | null,
	statements: Statement[],
	roomEvidence?: string | null
): Promise<StatementOutcome> {
	try {
		await runBatch(db, [guardDraft(db, accountId, id, previous, roomEvidence), ...statements]);
		return { ok: true, id };
	} catch (error) {
		const row = await statementRow(db, accountId, id);
		if (
			!row ||
			row.status !== 'draft' ||
			row.heating !== previous ||
			(roomEvidence !== undefined && roomEvidence !== row.roomEvidence)
		)
			return staleDraft;
		throw error;
	}
}

function readRoomEvidence(raw: string | null): RoomEvidence[] {
	if (!raw) return [];
	try {
		const inputs: unknown = JSON.parse(raw);
		if (!Array.isArray(inputs)) return [];
		return inputs.filter(
			(p) =>
				p &&
				typeof p.key === 'string' &&
				typeof p.basis === 'string' &&
				typeof p.note === 'string' &&
				Array.isArray(p.values)
		);
	} catch {
		return [];
	}
}

export async function saveRoomEvidence(
	db: Database,
	context: AuditContext,
	id: string,
	form: FormData
): Promise<StatementOutcome> {
	const { accountId } = context;
	const row = await statementRow(db, accountId, id);
	if (!row || row.status !== 'draft' || (row.roomEvidence ?? '') !== form.get('previous'))
		return staleDraft;
	const result = await computeDraft(db, accountId, row);
	const review = result?.property.roomReviews?.find((r) => r.key === form.get('key'));
	if (!review) return staleDraft;
	const proof = parseRoomEvidence(review, form);
	if (!proof) return staleDraft;
	const checked = reviewedParts(review, proof);
	if (!checked.parts) return { ok: false, message: checked.error };
	const proofs = readRoomEvidence(row.roomEvidence).filter((p) => p.key !== proof.key);
	proofs.push(proof);
	const table = operatingCostStatements;
	return commitDraft(
		db,
		accountId,
		id,
		row.heating,
		[
			db
				.update(table)
				.set({ roomEvidence: JSON.stringify(proofs) })
				.where(and(eq(table.id, id), eq(table.accountId, accountId), eq(table.status, 'draft'))),
			auditEntry(
				db,
				context,
				'statement',
				id,
				'update',
				'Nachweis für WG-Zimmer gespeichert · ' + review.label
			)
		],
		row.roomEvidence
	);
}

export async function saveHeating(
	db: Database,
	context: AuditContext,
	id: string,
	raw: string,
	previous: string | null | { version: string | null },
	amountInput: AmountInput = 'comma'
): Promise<StatementOutcome> {
	const { accountId } = context;
	const draft = await heatingDraft(db, accountId, id);
	if (!draft) return staleDraft;
	if (previous && typeof previous === 'object') {
		if (previous.version !== (await draftVersion(draft.previous))) return staleDraft;
	} else if (draft.previous !== previous) return staleDraft;
	try {
		const systems = readHeating(raw, amountInput);
		prepareHeating(draft.input, systems);
		return commitDraft(db, accountId, id, draft.previous, [
			db
				.update(operatingCostStatements)
				.set({ heating: systems.length ? JSON.stringify(systems) : null })
				.where(
					and(
						eq(operatingCostStatements.id, id),
						eq(operatingCostStatements.accountId, accountId),
						eq(operatingCostStatements.status, 'draft')
					)
				),
			auditEntry(
				db,
				context,
				'statement',
				id,
				'update',
				`Heizkosten für ${draft.propertyName} ab ${formatDate(draft.input.period.start)} ${systems.length ? 'eingerichtet' : 'zurückgesetzt'}`
			)
		]);
	} catch (error) {
		if (error instanceof HeatingError) return { ok: false, message: error.message };
		throw error;
	}
}

/** Bind the review to this draft, its parties and addresses and both outcomes of a late
 * approval. A correction always has a new id. */
async function statementRecipients(
	row: StatementRow,
	leases: LeaseStatement[],
	previousPostings?: Map<string, number>
) {
	const recipients = Object.fromEntries(
		leases.map((lease) => [lease.leaseId, statementRecipient(lease)])
	);
	const paymentPreviews: Record<string, PaymentPreview> = {};
	if (row.status !== 'draft') return { recipients, paymentPreviews, recipientVersion: null };
	for (const lease of leases) {
		const previousPosting = previousPostings?.get(lease.leaseId);
		const amount = approvalClaim(lease, { previousPosting });
		const justifiedAmount = approvalClaim(lease, { previousPosting, lateApprovalJustified: true });
		paymentPreviews[lease.leaseId] = {
			leaseId: lease.leaseId,
			amount,
			justifiedAmount,
			destination:
				amount > 0 || justifiedAmount > 0
					? paymentDestination(lease.landlord, lease.paymentSource)
					: null
		};
	}
	// Keep the order of parties within each letter. The query order of leases is irrelevant.
	const snapshot = [...leases]
		.sort((a, b) => a.leaseId.localeCompare(b.leaseId))
		.map((lease) => [recipients[lease.leaseId], lease.tenants, paymentPreviews[lease.leaseId]]);
	return {
		recipients,
		paymentPreviews,
		recipientVersion: await sha256Hex(JSON.stringify([row.id, snapshot]))
	};
}

/** The statement with its result: recomputed for a draft, frozen for an approved one. */
export async function getStatement(
	db: Database,
	accountId: string,
	id: string,
	options: { bankLinks?: boolean } = {}
): Promise<StatementView | undefined> {
	const row = await statementRow(db, accountId, id);
	if (!row) return undefined;
	// Everything else hangs on the row alone, so it is read side by side.
	const [[property], view, correctedBy, corrects] = await Promise.all([
		db
			.select({ id: properties.id, name: properties.name })
			.from(properties)
			.where(and(eq(properties.accountId, accountId), eq(properties.id, row.propertyId))),
		viewResult(db, accountId, row),
		correctionOf(db, accountId, id),
		row.correctsId
			? db
					.select({ id: operatingCostStatements.id, version: operatingCostStatements.version })
					.from(operatingCostStatements)
					.where(
						and(
							eq(operatingCostStatements.accountId, accountId),
							eq(operatingCostStatements.id, row.correctsId)
						)
					)
					.then((rows) => rows[0] ?? null)
			: Promise.resolve(null)
	]);
	if (!property || !view) return undefined;
	const { result, leaseResults } = view;
	const prior =
		row.status === 'draft' && result.property.late
			? await priorDeliveries(db, accountId, row, result.property.deadline)
			: undefined;
	// Only the owner can edit a bank account. Keep internal ids out of other views and the API.
	if (!options.bankLinks) {
		for (const lease of result.leases) {
			if (lease.paymentSource) delete lease.paymentSource.bankId;
		}
	}
	return {
		statement: row,
		property,
		periodLabel: periodLabel(row.periodStart, row.periodEnd),
		result,
		...(await statementRecipients(row, result.leases, prior?.limits)),
		leaseResults,
		blocking: result.property.warnings.filter((warning) => warning.blocking),
		correctedBy,
		corrects,
		reviewPreviousDelivery: prior?.missing ?? false,
		superseded: correctedBy?.status === 'approved'
	};
}

/**
 * The result of the statement: recomputed for a draft, frozen for an approved one with where each
 * lease's claim stands; undefined when there is none.
 */
async function viewResult(
	db: Database,
	accountId: string,
	row: StatementRow
): Promise<{ result: StatementResult; leaseResults: LeaseResultRow[] } | undefined> {
	if (row.status !== 'approved') {
		const result = await computeDraft(db, accountId, row);
		return result && { result, leaseResults: [] };
	}
	const propertyResult = parseProperty(row);
	if (!propertyResult) return undefined;
	const [rows, reversals, changes] = await Promise.all([
		db
			.select({
				entry: statementResults,
				lease: { id: leases.id, endDate: leases.endDate, heatingCostModel: leases.heatingCostModel }
			})
			.from(statementResults)
			.leftJoin(
				leases,
				and(eq(leases.accountId, accountId), eq(leases.id, statementResults.leaseId))
			)
			.where(
				and(eq(statementResults.accountId, accountId), eq(statementResults.statementId, row.id))
			)
			.orderBy(asc(statementResults.createdAt), asc(statementResults.id)),
		deliveryReversals(db, accountId, row.id),
		// The proposal uses the same current rent as the forecast. Load the history of
		// all recipients together, independently of the prepayments frozen on approval.
		db
			.select({
				leaseId: rentChanges.leaseId,
				validFrom: rentChanges.validFrom,
				status: rentChanges.status,
				baseRent: rentChanges.baseRent,
				parkingRent: rentChanges.parkingRent,
				operatingCostPrepayment: rentChanges.operatingCostPrepayment,
				heatingCostPrepayment: rentChanges.heatingCostPrepayment
			})
			.from(rentChanges)
			.innerJoin(statementResults, eq(statementResults.leaseId, rentChanges.leaseId))
			.where(
				and(
					eq(rentChanges.accountId, accountId),
					eq(statementResults.accountId, accountId),
					eq(statementResults.statementId, row.id)
				)
			)
	]);
	const history = Map.groupBy(changes, (change) => change.leaseId);
	const frozenLeases = rows.map(({ entry }) => JSON.parse(entry.result) as LeaseStatement);
	const day = today();
	const leaseResults = rows.map(({ entry, lease }, index) => {
		const adjustment = reversals
			.filter((charge) => charge.leaseId === entry.leaseId)
			.reduce((sum, charge) => sum + charge.amount, 0);
		const frozen = frozenLeases[index];
		const current = rentOn(history.get(entry.leaseId) ?? [], day);
		const claim = (frozen.posted ?? frozen.balance) + adjustment;
		return {
			leaseId: entry.leaseId,
			heatingCostModel: lease?.heatingCostModel,
			expectsHeating: (current?.heatingCostPrepayment ?? 0) > 0,
			balance: entry.balance,
			deliveredOn: entry.deliveredOn,
			dueDate: claimDueDate(frozen, entry.deliveredOn, claim),
			objectionDeadline: entry.deliveredOn ? objectionDeadline(entry.deliveredOn) : null,
			reversedOnDelivery: 0 - adjustment,
			active: Boolean(lease) && (lease!.endDate === null || lease!.endDate >= day)
		};
	});
	return { result: { property: propertyResult, leases: frozenLeases }, leaseResults };
}

/** Keep the frozen calculation intact and print only the claim remaining after delivery. */
export async function getLeaseResult(
	db: Database,
	accountId: string,
	statementId: string,
	leaseId: string
): Promise<PrintableLeaseStatement | undefined> {
	const [row] = await db
		.select({
			id: statementResults.id,
			result: statementResults.result,
			version: operatingCostStatements.version,
			status: operatingCostStatements.status,
			claim: statementClaim(db)
		})
		.from(statementResults)
		.innerJoin(
			operatingCostStatements,
			eq(statementResults.statementId, operatingCostStatements.id)
		)
		.where(
			and(
				eq(operatingCostStatements.accountId, accountId),
				eq(statementResults.accountId, accountId),
				eq(statementResults.statementId, statementId),
				eq(statementResults.leaseId, leaseId)
			)
		);
	if (!row || row.status !== 'approved') return undefined;
	const lease = {
		...(JSON.parse(row.result) as LeaseStatement),
		version: row.version,
		resultId: row.id
	};
	return row.claim === (lease.posted ?? lease.balance)
		? lease
		: { ...lease, posted: row.claim, dueDate: claimDueDate(lease, null, row.claim) };
}

/** Project today's letter using the same calculation as approval, without storing it or posting charges. */
export async function getDraftLeasePreview(
	db: Database,
	accountId: string,
	statementId: string,
	leaseId: string,
	lateApprovalJustified: boolean
): Promise<{ lease: LeaseStatement; version: number } | undefined> {
	const row = await statementRow(db, accountId, statementId);
	if (!row || row.status !== 'draft') return undefined;
	const date = today();
	const result = await computeDraft(db, accountId, row, { today: date });
	if (!result) return undefined;
	const lease = result.leases.find((entry) => entry.leaseId === leaseId);
	if (!lease) return undefined;
	const prior = result.property.late
		? await priorDeliveries(db, accountId, row, result.property.deadline, leaseId)
		: undefined;
	return {
		lease: approveLease(lease, date, {
			previousPosting: prior?.limits.get(leaseId),
			lateApprovalJustified
		}),
		version: row.version
	};
}

// Life cycle

export type StatementOutcome =
	{ ok: true; id: string } | { ok: false; message: string; code?: 'stale_review' };

function statementName(label: string, propertyName: string): string {
	return `Betriebskostenabrechnung ${label} für ${propertyName}`;
}

/** The name of the property of the account, for the audit entry; undefined when there is none. */
async function nameOfProperty(
	db: Database,
	accountId: string,
	propertyId: string
): Promise<string | undefined> {
	const [row] = await db
		.select({ name: properties.name })
		.from(properties)
		.where(and(eq(properties.accountId, accountId), eq(properties.id, propertyId)));
	return row?.name;
}

/**
 * Why a new statement of the property and period is refused, from every statement whose period
 * touches it: the same period is corrected instead, an overlapping one would settle the shared
 * months twice. Undefined when nothing is in the way.
 */
async function periodConflict(
	db: Database,
	accountId: string,
	input: { propertyId: string; periodStart: IsoDate; periodEnd: IsoDate }
): Promise<string | undefined> {
	const overlapping = await db
		.select({
			id: operatingCostStatements.id,
			status: operatingCostStatements.status,
			periodStart: operatingCostStatements.periodStart,
			periodEnd: operatingCostStatements.periodEnd
		})
		.from(operatingCostStatements)
		.where(
			and(
				eq(operatingCostStatements.accountId, accountId),
				eq(operatingCostStatements.propertyId, input.propertyId),
				lte(operatingCostStatements.periodStart, input.periodEnd),
				gte(operatingCostStatements.periodEnd, input.periodStart)
			)
		)
		.orderBy(asc(operatingCostStatements.periodStart));
	const existing = overlapping.find(
		(row) => row.periodStart === input.periodStart && row.periodEnd === input.periodEnd
	);
	if (existing) {
		return existing.status === 'draft'
			? 'Für dieses Objekt und diesen Zeitraum gibt es schon einen Entwurf.'
			: 'Für dieses Objekt und diesen Zeitraum gibt es schon eine freigegebene Abrechnung; erstelle dort eine Korrektur.';
	}
	const [other] = overlapping;
	if (!other) return undefined;
	return `Der Zeitraum überschneidet sich mit der Abrechnung ${periodLabel(other.periodStart, other.periodEnd)} (${other.status === 'draft' ? 'Entwurf' : 'freigegeben'}); jeder Monat darf nur einmal abgerechnet werden.`;
}

/** Creates a draft for the property and period; its result is computed whenever it is shown. */
export async function createStatement(
	db: Database,
	context: AuditContext,
	input: { propertyId: string; periodStart: IsoDate; periodEnd: IsoDate }
): Promise<StatementOutcome> {
	const { accountId } = context;
	const periodError = validatePeriod(input.periodStart, input.periodEnd);
	if (periodError) return { ok: false, message: periodError };
	const [conflict, propertyName] = await Promise.all([
		periodConflict(db, accountId, input),
		nameOfProperty(db, accountId, input.propertyId)
	]);
	if (conflict) return { ok: false, message: conflict };
	if (propertyName === undefined) return { ok: false, message: 'Dieses Objekt gibt es nicht.' };
	await assertQuota(db, accountId, 'operatingCostStatements');

	const id = crypto.randomUUID();
	const label = periodLabel(input.periodStart, input.periodEnd);
	try {
		await runBatch(db, [
			db.insert(operatingCostStatements).values({
				id,
				accountId,
				propertyId: input.propertyId,
				periodStart: input.periodStart,
				periodEnd: input.periodEnd,
				version: 1,
				status: 'draft'
			}),
			auditEntry(
				db,
				context,
				'statement',
				id,
				'create',
				`${statementName(label, propertyName)} als Entwurf angelegt`
			),
			// The check above is only a read, so two requests can both pass it: the second batch
			// copies the new row onto its own primary key, which the key refuses, and fails whole.
			db.insert(operatingCostStatements).select(
				db
					.select()
					.from(operatingCostStatements)
					.where(and(eq(operatingCostStatements.id, id), overlapsOtherPeriod()))
			)
		]);
	} catch (cause) {
		// A request that ran first created this period or one overlapping it: say so as above.
		const conflict = await periodConflict(db, accountId, input);
		if (conflict) return { ok: false, message: conflict };
		throw cause;
	}
	return { ok: true, id };
}

// API clients echo a compact revision. The write batch still checks the exact stored inputs.
export function draftVersion(saved: string | null) {
	return saved === null ? null : sha256Hex(saved);
}

// Charges can move between receipts without changing a recipient's balance.
export function allocationVersion(
	row: StatementRow,
	recipientVersion: string | null,
	result: StatementResult
) {
	return sha256Hex(
		JSON.stringify([row.id, recipientVersion, row.heating, row.roomEvidence, result])
	);
}

export type ApprovalInput = {
	expectedAllocationVersion?: string;
	emptyConfirmed?: boolean;
	previousDeliveriesConfirmed?: boolean;
	/** Lease ids whose printed address was explicitly reviewed after move-out. */
	confirmedRecipientIds?: string[];
	recipientVersion?: string;
	/** Heating configuration shown to the person approving the draft. */
	expectedHeating?: string | null;
	expectedRoomEvidence?: string | null;
	/** § 556 Abs. 3 BGB: the landlord is not responsible for the late statement. */
	lateApprovalJustified: boolean;
	note: string | null;
};

// https://developers.cloudflare.com/d1/platform/limits/ — splitting a batch cannot
// help if one complete row (including the columns outside the JSON) is too large.
const D1_ROW_BYTES = 2_000_000;

function exceedsD1RowLimit(row: StatementRow | typeof statementResults.$inferSelect): boolean {
	if (__DEPLOY_TARGET__ !== 'cloudflare') return false;
	const encoder = new TextEncoder();
	// Conservative SQLite record size. For these tables the header length takes one byte.
	// A text serial type takes at most four bytes up to this limit. Other serial types
	// need one, plus up to eight bytes of data for a number or timestamp.
	let bytes = 1;
	for (const value of Object.values(row)) {
		if (typeof value === 'string') {
			if (value.length > D1_ROW_BYTES - bytes) return true;
			bytes += 4 + encoder.encode(value).byteLength;
		} else {
			bytes += value === null || typeof value === 'boolean' ? 1 : 9;
		}
	}
	return bytes > D1_ROW_BYTES;
}

function statementTooLarge(subject: string): StatementOutcome {
	return {
		ok: false,
		message: `Die Abrechnung für ${subject} überschreitet die Speichergrenze von 2 MB. Der Entwurf bleibt erhalten. Kürze nach Möglichkeit lange Belegtexte und versuche die Freigabe erneut.`
	};
}

/**
 * Approves a draft once its period has ended: freezes the results, posts one `statement_balance`
 * charge per lease (the Nachzahlung of a residential lease after the deadline only with
 * `lateApprovalJustified`) and, for a correction, the reversal of the corrected statement's
 * charges, all in one batch with the audit entry. `options.today` approves on an earlier day, as
 * the demo data does for the statements of past years.
 */
export async function approveStatement(
	db: Database,
	context: AuditContext,
	id: string,
	input: ApprovalInput,
	options: StatementOptions = {}
): Promise<StatementOutcome> {
	const approvedOn = options.today ?? today();
	const { accountId } = context;
	const row = await statementRow(db, accountId, id);
	if (!row) return { ok: false, message: 'Diese Abrechnung gibt es nicht.' };
	if (row.status === 'approved') {
		return { ok: false, message: 'Diese Abrechnung ist schon freigegeben.' };
	}
	if (input.expectedRoomEvidence !== undefined && input.expectedRoomEvidence !== row.roomEvidence)
		return staleDraft;
	if (input.expectedHeating !== undefined && input.expectedHeating !== row.heating)
		return staleDraft;
	// The prepayments of months still to come are not charged yet; they would count as unpaid.
	if (row.periodEnd >= approvedOn) {
		return {
			ok: false,
			message: `Der Abrechnungszeitraum endet am ${formatDate(row.periodEnd)}; freigeben kannst du die Abrechnung erst danach.`
		};
	}
	const [result, previous] = await Promise.all([
		computeDraft(db, accountId, row, { today: approvedOn }),
		row.correctsId ? chargesOfStatement(db, accountId, row.correctsId) : Promise.resolve([])
	]);
	if (!result) return { ok: false, message: 'Dieses Objekt gibt es nicht.' };
	const blocking = result.property.warnings.filter((warning) => warning.blocking);
	if (blocking.length > 0) {
		return {
			ok: false,
			message: `Die Abrechnung kann noch nicht freigegeben werden: ${blocking[0].message}`
		};
	}
	if (
		result.property.items.length === 0 &&
		(result.property.guthaben > 0 || result.leases.some((lease) => lease.unpaidPrepayments > 0)) &&
		(!input.emptyConfirmed || !input.note?.trim())
	) {
		return {
			ok: false,
			message:
				'Für diesen Zeitraum gibt es keine Belege. Bitte prüfe den Zeitraum und begründe die Freigabe ohne Kosten.'
		};
	}
	if (result.property.late && input.lateApprovalJustified && !input.note) {
		return {
			ok: false,
			message: 'Bitte begründe, warum du die Verspätung nicht zu vertreten hast.'
		};
	}

	const prior = result.property.late
		? await priorDeliveries(db, accountId, row, result.property.deadline)
		: undefined;
	const { recipients, recipientVersion } = await statementRecipients(
		row,
		result.leases,
		prior?.limits
	);
	if (
		input.expectedAllocationVersion &&
		(input.recipientVersion !== recipientVersion ||
			input.expectedAllocationVersion !== (await allocationVersion(row, recipientVersion, result)))
	) {
		return { ...staleDraft, code: 'stale_review' };
	}
	if (input.recipientVersion !== undefined && input.recipientVersion !== recipientVersion) {
		return {
			ok: false,
			message:
				'Empfänger, Anschriften oder Zahlungsangaben haben sich geändert. Bitte lade den Entwurf neu und prüfe sie erneut.'
		};
	}
	const required = Object.values(recipients).filter((recipient) => recipient.reviewReason);
	const confirmed = new Set(input.confirmedRecipientIds);
	if (
		(required.length > 0 && !input.recipientVersion) ||
		required.length !== (input.confirmedRecipientIds?.length ?? 0) ||
		required.some((recipient) => !confirmed.has(recipient.leaseId))
	) {
		return {
			ok: false,
			message:
				'Bitte prüfe und bestätige vor der Freigabe jede markierte Anschrift für beendete Mietverträge.'
		};
	}

	const creditDue = addDays(approvedOn, DUE_DAYS);
	const period = monthOf(row.periodEnd);
	const label = periodLabel(row.periodStart, row.periodEnd);
	const name =
		statementName(label, result.property.propertyName) +
		(confirmed.size
			? ` (${pluralize(confirmed.size, 'Anschrift', 'Anschriften')} nach Vertragsende bestätigt)`
			: '');
	const statements: Statement[] = [];

	// A correction takes the corrected statement's postings back first (as far as a late delivery
	// has not taken them back already), each due when the posting it cancels is, and limits a
	// late correction to the posting from the latest version delivered in time per lease.
	if (row.correctsId) {
		if (prior?.missing && !input.previousDeliveriesConfirmed) {
			return {
				ok: false,
				message: 'Prüfe vor der Freigabe die fehlenden Zustelldaten der vorherigen Abrechnung.'
			};
		}
		const { originals, deliveryReversals: reversed } = splitCharges(previous);
		for (const charge of originals) {
			const taken = reversed.filter((entry) => entry.leaseId === charge.leaseId);
			const rest = taken.reduce((sum, entry) => sum + entry.amount, charge.amount);
			if (taken.length > 0 && rest === 0) continue;
			statements.push(
				chargeEntry(db, context, {
					leaseId: charge.leaseId,
					kind: 'statement_balance',
					period,
					dueDate: charge.dueDate,
					amount: -rest,
					referenceId: id,
					reversesChargeId: charge.id,
					note: `Storno durch Korrektur der Betriebskostenabrechnung ${label}`
				}).statement
			);
		}
	}

	// The postings of the claims, with § 556 Abs. 3 BGB after the deadline: see approveLease.
	const frozen: LeaseStatement[] = result.leases.map((lease) =>
		approveLease(lease, approvedOn, {
			recipientConfirmed: confirmed.has(lease.leaseId),
			lateApprovalJustified: input.lateApprovalJustified,
			previousPosting: prior?.limits.get(lease.leaseId)
		})
	);
	const propertyResult: PropertyResult = { ...result.property, approvedOn };
	const approval = {
		status: 'approved' as const,
		result: JSON.stringify(propertyResult),
		lateApprovalJustified: input.lateApprovalJustified,
		note: input.note,
		approvedAt: options.today ? new Date(`${approvedOn}T10:00:00Z`) : new Date(),
		approvedBy: context.userId
	};
	if (exceedsD1RowLimit({ ...row, ...approval })) {
		return statementTooLarge(`das Objekt „${propertyResult.propertyName}“`);
	}
	const resultRows: (typeof statementResults.$inferInsert)[] = [];
	for (const lease of frozen) {
		const resultRow = {
			id: crypto.randomUUID(),
			accountId,
			statementId: id,
			leaseId: lease.leaseId,
			balance: lease.balance,
			result: JSON.stringify(lease)
		};
		// Reserve space for the database-generated timestamp and the later delivery date.
		if (
			exceedsD1RowLimit({ ...resultRow, createdAt: approval.approvedAt, deliveredOn: approvedOn })
		) {
			return statementTooLarge(`den Mietvertrag „${leaseLabel(lease.units, lease.tenants)}“`);
		}
		resultRows.push(resultRow);
		const posted = lease.posted ?? lease.balance;
		const amount = posted - lease.unpaidPrepayments;
		statements.push(
			chargeEntry(db, context, {
				leaseId: lease.leaseId,
				kind: 'statement_balance',
				period,
				dueDate: amount > 0 ? null : creditDue,
				amount,
				referenceId: id,
				note: postingNote(label, lease, posted)
			}).statement
		);
	}
	await Promise.all([
		assertQuota(db, accountId, 'statementResults', resultRows.length),
		assertQuota(db, accountId, 'rentCharges', statements.length)
	]);

	return commitDraft(
		db,
		accountId,
		id,
		row.heating,
		[
			db
				.update(operatingCostStatements)
				.set(approval)
				.where(
					and(
						eq(operatingCostStatements.accountId, accountId),
						eq(operatingCostStatements.id, id),
						eq(operatingCostStatements.status, 'draft')
					)
				),
			...chunk(resultRows, rowsPerStatement(statementResults)).map((rows) =>
				db.insert(statementResults).values(rows)
			),
			...statements,
			auditEntry(
				db,
				context,
				'statement',
				id,
				'approve',
				`${name} freigegeben: ${pluralize(frozen.length, 'Mietvertrag', 'Mietverträge')}, Nachzahlungen ${formatCents(propertyResult.nachzahlungen)}, Guthaben ${formatCents(propertyResult.guthaben)}`
			)
		],
		row.roomEvidence
	);
}

function postingNote(label: string, lease: LeaseStatement, posted: number): string {
	const parts = [`Betriebskostenabrechnung ${label}`];
	if (posted < lease.balance) {
		parts.push(
			posted === 0
				? `Nachzahlung ${formatCents(lease.balance)} nach Ablauf der Abrechnungsfrist nicht verlangt (§ 556 Abs. 3 BGB)`
				: `Ergebnis ${formatCents(lease.balance)} nach Ablauf der Abrechnungsfrist auf ${formatCents(posted)} begrenzt (§ 556 Abs. 3 BGB)`
		);
	}
	if (lease.unpaidPrepayments > 0) {
		parts.push(
			`abzüglich ${formatCents(lease.unpaidPrepayments)} nicht geleisteter Vorauszahlungen, die schon als Soll gebucht sind`
		);
	}
	if (posted - lease.unpaidPrepayments > 0) parts.push('fällig 30 Tage nach Zugang');
	return parts.join('; ');
}

/** A new draft version that corrects the approved statement. */
export async function createCorrection(
	db: Database,
	context: AuditContext,
	id: string
): Promise<StatementOutcome> {
	const { accountId } = context;
	const row = await statementRow(db, accountId, id);
	if (!row) return { ok: false, message: 'Diese Abrechnung gibt es nicht.' };
	if (row.status !== 'approved') {
		return { ok: false, message: 'Nur eine freigegebene Abrechnung kann korrigiert werden.' };
	}
	const [existing, propertyName, [latest]] = await Promise.all([
		correctionOf(db, accountId, id),
		nameOfProperty(db, accountId, row.propertyId),
		db
			.select({ version: operatingCostStatements.version })
			.from(operatingCostStatements)
			.where(
				and(
					eq(operatingCostStatements.accountId, accountId),
					eq(operatingCostStatements.propertyId, row.propertyId),
					eq(operatingCostStatements.periodStart, row.periodStart),
					eq(operatingCostStatements.periodEnd, row.periodEnd)
				)
			)
			.orderBy(desc(operatingCostStatements.version))
	]);
	if (existing) {
		return {
			ok: false,
			message:
				existing.status === 'draft'
					? 'Zu dieser Abrechnung gibt es schon einen Korrekturentwurf.'
					: 'Diese Abrechnung wurde schon korrigiert; korrigiere die neueste Version.'
		};
	}
	if (propertyName === undefined) return { ok: false, message: 'Dieses Objekt gibt es nicht.' };
	const version = (latest?.version ?? row.version) + 1;
	await assertQuota(db, accountId, 'operatingCostStatements');
	const correctionId = crypto.randomUUID();
	const label = periodLabel(row.periodStart, row.periodEnd);
	await runBatch(db, [
		db.insert(operatingCostStatements).values({
			id: correctionId,
			accountId,
			propertyId: row.propertyId,
			periodStart: row.periodStart,
			periodEnd: row.periodEnd,
			version,
			status: 'draft',
			correctsId: id,
			heating: row.heating,
			roomEvidence: row.roomEvidence
		}),
		auditEntry(
			db,
			context,
			'statement',
			correctionId,
			'correct',
			`Korrektur (Version ${version}) der ${statementName(label, propertyName)} als Entwurf angelegt`
		)
	]);
	return { ok: true, id: correctionId };
}

export type DeliveryOutcome =
	| {
			ok: true;
			/** Change in the excluded amount in cents. A negative value restores the claim. */ reversed: number;
	  }
	| { ok: false; message: string };

/**
 * Records when the statement reached the tenant; starts the Einwendungsfrist and makes the
 * Nachzahlung due 30 days later. § 556 Abs. 3 BGB turns on the receipt: a residential Nachzahlung
 * that reaches the tenant after the deadline is excluded, so its posting is reversed in the same
 * batch (unless the landlord declared the delay not his fault on approval). A correction whose
 * corrected version had reached the tenant in time keeps what that version still claims; only
 * the excess is reversed. The posting holds only what exceeds the unpaid prepayments, which stay
 * claimable (BGH VIII ZR 261/06).
 */
export async function setDelivered(
	db: Database,
	context: AuditContext,
	statementId: string,
	leaseId: string,
	date: IsoDate,
	confirmed = false
): Promise<DeliveryOutcome> {
	const { accountId } = context;
	const [row] = await db
		.select({
			id: statementResults.id,
			deliveredOn: statementResults.deliveredOn,
			result: statementResults.result,
			periodStart: operatingCostStatements.periodStart,
			periodEnd: operatingCostStatements.periodEnd,
			propertyId: operatingCostStatements.propertyId,
			version: operatingCostStatements.version,
			correctsId: operatingCostStatements.correctsId,
			lateApprovalJustified: operatingCostStatements.lateApprovalJustified
		})
		.from(statementResults)
		.innerJoin(
			operatingCostStatements,
			eq(statementResults.statementId, operatingCostStatements.id)
		)
		.where(
			and(
				eq(statementResults.accountId, accountId),
				eq(statementResults.statementId, statementId),
				eq(statementResults.leaseId, leaseId)
			)
		);
	if (!row) return { ok: false, message: 'Zu diesem Mietvertrag gibt es kein Ergebnis.' };
	const lease = JSON.parse(row.result) as LeaseStatement;
	if (lease.approvedOn && date < lease.approvedOn) {
		return {
			ok: false,
			message: `Die Abrechnung wurde am ${formatDate(lease.approvedOn)} freigegeben; sie kann nicht vorher zugestellt worden sein.`
		};
	}
	if (date > today()) {
		return { ok: false, message: 'Das Datum der Zustellung liegt in der Zukunft.' };
	}

	const label = periodLabel(row.periodStart, row.periodEnd);
	const own = await chargesOfStatement(db, accountId, statementId);
	const charges = own.filter((charge) => charge.leaseId === leaseId);
	const { originals, deliveryReversals: reversals } = splitCharges(charges);
	const posting = originals[0];
	if ((await correctionOf(db, accountId, statementId))?.status === 'approved') {
		return { ok: false, message: 'Diese Abrechnung wurde bereits durch eine Korrektur ersetzt.' };
	}
	const previousExcess = reversals.reduce((sum, adjustment) => sum - adjustment.amount, 0);

	// The most recent timely version still sets the upper limit even when
	// there have been further late corrections. Use the signed posting so a
	// credit cannot be reduced, and keep any lower cap applied on approval.
	let excess = 0;
	if (
		lease.leaseKind === 'residential' &&
		date > lease.deadline &&
		!row.lateApprovalJustified &&
		posting
	) {
		const { limits } = await priorDeliveries(db, accountId, row, lease.deadline, leaseId);
		excess = Math.max(0, posting.amount - (limits.get(leaseId) ?? 0));
	}
	const reversed = excess - previousExcess;
	const protectedCredit = posting && posting.amount < Math.max(excess, previousExcess);
	if (reversed !== 0 && !confirmed) {
		return {
			ok: false,
			message: protectedCredit
				? `Bitte bestätige das Zugangsdatum. Das Mietkonto ändert sich um ${formatCents(Math.abs(reversed))}.`
				: `Bitte bestätige das Zugangsdatum. Dadurch werden ${formatCents(Math.abs(reversed))} ${reversed > 0 ? 'storniert' : 'erneut fällig'}.`
		};
	}
	// Keep a single due date for the claim and its delivery adjustments. Reversals
	// of a predecessor on a correction keep that predecessor's original due date.
	const creditDue = lease.dueDate ?? addDays(lease.approvedOn ?? date, DUE_DAYS);
	const claimDue = posting && posting.amount < excess ? creditDue : addDays(date, DUE_DAYS);
	const statements: Statement[] = [];
	if (posting && (posting.amount > 0 || excess || previousExcess)) {
		statements.push(
			db
				.update(rentCharges)
				.set({ dueDate: claimDue })
				.where(
					and(
						eq(rentCharges.accountId, accountId),
						eq(rentCharges.leaseId, leaseId),
						eq(rentCharges.referenceId, statementId),
						inArray(rentCharges.id, [posting.id, ...reversals.map((row) => row.id)])
					)
				)
		);
	}
	if (reversed !== 0) {
		await assertQuota(db, accountId, 'rentCharges');
		// Append to the chain even when restoring the original claim. The unique
		// reversal index prevents two simultaneous changes from using the same tip.
		const adjusted = new Set(reversals.map((row) => row.reversesChargeId));
		const tip = reversals.find((row) => !adjusted.has(row.id)) ?? posting;
		statements.push(
			chargeEntry(db, context, {
				leaseId,
				kind: 'statement_balance',
				period: posting.period,
				dueDate: claimDue,
				amount: -reversed,
				referenceId: statementId,
				reversesChargeId: tip.id,
				note: protectedCredit
					? `Zugang der Betriebskostenabrechnung ${label} am ${formatDate(date)}. ${reversed > 0 ? 'Das rechtzeitig abgerechnete Guthaben bleibt erhalten (§ 556 Abs. 3 BGB).' : 'Das Ergebnis der Korrektur gilt wieder.'}`
					: reversed < 0
						? `Berichtigung des Zugangs der Betriebskostenabrechnung ${label} auf den ${formatDate(date)}. Die Nachzahlung gilt wieder.`
						: `Storno: Betriebskostenabrechnung ${label} erst am ${formatDate(date)} zugestellt, nach Ablauf der Abrechnungsfrist am ${formatDate(lease.deadline)}. ` +
							(posting.amount === excess
								? 'Die Nachzahlung ist ausgeschlossen (§ 556 Abs. 3 BGB)'
								: `Die Nachzahlung ist in Höhe von ${formatCents(excess)} ausgeschlossen, um die sie über die rechtzeitig zugegangene Fassung hinausgeht (§ 556 Abs. 3 BGB)`)
			}).statement
		);
	}
	await runBatch(db, [
		db
			.update(statementResults)
			.set({ deliveredOn: date })
			.where(and(eq(statementResults.accountId, accountId), eq(statementResults.id, row.id))),
		...statements,
		auditEntry(
			db,
			context,
			'statement',
			statementId,
			'update',
			`Betriebskostenabrechnung ${label} für ${leaseLabel(lease.units, lease.tenants)} am ${formatDate(date)} zugestellt` +
				(row.deliveredOn && row.deliveredOn !== date
					? ` (berichtigt von ${formatDate(row.deliveredOn)})`
					: '') +
				(protectedCredit && reversed !== 0
					? `, Guthaben um ${formatCents(Math.abs(reversed))} berichtigt`
					: reversed < 0
						? `, Nachzahlung ${formatCents(-reversed)} wiederhergestellt`
						: reversed > 0
							? `; Nachzahlung ${formatCents(reversed)} nach Ablauf der Abrechnungsfrist storniert`
							: '')
		)
	]);
	return { ok: true, reversed };
}

/** Deletes a draft. Approved statements stay; they are corrected instead. */
export async function deleteDraft(
	db: Database,
	context: AuditContext,
	id: string
): Promise<boolean> {
	const { accountId } = context;
	const row = await statementRow(db, accountId, id);
	if (!row || row.status !== 'draft') return false;
	const propertyName = await nameOfProperty(db, accountId, row.propertyId);
	const label = periodLabel(row.periodStart, row.periodEnd);
	await runBatch(db, [
		...deleteWithDependents(
			db,
			operatingCostStatements,
			and(
				eq(operatingCostStatements.accountId, accountId),
				eq(operatingCostStatements.id, id),
				eq(operatingCostStatements.status, 'draft')
			)
		),
		auditEntry(
			db,
			context,
			'statement',
			id,
			'delete',
			`Entwurf der ${statementName(label, propertyName ?? '')} gelöscht`
		)
	]);
	return true;
}
