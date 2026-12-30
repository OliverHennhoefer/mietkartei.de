import { leaseParty, partyColumns } from './lease-parties';
import { and, asc, eq, gte, inArray, isNull, lte, or } from 'drizzle-orm';
import type { IsoDate } from '../dates';
import { mainFirst } from '../domain/addressee';
import { isPartyOn } from '../domain/lease-parties';
import type { Database } from './db';
import {
	leaseTenants,
	leaseUnits,
	leases,
	properties,
	taxSelfUse,
	tenants,
	units
} from './db/schema';
import type { PropertyInput, UnitInput } from '../validation';
import type { AuditContext } from './audit';
import { auditEntry } from './audit';
import { runBatch, selectInChunks } from './db/batch';
import { listRooms, validRoomAreas } from './rooms';
import { assertQuota } from './quotas';

// All queries take the account explicitly, so data of one account can never leak into another.
// Changes write their audit line in the same batch as the change itself.

export type Property = typeof properties.$inferSelect;
export type Unit = typeof units.$inferSelect;
export type Tenant = typeof tenants.$inferSelect;

/** Archived properties only with `archived: true`, e.g. for filters over past records. */
export async function listProperties(
	db: Database,
	accountId: string,
	options: { archived?: boolean } = {}
) {
	return db
		.select()
		.from(properties)
		.where(
			and(
				eq(properties.accountId, accountId),
				options.archived ? undefined : isNull(properties.archivedAt)
			)
		)
		.orderBy(asc(properties.name), asc(properties.createdAt));
}

export async function getProperty(db: Database, accountId: string, propertyId: string) {
	const [property] = await db
		.select()
		.from(properties)
		.where(and(eq(properties.accountId, accountId), eq(properties.id, propertyId)));
	return property;
}

export async function listUnits(db: Database, accountId: string, propertyId: string) {
	return db
		.select()
		.from(units)
		.where(and(eq(units.accountId, accountId), eq(units.propertyId, propertyId)))
		.orderBy(asc(units.name), asc(units.createdAt));
}

function propertyLabel(property: { name: string }): string {
	return `Objekt ${property.name}`;
}

function unitLabel(unit: { name: string }, property: { name: string }): string {
	return `Einheit ${unit.name} in ${property.name}`;
}

/** Creates the property and its audit line atomically; returns the new id. */
export async function addProperty(
	db: Database,
	context: AuditContext,
	input: PropertyInput
): Promise<{ id: string }> {
	await assertQuota(db, context.accountId, 'properties');
	const id = crypto.randomUUID();
	await runBatch(db, [
		db.insert(properties).values({ ...input, id, accountId: context.accountId }),
		auditEntry(db, context, 'property', id, 'create', `${propertyLabel(input)} angelegt`)
	]);
	return { id };
}

/**
 * Sets the given fields of the property, audited with `summary` of its name; false when it does
 * not exist in this account.
 */
export async function setPropertyFields(
	db: Database,
	context: AuditContext,
	propertyId: string,
	fields: Partial<typeof properties.$inferInsert>,
	summary: (name: string) => string
): Promise<boolean> {
	const where = and(eq(properties.accountId, context.accountId), eq(properties.id, propertyId));
	const [property] = await db.select({ name: properties.name }).from(properties).where(where);
	if (!property) return false;
	await runBatch(db, [
		db.update(properties).set(fields).where(where),
		auditEntry(db, context, 'property', propertyId, 'update', summary(property.name))
	]);
	return true;
}

/** Updates every field of the property; false when it does not exist in this account. */
export async function updateProperty(
	db: Database,
	context: AuditContext,
	propertyId: string,
	input: PropertyInput
): Promise<boolean> {
	return setPropertyFields(
		db,
		context,
		propertyId,
		input,
		() => `${propertyLabel(input)} geändert`
	);
}

export async function getUnit(
	db: Database,
	accountId: string,
	unitId: string
): Promise<Unit | undefined> {
	const [unit] = await db
		.select()
		.from(units)
		.where(and(eq(units.accountId, accountId), eq(units.id, unitId)));
	return unit;
}

/** Creates the unit and its audit line atomically; undefined when the property is not in this account. */
export async function addUnit(
	db: Database,
	context: AuditContext,
	propertyId: string,
	input: UnitInput
): Promise<{ id: string } | undefined> {
	await assertQuota(db, context.accountId, 'units');
	const property = await getProperty(db, context.accountId, propertyId);
	if (!property) return undefined;
	const id = crypto.randomUUID();
	await runBatch(db, [
		db.insert(units).values({ ...input, id, accountId: context.accountId, propertyId }),
		auditEntry(db, context, 'unit', id, 'create', `${unitLabel(input, property)} angelegt`)
	]);
	return { id };
}

/** Updates the unit's fields (never its property); false when it does not exist in this account. */
export async function updateUnit(
	db: Database,
	context: AuditContext,
	unitId: string,
	input: UnitInput
): Promise<boolean> {
	const { accountId } = context;
	const existing = await getUnit(db, accountId, unitId);
	if (!existing) return false;
	const rooms = await listRooms(db, accountId, unitId);
	if (rooms.length && (input.kind !== 'apartment' || !validRoomAreas(input.floorArea, rooms)))
		return false;
	const property = await getProperty(db, accountId, existing.propertyId);
	if (!property) return false;
	await runBatch(db, [
		db
			.update(units)
			.set(input)
			.where(and(eq(units.accountId, accountId), eq(units.id, unitId))),
		auditEntry(db, context, 'unit', unitId, 'update', `${unitLabel(input, property)} geändert`)
	]);
	return true;
}

/**
 * The tenants of each lease on the date, by name with the legacy main tenant first.
 * One query per 90 leases.
 */
async function tenantsOfLeases(
	db: Database,
	accountId: string,
	leaseIds: string[],
	date: string
): Promise<Map<string, Tenant[]>> {
	const rows = await selectInChunks(leaseIds, (ids) =>
		db
			.select({
				leaseId: leaseTenants.leaseId,
				mainTenantId: leases.mainTenantId,
				...partyColumns
			})
			.from(leaseTenants)
			.innerJoin(tenants, eq(leaseTenants.tenantId, tenants.id))
			.innerJoin(leases, eq(leaseTenants.leaseId, leases.id))
			.where(and(eq(tenants.accountId, accountId), inArray(leaseTenants.leaseId, ids)))
			.orderBy(asc(tenants.lastName), asc(tenants.firstName))
	);
	const byLease = new Map<string, Tenant[]>(leaseIds.map((id) => [id, []]));
	// The parties on the day: a co-tenant who left no longer occupies the unit.
	for (const row of rows)
		if (isPartyOn(row, date)) byLease.get(row.leaseId)?.push(leaseParty(row).tenant);
	const mainTenantIds = new Map(rows.map((row) => [row.leaseId, row.mainTenantId]));
	for (const [leaseId, parties] of byLease) {
		const mainTenantId = mainTenantIds.get(leaseId) ?? null;
		byLease.set(
			leaseId,
			mainFirst(parties, mainTenantId, (tenant) => tenant.id)
		);
	}
	return byLease;
}

/** A lease active on the given date that occupies a unit, with its tenants. */
export type Occupancy = {
	roomId?: string;
	roomName?: string;
	leaseId: string;
	startDate: string;
	endDate: string | null;
	/** Whether the unit is the lease's main unit (false: rented along with it, e.g. a parking space). */
	main: boolean;
	tenants: Tenant[];
};

export type UnitWithOccupancy = Unit & { occupancies: Occupancy[]; selfUsed: boolean };

/** Self-use periods intersecting the requested days, optionally for just one unit. */
export function listSelfUse(
	db: Database,
	accountId: string,
	{ from, through, unitId }: { from: IsoDate; through?: IsoDate; unitId?: string }
) {
	return db
		.select({
			unitId: taxSelfUse.unitId,
			startDate: taxSelfUse.startDate,
			endDate: taxSelfUse.endDate
		})
		.from(taxSelfUse)
		.where(
			and(
				eq(taxSelfUse.accountId, accountId),
				unitId ? eq(taxSelfUse.unitId, unitId) : undefined,
				through ? lte(taxSelfUse.startDate, through) : undefined,
				or(isNull(taxSelfUse.endDate), gte(taxSelfUse.endDate, from))
			)
		);
}

/** Units of the account with an active self-use period on the date. */
export async function activeSelfUseUnitIds(db: Database, accountId: string, date: IsoDate) {
	const rows = await listSelfUse(db, accountId, { from: date, through: date });
	return new Set(rows.map((row) => row.unitId));
}

/** Leases of the account that run on the date. */
function activeLeases(db: Database, accountId: string, date: string) {
	return db
		.select({
			id: leases.id,
			roomId: leases.roomId,
			unitId: leases.unitId,
			startDate: leases.startDate,
			endDate: leases.endDate
		})
		.from(leases)
		.where(
			and(
				eq(leases.accountId, accountId),
				lte(leases.startDate, date),
				or(isNull(leases.endDate), gte(leases.endDate, date))
			)
		);
}

/** Every extra unit (lease_units row) of the account. */
function leaseUnitRows(db: Database, accountId: string) {
	return db
		.select({ leaseId: leaseUnits.leaseId, unitId: leaseUnits.unitId })
		.from(leaseUnits)
		.where(eq(leaseUnits.accountId, accountId));
}

/**
 * The units of the property with the leases occupying each one on the date (as main unit or as
 * extra unit) and their tenants.
 */
export async function unitsWithOccupancy(
	db: Database,
	accountId: string,
	propertyId: string,
	date: string
): Promise<UnitWithOccupancy[]> {
	const [rooms, ownUnits, active, extraRows, selfUsed] = await Promise.all([
		listRooms(db, accountId),
		listUnits(db, accountId, propertyId),
		activeLeases(db, accountId, date),
		leaseUnitRows(db, accountId),
		activeSelfUseUnitIds(db, accountId, date)
	]);
	const unitIds = new Set(ownUnits.map((unit) => unit.id));
	const activeById = new Map(active.map((lease) => [lease.id, lease]));
	const placed = [
		...active.map((lease) => ({ unitId: lease.unitId, lease, main: true })),
		...extraRows.flatMap((row) => {
			const lease = activeById.get(row.leaseId);
			return lease ? [{ unitId: row.unitId, lease, main: false }] : [];
		})
	]
		.filter((entry) => unitIds.has(entry.unitId))
		.sort((a, b) => a.lease.startDate.localeCompare(b.lease.startDate));
	const tenantsOf = await tenantsOfLeases(
		db,
		accountId,
		[...new Set(placed.map((entry) => entry.lease.id))],
		date
	);

	// A later lease can overlap recorded self-use. As in propertyOverview, the lease takes priority.
	const byUnit = Map.groupBy(placed, (entry) => entry.unitId);
	return ownUnits.map((unit) => ({
		...unit,
		selfUsed: !byUnit.has(unit.id) && selfUsed.has(unit.id),
		occupancies: (byUnit.get(unit.id) ?? []).map(({ lease, main }) => ({
			leaseId: lease.id,
			...(main && lease.roomId
				? { roomId: lease.roomId, roomName: rooms.find((r) => r.id === lease.roomId)?.name }
				: {}),
			startDate: lease.startDate,
			endDate: lease.endDate,
			main,
			tenants: tenantsOf.get(lease.id) ?? []
		}))
	}));
}

export type PropertyOverview = Property & {
	unitCount: number;
	/** Leases running on the date whose main unit is in the property. */
	activeLeases: number;
	/** Units neither a running lease nor an active self-use period occupies. */
	vacantUnits: number;
	/** Units with an active self-use period and no running lease on the date. */
	selfUsedUnits: number;
};

/** Every property of the account with its unit, lease, vacancy and self-use counts on the date. */
export async function propertyOverview(
	db: Database,
	accountId: string,
	date: string
): Promise<PropertyOverview[]> {
	const [rows, allUnits, active, extraRows, selfUsed] = await Promise.all([
		listProperties(db, accountId, { archived: true }),
		db
			.select({ id: units.id, propertyId: units.propertyId })
			.from(units)
			.where(eq(units.accountId, accountId)),
		activeLeases(db, accountId, date),
		leaseUnitRows(db, accountId),
		activeSelfUseUnitIds(db, accountId, date)
	]);
	const activeIds = new Set(active.map((lease) => lease.id));
	const occupied = new Set<string>(active.map((lease) => lease.unitId));
	for (const row of extraRows) if (activeIds.has(row.leaseId)) occupied.add(row.unitId);
	const propertyOfUnit = new Map(allUnits.map((unit) => [unit.id, unit.propertyId]));

	return rows.map((property) => {
		const ownUnits = allUnits.filter((unit) => unit.propertyId === property.id);
		return {
			...property,
			unitCount: ownUnits.length,
			activeLeases: active.filter((lease) => propertyOfUnit.get(lease.unitId) === property.id)
				.length,
			vacantUnits: ownUnits.filter((unit) => !occupied.has(unit.id) && !selfUsed.has(unit.id))
				.length,
			selfUsedUnits: ownUnits.filter((unit) => !occupied.has(unit.id) && selfUsed.has(unit.id))
				.length
		};
	});
}
