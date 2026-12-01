import { and, eq, inArray, lt, ne, notExists, notInArray } from 'drizzle-orm';
import { auditEntry, type AuditContext } from './audit';
import { bankOfIban } from './bank/bank-codes';
import type { Database } from './db';
import { runBatch } from './db/batch';
import { deleteWithDependents } from './db/dependents';
import {
	accounts,
	allocationKeys,
	contraAccounts,
	otherBookings,
	allocationKeyShares,
	apiKeys,
	applicants,
	associationStatements,
	auditLog,
	bankAccounts,
	bankConnections,
	bankImports,
	bankTransactions,
	billingCircles,
	billingCircleUnits,
	calendarFeeds,
	co2CostSplits,
	costCategories,
	costItems,
	costItemUnitAmounts,
	deletedAccounts,
	depositSettlements,
	depositTransactions,
	dismissedHints,
	documents,
	emailChanges,
	expenses,
	handoverProtocols,
	insurancePolicies,
	invitations,
	leasePersons,
	leases,
	leaseTenants,
	leaseUnits,
	lettings,
	loginAttempts,
	memberships,
	matchingRules,
	meterReadings,
	meters,
	notificationChannels,
	notificationDeliveries,
	notificationStates,
	oauthCodes,
	operatingCostStatements,
	paymentReminders,
	payments,
	properties,
	rentChanges,
	rentCharges,
	serviceProviders,
	sessions,
	statementResults,
	tasks,
	tenantMeterReports,
	tenantPortals,
	taxYears,
	tenants,
	units,
	users
} from './db/schema';
import { accountPrefix, getStorage, trashPrefix, type Storage } from './storage';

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
	iban: string | null;
	bankName: string | null;
	/** True when the sender block is usable on a letter (name and postal address present). */
	complete: boolean;
};

export async function landlordAddress(db: Database, accountId: string): Promise<LandlordAddress> {
	const [account] = await db.select().from(accounts).where(eq(accounts.id, accountId));
	const name = account?.landlordName?.trim() || account?.name || '';
	const street = account?.street ?? null;
	const postalCode = account?.postalCode ?? null;
	const city = account?.city ?? null;
	return {
		name,
		street,
		postalCode,
		city,
		iban: account?.iban ?? null,
		bankName: account?.bankName ?? null,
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
	const scoped = [
		// Before the tenants and units they point at.
		applicants,
		lettings,
		// Before the tasks they paid for.
		expenses,
		tenantMeterReports,
		tenantPortals,
		otherBookings,
		tasks,
		serviceProviders,
		insurancePolicies,
		associationStatements,
		taxYears,
		co2CostSplits,
		statementResults,
		operatingCostStatements,
		meterReadings,
		meters,
		costItemUnitAmounts,
		costItems,
		costCategories,
		allocationKeyShares,
		allocationKeys,
		billingCircleUnits,
		billingCircles,
		matchingRules,
		paymentReminders,
		payments,
		contraAccounts,
		depositTransactions,
		depositSettlements,
		handoverProtocols,
		rentCharges,
		bankTransactions,
		bankImports,
		bankConnections,
		bankAccounts,
		rentChanges,
		leasePersons,
		leaseUnits
	];
	return [
		// A photo of a Schadensmeldung uploaded after the documents went still points at its task.
		db.update(documents).set({ taskId: null }).where(eq(documents.accountId, accountId)),
		...scoped.map((table) => db.delete(table).where(eq(table.accountId, accountId))),
		db.delete(leaseTenants).where(inArray(leaseTenants.leaseId, accountLeases)),
		db.delete(leases).where(eq(leases.accountId, accountId)),
		db.delete(tenants).where(eq(tenants.accountId, accountId)),
		db.delete(units).where(eq(units.accountId, accountId)),
		db.delete(properties).where(eq(properties.accountId, accountId)),
		db.delete(auditLog).where(eq(auditLog.accountId, accountId))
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
		db.delete(documents).where(eq(documents.accountId, accountId)),
		...landlordDataDeletes(db, accountId),
		db.delete(invitations).where(eq(invitations.accountId, accountId)),
		db.delete(emailChanges).where(eq(emailChanges.accountId, accountId)),
		db.delete(calendarFeeds).where(eq(calendarFeeds.accountId, accountId)),
		db.delete(notificationDeliveries).where(eq(notificationDeliveries.accountId, accountId)),
		db.delete(notificationStates).where(eq(notificationStates.accountId, accountId)),
		db.delete(notificationChannels).where(eq(notificationChannels.accountId, accountId)),
		db.delete(dismissedHints).where(eq(dismissedHints.accountId, accountId)),
		db.delete(sessions).where(eq(sessions.accountId, accountId)),
		db.delete(apiKeys).where(eq(apiKeys.accountId, accountId)),
		db.delete(oauthCodes).where(eq(oauthCodes.accountId, accountId)),
		db.delete(loginAttempts).where(inArray(loginAttempts.email, onlyHereEmails)),
		...deleteWithDependents(db, users, inArray(users.id, onlyHere)),
		db.delete(memberships).where(eq(memberships.accountId, accountId)),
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
 * The files of the known documents go first, so a storage failure throws with the rows still
 * there and the reset can be tried again. Then the document rows go in one statement that
 * returns what it deleted, and the files of documents uploaded in between follow. The files go
 * by key and not by prefix, so a document uploaded after the reset keeps its file.
 */
export async function resetAccount(
	db: Database,
	context: AuditContext,
	options?: { storage?: Storage }
): Promise<void> {
	const { accountId } = context;
	// No storage given: the default adapter of the target.
	const storage = options?.storage ?? (await getStorage());
	const known = await db
		.select({ key: documents.storageKey })
		.from(documents)
		.where(eq(documents.accountId, accountId));
	// To the trash, like a single deleted document: a reset by mistake can be undone for a while.
	for (const { key } of known) await storage.discard(key);

	// The meter reports go with the rest of the data below; their photos go now.
	await db
		.update(tenantMeterReports)
		.set({ documentId: null })
		.where(eq(tenantMeterReports.accountId, accountId));
	const deleted = await db
		.delete(documents)
		.where(eq(documents.accountId, accountId))
		.returning({ key: documents.storageKey });
	const knownKeys = new Set(known.map(({ key }) => key));
	for (const { key } of deleted) {
		if (knownKeys.has(key)) continue;
		await storage.discard(key).catch((error: unknown) => {
			console.error('[storage] A file uploaded while the account was reset remains:', error);
		});
	}

	await runBatch(db, [
		...landlordDataDeletes(db, accountId),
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
	iban: string | null;
	bankName: string | null;
};

/**
 * Sets the sender block of the account, which letters and statements print. A bank name left
 * empty is taken from the Bankleitzahlendatei when the IBAN is German.
 */
export async function updateLandlord(
	db: Database,
	context: AuditContext,
	input: LandlordInput
): Promise<void> {
	const bankName = input.bankName ?? (input.iban ? bankOfIban(input.iban)?.name : null) ?? null;
	await runBatch(db, [
		db
			.update(accounts)
			.set({ ...input, bankName })
			.where(eq(accounts.id, context.accountId)),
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

/** The sender block as stored, for the form under /einstellungen/profil (no fallbacks). */
export async function getLandlord(db: Database, accountId: string): Promise<LandlordInput> {
	const [account] = await db
		.select({
			landlordName: accounts.landlordName,
			street: accounts.street,
			postalCode: accounts.postalCode,
			city: accounts.city,
			iban: accounts.iban,
			bankName: accounts.bankName
		})
		.from(accounts)
		.where(eq(accounts.id, accountId));
	return (
		account ?? {
			landlordName: null,
			street: null,
			postalCode: null,
			city: null,
			iban: null,
			bankName: null
		}
	);
}
