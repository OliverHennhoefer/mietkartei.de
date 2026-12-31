import { leaseParty, partyColumns } from './lease-parties';
import { and, asc, desc, eq, gte, inArray, isNull, lte, or } from 'drizzle-orm';
import type { BatchItem } from 'drizzle-orm/batch';
import { addDays, formatDate, monthOf, today, type IsoDate } from '../dates';
import { mainFirst, type PartyRoles } from '../domain/addressee';
import { currentParties, isPartyOn, partiesOn } from '../domain/lease-parties';
import { rentOn, type RentChange as RentHistoryEntry } from '../domain/rents';
import { personName } from '../format';
import { newTenantValue } from '../new-tenant';
import { terminatedByLabels } from '../labels';
import { formatCents } from '../money';
import type { GermanState } from '../working-days';
import type { AuditContext } from './audit';
import { actorName, auditEntry } from './audit';
import type { Database } from './db';
import { invalidRoomLease, overlapsOtherLease } from './integrity';
import { chunkIds, insertInChunks, runBatch, selectInChunks } from './db/batch';
import {
	chargeStatements,
	chargeSyncStatements,
	leaseChargeStatements,
	unitStates,
	type ChargeLease
} from './ledger';
import {
	laterRows,
	laterRowsNote,
	noLaterRows,
	withLaterRows,
	type LaterRows
} from './rent-history';
import {
	auditLog,
	leasePersons,
	leaseTenants,
	leaseUnits,
	leases,
	operatingCostStatements,
	properties,
	rentChanges,
	statementResults,
	tenants,
	unitRooms,
	units,
	type HeatingCostModel,
	type LeaseKind,
	type LetterLanguage,
	type OperatingCostModel,
	type RentModel,
	type TerminatedBy
} from './db/schema';
import { assertQuota } from './quotas';
import type { TenantInput } from './tenants';

// Leases: the main unit, extra units (parking), tenants, the initial rent and persons, the
// persons history and the end of the lease. The rent history after creation is the business of
// rent-adjustments.ts; this file only reads it through rents.ts.

export type LeaseInput = {
	roomId?: string | null;
	unitId: string;
	extraUnitIds: string[];
	tenantIds: string[];
	/** Without an explicit selection the legacy family/main tenant rule applies. */
	mainTenantIds?: string[];
	contactTenantId?: string | null;
	startDate: string;
	endDate: string | null;
	kind: LeaseKind;
	rentModel: RentModel;
	operatingCostModel: OperatingCostModel;
	heatingCostModel: HeatingCostModel;
	baseRent: number;
	/** The part of baseRent for a parking space or garage rented with the unit. */
	parkingRent: number;
	operatingCostPrepayment: number;
	heatingCostPrepayment: number;
	securityDeposit: number;
	persons: number;
	rentDueDay: number;
	ledgerStart: string | null;
	indexBaseMonth: string | null;
	indexBaseValue: number | null;
	indexBaseYear: string;
	indexThresholdPercent?: number | null;
	terminatedAt: string | null;
	terminatedBy: TerminatedBy | null;
	letterLanguage?: LetterLanguage;
	notes: string | null;
};

export type Lease = typeof leases.$inferSelect;
export type Unit = typeof units.$inferSelect;
export type Property = typeof properties.$inferSelect;
export type Tenant = typeof tenants.$inferSelect;

/** A tenant on the lease with the days they joined and left it; null for its start and end. */
export type LeaseParty = {
	tenant: Tenant & PartyRoles;
	joinedOn: IsoDate | null;
	leftOn: IsoDate | null;
};

export { currentParties, isPartyOn, partiesOn };

export type LeaseSummary = Lease & {
	unit: Unit;
	property: Property;
	/**
	 * The tenants who are parties to the lease today: before its start those of the start, after
	 * its end those of the end. Letters and statements go to them.
	 */
	tenants: LeaseParty['tenant'][];
	/** Every tenant the lease ever had, with the days they joined and left. */
	parties: LeaseParty[];
	extraUnits: Unit[];
	/** The rent valid today, or the initial rent before the lease starts. */
	currentRent: {
		baseRent: number;
		parkingRent: number;
		operatingCostPrepayment: number;
		heatingCostPrepayment: number;
	};
	active: boolean;
	/** Starts after today; a lease neither active nor upcoming has ended. */
	upcoming: boolean;
};

export function isActive(lease: { startDate: string; endDate: string | null }, date = today()) {
	return lease.startDate <= date && (lease.endDate === null || lease.endDate >= date);
}

type Place = { unit: { name: string }; property: { name: string } };

/**
 * Where the lease is: the unit's name, under it the property's. A Eigentumswohnung is often named
 * after its unit („Parkallee 8, Wohnung 14“ with „Wohnung 14“): a part of the property's name
 * that is exactly the unit's is left out („Parkallee 8“), the whole name when nothing else is left.
 */
export function leasePlace(lease: Place): { unit: string; property: string | null } {
	const parts = lease.property.name.split(/\s*[,·–]\s*/);
	const rest = parts.filter((part) => part !== lease.unit.name);
	const property = rest.length < parts.length ? rest.join(', ') : lease.property.name;
	return { unit: lease.unit.name, property: property || null };
}

/** The lease's label in lists: unit name, property name. */
export function leaseLabel(lease: Place): string {
	const { unit, property } = leasePlace(lease);
	return property ? `${unit} · ${property}` : unit;
}

/** Lightweight single-row lookup for existence or column checks without decorating the lease. */
export async function findLeaseRow(
	db: Database,
	accountId: string,
	leaseId: string
): Promise<Lease | undefined> {
	const [row] = await db
		.select()
		.from(leases)
		.where(and(eq(leases.accountId, accountId), eq(leases.id, leaseId)));
	return row;
}

function groupByLease<T extends { leaseId: string }>(items: readonly T[]): Map<string, T[]> {
	const map = new Map<string, T[]>();
	for (const item of items) {
		const list = map.get(item.leaseId);
		if (list) list.push(item);
		else map.set(item.leaseId, [item]);
	}
	return map;
}

async function decorate(db: Database, accountId: string, rows: Lease[]): Promise<LeaseSummary[]> {
	if (rows.length === 0) return [];
	// D1 binds at most 100 parameters per statement: the lease ids go in groups, one query per
	// table and group (selectInChunks).
	const leaseIds = rows.map((row) => row.id);
	const unitIds = [...new Set(rows.map((row) => row.unitId))];
	const [rooms, matchedUnits, tenantLinks, extraLinks, changeRows] = await Promise.all([
		selectInChunks([...new Set(rows.flatMap((r) => (r.roomId ? [r.roomId] : [])))], (ids) =>
			db
				.select()
				.from(unitRooms)
				.where(and(eq(unitRooms.accountId, accountId), inArray(unitRooms.id, ids)))
		),
		selectInChunks(unitIds, (ids) =>
			db
				.select()
				.from(units)
				.where(and(eq(units.accountId, accountId), inArray(units.id, ids)))
		),
		selectInChunks(leaseIds, (ids) =>
			db
				.select({
					leaseId: leaseTenants.leaseId,
					...partyColumns
				})
				.from(leaseTenants)
				.innerJoin(tenants, eq(leaseTenants.tenantId, tenants.id))
				.where(and(eq(tenants.accountId, accountId), inArray(leaseTenants.leaseId, ids)))
		),
		selectInChunks(leaseIds, (ids) =>
			db
				.select({ leaseId: leaseUnits.leaseId, unit: units })
				.from(leaseUnits)
				.innerJoin(units, eq(leaseUnits.unitId, units.id))
				.where(and(eq(leaseUnits.accountId, accountId), inArray(leaseUnits.leaseId, ids)))
		),
		selectInChunks(leaseIds, (ids) =>
			db
				.select()
				.from(rentChanges)
				.where(and(eq(rentChanges.accountId, accountId), inArray(rentChanges.leaseId, ids)))
		)
	]);
	const propertyIds = [...new Set(matchedUnits.map((unit) => unit.propertyId))];
	const matchedProperties = await selectInChunks(propertyIds, (ids) =>
		db
			.select()
			.from(properties)
			.where(and(eq(properties.accountId, accountId), inArray(properties.id, ids)))
	);
	// Ordered as SQLite's ORDER BY did (binary), across the groups.
	const binary = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
	const tenantRows = tenantLinks.sort(
		(a, b) =>
			binary(a.tenant.lastName, b.tenant.lastName) || binary(a.tenant.firstName, b.tenant.firstName)
	);
	const extraRows = extraLinks.sort((a, b) => binary(a.unit.name, b.unit.name));
	const unitById = new Map(matchedUnits.map((unit) => [unit.id, unit]));
	const propertyById = new Map(matchedProperties.map((property) => [property.id, property]));
	const changesByLease = groupByLease(changeRows);
	const tenantsByLease = groupByLease(tenantRows);
	const extrasByLease = groupByLease(extraRows);
	const date = today();

	return rows.flatMap((lease) => {
		const apartment = unitById.get(lease.unitId);
		const room = rooms.find((r) => r.id === lease.roomId);
		const unit =
			apartment && room ? { ...apartment, name: apartment.name + ' · ' + room.name } : apartment;
		const property = unit && propertyById.get(unit.propertyId);
		if (!unit || !property) return [];
		const history: RentHistoryEntry[] = changesByLease.get(lease.id) ?? [];
		const parties = mainFirst(
			(tenantsByLease.get(lease.id) ?? []).map(leaseParty),
			lease.mainTenantId,
			(party) => party.tenant.id
		);

		const current = rentOn(history, date) ??
			rentOn(history, lease.startDate) ?? {
				baseRent: lease.baseRent,
				parkingRent: lease.parkingRent,
				operatingCostPrepayment: lease.operatingCostPrepayment,
				heatingCostPrepayment: lease.heatingCostPrepayment
			};
		return [
			{
				...lease,
				unit,
				property,
				tenants: currentParties(lease, parties, date),
				parties,
				extraUnits: (extrasByLease.get(lease.id) ?? []).map((row) => row.unit),
				currentRent: {
					baseRent: current.baseRent,
					parkingRent: current.parkingRent,
					operatingCostPrepayment: current.operatingCostPrepayment,
					heatingCostPrepayment: current.heatingCostPrepayment
				},
				active: isActive(lease, date),
				upcoming: lease.startDate > date
			}
		];
	});
}

/** All leases of the account, newest start first. */
export async function listLeases(
	db: Database,
	accountId: string,
	filter: { unitId?: string; tenantId?: string } = {}
): Promise<LeaseSummary[]> {
	// The links a filter needs are read alongside the leases.
	const [allRows, extra, links] = await Promise.all([
		db.select().from(leases).where(eq(leases.accountId, accountId)).orderBy(desc(leases.startDate)),
		filter.unitId
			? db
					.select({ leaseId: leaseUnits.leaseId })
					.from(leaseUnits)
					.where(and(eq(leaseUnits.accountId, accountId), eq(leaseUnits.unitId, filter.unitId)))
			: undefined,
		filter.tenantId
			? db
					.select({ leaseId: leaseTenants.leaseId })
					.from(leaseTenants)
					.where(eq(leaseTenants.tenantId, filter.tenantId))
			: undefined
	]);
	let rows = allRows;
	if (extra) {
		const extraIds = new Set(extra.map((row) => row.leaseId));
		rows = rows.filter((row) => row.unitId === filter.unitId || extraIds.has(row.id));
	}
	if (links) {
		const ids = new Set(links.map((row) => row.leaseId));
		rows = rows.filter((row) => ids.has(row.id));
	}
	return decorate(db, accountId, rows);
}

/** One letter per current lease of the property, even when it includes extra units. */
export async function activePropertyLeases(
	db: Database,
	accountId: string,
	propertyId: string,
	day: IsoDate
) {
	const rows = await db
		.select({ lease: leases })
		.from(leases)
		.innerJoin(units, eq(units.id, leases.unitId))
		.where(
			and(
				eq(leases.accountId, accountId),
				eq(units.accountId, accountId),
				eq(units.propertyId, propertyId),
				lte(leases.startDate, day),
				or(isNull(leases.endDate), gte(leases.endDate, day))
			)
		)
		.orderBy(asc(units.name), asc(leases.id));
	return decorate(
		db,
		accountId,
		rows.map((row) => row.lease)
	);
}

export async function getLease(
	db: Database,
	accountId: string,
	leaseId: string
): Promise<LeaseSummary | undefined> {
	const rows = await db
		.select()
		.from(leases)
		.where(and(eq(leases.accountId, accountId), eq(leases.id, leaseId)));
	const [lease] = await decorate(db, accountId, rows);
	return lease;
}

export type LeaseError =
	| 'unknown-unit'
	| 'unknown-tenant'
	| 'archived'
	| 'missing'
	| 'start-after-changes'
	| 'parking-above-rent'
	| 'settled-property'
	| 'party-dates'
	| 'no-main-tenant'
	| 'overlap';

/** A refused lease; an overlap names the start of the other lease. */
export type LeaseRefusal =
	| {
			ok: false;
			reason: Exclude<LeaseError, 'overlap' | 'start-after-changes' | 'parking-above-rent'>;
	  }
	| { ok: false; reason: 'overlap' | 'start-after-changes'; date: IsoDate }
	| { ok: false; reason: 'parking-above-rent'; message: string };

/** Whether two terms share a day; an open end runs on indefinitely. */
export function termsOverlap(
	a: { startDate: IsoDate; endDate: IsoDate | null },
	b: { startDate: IsoDate; endDate: IsoDate | null }
): boolean {
	return a.startDate <= (b.endDate ?? '9999-12-31') && b.startDate <= (a.endDate ?? '9999-12-31');
}

/** Both kinds of occupancy matter for overlaps. Only the main unit receives the rent. */
export async function leaseTermsForUnits(db: Database, accountId: string, unitIds: string[]) {
	const term = { id: leases.id, startDate: leases.startDate, endDate: leases.endDate };
	const [main, extra] = await Promise.all([
		selectInChunks(unitIds, (ids) =>
			db
				.select({ ...term, unitId: leases.unitId, roomId: leases.roomId })
				.from(leases)
				.where(and(eq(leases.accountId, accountId), inArray(leases.unitId, ids)))
		),
		selectInChunks(unitIds, (ids) =>
			db
				.select({ ...term, unitId: leaseUnits.unitId })
				.from(leaseUnits)
				.innerJoin(leases, eq(leases.id, leaseUnits.leaseId))
				.where(and(eq(leaseUnits.accountId, accountId), inArray(leaseUnits.unitId, ids)))
		)
	]);
	return { main, extra };
}

/**
 * The start of another lease that holds one of the units (as main or extra unit) on a day of the
 * term: two leases of one unit at once would split its operating costs between them.
 */
export async function overlappingLease(
	db: Database,
	accountId: string,
	term: { unitIds: string[]; roomId?: string | null; startDate: IsoDate; endDate: IsoDate | null },
	exceptLeaseId?: string
): Promise<IsoDate | undefined> {
	const { main, extra } = await leaseTermsForUnits(db, accountId, [...new Set(term.unitIds)]);
	// Only two different rooms on the main unit can coexist. Extras are exclusive.
	const starts = [
		...main.filter(
			(row) =>
				!(term.roomId && row.unitId === term.unitIds[0] && row.roomId && row.roomId !== term.roomId)
		),
		...extra
	]
		.filter((lease) => lease.id !== exceptLeaseId && termsOverlap(lease, term))
		.map((lease) => lease.startDate);
	return starts.sort()[0];
}

/**
 * Batch statements that fail the whole batch when one of the leases, as the batch has written
 * it, overlaps another lease of one of its units: they copy the lease row onto its own primary
 * key, which the key refuses. overlappingLease before a batch is only a read, so two requests
 * (two tabs, owner and Mitverwalter at once) can both pass it; their batches run one after the
 * other, and the second one fails here. They go last in the batch, after the units are written.
 */
export function overlapGuards(
	db: Database,
	accountId: string,
	leaseIds: readonly string[]
): BatchItem<'sqlite'>[] {
	return chunkIds([...new Set(leaseIds)]).map((ids) =>
		db.insert(leases).select(
			db
				.select()
				.from(leases)
				.where(
					and(
						eq(leases.accountId, accountId),
						inArray(leases.id, ids),
						or(overlapsOtherLease(), invalidRoomLease())
					)
				)
		)
	);
}

/**
 * Runs a batch that ends with overlapGuards for one lease and the term it gets. When the batch
 * fails and another lease now holds one of the units on a day of the term (written by a request
 * that ran first), that lease's start comes back; any other error is thrown.
 */
export async function runOverlapGuarded(
	db: Database,
	accountId: string,
	lease: {
		id: string;
		unitIds: string[];
		roomId?: string | null;
		startDate: IsoDate;
		endDate: IsoDate | null;
	},
	statements: BatchItem<'sqlite'>[],
	exceptLeaseId?: string
): Promise<IsoDate | undefined> {
	try {
		await runBatch(db, [...statements, ...overlapGuards(db, accountId, [lease.id])]);
		return undefined;
	} catch (cause) {
		const overlap = await overlappingLease(db, accountId, lease, exceptLeaseId);
		if (overlap) return overlap;
		throw cause;
	}
}

/**
 * Whether the units and tenants exist in the account and none is archived (a unit counts as
 * archived with its property). What the lease already names stays allowed, so an edit of a lease
 * of a sold property or a moved-out tenant still saves.
 */
async function checkReferences(
	db: Database,
	accountId: string,
	input: LeaseInput,
	kept: { unitIds: string[]; tenantIds: string[] } = { unitIds: [], tenantIds: [] }
): Promise<
	Exclude<LeaseError, 'overlap' | 'start-after-changes' | 'parking-above-rent'> | undefined
> {
	// The form does not cap the number of ids, so they go in groups (D1 binds at most 100).
	const unitIds = [...new Set([input.unitId, ...input.extraUnitIds])];
	const unitRows = await selectInChunks(unitIds, (ids) =>
		db
			.select({ id: units.id, archivedAt: properties.archivedAt })
			.from(units)
			.innerJoin(properties, eq(properties.id, units.propertyId))
			.where(and(eq(units.accountId, accountId), inArray(units.id, ids)))
	);
	if (unitRows.length !== unitIds.length) return 'unknown-unit';
	if (input.roomId) {
		const [room] = await db
			.select()
			.from(unitRooms)
			.where(
				and(
					eq(unitRooms.accountId, accountId),
					eq(unitRooms.id, input.roomId),
					eq(unitRooms.unitId, input.unitId)
				)
			);
		if (
			!room ||
			input.startDate < room.startDate ||
			(room.endDate && (!input.endDate || input.endDate > room.endDate))
		)
			return 'unknown-unit';
	}
	const tenantIds = [...new Set(input.tenantIds)];
	const tenantRows = await selectInChunks(tenantIds, (ids) =>
		db
			.select({ id: tenants.id, archivedAt: tenants.archivedAt })
			.from(tenants)
			.where(and(eq(tenants.accountId, accountId), inArray(tenants.id, ids)))
	);
	if (tenantRows.length !== tenantIds.length) return 'unknown-tenant';
	const archived =
		unitRows.some((row) => row.archivedAt && !kept.unitIds.includes(row.id)) ||
		tenantRows.some((row) => row.archivedAt && !kept.tenantIds.includes(row.id));
	return archived ? 'archived' : undefined;
}

function validRoles(input: LeaseInput) {
	return (
		(!input.contactTenantId || input.tenantIds.includes(input.contactTenantId)) &&
		(!input.mainTenantIds ||
			(input.mainTenantIds.length > 0 &&
				input.mainTenantIds.every((id) => input.tenantIds.includes(id))))
	);
}

function leaseColumns(input: LeaseInput) {
	return {
		roomId: input.roomId ?? null,
		unitId: input.unitId,
		// Only legacy leases use the first tenant for addressing.
		mainTenantId: input.mainTenantIds ? null : (input.tenantIds[0] ?? null),
		startDate: input.startDate,
		endDate: input.endDate,
		kind: input.kind,
		rentModel: input.rentModel,
		operatingCostModel: input.operatingCostModel,
		heatingCostModel: input.heatingCostModel,
		baseRent: input.baseRent,
		parkingRent: input.parkingRent,
		operatingCostPrepayment: input.operatingCostPrepayment,
		heatingCostPrepayment: input.heatingCostPrepayment,
		securityDeposit: input.securityDeposit,
		persons: input.persons,
		rentDueDay: input.rentDueDay,
		ledgerStart: input.ledgerStart,
		indexBaseMonth: input.indexBaseMonth,
		indexBaseValue: input.indexBaseValue,
		indexBaseYear: input.indexBaseYear,
		indexThresholdPercent: input.indexThresholdPercent ?? null,
		terminatedAt: input.terminatedAt,
		terminatedBy: input.terminatedBy,
		letterLanguage: input.letterLanguage ?? 'de',
		notes: input.notes
	};
}

/**
 * The inserts that create new leases with their tenants, extra units, the initial rent, the first
 * persons row and the "Mietvertrag angelegt" audit line, as bulk inserts chunked for D1's
 * parameter limit. Every id is given or generated here, so a caller can put any number of leases
 * into one batch (the CSV import, the demo data; the end-to-end seed puts the lease's property,
 * unit and tenant in the same one). The references must already be checked against the account.
 */
export function newLeaseStatements(
	db: Database,
	context: AuditContext,
	entries: { id: string; input: LeaseInput }[]
): BatchItem<'sqlite'>[] {
	const { accountId } = context;
	const leaseRows = entries.map(({ id, input }) => ({ id, accountId, ...leaseColumns(input) }));
	const tenantRows = entries.flatMap(({ id, input }) =>
		[...new Set(input.tenantIds)].map((tenantId) => ({
			leaseId: id,
			tenantId,
			isMainTenant: input.mainTenantIds?.includes(tenantId) ?? null,
			isContact: input.contactTenantId === tenantId
		}))
	);
	const extraUnitRows = entries.flatMap(({ id, input }) =>
		[...new Set(input.extraUnitIds)]
			.filter((unitId) => unitId !== input.unitId)
			.map((unitId) => ({ accountId, leaseId: id, unitId }))
	);
	const rentChangeRows = entries.map(({ id, input }) => ({
		id: crypto.randomUUID(),
		accountId,
		leaseId: id,
		validFrom: input.startDate,
		baseRent: input.baseRent,
		parkingRent: input.parkingRent,
		operatingCostPrepayment: input.operatingCostPrepayment,
		heatingCostPrepayment: input.heatingCostPrepayment,
		reason: 'initial' as const,
		status: 'approved' as const,
		createdBy: context.userId
	}));
	const personsRows = entries.map(({ id, input }) => ({
		id: crypto.randomUUID(),
		accountId,
		leaseId: id,
		validFrom: input.startDate,
		persons: input.persons
	}));
	const auditRows = entries.map(({ id }) => ({
		id: crypto.randomUUID(),
		accountId,
		userId: context.userId,
		actorName: actorName(context.userId),
		entity: 'lease',
		entityId: id,
		action: 'create' as const,
		summary: 'Mietvertrag angelegt'
	}));
	return [
		...insertInChunks(db, leases, leaseRows),
		...insertInChunks(db, leaseTenants, tenantRows),
		...insertInChunks(db, leaseUnits, extraUnitRows),
		...insertInChunks(db, rentChanges, rentChangeRows),
		...insertInChunks(db, leasePersons, personsRows),
		...insertInChunks(db, auditLog, auditRows)
	];
}

/** The lease as the rent charges see it once `input` is stored, with its rent history. */
function chargeLeaseOf(
	id: string,
	input: LeaseInput,
	states: Map<string, GermanState | null>,
	changes: readonly RentHistoryEntry[]
): ChargeLease {
	return {
		id,
		startDate: input.startDate,
		endDate: input.endDate,
		ledgerStart: input.ledgerStart,
		rentDueDay: input.rentDueDay,
		state: states.get(input.unitId) ?? null,
		changes
	};
}

/** The initial rent of a lease about to be created, as its rent history. */
function initialHistory(input: LeaseInput): RentHistoryEntry[] {
	return [
		{
			validFrom: input.startDate,
			baseRent: input.baseRent,
			parkingRent: input.parkingRent,
			operatingCostPrepayment: input.operatingCostPrepayment,
			heatingCostPrepayment: input.heatingCostPrepayment,
			status: 'approved'
		}
	];
}

/**
 * The leases about to be created as the rent charges see them, so their charges go into the
 * batch that creates them. The units must already be checked against the account.
 */
export async function newChargeLeases(
	db: Database,
	accountId: string,
	entries: { id: string; input: LeaseInput }[],
	// A document import can create the unit in the same batch, before it exists for unitStates.
	pendingUnit?: { id: string; state: GermanState | null }
): Promise<ChargeLease[]> {
	const states = await unitStates(
		db,
		accountId,
		entries.map(({ input }) => input.unitId).filter((id) => id !== pendingUnit?.id)
	);
	if (pendingUnit) states.set(pendingUnit.id, pendingUnit.state);
	return entries.map(({ id, input }) => chargeLeaseOf(id, input, states, initialHistory(input)));
}

/**
 * Creates the lease with its tenants, extra units, the initial rent and persons, and its rent
 * charges up to this month, atomically. A non-zero opening balance (Anfangssaldo) is posted in
 * the same batch, due at the ledger start. `newTenants` are tenants typed into the lease form
 * who do not exist yet: they are created in the same batch and become parties next to
 * `input.tenantIds`, so a refused lease leaves no tenant behind. `newTenantFirst` preserves the
 * order for legacy forms without explicit roles.
 */
export async function createLease(
	db: Database,
	context: AuditContext,
	leaseInput: LeaseInput,
	openingBalance: number | null = null,
	newTenants: readonly TenantInput[] = [],
	newTenantFirst = false
): Promise<{ ok: true; id: string } | LeaseRefusal> {
	await assertQuota(db, context.accountId, 'leases');
	if (newTenants.length > 0) {
		await assertQuota(db, context.accountId, 'tenants', newTenants.length);
	}
	const reason = await checkReferences(db, context.accountId, leaseInput);
	if (reason) return { ok: false, reason };
	const created = newTenants.map((tenant) => ({ ...tenant, id: crypto.randomUUID() }));
	const createdIds = created.map((tenant) => tenant.id);
	// A role may refer to a name typed inline. Resolve it to the same id as the new party.
	const idsByValue = new Map(created.map((tenant) => [newTenantValue(tenant), tenant.id]));
	const resolve = (value: string) => idsByValue.get(value) ?? value;
	const input = {
		...leaseInput,
		mainTenantIds: leaseInput.mainTenantIds?.map(resolve),
		contactTenantId: leaseInput.contactTenantId ? resolve(leaseInput.contactTenantId) : null,
		tenantIds: newTenantFirst
			? [...createdIds, ...leaseInput.tenantIds]
			: [...leaseInput.tenantIds, ...createdIds]
	};
	if (!validRoles(input)) return { ok: false, reason: 'unknown-tenant' };
	const term = {
		roomId: input.roomId,
		unitIds: [input.unitId, ...input.extraUnitIds],
		startDate: input.startDate,
		endDate: input.endDate
	};
	const overlap = await overlappingLease(db, context.accountId, term);
	if (overlap) return { ok: false, reason: 'overlap', date: overlap };
	const id = crypto.randomUUID();
	const ledgerStart = input.ledgerStart ?? input.startDate;
	const charges = await chargeSyncStatements(
		db,
		context.accountId,
		await newChargeLeases(db, context.accountId, [{ id, input }]),
		{ otherCharges: openingBalance ? 1 : 0 }
	);
	const raced = await runOverlapGuarded(db, context.accountId, { id, ...term }, [
		...created.flatMap((tenant) => [
			db.insert(tenants).values({ ...tenant, accountId: context.accountId }),
			auditEntry(
				db,
				context,
				'tenant',
				tenant.id,
				'create',
				`Mieter ${personName(tenant)} angelegt`
			)
		]),
		...newLeaseStatements(db, context, [{ id, input }]),
		...(openingBalance
			? chargeStatements(db, context, crypto.randomUUID(), {
					leaseId: id,
					kind: 'adjustment',
					period: monthOf(ledgerStart),
					dueDate: ledgerStart,
					amount: openingBalance,
					note: 'Anfangssaldo'
				})
			: []),
		...charges.statements
	]);
	if (raced) return { ok: false, reason: 'overlap', date: raced };
	return { ok: true, id };
}

/**
 * Whether the new units leave a property for which an operating cost statement settled the lease:
 * the statement would then name a lease that has nothing in its property.
 */
async function leavesSettledProperty(
	db: Database,
	accountId: string,
	leaseId: string,
	input: LeaseInput
): Promise<boolean> {
	const settled = await db
		.selectDistinct({ propertyId: operatingCostStatements.propertyId })
		.from(statementResults)
		.innerJoin(
			operatingCostStatements,
			eq(operatingCostStatements.id, statementResults.statementId)
		)
		.where(and(eq(statementResults.accountId, accountId), eq(statementResults.leaseId, leaseId)));
	if (settled.length === 0) return false;
	const unitIds = [...new Set([input.unitId, ...input.extraUnitIds])];
	const unitRows = await selectInChunks(unitIds, (ids) =>
		db
			.select({ propertyId: units.propertyId })
			.from(units)
			.where(and(eq(units.accountId, accountId), inArray(units.id, ids)))
	);
	const kept = new Set(unitRows.map((row) => row.propertyId));
	return settled.some((row) => !kept.has(row.propertyId));
}

/**
 * Updates the lease, its tenants and extra units. The initial rent change and persons row follow
 * the new start date and initial values; later rows that carried an initial amount unchanged
 * follow it too (see laterRows). A start date on or after a later rent change or persons row is
 * refused ('start-after-changes'), since those rows would then come first or collide with the
 * initial ones. A new start, end, due day, ledger start or unit moves the rent charges, which are
 * synced in the same batch.
 */
export async function updateLease(
	db: Database,
	context: AuditContext,
	leaseId: string,
	input: LeaseInput
): Promise<{ ok: true } | LeaseRefusal> {
	const { accountId } = context;
	const existing = await getLease(db, accountId, leaseId);
	if (!existing) return { ok: false, reason: 'missing' };
	if ((input.roomId ?? null) !== existing.roomId) return { ok: false, reason: 'unknown-unit' };
	const reason = await checkReferences(db, accountId, input, {
		unitIds: [existing.unitId, ...existing.extraUnits.map((unit) => unit.id)],
		tenantIds: existing.parties.map((party) => party.tenant.id)
	});
	if (reason) return { ok: false, reason };
	if (await leavesSettledProperty(db, accountId, leaseId, input)) {
		return { ok: false, reason: 'settled-property' };
	}
	const term = {
		roomId: input.roomId,
		unitIds: [input.unitId, ...input.extraUnitIds],
		startDate: input.startDate,
		endDate: input.endDate
	};
	const overlap = await overlappingLease(db, accountId, term, leaseId);
	if (overlap) return { ok: false, reason: 'overlap', date: overlap };

	const [changes, personsRows] = await Promise.all([
		db
			.select()
			.from(rentChanges)
			.where(and(eq(rentChanges.accountId, accountId), eq(rentChanges.leaseId, leaseId))),
		db
			.select()
			.from(leasePersons)
			.where(and(eq(leasePersons.accountId, accountId), eq(leasePersons.leaseId, leaseId)))
	]);
	const initial = changes.find((change) => change.reason === 'initial');
	const blocking = [
		...changes
			.filter((change) => change.reason !== 'initial' && change.status === 'approved')
			.map((change) => change.validFrom),
		...personsRows.filter((row) => row.validFrom !== existing.startDate).map((row) => row.validFrom)
	]
		.filter((date) => date <= input.startDate)
		.sort();
	if (blocking.length > 0) return { ok: false, reason: 'start-after-changes', date: blocking[0] };

	const amounts = {
		baseRent: input.baseRent,
		parkingRent: input.parkingRent,
		operatingCostPrepayment: input.operatingCostPrepayment,
		heatingCostPrepayment: input.heatingCostPrepayment
	};
	const later = initial
		? laterRows(db, accountId, changes, input.startDate, initial, amounts, initial.id)
		: noLaterRows;
	if (later.conflict) return { ok: false, reason: 'parking-above-rent', message: later.conflict };
	const history = withLaterRows(changes, later).map((change) =>
		change.reason === 'initial' ? { ...change, validFrom: input.startDate, ...amounts } : change
	);
	const states = await unitStates(db, accountId, [input.unitId]);
	const charges = await chargeSyncStatements(db, accountId, [
		chargeLeaseOf(leaseId, input, states, history)
	]);
	const extraUnitIds = [...new Set(input.extraUnitIds)].filter((unitId) => unitId !== input.unitId);
	const tenantIds = [...new Set(input.tenantIds)];
	const tenantChange = await tenantChangeOf(
		db,
		accountId,
		existing.parties.map((party) => party.tenant),
		tenantIds
	);
	// The tenants who stay keep the days they joined and left.
	const keptIds = existing.parties
		.map((party) => party.tenant.id)
		.filter((id) => tenantIds.includes(id));
	const addedIds = tenantIds.filter((id) => !keptIds.includes(id));
	const kept = existing.parties.filter((party) => keptIds.includes(party.tenant.id));
	const parties = [
		...kept.map((party) => ({ ...party, tenantId: party.tenant.id })),
		...addedIds.map((tenantId) => ({ tenantId, joinedOn: null, leftOn: null }))
	];
	if (partiesProblem(input, parties)) return { ok: false, reason: 'party-dates' };
	if (!validRoles(input)) return { ok: false, reason: 'unknown-tenant' };
	const mainIds = input.mainTenantIds;
	if (
		mainIds &&
		partiesProblem(
			input,
			parties.filter((party) => mainIds.includes(party.tenantId))
		)
	) {
		return { ok: false, reason: 'no-main-tenant' };
	}
	// Release the unique contact before assigning a different one. Keep participation dates.
	const contact = input.contactTenantId;
	const roleChanges = [
		db
			.update(leaseTenants)
			.set({
				isMainTenant: mainIds ? inArray(leaseTenants.tenantId, mainIds) : null,
				isContact: false
			})
			.where(eq(leaseTenants.leaseId, leaseId)),
		...(contact
			? [
					db
						.update(leaseTenants)
						.set({ isContact: true })
						.where(and(eq(leaseTenants.leaseId, leaseId), eq(leaseTenants.tenantId, contact)))
				]
			: [])
	];
	const raced = await runOverlapGuarded(
		db,
		accountId,
		{ id: leaseId, ...term },
		[
			db
				.update(leases)
				.set(leaseColumns(input))
				.where(and(eq(leases.accountId, accountId), eq(leases.id, leaseId))),
			...chunkIds(
				existing.parties.map((party) => party.tenant.id).filter((id) => !tenantIds.includes(id))
			).map((ids) =>
				db
					.delete(leaseTenants)
					.where(and(eq(leaseTenants.leaseId, leaseId), inArray(leaseTenants.tenantId, ids)))
			),
			...insertInChunks(
				db,
				leaseTenants,
				addedIds.map((tenantId) => ({ leaseId, tenantId }))
			),
			...roleChanges,
			db.delete(leaseUnits).where(eq(leaseUnits.leaseId, leaseId)),
			...insertInChunks(
				db,
				leaseUnits,
				extraUnitIds.map((unitId) => ({ accountId, leaseId, unitId }))
			),
			db
				.update(rentChanges)
				.set({ validFrom: input.startDate, ...amounts })
				.where(
					and(
						eq(rentChanges.accountId, accountId),
						eq(rentChanges.leaseId, leaseId),
						eq(rentChanges.reason, 'initial')
					)
				),
			...later.statements,
			db
				.update(leasePersons)
				.set({ validFrom: input.startDate, persons: input.persons })
				.where(
					and(
						eq(leasePersons.accountId, accountId),
						eq(leasePersons.leaseId, leaseId),
						eq(leasePersons.validFrom, existing.startDate)
					)
				),
			auditEntry(
				db,
				context,
				'lease',
				leaseId,
				'update',
				updateSummary(existing, input, later, tenantChange)
			),
			...charges.statements
		],
		leaseId
	);
	if (raced) return { ok: false, reason: 'overlap', date: raced };
	return { ok: true };
}

type TenantChange = { added: string[]; removed: string[] };

/**
 * The names of the tenants an edit adds to and removes from the lease. The lease keeps only its
 * current tenants, so the log entry is where a change of tenants stays on record with its date.
 */
async function tenantChangeOf(
	db: Database,
	accountId: string,
	current: readonly Tenant[],
	tenantIds: readonly string[]
): Promise<TenantChange> {
	const addedIds = tenantIds.filter((id) => !current.some((tenant) => tenant.id === id));
	const addedRows = await selectInChunks(addedIds, (ids) =>
		db
			.select({
				companyName: tenants.companyName,
				firstName: tenants.firstName,
				lastName: tenants.lastName
			})
			.from(tenants)
			.where(and(eq(tenants.accountId, accountId), inArray(tenants.id, ids)))
	);
	return {
		added: addedRows.map(personName).sort(),
		removed: current.filter((tenant) => !tenantIds.includes(tenant.id)).map(personName)
	};
}

/**
 * "Mietvertrag geändert", naming the initial amounts, deposit, persons and the tenants who joined
 * or left when they changed.
 */
function updateSummary(
	existing: LeaseSummary,
	input: LeaseInput,
	later: LaterRows,
	tenantChange: TenantChange
): string {
	const changed: string[] = [];
	const before = leaseInputOf(existing);
	if (before.mainTenantIds?.sort().join(',') !== input.mainTenantIds?.slice().sort().join(',')) {
		changed.push('Hauptmieter geändert');
	}
	if ((before.contactTenantId ?? null) !== (input.contactTenantId ?? null)) {
		changed.push('Ansprechpartner geändert');
	}
	if (tenantChange.added.length > 0) {
		changed.push(`Mieter hinzugefügt: ${tenantChange.added.join(', ')}`);
	}
	if (tenantChange.removed.length > 0) {
		changed.push(`Mieter entfernt: ${tenantChange.removed.join(', ')}`);
	}
	if (existing.startDate !== input.startDate) {
		changed.push(`Beginn ${formatDate(input.startDate)}`);
	}
	if (existing.baseRent !== input.baseRent) {
		changed.push(`Kaltmiete bei Vertragsbeginn ${formatCents(input.baseRent)}`);
	}
	if (existing.parkingRent !== input.parkingRent) {
		changed.push(`davon Garage/Stellplatz ${formatCents(input.parkingRent)}`);
	}
	if (existing.operatingCostPrepayment !== input.operatingCostPrepayment) {
		changed.push(`Betriebskostenvorauszahlung ${formatCents(input.operatingCostPrepayment)}`);
	}
	if (existing.heatingCostPrepayment !== input.heatingCostPrepayment) {
		changed.push(`Heizkostenvorauszahlung ${formatCents(input.heatingCostPrepayment)}`);
	}
	if (existing.securityDeposit !== input.securityDeposit) {
		changed.push(`Kaution ${formatCents(input.securityDeposit)}`);
	}
	if (existing.persons !== input.persons) changed.push(`Personen bei Einzug ${input.persons}`);
	return changed.length === 0
		? 'Mietvertrag geändert'
		: `Mietvertrag geändert: ${changed.join(', ')}${laterRowsNote(later)}`;
}

/** The units of the account with their property, for selects; archived properties' only on request. */
export async function listUnitsWithProperty(
	db: Database,
	accountId: string,
	options: { archived?: boolean } = {}
) {
	return db
		.select({ unit: units, property: properties })
		.from(units)
		.innerJoin(properties, eq(units.propertyId, properties.id))
		.where(
			and(
				eq(units.accountId, accountId),
				options.archived ? undefined : isNull(properties.archivedAt)
			)
		)
		.orderBy(asc(properties.name), asc(units.name));
}

/** The lease's columns as a LeaseInput, so the edit form can change some fields and keep the rest. */
export function leaseInputOf(lease: LeaseSummary): LeaseInput {
	const mains = lease.parties.filter((p) => p.tenant.isMainTenant);
	const contact = lease.parties.find((p) => p.tenant.isContact);
	return {
		...(mains.length ? { mainTenantIds: mains.map((p) => p.tenant.id) } : {}),
		...(contact ? { contactTenantId: contact.tenant.id } : {}),
		unitId: lease.unitId,
		...(lease.roomId ? { roomId: lease.roomId } : {}),
		extraUnitIds: lease.extraUnits.map((unit) => unit.id),
		tenantIds: lease.parties.map((party) => party.tenant.id),
		startDate: lease.startDate,
		endDate: lease.endDate,
		kind: lease.kind,
		rentModel: lease.rentModel,
		operatingCostModel: lease.operatingCostModel,
		heatingCostModel: lease.heatingCostModel,
		baseRent: lease.baseRent,
		parkingRent: lease.parkingRent,
		operatingCostPrepayment: lease.operatingCostPrepayment,
		heatingCostPrepayment: lease.heatingCostPrepayment,
		securityDeposit: lease.securityDeposit,
		persons: lease.persons,
		rentDueDay: lease.rentDueDay,
		ledgerStart: lease.ledgerStart,
		indexBaseMonth: lease.indexBaseMonth,
		indexBaseValue: lease.indexBaseValue,
		indexBaseYear: lease.indexBaseYear,
		indexThresholdPercent: lease.indexThresholdPercent,
		terminatedAt: lease.terminatedAt,
		terminatedBy: lease.terminatedBy,
		letterLanguage: lease.letterLanguage,
		notes: lease.notes
	};
}

export type LeaseEndInput = {
	/** The day the notice was received. */
	terminatedAt: IsoDate;
	terminatedBy: TerminatedBy;
	endDate: IsoDate;
	/** An end before the legal notice period, agreed with the other party (Aufhebungsvertrag). */
	earlyEndAgreed?: boolean;
};

/**
 * Records the notice and the end date ("Vertrag beenden"). The rent charges are synced in the
 * same batch, so months after the end disappear from the ledger.
 */
export async function endLease(
	db: Database,
	context: AuditContext,
	leaseId: string,
	input: LeaseEndInput
): Promise<
	'ended' | 'missing' | 'before-start' | 'outside-room' | 'party-dates' | { overlap: IsoDate }
> {
	const existing = await getLease(db, context.accountId, leaseId);
	if (!existing) return 'missing';
	if (input.endDate < existing.startDate) return 'before-start';
	if (existing.roomId) {
		const [room] = await db
			.select()
			.from(unitRooms)
			.where(and(eq(unitRooms.id, existing.roomId), eq(unitRooms.accountId, context.accountId)));
		if (!room || (room.endDate && room.endDate < input.endDate)) return 'outside-room';
	}
	// A tenant leaving on or after the new end stays a party to it; one joining only after it
	// would never be one, so the end is refused until that is undone.
	const leavingLater = existing.parties.filter(
		(party) => party.leftOn && party.leftOn >= input.endDate
	);
	const parties = existing.parties.map((party) =>
		leavingLater.includes(party) ? { ...party, leftOn: null } : party
	);
	if (partiesProblem({ startDate: existing.startDate, endDate: input.endDate }, parties)) {
		return 'party-dates';
	}
	const term = {
		roomId: existing.roomId,
		unitIds: [existing.unitId, ...existing.extraUnits.map((unit) => unit.id)],
		startDate: existing.startDate,
		endDate: input.endDate
	};
	const overlap = await overlappingLease(db, context.accountId, term, leaseId);
	if (overlap) return { overlap };
	const raced = await runOverlapGuarded(
		db,
		context.accountId,
		{ id: leaseId, ...term },
		[
			db
				.update(leases)
				.set({
					terminatedAt: input.terminatedAt,
					terminatedBy: input.terminatedBy,
					endDate: input.endDate
				})
				.where(and(eq(leases.accountId, context.accountId), eq(leases.id, leaseId))),
			...chunkIds(leavingLater.map((party) => party.tenant.id)).map((ids) =>
				db
					.update(leaseTenants)
					.set({ leftOn: null })
					.where(and(eq(leaseTenants.leaseId, leaseId), inArray(leaseTenants.tenantId, ids)))
			),
			auditEntry(
				db,
				context,
				'lease',
				leaseId,
				'update',
				`Mietvertrag ${leaseLabel(existing)} zum ${formatDate(input.endDate)} beendet (Kündigung vom ${formatDate(input.terminatedAt)} ${terminatedByLabels[input.terminatedBy]}${input.earlyEndAgreed ? ', früheres Ende vereinbart' : ''})`
			),
			...(await leaseChargeStatements(db, context.accountId, leaseId, { endDate: input.endDate }))
		],
		leaseId
	);
	if (raced) return { overlap: raced };
	return 'ended';
}

export type LeasePersonsRow = typeof leasePersons.$inferSelect;

/** The persons history (Personenstand) of the lease, oldest first. */
export async function listLeasePersons(
	db: Database,
	accountId: string,
	leaseId: string
): Promise<LeasePersonsRow[]> {
	return db
		.select()
		.from(leasePersons)
		.where(and(eq(leasePersons.accountId, accountId), eq(leasePersons.leaseId, leaseId)))
		.orderBy(asc(leasePersons.validFrom));
}

export type LeasePersonsInput = { validFrom: IsoDate; persons: number; note: string | null };

/**
 * Adds a row "ab Datum" to the persons history. One row per date (unique index), and none
 * before the lease starts; both are refused with a reason instead of a database error.
 */
export async function addLeasePersons(
	db: Database,
	context: AuditContext,
	leaseId: string,
	input: LeasePersonsInput
): Promise<
	{ ok: true; id: string } | { ok: false; reason: 'missing' | 'duplicate' | 'before-start' }
> {
	await assertQuota(db, context.accountId, 'leasePersons');
	const { accountId } = context;
	const existing = await findLeaseRow(db, accountId, leaseId);
	if (!existing) return { ok: false, reason: 'missing' };
	if (input.validFrom < existing.startDate) return { ok: false, reason: 'before-start' };
	const rows = await listLeasePersons(db, accountId, leaseId);
	if (rows.some((row) => row.validFrom === input.validFrom)) {
		return { ok: false, reason: 'duplicate' };
	}
	const id = crypto.randomUUID();
	await runBatch(db, [
		db.insert(leasePersons).values({ id, accountId, leaseId, ...input }),
		auditEntry(
			db,
			context,
			'lease',
			leaseId,
			'update',
			`Personenstand ab ${formatDate(input.validFrom)}: ${input.persons} ${input.persons === 1 ? 'Person' : 'Personen'}`
		)
	]);
	return { ok: true, id };
}

/**
 * Changes a later row of the persons history; the first one moves with the lease (see
 * deleteLeasePersons). The same date rules as for a new row apply.
 */
export async function updateLeasePersons(
	db: Database,
	context: AuditContext,
	leaseId: string,
	rowId: string,
	input: LeasePersonsInput
): Promise<'updated' | 'initial' | 'missing' | 'duplicate' | 'before-start'> {
	const { accountId } = context;
	const existing = await findLeaseRow(db, accountId, leaseId);
	if (!existing) return 'missing';
	const rows = await listLeasePersons(db, accountId, leaseId);
	const row = rows.find((candidate) => candidate.id === rowId);
	if (!row) return 'missing';
	if (row.validFrom === existing.startDate) return 'initial';
	if (input.validFrom <= existing.startDate) return 'before-start';
	if (rows.some((other) => other.id !== rowId && other.validFrom === input.validFrom)) {
		return 'duplicate';
	}
	await runBatch(db, [
		db
			.update(leasePersons)
			.set(input)
			.where(and(eq(leasePersons.accountId, accountId), eq(leasePersons.id, rowId))),
		auditEntry(
			db,
			context,
			'lease',
			leaseId,
			'update',
			`Personenstand ab ${formatDate(input.validFrom)} geändert: ${input.persons} ${input.persons === 1 ? 'Person' : 'Personen'}`
		)
	]);
	return 'updated';
}

/**
 * Deletes a row of the persons history. The first row belongs to the lease itself (it carries
 * the initial value and moves with the start date), so it stays.
 */
export async function deleteLeasePersons(
	db: Database,
	context: AuditContext,
	leaseId: string,
	rowId: string
): Promise<'deleted' | 'initial' | 'missing'> {
	const { accountId } = context;
	const existing = await findLeaseRow(db, accountId, leaseId);
	if (!existing) return 'missing';
	const [row] = await db
		.select()
		.from(leasePersons)
		.where(
			and(
				eq(leasePersons.accountId, accountId),
				eq(leasePersons.leaseId, leaseId),
				eq(leasePersons.id, rowId)
			)
		);
	if (!row) return 'missing';
	if (row.validFrom === existing.startDate) return 'initial';
	await runBatch(db, [
		db
			.delete(leasePersons)
			.where(and(eq(leasePersons.accountId, accountId), eq(leasePersons.id, rowId))),
		auditEntry(
			db,
			context,
			'lease',
			leaseId,
			'update',
			`Personenstand ab ${formatDate(row.validFrom)} entfernt`
		)
	]);
	return 'deleted';
}

// The parties to the lease over time: a tenant who joins it after its start (a Nachtrag) or leaves
// it before its end stays on the lease with the day, so who was a party on an earlier date can be
// told. Removing a tenant in the lease form is for a tenant entered by mistake.

export type LeasePartyInput = { joinedOn: IsoDate | null; leftOn: IsoDate | null };

export type LeasePartyRefusal =
	| 'missing'
	| 'unknown-tenant'
	| 'archived'
	| 'already-party'
	| 'too-many'
	| 'joined-outside'
	| 'left-outside'
	| 'left-before-joined'
	| 'no-party'
	| 'no-main-tenant';

/**
 * Why the parties' days do not fit the term: a day outside it, a tenant leaving before joining,
 * or a day of the term without a party (a gap opens only at the start or the day after someone
 * left). Undefined when they fit.
 */
function partiesProblem(
	lease: { startDate: IsoDate; endDate: IsoDate | null },
	parties: readonly Omit<LeaseParty, 'tenant'>[]
):
	| Exclude<
			LeasePartyRefusal,
			'missing' | 'unknown-tenant' | 'archived' | 'already-party' | 'too-many'
	  >
	| undefined {
	const end = lease.endDate ?? '9999-12-31';
	for (const party of parties) {
		if (party.joinedOn && (party.joinedOn <= lease.startDate || party.joinedOn > end)) {
			return 'joined-outside';
		}
		if (party.leftOn && (party.leftOn < lease.startDate || party.leftOn >= end)) {
			return 'left-outside';
		}
		if (party.joinedOn && party.leftOn && party.leftOn < party.joinedOn) {
			return 'left-before-joined';
		}
	}
	// The form asks for a tenant; a lease without any (an import, a test) has no days to check.
	if (parties.length === 0) return undefined;
	const days = [
		lease.startDate,
		...parties.flatMap((party) => (party.leftOn ? [addDays(party.leftOn, 1)] : []))
	].filter((day) => day <= end);
	if (days.some((day) => !parties.some((party) => isPartyOn(party, day)))) return 'no-party';
	return undefined;
}

/** As many tenants as the lease form takes (MAX_LEASE_IDS). */
const MAX_LEASE_PARTIES = 50;

/** Adds a tenant to the lease from a day after its start on (a Nachtrag), or from its start. */
export async function addLeaseParty(
	db: Database,
	context: AuditContext,
	leaseId: string,
	tenantId: string,
	joinedOn: IsoDate | null
): Promise<{ ok: true } | { ok: false; reason: LeasePartyRefusal }> {
	const lease = await getLease(db, context.accountId, leaseId);
	if (!lease) return { ok: false, reason: 'missing' };
	if (lease.parties.length >= MAX_LEASE_PARTIES) return { ok: false, reason: 'too-many' };
	if (lease.parties.some((party) => party.tenant.id === tenantId)) {
		return { ok: false, reason: 'already-party' };
	}
	const [tenant] = await db
		.select()
		.from(tenants)
		.where(and(eq(tenants.accountId, context.accountId), eq(tenants.id, tenantId)));
	if (!tenant) return { ok: false, reason: 'unknown-tenant' };
	if (tenant.archivedAt) return { ok: false, reason: 'archived' };
	const added = { joinedOn, leftOn: null };
	const problem = partiesProblem(lease, [...lease.parties, added]);
	if (problem) return { ok: false, reason: problem };
	await runBatch(db, [
		db.insert(leaseTenants).values({
			leaseId,
			tenantId,
			joinedOn,
			// A later entrant needs an explicit appointment in the lease form.
			isMainTenant: lease.parties.some((p) => p.tenant.isMainTenant) ? false : null
		}),
		auditEntry(
			db,
			context,
			'lease',
			leaseId,
			'update',
			joinedOn
				? `${personName(tenant)} ab ${formatDate(joinedOn)} in den Mietvertrag eingetreten`
				: `${personName(tenant)} als Mieter hinzugefügt`
		)
	]);
	return { ok: true };
}

/** Sets the days a tenant of the lease joined and left it; null for its start and its end. */
export async function updateLeaseParty(
	db: Database,
	context: AuditContext,
	leaseId: string,
	tenantId: string,
	input: LeasePartyInput
): Promise<{ ok: true } | { ok: false; reason: LeasePartyRefusal }> {
	const lease = await getLease(db, context.accountId, leaseId);
	if (!lease) return { ok: false, reason: 'missing' };
	const party = lease.parties.find((other) => other.tenant.id === tenantId);
	if (!party) return { ok: false, reason: 'missing' };
	const parties = lease.parties.map((other) => (other === party ? { ...other, ...input } : other));
	const problem = partiesProblem(lease, parties);
	if (problem) return { ok: false, reason: problem };
	const mains = parties.filter((p) => p.tenant.isMainTenant);
	if (mains.length && partiesProblem(lease, mains)) {
		return { ok: false, reason: 'no-main-tenant' };
	}
	const changes: string[] = [];
	if (input.joinedOn !== party.joinedOn) {
		changes.push(
			input.joinedOn ? `eingetreten am ${formatDate(input.joinedOn)}` : 'Mieter seit Vertragsbeginn'
		);
	}
	if (input.leftOn !== party.leftOn) {
		changes.push(
			input.leftOn ? `ausgetreten zum ${formatDate(input.leftOn)}` : 'Mieter bis Vertragsende'
		);
	}
	if (changes.length === 0) return { ok: true };
	await runBatch(db, [
		db
			.update(leaseTenants)
			.set(input)
			.where(and(eq(leaseTenants.leaseId, leaseId), eq(leaseTenants.tenantId, tenantId))),
		auditEntry(
			db,
			context,
			'lease',
			leaseId,
			'update',
			`${personName(party.tenant)}: ${changes.join(', ')}`
		)
	]);
	return { ok: true };
}
