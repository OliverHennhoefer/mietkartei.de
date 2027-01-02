import { and, eq, inArray, lt, ne, notExists, notInArray, sql } from 'drizzle-orm';
import { auditEntry, type AuditContext } from './audit';
import type { Database } from './db';
import { runBatch } from './db/batch';
import { deleteWithDependents } from './db/dependents';
import {
	accounts,
	assistantActions,
	associationStatements,
	bankConnections,
	paperlessConnections,
	calendarFeeds,
	deletedAccounts,
	documentTexts,
	documents,
	emailChanges,
	inboundEmailInboxes,
	invitations,
	leases,
	leaseTenants,
	loginAttempts,
	memberships,
	properties,
	senderProfiles,
	tenantMeterReports,
	tenantPortals,
	users
} from './db/schema';
import { exportTables, unexportedTables } from './export';
import { accountPrefix, getStorage, trashPrefix, type Storage } from './storage';
import { discardFiles, storageRowsOf } from './document-safety';

/**
 * The account that existed before sign-in. The first user to register takes it over, so data
 * entered on an existing self-hosted instance stays available.
 */
export const DEFAULT_ACCOUNT_ID = 'default';

/**
 * Creates the default account unless it exists. Its id is fixed, so an account created here after
 * the previous default account was deleted carries the id deleted_accounts remembers: the id is
 * forgotten with the creation, or the hourly job would take the new account for one a restore
 * brought back and delete it. An account that is there already (a restore did bring it back)
 * stays remembered.
 */
export async function ensureDefaultAccount(db: Database): Promise<string> {
	await runBatch(db, [
		db
			.delete(deletedAccounts)
			.where(
				and(
					eq(deletedAccounts.id, DEFAULT_ACCOUNT_ID),
					notExists(
						db.select({ id: accounts.id }).from(accounts).where(eq(accounts.id, DEFAULT_ACCOUNT_ID))
					)
				)
			),
		db
			.insert(accounts)
			.values({ id: DEFAULT_ACCOUNT_ID, name: 'Standardkonto' })
			.onConflictDoNothing()
	]);
	return DEFAULT_ACCOUNT_ID;
}

/** The landlord as sender of letters and statements; falls back to the account name. */
export type LandlordAddress = {
	name: string;
	street: string | null;
	postalCode: string | null;
	city: string | null;
	/** True when the sender block is usable on a letter (name and postal address present). */
	complete: boolean;
};

export async function landlordAddress(
	db: Database,
	accountId: string,
	propertyId?: string | null
): Promise<LandlordAddress> {
	const [[account], assignedRows, defaultRows] = await Promise.all([
		db
			.select({
				name: accounts.name,
				landlordName: accounts.landlordName,
				street: accounts.street,
				postalCode: accounts.postalCode,
				city: accounts.city
			})
			.from(accounts)
			.where(eq(accounts.id, accountId)),
		propertyId
			? db
					.select({
						landlordName: senderProfiles.landlordName,
						street: senderProfiles.street,
						postalCode: senderProfiles.postalCode,
						city: senderProfiles.city
					})
					.from(properties)
					.innerJoin(
						senderProfiles,
						and(
							eq(senderProfiles.id, properties.senderProfileId),
							eq(senderProfiles.accountId, accountId)
						)
					)
					.where(and(eq(properties.accountId, accountId), eq(properties.id, propertyId)))
			: Promise.resolve([]),
		db
			.select({
				landlordName: senderProfiles.landlordName,
				street: senderProfiles.street,
				postalCode: senderProfiles.postalCode,
				city: senderProfiles.city
			})
			.from(senderProfiles)
			.where(and(eq(senderProfiles.accountId, accountId), eq(senderProfiles.isDefault, true)))
	]);
	const source = assignedRows[0] ?? defaultRows[0] ?? account;
	const name = source?.landlordName?.trim() || account?.name || '';
	const street = source?.street ?? null;
	const postalCode = source?.postalCode ?? null;
	const city = source?.city ?? null;
	return {
		name,
		street,
		postalCode,
		city,
		complete: Boolean(name && street && postalCode && city)
	};
}

/** The sender as lines for a letter head: name, street, "postal code city". */
export function addressLines(address: LandlordAddress): string[] {
	const lines = [address.name];
	if (address.street) lines.push(address.street);
	if (address.postalCode || address.city)
		lines.push([address.postalCode, address.city].filter(Boolean).join(' '));
	return lines;
}

/** Exported tables kept on a factory reset (plus documents and default sender, which resetAccount handles itself). */
const resetKeptExportTables = new Set<unknown>([
	memberships,
	emailChanges,
	invitations,
	calendarFeeds,
	senderProfiles,
	documents
]);

/** Unexported tables that belong to the landlord's data and go with a factory reset. */
const resetDeletedUnexportedTables = new Set<unknown>([
	documentTexts,
	bankConnections,
	inboundEmailInboxes,
	paperlessConnections,
	tenantPortals,
	// A change proposed before the reset must not write into the emptied account.
	assistantActions
]);

/**
 * Landlord-data tables with an accountId column, derived from export.ts (which has a schema
 * completeness test) so a new account-scoped table cannot be forgotten on reset or deletion.
 */
const landlordDataTables = [
	...[...exportTables].reverse().filter((table) => !resetKeptExportTables.has(table)),
	...unexportedTables.filter(
		(table) => resetDeletedUnexportedTables.has(table) && table !== documentTexts
	)
];

/** Remaining account-scoped tables deleted only when the whole account is removed. */
const accountOnlyTables = [
	senderProfiles,
	invitations,
	emailChanges,
	calendarFeeds,
	...unexportedTables.filter((table) => !resetDeletedUnexportedTables.has(table)),
	memberships
];

/**
 * Deletes every row of the landlord's data except the documents. The foreign keys are checked at
 * the end of the batch, so the order only matters for the lease tenants, which go by their leases;
 * the other tables go by `accountId`. Both the account deletion and the reset run these.
 */
function landlordDataDeletes(db: Database, accountId: string) {
	const accountLeases = db
		.select({ id: leases.id })
		.from(leases)
		.where(eq(leases.accountId, accountId));
	return [
		// A file uploaded after the documents went may still point at its task, protocol or device.
		db
			.update(documents)
			.set({ taskId: null, handoverId: null, equipmentId: null })
			.where(eq(documents.accountId, accountId)),
		// leaseTenants has no accountId column and goes by its leases, so before deleting leases.
		db.delete(leaseTenants).where(inArray(leaseTenants.leaseId, accountLeases)),
		...landlordDataTables.map((table) => db.delete(table).where(eq(table.accountId, accountId)))
	];
}

/**
 * Removes the account with everything in it: first the stored files, then every row in one
 * batch. Files first, so a storage failure throws with the account still there and the deletion
 * can be tried again; a failed batch leaves the rows, and a retry finishes the job. The files go
 * by their key prefix, not by the rows, so a file a manager stored meanwhile goes too: an upload
 * between the two steps is caught by a second sweep after the batch, and an upload after the
 * batch finds no account and storeDocument removes its file again. Returns false when there is no
 * such account.
 *
 * The id stays in deleted_accounts, so a restore from a backup deletes the account again. The
 * demo passes remember: false, as its database has no backups.
 */
export async function deleteAccount(
	db: Database,
	accountId: string,
	options?: { storage?: Storage; remember?: boolean }
): Promise<boolean> {
	const [account] = await db
		.select({ id: accounts.id })
		.from(accounts)
		.where(eq(accounts.id, accountId));
	if (!account) return false;

	// No storage given: the default adapter of the target.
	const storage = options?.storage ?? (await getStorage());
	const prefix = accountPrefix(accountId);
	// The account's trash goes as well: deleting an account deletes its documents at once.
	await storage.deletePrefix(trashPrefix(accountId));
	await storage.deletePrefix(prefix);

	// Users who work in no other account go with it; the others only lose their membership. Read
	// before the batch, which deletes the memberships that tell them apart.
	const onlyHere = (
		await db
			.select({ id: memberships.userId })
			.from(memberships)
			.where(
				and(
					eq(memberships.accountId, accountId),
					notInArray(
						memberships.userId,
						db
							.select({ id: memberships.userId })
							.from(memberships)
							.where(ne(memberships.accountId, accountId))
					)
				)
			)
	).map((member) => member.id);
	const onlyHereEmails = db
		.select({ email: users.email })
		.from(users)
		.where(inArray(users.id, onlyHere));

	// The failed sign-ins go by the users' addresses, so before the users.
	await runBatch(db, [
		...storageRowsOf(db, prefix),
		db.delete(documentTexts).where(eq(documentTexts.accountId, accountId)),
		db.delete(documents).where(eq(documents.accountId, accountId)),
		...landlordDataDeletes(db, accountId),
		...accountOnlyTables.map((table) => db.delete(table).where(eq(table.accountId, accountId))),
		db.delete(loginAttempts).where(inArray(loginAttempts.email, onlyHereEmails)),
		...deleteWithDependents(db, users, inArray(users.id, onlyHere)),
		db.delete(accounts).where(eq(accounts.id, accountId)),
		...(options?.remember === false
			? []
			: [db.insert(deletedAccounts).values({ id: accountId }).onConflictDoNothing()])
	]);
	// The account is gone, so a failure here must not report the deletion as failed. Left behind
	// can only be the file of an upload that landed between the two sweeps.
	await Promise.all(
		[prefix, trashPrefix(accountId)].map((each) =>
			storage.deletePrefix(each).catch((error: unknown) => {
				console.error('[storage] Files stored while the account was deleted remain:', error);
			})
		)
	);
	return true;
}

/**
 * How long deleted_accounts keeps an id: the weekly copies in R2 live 12 weeks, so after 13 no
 * backup holds the account any more.
 */
export const DELETED_ACCOUNT_DAYS = 91;

/**
 * Deletes again every account that was deleted before and is back, because the database was
 * restored from a backup, and forgets ids no backup can hold any more. Runs with the hourly job;
 * after a restore, copy the ids of deleted_accounts from the newest database into the restored
 * one first (see .github/MIGRATIONS.md). Returns the number of accounts deleted again.
 */
export async function redeleteAccounts(
	db: Database,
	options?: { storage?: Storage; now?: Date }
): Promise<number> {
	const now = options?.now ?? new Date();
	await db
		.delete(deletedAccounts)
		.where(
			lt(deletedAccounts.createdAt, new Date(now.getTime() - DELETED_ACCOUNT_DAYS * 86_400_000))
		);
	const back = await db
		.select({ id: accounts.id })
		.from(accounts)
		.innerJoin(deletedAccounts, eq(deletedAccounts.id, accounts.id));
	for (const { id } of back) await deleteAccount(db, id, { storage: options?.storage });
	return back.length;
}

/**
 * Resets the account to factory settings: every row of the landlord's data and every document
 * with its file goes, while the account itself stays with its users, roles, invitations, API keys,
 * calendar feed, sender block and subscription. The standard cost categories and keys are
 * seeded again on next use; the cleared log keeps one line saying who reset the account.
 *
 * Everything goes in one batch, the files included: they are noted as discarded with the rows
 * they belong to (discardFiles), so a reset needs no storage call and fails or succeeds as a
 * whole, and a document uploaded during the reset keeps its file.
 */
export async function resetAccount(db: Database, context: AuditContext): Promise<void> {
	const { accountId } = context;
	const ofAccount = eq(documents.accountId, accountId);
	await runBatch(db, [
		// The files stay TRASH_DAYS, like those of a single deleted document: a reset by mistake can
		// be undone for a while. One statement, however many documents there are.
		discardFiles(db, ofAccount),
		// The meter reports and association statements go with the rest of the data below; unlink their files first.
		db
			.update(tenantMeterReports)
			.set({ documentId: null })
			.where(eq(tenantMeterReports.accountId, accountId)),
		db
			.update(associationStatements)
			.set({ documentId: null })
			.where(eq(associationStatements.accountId, accountId)),
		db.delete(documentTexts).where(eq(documentTexts.accountId, accountId)),
		db.delete(documents).where(ofAccount),
		...landlordDataDeletes(db, accountId),
		// Keep the default sender profile aligned with accounts; only drop additional sender profiles.
		db
			.delete(senderProfiles)
			.where(and(eq(senderProfiles.accountId, accountId), eq(senderProfiles.isDefault, false))),
		db
			.update(accounts)
			.set({ operatingCostDefaultsSeeded: false })
			.where(eq(accounts.id, accountId)),
		auditEntry(
			db,
			context,
			'account',
			accountId,
			'delete',
			'Konto auf Werkseinstellungen zurückgesetzt, alle Daten gelöscht'
		)
	]);
}

/** The landlord sender block as edited under /einstellungen/profil; empty fields are null. */
export type LandlordInput = {
	landlordName: string | null;
	street: string | null;
	postalCode: string | null;
	city: string | null;
};

export async function updateLandlord(
	db: Database,
	context: AuditContext,
	input: LandlordInput
): Promise<void> {
	await runBatch(db, [
		db
			.insert(senderProfiles)
			.values({
				id: crypto.randomUUID(),
				accountId: context.accountId,
				...input,
				isDefault: true
			})
			.onConflictDoUpdate({
				target: senderProfiles.accountId,
				targetWhere: sql`${senderProfiles.isDefault} = 1`,
				set: input
			}),
		db.update(accounts).set(input).where(eq(accounts.id, context.accountId)),
		auditEntry(
			db,
			context,
			'account',
			context.accountId,
			'update',
			'Absender (Vermieter) für Briefe und Abrechnungen geändert'
		)
	]);
}

/** The default sender block as stored, for /einstellungen/profil (no account-name fallback). */
export async function getLandlord(db: Database, accountId: string): Promise<LandlordInput> {
	const [profile] = await db
		.select({
			landlordName: senderProfiles.landlordName,
			street: senderProfiles.street,
			postalCode: senderProfiles.postalCode,
			city: senderProfiles.city
		})
		.from(senderProfiles)
		.where(and(eq(senderProfiles.accountId, accountId), eq(senderProfiles.isDefault, true)));
	if (profile) return profile;
	const [account] = await db
		.select({
			landlordName: accounts.landlordName,
			street: accounts.street,
			postalCode: accounts.postalCode,
			city: accounts.city
		})
		.from(accounts)
		.where(eq(accounts.id, accountId));
	return (
		account ?? {
			landlordName: null,
			street: null,
			postalCode: null,
			city: null
		}
	);
}
