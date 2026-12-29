import { and, eq, isNull } from 'drizzle-orm';
import { formatDate, formatMonth, today } from '../dates';
import { termsError, type Instalment } from '../domain/instalments';
import { formatCents } from '../money';
import { auditEntry, type AuditContext } from './audit';
import type { Database } from './db';
import { instalmentAgreements } from './db/schema';
import { leaseLedger, ledgerChanged } from './lease-ledger';
import { assertQuota } from './quotas';

type Decision = {
	revision: string;
	confirmed: boolean;
} & ({ chargeId: string; terms: Instalment[] } | { agreementId: string });

/** The owner records a prior agreement or its explicit end. Never book a payment. */
export async function recordAgreement(
	db: Database,
	context: AuditContext,
	leaseId: string,
	decision: Decision,
	date = today()
): Promise<string | undefined> {
	const { accountId } = context;
	if (!decision.confirmed) return 'Bestätige die getroffene Vereinbarung.';
	const ledger = await leaseLedger(db, accountId, leaseId, date);
	if (!ledger.revision || decision.revision !== ledger.revision) return ledgerChanged;
	const active = ledger.agreements.find((row) => !row.endDate);
	if ('agreementId' in decision) {
		if (!active || active.id !== decision.agreementId || active.startDate > date)
			return ledgerChanged;
		const changed = await ledger.commit([
			db
				.update(instalmentAgreements)
				.set({ endDate: date })
				.where(
					and(
						eq(instalmentAgreements.id, active.id),
						eq(instalmentAgreements.accountId, accountId),
						eq(instalmentAgreements.leaseId, leaseId),
						isNull(instalmentAgreements.endDate)
					)
				),
			auditEntry(
				db,
				context,
				'lease',
				leaseId,
				'update',
				`Ratenvereinbarung für ${formatMonth(active.rentMonth)} am ${formatDate(date)} beendet. Rest ab heute fällig.`
			)
		]);
		return changed ? undefined : ledgerChanged;
	}
	const { candidate } = ledger.at(date);
	if (
		active ||
		!candidate ||
		candidate.chargeId !== decision.chargeId ||
		ledger.agreements.some((row) => row.endDate && row.endDate > date)
	)
		return ledgerChanged;
	const error = termsError(decision.terms, date, candidate.amount);
	if (error) return error;
	await assertQuota(db, accountId, 'instalmentAgreements');
	const saved = await ledger.commit([
		db.insert(instalmentAgreements).values({
			accountId,
			leaseId,
			...candidate,
			startDate: date,
			terms: decision.terms
		}),
		auditEntry(
			db,
			context,
			'lease',
			leaseId,
			'create',
			`Ratenvereinbarung für ${formatMonth(candidate.rentMonth)} über ${formatCents(candidate.amount)} ab ${formatDate(date)} erfasst (${decision.terms.length} Raten)`
		)
	]);
	return saved ? undefined : ledgerChanged;
}
