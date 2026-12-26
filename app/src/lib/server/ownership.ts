import { and, asc, desc, eq, notExists } from 'drizzle-orm';
import { nameKey, type CoOwnerInput, type ShareInput } from '../forms/ownership';
import { FULL_SHARE, type OwnershipShare } from '../domain/ownership';
import { auditEntry, type AuditContext } from './audit';
import type { Database } from './db';
import { insertInChunks, runBatch } from './db/batch';
import { coOwners, propertyShares } from './db/schema';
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

export async function listCoOwners(db: Database, accountId: string) {
	return db
		.select()
		.from(coOwners)
		.where(eq(coOwners.accountId, accountId))
		.orderBy(asc(coOwners.name));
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
		db
			.select({ id: coOwners.id, name: coOwners.name })
			.from(coOwners)
			.where(eq(coOwners.accountId, accountId)),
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

export async function updateCoOwner(
	db: Database,
	context: AuditContext,
	id: string,
	input: CoOwnerInput
) {
	const { accountId } = context;
	const profiles = await db
		.select({ id: coOwners.id, name: coOwners.name })
		.from(coOwners)
		.where(eq(coOwners.accountId, accountId));
	if (!profiles.some((profile) => profile.id === id)) return 'missing';
	if (
		profiles.some((profile) => profile.id !== id && nameKey(profile.name) === nameKey(input.name))
	)
		return 'duplicate';
	const { advisorNumber, clientNumber, ...fields } = input;
	await runBatch(db, [
		db
			.update(coOwners)
			.set({ ...fields, datevAdvisorNumber: advisorNumber, datevClientNumber: clientNumber })
			.where(and(eq(coOwners.id, id), eq(coOwners.accountId, accountId))),
		auditEntry(db, context, 'co_owner', id, 'update', 'Eigentümerprofil geändert')
	]);
	return 'saved';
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
