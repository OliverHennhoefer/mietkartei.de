import { and, asc, desc, eq, inArray, notExists } from 'drizzle-orm';
import { nameKey, type CoOwnerInput, type ShareInput } from '../forms/ownership';
import { FULL_SHARE, sharesInYear, type OwnershipShare } from '../domain/ownership';
import { auditEntry, type AuditContext } from './audit';
import type { Database } from './db';
import { insertInChunks, runBatch } from './db/batch';
import { coOwners, properties, propertyShares } from './db/schema';
import { getProperty } from './properties';
import { assertQuota } from './quotas';

/** Only the fields needed to allocate amounts. Private profile details stay on the owner page. */
export async function ownershipHistory(
	db: Database,
	accountId: string,
	propertyId?: string
): Promise<OwnershipShare[]> {
	return db
		.select({
			propertyId: propertyShares.propertyId,
			fromYear: propertyShares.fromYear,
			coOwnerId: propertyShares.coOwnerId,
			name: coOwners.name,
			basisPoints: propertyShares.basisPoints
		})
		.from(propertyShares)
		.innerJoin(coOwners, eq(coOwners.id, propertyShares.coOwnerId))
		.where(
			and(
				eq(propertyShares.accountId, accountId),
				eq(coOwners.accountId, accountId),
				propertyId === undefined ? undefined : eq(propertyShares.propertyId, propertyId)
			)
		)
		.orderBy(desc(propertyShares.fromYear), asc(propertyShares.position));
}

export async function ownershipHistoryForProperties(
	db: Database,
	accountId: string,
	propertyIds: readonly string[]
): Promise<OwnershipShare[]> {
	if (propertyIds.length === 0) return [];
	return db
		.select({
			propertyId: propertyShares.propertyId,
			fromYear: propertyShares.fromYear,
			coOwnerId: propertyShares.coOwnerId,
			name: coOwners.name,
			basisPoints: propertyShares.basisPoints
		})
		.from(propertyShares)
		.innerJoin(coOwners, eq(coOwners.id, propertyShares.coOwnerId))
		.where(
			and(
				eq(propertyShares.accountId, accountId),
				eq(coOwners.accountId, accountId),
				inArray(propertyShares.propertyId, propertyIds)
			)
		)
		.orderBy(desc(propertyShares.fromYear), asc(propertyShares.position));
}

export async function listCoOwners(db: Database, accountId: string) {
	return db
		.select()
		.from(coOwners)
		.where(eq(coOwners.accountId, accountId))
		.orderBy(asc(coOwners.name));
}

function profileNames(db: Database, accountId: string) {
	return db
		.select({ id: coOwners.id, name: coOwners.name })
		.from(coOwners)
		.where(eq(coOwners.accountId, accountId))
		.orderBy(asc(coOwners.name));
}

/** Only the profile open for editing needs its bank and tax details. */
export async function getCoOwner(db: Database, accountId: string, id: string) {
	const [profile] = await db
		.select({
			id: coOwners.id,
			name: coOwners.name,
			iban: coOwners.iban,
			taxNumber: coOwners.taxNumber,
			datevAdvisorNumber: coOwners.datevAdvisorNumber,
			datevClientNumber: coOwners.datevClientNumber
		})
		.from(coOwners)
		.where(and(eq(coOwners.accountId, accountId), eq(coOwners.id, id)));
	return profile ?? null;
}

export type CoOwnerProfile = NonNullable<Awaited<ReturnType<typeof getCoOwner>>>;

/** Each property changes hands independently. Select its whole distribution before grouping by owner. */
export async function coOwnerOverview(db: Database, accountId: string, year: number) {
	const [profiles, history, buildings] = await Promise.all([
		profileNames(db, accountId),
		ownershipHistory(db, accountId),
		db
			.select({ id: properties.id, name: properties.name, archivedAt: properties.archivedAt })
			.from(properties)
			.where(eq(properties.accountId, accountId))
			.orderBy(asc(properties.name), asc(properties.createdAt))
	]);
	const used = new Set(history.map((row) => row.coOwnerId));
	const byProperty = Map.groupBy(history, (row) => row.propertyId);
	const shares = buildings.flatMap(({ id, name, archivedAt }) =>
		sharesInYear(byProperty.get(id) ?? [], year).map(({ coOwnerId, basisPoints, fromYear }) => ({
			coOwnerId,
			propertyId: id,
			name,
			archived: !!archivedAt,
			basisPoints,
			fromYear
		}))
	);
	const byOwner = Map.groupBy(shares, (row) => row.coOwnerId);
	return profiles.map((profile) => ({
		...profile,
		used: used.has(profile.id),
		shares: byOwner.get(profile.id) ?? []
	}));
}

function change(accountId: string, propertyId: string, year: number) {
	return and(
		eq(propertyShares.accountId, accountId),
		eq(propertyShares.propertyId, propertyId),
		eq(propertyShares.fromYear, year)
	);
}

/** Replace just this change. A later change and every earlier year keep their shares. */
export async function saveShares(
	db: Database,
	context: AuditContext,
	propertyId: string,
	year: number,
	shares: ShareInput[]
) {
	const { accountId } = context;
	const property = await getProperty(db, accountId, propertyId);
	if (!property) return 'missing';
	if (
		!Number.isInteger(year) ||
		year < 1900 ||
		year > 9999 ||
		shares.some((row) => !Number.isInteger(row.basisPoints) || row.basisPoints <= 0) ||
		shares.reduce((sum, row) => sum + row.basisPoints, 0) !== FULL_SHARE
	)
		return 'invalid';
	const where = change(accountId, propertyId, year);
	const [profiles, previous] = await Promise.all([
		profileNames(db, accountId),
		db.select({ id: propertyShares.id }).from(propertyShares).where(where)
	]);
	const ids = new Set(profiles.map((profile) => profile.id));
	const names = new Set(profiles.map((profile) => nameKey(profile.name)));
	const added: (typeof coOwners.$inferInsert)[] = [];
	const rows: (typeof propertyShares.$inferInsert)[] = [];
	for (const [position, share] of shares.entries()) {
		let { coOwnerId } = share;
		if (coOwnerId) {
			if (!ids.delete(coOwnerId)) return 'invalid';
		} else {
			const key = nameKey(share.name);
			if (!key || names.has(key)) return 'duplicate';
			names.add(key);
			coOwnerId = crypto.randomUUID();
			added.push({ id: coOwnerId, accountId, name: share.name });
		}
		rows.push({
			accountId,
			propertyId,
			fromYear: year,
			position,
			coOwnerId,
			basisPoints: share.basisPoints
		});
	}
	if (added.length) await assertQuota(db, accountId, 'coOwners', added.length);
	if (rows.length > previous.length)
		await assertQuota(db, accountId, 'propertyShares', rows.length - previous.length);
	await runBatch(db, [
		...insertInChunks(db, coOwners, added),
		db.delete(propertyShares).where(where),
		...insertInChunks(db, propertyShares, rows),
		auditEntry(
			db,
			context,
			'property',
			propertyId,
			'update',
			`Eigentumsanteile für Objekt ${property.name} ab ${year} gespeichert`
		)
	]);
	return 'saved';
}

export async function removeShares(
	db: Database,
	context: AuditContext,
	propertyId: string,
	year: number
) {
	const where = change(context.accountId, propertyId, year);
	const [existing] = await db
		.select({ id: propertyShares.id })
		.from(propertyShares)
		.where(where)
		.limit(1);
	if (!existing) return false;
	await runBatch(db, [
		db.delete(propertyShares).where(where),
		auditEntry(
			db,
			context,
			'property',
			propertyId,
			'update',
			`Verteilung der Eigentumsanteile ab ${year} entfernt`
		)
	]);
	return true;
}

/** A new profile has no shares until assigned on a property's ownership page. */
export async function saveCoOwner(
	db: Database,
	context: AuditContext,
	id: string | null,
	input: CoOwnerInput
) {
	const { accountId } = context;
	const profiles = await profileNames(db, accountId);
	if (id !== null && !profiles.some((profile) => profile.id === id)) return 'missing';
	if (
		profiles.some((profile) => profile.id !== id && nameKey(profile.name) === nameKey(input.name))
	)
		return 'duplicate';
	const { advisorNumber, clientNumber, ...fields } = input;
	const values = { ...fields, datevAdvisorNumber: advisorNumber, datevClientNumber: clientNumber };
	if (id === null) {
		await assertQuota(db, accountId, 'coOwners');
		const profileId = crypto.randomUUID();
		await runBatch(db, [
			db.insert(coOwners).values({ ...values, id: profileId, accountId }),
			auditEntry(db, context, 'co_owner', profileId, 'create', 'Eigentümerprofil angelegt')
		]);
		return { id: profileId };
	}
	await runBatch(db, [
		db
			.update(coOwners)
			.set(values)
			.where(and(eq(coOwners.id, id), eq(coOwners.accountId, accountId))),
		auditEntry(db, context, 'co_owner', id, 'update', 'Eigentümerprofil geändert')
	]);
	return { id };
}

/** A profile is unused only when no property references it, including earlier years. */
function unusedCoOwner(db: Database, accountId: string) {
	return and(
		eq(coOwners.accountId, accountId),
		notExists(
			db
				.select({ id: propertyShares.id })
				.from(propertyShares)
				.where(eq(propertyShares.coOwnerId, coOwners.id))
		)
	);
}

export async function listUnusedCoOwners(db: Database, accountId: string) {
	return db
		.select({ id: coOwners.id, name: coOwners.name })
		.from(coOwners)
		.where(unusedCoOwner(db, accountId))
		.orderBy(asc(coOwners.name));
}

export async function deleteCoOwner(db: Database, context: AuditContext, id: string) {
	const where = and(eq(coOwners.id, id), unusedCoOwner(db, context.accountId));
	const [profile] = await db.select({ id: coOwners.id }).from(coOwners).where(where);
	if (!profile) return false;
	await runBatch(db, [
		db.delete(coOwners).where(where),
		auditEntry(db, context, 'co_owner', id, 'delete', 'Ungenutztes Eigentümerprofil gelöscht')
	]);
	return true;
}
