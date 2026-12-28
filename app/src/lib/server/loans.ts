import { and, eq } from 'drizzle-orm';
import type { Loan } from '../domain/loans';
import { auditEntry, type AuditContext } from './audit';
import type { Database } from './db';
import { runBatch } from './db/batch';
import { loans } from './db/schema';
import { getProperty } from './properties';
import { assertQuota } from './quotas';

export function listLoans(db: Database, accountId: string, propertyId?: string) {
	return db
		.select()
		.from(loans)
		.where(
			and(
				eq(loans.accountId, accountId),
				propertyId !== undefined ? eq(loans.propertyId, propertyId) : undefined
			)
		)
		.orderBy(loans.disbursementDate, loans.bank);
}

export async function createLoan(
	db: Database,
	context: AuditContext,
	propertyId: string,
	loan: Loan
) {
	const { accountId } = context;
	if (!(await getProperty(db, accountId, propertyId))) return false;
	await assertQuota(db, accountId, 'loans');
	const id = crypto.randomUUID();
	await runBatch(db, [
		db.insert(loans).values({ ...loan, id, accountId, propertyId }),
		auditEntry(db, context, 'loan', id, 'create', `Darlehen bei ${loan.bank} angelegt`)
	]);
	return true;
}

/** Null removes only the plan. Booked payments and the tax certificate stay untouched. */
export async function changeLoan(
	db: Database,
	context: AuditContext,
	propertyId: string,
	id: string,
	loan: Loan | null
) {
	const where = and(
		eq(loans.accountId, context.accountId),
		eq(loans.propertyId, propertyId),
		eq(loans.id, id)
	);
	const [existing] = await db.select({ bank: loans.bank }).from(loans).where(where);
	if (!existing) return false;
	await runBatch(db, [
		loan ? db.update(loans).set(loan).where(where) : db.delete(loans).where(where),
		auditEntry(
			db,
			context,
			'loan',
			id,
			loan ? 'update' : 'delete',
			`Darlehen bei ${existing.bank} ${loan ? 'geändert' : 'gelöscht'}`
		)
	]);
	return true;
}
