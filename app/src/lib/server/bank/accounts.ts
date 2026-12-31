import { and, asc, count, eq, exists, lte, max, sql } from 'drizzle-orm';
import { dayOf, type IsoDate } from '../../dates';
import { formatIban } from '../../domain/bank-matching';
import type { BankAccountInput, BankDetails } from '../../forms/bank';
import { auditEntry, type AuditContext } from '../audit';
import type { Database } from '../db';
import { runBatch } from '../db/batch';
import { deleteWithDependents } from '../db/dependents';
import {
	bankAccounts,
	bankConnections,
	bankImports,
	bankTransactions,
	properties,
	leases
} from '../db/schema';
import { assertQuota } from '../quotas';
import { bankOfIban } from './bank-codes';

// Bankverbindungen: the landlord's accounts rent comes in on. Owners only (the pages enforce it).

export type BankAccount = typeof bankAccounts.$inferSelect;

/** Latest booking or successful sync per bank account. A fresh account must not hide a stale one. */
export async function bankDataDates(db: Database, accountId: string, today: IsoDate) {
	const rows = await db
		.select({
			id: bankAccounts.id,
			name: bankAccounts.name,
			fromProfile: bankAccounts.fromProfile,
			booked: max(bankTransactions.bookingDate),
			synced: max(bankConnections.lastSyncedAt)
		})
		.from(bankAccounts)
		.leftJoin(
			bankTransactions,
			and(
				eq(bankTransactions.bankAccountId, bankAccounts.id),
				eq(bankTransactions.accountId, accountId),
				lte(bankTransactions.bookingDate, today)
			)
		)
		.leftJoin(
			bankConnections,
			and(
				eq(bankConnections.bankAccountId, bankAccounts.id),
				eq(bankConnections.accountId, accountId)
			)
		)
		.where(eq(bankAccounts.accountId, accountId))
		.groupBy(bankAccounts.id)
		.orderBy(asc(bankAccounts.name), asc(bankAccounts.id));
	return rows
		.filter(({ fromProfile, booked, synced }) => !fromProfile || booked || synced)
		.map(({ id, name, booked, synced }) => {
			const date = synced ? dayOf(new Date(synced)) : null;
			const until = date && date <= today && (!booked || date > booked) ? date : booked;
			return { id, name, until };
		});
}

export type BankAccountSummary = BankAccount & {
	transactionCount: number;
	/** Booking date of the newest imported transaction, or null before any import. */
	lastBookingDate: IsoDate | null;
	/** When a statement was last imported for this account, or null before any import. */
	lastImportAt: Date | null;
};

/**
 * All bank accounts of the account by name, each with its transaction count, newest booking date
 * and last import time.
 */
export async function listBankAccounts(
	db: Database,
	accountId: string
): Promise<BankAccountSummary[]> {
	const [rows, imports] = await Promise.all([
		db
			.select({
				account: bankAccounts,
				transactionCount: count(bankTransactions.id),
				lastBookingDate: max(bankTransactions.bookingDate)
			})
			.from(bankAccounts)
			.leftJoin(bankTransactions, eq(bankTransactions.bankAccountId, bankAccounts.id))
			.where(eq(bankAccounts.accountId, accountId))
			.groupBy(bankAccounts.id)
			.orderBy(asc(bankAccounts.name)),
		db
			.select({
				bankAccountId: bankImports.bankAccountId,
				lastImportAt: max(bankImports.createdAt)
			})
			.from(bankImports)
			.where(eq(bankImports.accountId, accountId))
			.groupBy(bankImports.bankAccountId)
	]);
	const importedAt = new Map(
		imports.map((row) => [row.bankAccountId, row.lastImportAt ? new Date(row.lastImportAt) : null])
	);
	return rows.map((row) => ({
		...row.account,
		transactionCount: row.transactionCount,
		lastBookingDate: row.lastBookingDate ?? null,
		lastImportAt: importedAt.get(row.account.id) ?? null
	}));
}

export async function getBankAccount(
	db: Database,
	accountId: string,
	bankAccountId: string
): Promise<BankAccount | undefined> {
	const [row] = await db
		.select()
		.from(bankAccounts)
		.where(and(eq(bankAccounts.accountId, accountId), eq(bankAccounts.id, bankAccountId)));
	return row;
}

/**
 * Refused when the account already has a bank account with this IBAN: transactions are unique
 * only per bank account, so the same statement imported into both would book every rent twice.
 * A BIC left empty is taken from the Bankleitzahlendatei.
 */
export async function createBankAccount(
	db: Database,
	context: AuditContext,
	input: BankAccountInput & { fromProfile?: boolean }
): Promise<{ ok: true; id: string } | { ok: false; reason: 'duplicate' }> {
	await assertQuota(db, context.accountId, 'bankAccounts');
	const [existing] = await db
		.select({ id: bankAccounts.id })
		.from(bankAccounts)
		.where(and(eq(bankAccounts.accountId, context.accountId), eq(bankAccounts.iban, input.iban)));
	if (existing) return { ok: false, reason: 'duplicate' };
	const id = crypto.randomUUID();
	const bic = input.bic ?? bankOfIban(input.iban)?.bic ?? null;
	await runBatch(db, [
		db.insert(bankAccounts).values({ id, accountId: context.accountId, ...input, bic }),
		auditEntry(
			db,
			context,
			'bankAccount',
			id,
			'create',
			`Bankverbindung „${input.name}“ (${formatIban(input.iban)}) angelegt`
		)
	]);
	return { ok: true, id };
}

/** When the API changes a manual account, a pending or active connection must not be
 * modified or removed. Check inside the batch too. Copying a row onto its own primary
 * key aborts the batch if a connection was added since the check. */
function manualAccountGuard(db: Database, accountId: string, id: string) {
	const connection = db
		.select({ one: sql`1` })
		.from(bankConnections)
		.where(and(eq(bankConnections.accountId, accountId), eq(bankConnections.bankAccountId, id)));
	return db.insert(bankAccounts).select(
		db
			.select()
			.from(bankAccounts)
			.where(
				and(eq(bankAccounts.accountId, accountId), eq(bankAccounts.id, id), exists(connection))
			)
	);
}

/** Update the beneficiary and bookkeeping number without changing existing letters. */
export async function updateBankDetails(
	db: Database,
	context: AuditContext,
	bankAccountId: string,
	{ ledgerNumber, holder }: Partial<BankDetails>,
	options: { manualOnly?: boolean } = {}
): Promise<boolean> {
	const account = await getBankAccount(db, context.accountId, bankAccountId);
	if (!account) return false;
	await runBatch(db, [
		...(options.manualOnly ? [manualAccountGuard(db, context.accountId, bankAccountId)] : []),
		db
			.update(bankAccounts)
			.set({ ledgerNumber, holder })
			.where(
				and(eq(bankAccounts.accountId, context.accountId), eq(bankAccounts.id, bankAccountId))
			),
		auditEntry(
			db,
			context,
			'bankAccount',
			bankAccountId,
			'update',
			holder !== undefined && (holder !== account.holder || ledgerNumber === undefined)
				? `Kontoinhaber der Bankverbindung „${account.name}“ geändert`
				: ledgerNumber
					? `Kontonummer der Bankverbindung „${account.name}“ auf ${ledgerNumber} gesetzt`
					: `Kontonummer der Bankverbindung „${account.name}“ entfernt`
		)
	]);
	return true;
}

/**
 * Deletes the bank account with its imports and transactions (see db/dependents.ts). Refused while a
 * transaction is assigned, because the payments on the ledger would lose their origin.
 */
export async function deleteBankAccount(
	db: Database,
	context: AuditContext,
	bankAccountId: string,
	options: { manualOnly?: boolean } = {}
): Promise<'deleted' | 'in-use' | 'assigned' | 'missing'> {
	const existing = await getBankAccount(db, context.accountId, bankAccountId);
	if (!existing) return 'missing';
	for (const table of [properties, leases]) {
		const [assigned] = await db
			.select({ id: table.id })
			.from(table)
			.where(
				and(eq(table.accountId, context.accountId), eq(table.rentBankAccountId, bankAccountId))
			)
			.limit(1);
		if (assigned) return 'assigned';
	}
	const [matched] = await db
		.select({ value: count() })
		.from(bankTransactions)
		.where(
			and(
				eq(bankTransactions.accountId, context.accountId),
				eq(bankTransactions.bankAccountId, bankAccountId),
				eq(bankTransactions.status, 'matched')
			)
		);
	if (matched.value > 0) return 'in-use';
	await runBatch(db, [
		...(options.manualOnly ? [manualAccountGuard(db, context.accountId, bankAccountId)] : []),
		...deleteWithDependents(
			db,
			bankAccounts,
			and(eq(bankAccounts.accountId, context.accountId), eq(bankAccounts.id, bankAccountId))
		),
		auditEntry(
			db,
			context,
			'bankAccount',
			bankAccountId,
			'delete',
			`Bankverbindung „${existing.name}“ (${formatIban(existing.iban)}) gelöscht`
		)
	]);
	return 'deleted';
}
