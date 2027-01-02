import { and, asc, count, desc, eq, isNotNull, sql } from 'drizzle-orm';
import type { LandlordInput } from './accounts';
import { auditEntry, type AuditContext } from './audit';
import type { Database } from './db';
import { runBatch } from './db/batch';
import { accounts, properties, senderProfiles } from './db/schema';
import { assertQuota } from './quotas';

export type SenderProfile = typeof senderProfiles.$inferSelect;
export type SenderProfileWithCount = SenderProfile & { propertyCount: number };

function senderLabel(profile: Pick<LandlordInput, 'landlordName'>, isDefault = false): string {
	return profile.landlordName?.trim() || (isDefault ? 'Standard-Absender' : 'Ohne Namen');
}

/** Lists all sender profiles of an account, default first, with assigned property counts. */
export async function listSenderProfiles(
	db: Database,
	accountId: string
): Promise<SenderProfileWithCount[]> {
	const [rows, usages] = await Promise.all([
		db
			.select()
			.from(senderProfiles)
			.where(eq(senderProfiles.accountId, accountId))
			.orderBy(
				desc(senderProfiles.isDefault),
				asc(senderProfiles.landlordName),
				asc(senderProfiles.createdAt)
			),
		db
			.select({ senderProfileId: properties.senderProfileId, count: count() })
			.from(properties)
			.where(and(eq(properties.accountId, accountId), isNotNull(properties.senderProfileId)))
			.groupBy(properties.senderProfileId)
	]);
	const counts = new Map<string, number>();
	for (const row of usages) {
		if (row.senderProfileId) counts.set(row.senderProfileId, row.count);
	}
	return rows.map((row) => ({ ...row, propertyCount: counts.get(row.id) ?? 0 }));
}

export async function getSenderProfile(
	db: Database,
	accountId: string,
	id: string
): Promise<SenderProfile | undefined> {
	const [row] = await db
		.select()
		.from(senderProfiles)
		.where(and(eq(senderProfiles.accountId, accountId), eq(senderProfiles.id, id)));
	return row;
}

/**
 * Creates a reusable sender profile. When `isDefault` is true, any previous default is cleared
 * and the legacy sender columns on `accounts` are mirrored in the same batch.
 */
export async function createSenderProfile(
	db: Database,
	context: AuditContext,
	input: LandlordInput & { isDefault?: boolean }
): Promise<SenderProfile> {
	await assertQuota(db, context.accountId, 'senderProfiles');
	const isDefault = input.isDefault === true;
	const fields: LandlordInput = {
		landlordName: input.landlordName,
		street: input.street,
		postalCode: input.postalCode,
		city: input.city
	};
	const id = crypto.randomUUID();
	const createdAt = new Date();
	await runBatch(db, [
		...(isDefault
			? [
					db
						.update(senderProfiles)
						.set({ isDefault: false })
						.where(
							and(
								eq(senderProfiles.accountId, context.accountId),
								eq(senderProfiles.isDefault, true)
							)
						)
				]
			: []),
		db.insert(senderProfiles).values({
			id,
			accountId: context.accountId,
			...fields,
			isDefault,
			createdAt
		}),
		...(isDefault
			? [db.update(accounts).set(fields).where(eq(accounts.id, context.accountId))]
			: []),
		auditEntry(
			db,
			context,
			'senderProfile',
			id,
			'create',
			`Absender „${senderLabel(fields, isDefault)}“ angelegt`
		)
	]);
	return { id, accountId: context.accountId, ...fields, isDefault, createdAt };
}

/** Updates a sender profile and atomically mirrors its fields to `accounts` when it is the default. */
export async function updateSenderProfile(
	db: Database,
	context: AuditContext,
	id: string,
	input: LandlordInput
): Promise<'missing' | SenderProfile> {
	const existing = await getSenderProfile(db, context.accountId, id);
	if (!existing) return 'missing';
	const fields: LandlordInput = {
		landlordName: input.landlordName,
		street: input.street,
		postalCode: input.postalCode,
		city: input.city
	};
	// Guard mirroring in SQL so a concurrent default switch cannot write stale or non-default data.
	const targetIsDefault = sql`exists (
		select 1 from ${senderProfiles}
		where ${senderProfiles.accountId} = ${context.accountId}
			and ${senderProfiles.id} = ${id}
			and ${senderProfiles.isDefault} = 1
	)`;
	await runBatch(db, [
		db
			.update(senderProfiles)
			.set(fields)
			.where(and(eq(senderProfiles.accountId, context.accountId), eq(senderProfiles.id, id))),
		db
			.update(accounts)
			.set(fields)
			.where(and(eq(accounts.id, context.accountId), targetIsDefault)),
		auditEntry(
			db,
			context,
			'senderProfile',
			id,
			'update',
			`Absender „${senderLabel(fields, existing.isDefault)}“ geändert`
		)
	]);
	return { ...existing, ...fields };
}

/** Marks an existing sender profile as the account default and mirrors its fields to `accounts`. */
export async function setDefaultSenderProfile(
	db: Database,
	context: AuditContext,
	id: string
): Promise<boolean> {
	const existing = await getSenderProfile(db, context.accountId, id);
	if (!existing) return false;
	// Guard every write on the target still existing and copy fields in SQL to avoid TOCTOU races.
	const targetExists = sql`exists (
		select 1 from ${senderProfiles}
		where ${senderProfiles.accountId} = ${context.accountId}
			and ${senderProfiles.id} = ${id}
	)`;
	await runBatch(db, [
		db
			.update(senderProfiles)
			.set({ isDefault: false })
			.where(
				and(
					eq(senderProfiles.accountId, context.accountId),
					eq(senderProfiles.isDefault, true),
					targetExists
				)
			),
		db
			.update(senderProfiles)
			.set({ isDefault: true })
			.where(and(eq(senderProfiles.accountId, context.accountId), eq(senderProfiles.id, id))),
		db
			.update(accounts)
			.set({
				landlordName: sql`(select ${senderProfiles.landlordName} from ${senderProfiles} where ${senderProfiles.accountId} = ${context.accountId} and ${senderProfiles.id} = ${id})`,
				street: sql`(select ${senderProfiles.street} from ${senderProfiles} where ${senderProfiles.accountId} = ${context.accountId} and ${senderProfiles.id} = ${id})`,
				postalCode: sql`(select ${senderProfiles.postalCode} from ${senderProfiles} where ${senderProfiles.accountId} = ${context.accountId} and ${senderProfiles.id} = ${id})`,
				city: sql`(select ${senderProfiles.city} from ${senderProfiles} where ${senderProfiles.accountId} = ${context.accountId} and ${senderProfiles.id} = ${id})`
			})
			.where(and(eq(accounts.id, context.accountId), targetExists)),
		auditEntry(
			db,
			context,
			'senderProfile',
			id,
			'update',
			`Absender „${senderLabel(existing, true)}“ als Standard festgelegt`
		)
	]);
	return true;
}

/** Deletes a non-default sender profile that is not assigned to any property. */
export async function deleteSenderProfile(
	db: Database,
	context: AuditContext,
	id: string
): Promise<{ ok: true } | { ok: false; reason: 'missing' | 'default' | 'in_use' }> {
	const existing = await getSenderProfile(db, context.accountId, id);
	if (!existing) return { ok: false, reason: 'missing' };
	if (existing.isDefault) return { ok: false, reason: 'default' };
	const [used] = await db
		.select({ value: count() })
		.from(properties)
		.where(and(eq(properties.accountId, context.accountId), eq(properties.senderProfileId, id)));
	if (used.value > 0) return { ok: false, reason: 'in_use' };
	await runBatch(db, [
		// Re-check is_default = 0 in SQL so a concurrent default promotion cannot delete the default.
		db
			.delete(senderProfiles)
			.where(
				and(
					eq(senderProfiles.accountId, context.accountId),
					eq(senderProfiles.id, id),
					eq(senderProfiles.isDefault, false)
				)
			),
		auditEntry(
			db,
			context,
			'senderProfile',
			id,
			'delete',
			`Absender „${senderLabel(existing)}“ gelöscht`
		)
	]);
	return { ok: true };
}

/** Assigns a sender profile to a property, or resets the property to the account default. */
export async function assignPropertySenderProfile(
	db: Database,
	context: AuditContext,
	propertyId: string,
	senderProfileId: string | null
): Promise<boolean> {
	const where = and(eq(properties.accountId, context.accountId), eq(properties.id, propertyId));
	const [property] = await db.select({ id: properties.id }).from(properties).where(where);
	if (!property) return false;
	const profile =
		senderProfileId !== null
			? await getSenderProfile(db, context.accountId, senderProfileId)
			: undefined;
	if (senderProfileId !== null && !profile) return false;
	await runBatch(db, [
		db.update(properties).set({ senderProfileId }).where(where),
		auditEntry(
			db,
			context,
			'property',
			propertyId,
			'update',
			profile
				? `Absender „${senderLabel(profile, profile.isDefault)}“ zugeordnet`
				: 'Absender auf Standard zurückgesetzt'
		)
	]);
	return true;
}
