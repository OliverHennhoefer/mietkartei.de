import { and, eq } from 'drizzle-orm';
import { today } from '../dates';
import { balanceAt, loanChains, loanStatus, loanTotals, type Loan } from '../domain/loans';
import { auditEntry, type AuditContext } from './audit';
import type { Database } from './db';
import { runBatch } from './db/batch';
import { loans } from './db/schema';
import { invalidLoanDates } from './integrity';
import { getProperty } from './properties';
import { assertQuota } from './quotas';

export type LoanMutationResult =
	| { ok: true; id: string }
	| { ok: false; reason: 'missing' }
	| { ok: false; reason: 'invalid'; field: keyof Loan; message: string };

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

/** The same refinancing chains, current balances and totals on the property page and in the API. */
export async function loanOverview(
	db: Database,
	accountId: string,
	propertyId: string,
	date = today()
) {
	const rows = await listLoans(db, accountId, propertyId);
	const chains = loanChains(rows);
	const totals = rows.length > 0 ? loanTotals(rows, date) : null;
	return {
		today: date,
		totals,
		loans: chains.flatMap((chain, chainIndex) =>
			chain.map((loan, periodIndex) => {
				const successor = chain[periodIndex + 1];
				const status = loanStatus(loan, successor, date);
				return {
					...loan,
					chainIndex,
					periodIndex,
					chainLength: chain.length,
					status,
					balance: status === 'refinanced' ? null : balanceAt(loan, date),
					atEnd: balanceAt(loan, loan.fixedUntilDate),
					successorId: successor?.id ?? null,
					successorDate: successor?.disbursementDate ?? null,
					successorBank: successor?.bank ?? null
				};
			})
		)
	};
}

type StoredLoan = typeof loans.$inferSelect;

// A concurrent save can change either end of a link after validation. Like overlapGuards,
// copy any invalid row onto its own primary key to roll back the batch as a conflict.
function guardLoanDates(db: Database, accountId: string, propertyId: string) {
	const invalid = and(
		eq(loans.accountId, accountId),
		eq(loans.propertyId, propertyId),
		invalidLoanDates()
	);
	return db.insert(loans).select(db.select().from(loans).where(invalid));
}

function validateLoanRelation(
	existingLoans: readonly StoredLoan[],
	loanId: string | null,
	loan: Loan
): { field: keyof Loan; message: string } | null {
	const replacesLoanId = loan.replacesLoanId ?? null;
	const settledDate = loan.settledDate ?? null;
	if (settledDate && settledDate < loan.disbursementDate) {
		return {
			field: 'settledDate',
			message: 'Das Ablösedatum darf nicht vor der Auszahlung liegen.'
		};
	}
	if (replacesLoanId !== null) {
		if (loanId !== null && replacesLoanId === loanId) {
			return {
				field: 'replacesLoanId',
				message: 'Ein Darlehen kann sich nicht selbst ablösen.'
			};
		}
		const predecessor = existingLoans.find((row) => row.id === replacesLoanId);
		if (!predecessor) {
			return {
				field: 'replacesLoanId',
				message: 'Das abzulösende Darlehen wurde nicht gefunden.'
			};
		}
		if (predecessor.settledDate !== null) {
			return {
				field: 'replacesLoanId',
				message: 'Ein vorzeitig abgelöstes Darlehen kann keine Anschlussfinanzierung erhalten.'
			};
		}
		const otherSuccessor = existingLoans.find(
			(row) => row.replacesLoanId === replacesLoanId && row.id !== loanId
		);
		if (otherSuccessor) {
			return {
				field: 'replacesLoanId',
				message: 'Für dieses Darlehen besteht bereits eine Anschlussfinanzierung.'
			};
		}
		if (loan.disbursementDate <= predecessor.disbursementDate) {
			return {
				field: 'disbursementDate',
				message:
					'Die Anschlussfinanzierung muss nach der Auszahlung des vorherigen Darlehens beginnen.'
			};
		}
		if (loanId !== null) {
			const byId = new Map(existingLoans.map((row) => [row.id, row]));
			let cursor: string | null = predecessor.replacesLoanId;
			while (cursor) {
				if (cursor === loanId) {
					return {
						field: 'replacesLoanId',
						message: 'Ein Darlehen kann nicht eine eigene Anschlussfinanzierung ablösen.'
					};
				}
				cursor = byId.get(cursor)?.replacesLoanId ?? null;
			}
		}
	}
	if (loanId !== null) {
		const successor = existingLoans.find((row) => row.replacesLoanId === loanId);
		if (successor) {
			if (settledDate !== null) {
				return {
					field: 'settledDate',
					message:
						'Ein Darlehen mit Anschlussfinanzierung kann nicht zusätzlich vorzeitig abgelöst werden.'
				};
			}
			if (loan.disbursementDate >= successor.disbursementDate) {
				return {
					field: 'disbursementDate',
					message: 'Die Auszahlung muss vor dem Beginn der Anschlussfinanzierung liegen.'
				};
			}
		}
	}
	return null;
}

export async function createLoan(
	db: Database,
	context: AuditContext,
	propertyId: string,
	loan: Loan
): Promise<LoanMutationResult> {
	const { accountId } = context;
	if (!(await getProperty(db, accountId, propertyId))) return { ok: false, reason: 'missing' };
	const existingLoans = await listLoans(db, accountId, propertyId);
	const problem = validateLoanRelation(existingLoans, null, loan);
	if (problem) return { ok: false, reason: 'invalid', ...problem };
	await assertQuota(db, accountId, 'loans');
	const id = crypto.randomUUID();
	const values = {
		...loan,
		replacesLoanId: loan.replacesLoanId ?? null,
		settledDate: loan.settledDate ?? null,
		id,
		accountId,
		propertyId
	};
	await runBatch(db, [
		db.insert(loans).values(values),
		guardLoanDates(db, accountId, propertyId),
		auditEntry(
			db,
			context,
			'loan',
			id,
			'create',
			values.replacesLoanId
				? `Anschlussfinanzierung bei ${loan.bank} angelegt`
				: `Darlehen bei ${loan.bank} angelegt`
		)
	]);
	return { ok: true, id };
}

/** Null removes only the plan. Booked payments and the tax certificate stay untouched. */
export async function changeLoan(
	db: Database,
	context: AuditContext,
	propertyId: string,
	id: string,
	loan: Loan | null
): Promise<LoanMutationResult> {
	const { accountId } = context;
	const where = and(
		eq(loans.accountId, accountId),
		eq(loans.propertyId, propertyId),
		eq(loans.id, id)
	);
	const existingLoans = await listLoans(db, accountId, propertyId);
	const existing = existingLoans.find((row) => row.id === id);
	if (!existing) return { ok: false, reason: 'missing' };
	if (loan) {
		const problem = validateLoanRelation(existingLoans, id, loan);
		if (problem) return { ok: false, reason: 'invalid', ...problem };
		await runBatch(db, [
			db
				.update(loans)
				.set({
					...loan,
					replacesLoanId: loan.replacesLoanId ?? null,
					settledDate: loan.settledDate ?? null
				})
				.where(where),
			guardLoanDates(db, accountId, propertyId),
			auditEntry(db, context, 'loan', id, 'update', `Darlehen bei ${existing.bank} geändert`)
		]);
		return { ok: true, id };
	}
	const successor = existingLoans.find((row) => row.replacesLoanId === id);
	const statements = [];
	if (successor) {
		const successorWhere = and(
			eq(loans.accountId, accountId),
			eq(loans.propertyId, propertyId),
			eq(loans.id, successor.id),
			// A concurrent save may already have linked the successor to another loan.
			eq(loans.replacesLoanId, id)
		);
		// Release the predecessor's unique replaces_loan_id slot before re-linking the successor to it.
		if (existing.replacesLoanId !== null) {
			statements.push(db.update(loans).set({ replacesLoanId: null }).where(where));
		}
		statements.push(
			db.update(loans).set({ replacesLoanId: existing.replacesLoanId }).where(successorWhere)
		);
	}
	statements.push(
		db.delete(loans).where(where),
		guardLoanDates(db, accountId, propertyId),
		auditEntry(db, context, 'loan', id, 'delete', `Darlehen bei ${existing.bank} gelöscht`)
	);
	await runBatch(db, statements);
	return { ok: true, id };
}
