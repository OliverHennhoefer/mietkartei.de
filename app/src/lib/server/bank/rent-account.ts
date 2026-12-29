import { and, asc, eq } from 'drizzle-orm';
import { ibanNamedIn } from '../../domain/girocode';
import type { PaymentSource } from '../../domain/statement-payment';
import { auditEntry, type AuditContext } from '../audit';
import type { Database } from '../db';
import { runBatch } from '../db/batch';
import { accounts, bankAccounts, leases, properties } from '../db/schema';
import { getBankAccount } from './accounts';
import { bankOfIban } from './bank-codes';

/** Only the fields needed to choose a recipient, never balances or sync credentials. */
export function rentAccounts(db: Database, accountId: string) {
	return db
		.select({
			id: bankAccounts.id,
			name: bankAccounts.name,
			holder: bankAccounts.holder,
			iban: bankAccounts.iban
		})
		.from(bankAccounts)
		.where(eq(bankAccounts.accountId, accountId))
		.orderBy(asc(bankAccounts.name), asc(bankAccounts.id));
}

type Assignment = { rentBankAccountId: string | null };

/** No guessing between accounts. For a multi-property lease, a statement uses the billed property. */
export function resolveRentAccount(
	banks: Awaited<ReturnType<typeof rentAccounts>>,
	property: Assignment,
	lease: Assignment
) {
	const id = lease.rentBankAccountId ?? property.rentBankAccountId;
	const selected = id ? banks.find((b) => b.id === id) : banks.length === 1 ? banks[0] : undefined;
	// A legacy IBAN may have no sender. Do not invent a beneficiary for the GiroCode.
	const bank = selected?.holder.trim() ? selected : undefined;
	const paymentSource: PaymentSource = {
		kind: !selected
			? banks.length
				? 'unassigned'
				: 'none'
			: lease.rentBankAccountId
				? 'lease'
				: property.rentBankAccountId
					? 'property'
					: 'single',
		bankId: selected?.id
	};
	return {
		paymentSource,
		recipient: {
			iban: bank?.iban ?? null,
			paymentHolder: bank?.holder ?? null,
			bankName: bank ? (bankOfIban(bank.iban)?.name ?? null) : null
		}
	};
}

export async function leaseRecipient(
	db: Database,
	accountId: string,
	lease: Assignment & { property: Assignment }
) {
	return resolveRentAccount(await rentAccounts(db, accountId), lease.property, lease).recipient;
}

/** For old letters only, keep the same text check as before 0099. Never use a later assignment. */
export async function printedIban(
	db: Database,
	accountId: string,
	letter: { paymentIban: string | null; letterText: string }
) {
	let iban = letter.paymentIban;
	if (!iban && letter.letterText.includes('IBAN')) {
		const [profile] = await db
			.select({ iban: accounts.iban })
			.from(accounts)
			.where(eq(accounts.id, accountId));
		iban = profile?.iban ?? null;
	}
	return ibanNamedIn(letter.letterText, iban);
}

export async function assignRentAccount(
	db: Database,
	context: AuditContext,
	entity: 'lease' | 'property',
	id: string,
	rentBankAccountId: string | null
) {
	const table = entity === 'lease' ? leases : properties;
	const where = and(eq(table.accountId, context.accountId), eq(table.id, id));
	const [row] = await db.select({ id: table.id }).from(table).where(where);
	if (!row) return false;
	const bank =
		rentBankAccountId && (await getBankAccount(db, context.accountId, rentBankAccountId));
	if (rentBankAccountId && !bank) return false;
	await runBatch(db, [
		db.update(table).set({ rentBankAccountId }).where(where),
		auditEntry(
			db,
			context,
			entity,
			id,
			'update',
			bank ? `Mietkonto „${bank.name}“ zugeordnet` : 'Zuordnung des Mietkontos aufgehoben'
		)
	]);
	return true;
}
