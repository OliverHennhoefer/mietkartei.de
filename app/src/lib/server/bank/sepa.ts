import { and, desc, eq, gt, isNotNull, lt } from 'drizzle-orm';
import { dayOf, monthOf, today, type IsoDate } from '../../dates';
import { leaseTenantName } from '../../domain/addressee';
import { formatIban, normalizeIban } from '../../domain/bank-matching';
import { trackedFrom } from '../../domain/charges';
import { monthlyAmounts, total, type RentChange } from '../../domain/rents';
import {
	addTarget2BusinessDays,
	buildSepaCreditTransferXml,
	buildSepaDirectDebitXml,
	isValidCreditorId,
	isValidSepaBic,
	isValidSepaIban,
	sepaSequenceTypes,
	type SepaCreditTransferItem,
	type SepaDirectDebitItem,
	type SepaSequenceType
} from '../../domain/sepa-xml';
import { reconcileStatementCredits, statementPostings } from '../../domain/statement-payouts';
import type { Database } from '../db';
import {
	bankTransactions,
	depositSettlements,
	depositTransactions,
	operatingCostStatements,
	payments,
	rentCharges,
	rentChanges
} from '../db/schema';
import { isActive, leaseLabel, listLeases } from '../leases';
import { listBankAccounts } from './accounts';
import { bankOfIban } from './bank-codes';

// Server loader and XML builders for ISO 20022 SEPA exports (/bank/sepa and REST API).
// Strictly owner-only at route/operation boundaries because landlord and tenant IBANs are exposed.

export type SepaAccountOption = {
	id: string;
	name: string;
	holder: string;
	iban: string;
	bic: string | null;
};

export type SepaIbanSource = 'last_payment' | null;

export type SepaPayoutCandidate = {
	key: string;
	kind: 'statement_credit' | 'deposit_refund';
	referenceId: string;
	leaseId: string;
	label: string;
	recipientName: string;
	recipientIban: string;
	ibanSource: SepaIbanSource;
	payoutStatus: 'open' | 'possibly_paid';
	matchedBankDate: IsoDate | null;
	amountCents: number;
	date: IsoDate | null;
	purpose: string;
};

export type SepaDirectDebitCandidate = {
	leaseId: string;
	label: string;
	debtorName: string;
	debtorIban: string;
	ibanSource: 'last_payment' | null;
	amountCents: number;
	mandateId: string;
	mandateSignedDate: IsoDate;
	purpose: string;
};

export type SepaPageContext = {
	accounts: SepaAccountOption[];
	payouts: SepaPayoutCandidate[];
	debits: SepaDirectDebitCandidate[];
	defaultExecutionDate: IsoDate;
	today: IsoDate;
	statementFilter: { id: string; periodStart: string; periodEnd: string } | null;
};

/** Latest incoming counterpart IBAN per lease, ordered by bank booking date descending. */
export async function knownIbansByLease(
	db: Database,
	accountId: string
): Promise<Map<string, string>> {
	const [paymentRows, depositRows] = await Promise.all([
		db
			.select({
				leaseId: payments.leaseId,
				iban: bankTransactions.counterpartIban,
				bookingDate: bankTransactions.bookingDate
			})
			.from(payments)
			.innerJoin(bankTransactions, eq(payments.bankTransactionId, bankTransactions.id))
			.where(
				and(
					eq(payments.accountId, accountId),
					gt(bankTransactions.amount, 0),
					isNotNull(bankTransactions.counterpartIban)
				)
			),
		db
			.select({
				leaseId: depositTransactions.leaseId,
				iban: bankTransactions.counterpartIban,
				bookingDate: bankTransactions.bookingDate
			})
			.from(depositTransactions)
			.innerJoin(bankTransactions, eq(depositTransactions.bankTransactionId, bankTransactions.id))
			.where(
				and(
					eq(depositTransactions.accountId, accountId),
					gt(bankTransactions.amount, 0),
					isNotNull(bankTransactions.counterpartIban)
				)
			)
	]);
	const ibanByLease = new Map<string, string>();
	const rows = [...paymentRows, ...depositRows].sort((a, b) =>
		b.bookingDate.localeCompare(a.bookingDate)
	);
	for (const row of rows) {
		if (row.iban && !ibanByLease.has(row.leaseId)) {
			ibanByLease.set(row.leaseId, row.iban);
		}
	}
	return ibanByLease;
}

function tenantNameOf(tenants: Parameters<typeof leaseTenantName>[0]): string {
	return leaseTenantName(tenants) || 'Mieter';
}

function formatIbanOrEmpty(iban: string): string {
	return iban ? formatIban(iban) : '';
}

function defaultMandateId(leaseId: string): string {
	return `MK-${leaseId
		.replace(/[^A-Za-z0-9]/g, '')
		.slice(0, 12)
		.toUpperCase()}`;
}

function normalizePartyName(name: string): string {
	return name.trim().toLowerCase().replace(/\s+/g, ' ');
}

/** Loads bank accounts, reconciled credit/deposit payouts, and active lease direct-debit candidates. */
export async function loadSepaContext(
	db: Database,
	accountId: string,
	options: { statementId?: string | null; today?: IsoDate } = {}
): Promise<SepaPageContext> {
	const date = options.today ?? today();
	const defaultExecutionDate = addTarget2BusinessDays(date, 2);
	const [
		accounts,
		leases,
		ibanByLease,
		charges,
		rentChangeRows,
		refunds,
		settlements,
		returnedDeposits,
		outgoingBankTx,
		statements
	] = await Promise.all([
		listBankAccounts(db, accountId),
		listLeases(db, accountId),
		knownIbansByLease(db, accountId),
		db
			.select({
				id: rentCharges.id,
				kind: rentCharges.kind,
				referenceId: rentCharges.referenceId,
				leaseId: rentCharges.leaseId,
				period: rentCharges.period,
				dueDate: rentCharges.dueDate,
				amount: rentCharges.amount,
				reversesChargeId: rentCharges.reversesChargeId
			})
			.from(rentCharges)
			.where(and(eq(rentCharges.accountId, accountId), eq(rentCharges.kind, 'statement_balance'))),
		db
			.select({
				leaseId: rentChanges.leaseId,
				validFrom: rentChanges.validFrom,
				baseRent: rentChanges.baseRent,
				parkingRent: rentChanges.parkingRent,
				operatingCostPrepayment: rentChanges.operatingCostPrepayment,
				heatingCostPrepayment: rentChanges.heatingCostPrepayment,
				status: rentChanges.status
			})
			.from(rentChanges)
			.where(and(eq(rentChanges.accountId, accountId), eq(rentChanges.status, 'approved'))),
		db
			.select({
				id: payments.id,
				leaseId: payments.leaseId,
				date: payments.date,
				amount: payments.amount
			})
			.from(payments)
			.where(and(eq(payments.accountId, accountId), lt(payments.amount, 0))),
		db
			.select({
				id: depositSettlements.id,
				leaseId: depositSettlements.leaseId,
				date: depositSettlements.date,
				payout: depositSettlements.payout
			})
			.from(depositSettlements)
			.where(and(eq(depositSettlements.accountId, accountId), gt(depositSettlements.payout, 0)))
			.orderBy(desc(depositSettlements.date)),
		db
			.select({
				leaseId: depositTransactions.leaseId,
				date: depositTransactions.date,
				amount: depositTransactions.amount,
				settlementId: depositTransactions.settlementId,
				bankTransactionId: depositTransactions.bankTransactionId
			})
			.from(depositTransactions)
			.where(
				and(eq(depositTransactions.accountId, accountId), eq(depositTransactions.kind, 'returned'))
			),
		db
			.select({
				amount: bankTransactions.amount,
				bookingDate: bankTransactions.bookingDate,
				counterpartIban: bankTransactions.counterpartIban,
				counterpartName: bankTransactions.counterpartName
			})
			.from(bankTransactions)
			.where(and(eq(bankTransactions.accountId, accountId), lt(bankTransactions.amount, 0)))
			.orderBy(desc(bankTransactions.bookingDate)),
		db
			.select({
				id: operatingCostStatements.id,
				periodStart: operatingCostStatements.periodStart,
				periodEnd: operatingCostStatements.periodEnd
			})
			.from(operatingCostStatements)
			.where(eq(operatingCostStatements.accountId, accountId))
	]);

	const leaseById = new Map(leases.map((lease) => [lease.id, lease]));
	const statementById = new Map(statements.map((row) => [row.id, row]));
	const chargesByLease = Map.groupBy(charges, (row) => row.leaseId);
	const changesByLease = Map.groupBy(rentChangeRows, (row) => row.leaseId);
	const refundsByLease = Map.groupBy(refunds, (row) => row.leaseId);

	const statementFilter = options.statementId
		? (statementById.get(options.statementId) ?? null)
		: null;

	const consumedRefundIds = new Set<string>();
	const payouts: SepaPayoutCandidate[] = [];
	for (const [leaseId, leaseCharges] of chargesByLease) {
		const leaseRefunds = refundsByLease.get(leaseId) ?? [];
		const reconciled = reconcileStatementCredits(leaseCharges, leaseRefunds);
		for (const paid of reconciled.payouts.values()) consumedRefundIds.add(paid.id);
		const lease = leaseById.get(leaseId);
		if (!lease) continue;
		for (const { root: charge, amount, successor } of statementPostings(leaseCharges)) {
			if (charge.reversesChargeId !== null || successor || amount >= 0) continue;
			if (reconciled.payouts.has(charge)) continue;
			if (statementFilter && charge.referenceId !== statementFilter.id) continue;
			const rawIban = ibanByLease.get(lease.id) ?? '';
			const statement = charge.referenceId ? statementById.get(charge.referenceId) : undefined;
			const periodText = statement ? statement.periodStart.slice(0, 4) : charge.period.slice(0, 7);
			payouts.push({
				key: `credit:${charge.id}`,
				kind: 'statement_credit',
				referenceId: charge.referenceId ?? charge.id,
				leaseId: lease.id,
				label: leaseLabel(lease),
				recipientName: tenantNameOf(lease.tenants),
				recipientIban: formatIbanOrEmpty(rawIban),
				ibanSource: rawIban ? 'last_payment' : null,
				payoutStatus: 'open',
				matchedBankDate: null,
				amountCents: Math.abs(amount),
				date: charge.dueDate,
				purpose: `BK-Guthaben ${periodText}, ${lease.unit.name}`
			});
		}
	}

	if (!statementFilter) {
		const bankReturnedDeposits = returnedDeposits.filter((row) => row.bankTransactionId !== null);
		for (const settlement of settlements) {
			const lease = leaseById.get(settlement.leaseId);
			if (!lease) continue;
			const alreadyConfirmed = bankReturnedDeposits.some(
				(row) =>
					row.settlementId === settlement.id ||
					(row.leaseId === settlement.leaseId &&
						row.amount === -settlement.payout &&
						row.date >= settlement.date)
			);
			if (alreadyConfirmed) continue;
			// depositSettlements.paymentIban / paymentHolder hold the landlord's receiving account for shortfall GiroCodes, not the tenant's IBAN.
			const rawIban = ibanByLease.get(lease.id) ?? '';
			const ibanSource: SepaIbanSource = rawIban ? 'last_payment' : null;
			const recipientName = tenantNameOf(lease.tenants);
			const targetIban = normalizeIban(rawIban);
			const targetName = normalizePartyName(recipientName);
			const bankMatch = outgoingBankTx.find((tx) => {
				if (tx.amount !== -settlement.payout || tx.bookingDate < settlement.date) return false;
				const txIban = tx.counterpartIban ? normalizeIban(tx.counterpartIban) : null;
				if (targetIban && txIban && targetIban === txIban) return true;
				const txName = normalizePartyName(tx.counterpartName);
				return Boolean(targetName && txName && txName.includes(targetName));
			});
			const paymentMatch = bankMatch
				? undefined
				: (refundsByLease.get(settlement.leaseId) ?? []).find(
						(row) =>
							!consumedRefundIds.has(row.id) &&
							row.amount === -settlement.payout &&
							row.date >= settlement.date
					);
			const matchedBankDate = bankMatch?.bookingDate ?? paymentMatch?.date ?? null;
			payouts.push({
				key: `deposit:${settlement.id}`,
				kind: 'deposit_refund',
				referenceId: settlement.id,
				leaseId: lease.id,
				label: leaseLabel(lease),
				recipientName,
				recipientIban: formatIbanOrEmpty(rawIban),
				ibanSource,
				payoutStatus: matchedBankDate ? 'possibly_paid' : 'open',
				matchedBankDate,
				amountCents: settlement.payout,
				date: settlement.date,
				purpose: `Kautionsrueckzahlung, ${lease.unit.name}`
			});
		}
	}

	const currentMonth = monthOf(date);
	const debits: SepaDirectDebitCandidate[] = leases
		.filter((lease) => isActive(lease, date))
		.flatMap((lease) => {
			const changes = changesByLease.get(lease.id);
			const rentHistory: RentChange[] =
				changes && changes.length > 0
					? changes
					: [{ ...lease.currentRent, validFrom: lease.startDate, status: 'approved' }];
			const amounts = monthlyAmounts(
				rentHistory,
				{ startDate: trackedFrom(lease), endDate: lease.endDate },
				currentMonth
			);
			const amountCents = total(amounts);
			if (amountCents <= 0) return [];
			const rawIban = ibanByLease.get(lease.id) ?? '';
			return [
				{
					leaseId: lease.id,
					label: leaseLabel(lease),
					debtorName: tenantNameOf(lease.tenants),
					debtorIban: formatIbanOrEmpty(rawIban),
					ibanSource: rawIban ? 'last_payment' : null,
					amountCents,
					mandateId: defaultMandateId(lease.id),
					mandateSignedDate: lease.startDate,
					purpose: `Miete ${currentMonth}, ${lease.unit.name}`
				}
			];
		});

	return {
		accounts: accounts.map((account) => ({
			id: account.id,
			name: account.name,
			holder: account.holder,
			iban: account.iban,
			bic: account.bic
		})),
		payouts,
		debits,
		defaultExecutionDate,
		today: date,
		statementFilter
	};
}

export type CreditTransferExportRequest = {
	bankAccountId: string;
	executionDate: IsoDate;
	batchBooking?: boolean;
	items: SepaCreditTransferItem[];
};

export type DirectDebitExportRequest = {
	bankAccountId: string;
	collectionDate: IsoDate;
	creditorId: string;
	sequenceType: SepaSequenceType;
	batchBooking?: boolean;
	items: SepaDirectDebitItem[];
};

/** Validates and generates `pain.001.001.09` XML using a landlord bank account belonging to `accountId`. */
export async function exportCreditTransferXml(
	db: Database,
	accountId: string,
	request: CreditTransferExportRequest,
	now: Date = new Date()
): Promise<{ ok: true; xml: string; filename: string } | { ok: false; message: string }> {
	const accounts = await listBankAccounts(db, accountId);
	const account = accounts.find((row) => row.id === request.bankAccountId);
	if (!account) return { ok: false, message: 'Die gewählte Bankverbindung wurde nicht gefunden.' };
	if (request.executionDate < dayOf(now)) {
		return { ok: false, message: 'Das Ausführungsdatum darf nicht in der Vergangenheit liegen.' };
	}
	if (request.items.length === 0) {
		return { ok: false, message: 'Wähle mindestens eine Auszahlung aus.' };
	}
	for (const item of request.items) {
		const iban = normalizeIban(item.creditorIban);
		if (!iban || !isValidSepaIban(iban)) {
			return { ok: false, message: `Ungültige Empfänger-IBAN für „${item.creditorName}“.` };
		}
		if (!isValidSepaBic(item.creditorBic)) {
			return { ok: false, message: `Ungültige BIC für „${item.creditorName}“.` };
		}
	}
	try {
		const stamp = now.toISOString().slice(0, 10).replaceAll('-', '');
		const xml = buildSepaCreditTransferXml({
			messageId: `MK-CT-${stamp}-${crypto.randomUUID().slice(0, 8).toUpperCase()}`,
			createdAt: now,
			requestedExecutionDate: request.executionDate,
			debtor: {
				name: account.holder,
				iban: account.iban,
				bic: account.bic ?? bankOfIban(account.iban)?.bic ?? null
			},
			batchBooking: request.batchBooking ?? true,
			transfers: request.items.map((item) => ({
				...item,
				creditorIban: normalizeIban(item.creditorIban)!,
				creditorBic: item.creditorBic?.trim() || bankOfIban(item.creditorIban)?.bic || null
			}))
		});
		return {
			ok: true,
			xml,
			filename: `SEPA-Ueberweisung-${request.executionDate}.xml`
		};
	} catch (err) {
		return {
			ok: false,
			message: err instanceof Error ? err.message : 'SEPA-XML konnte nicht erstellt werden.'
		};
	}
}

/** Validates and generates `pain.008.001.08` XML using a landlord bank account belonging to `accountId`. */
export async function exportDirectDebitXml(
	db: Database,
	accountId: string,
	request: DirectDebitExportRequest,
	now: Date = new Date()
): Promise<{ ok: true; xml: string; filename: string } | { ok: false; message: string }> {
	const accounts = await listBankAccounts(db, accountId);
	const account = accounts.find((row) => row.id === request.bankAccountId);
	if (!account) return { ok: false, message: 'Die gewählte Bankverbindung wurde nicht gefunden.' };
	if (request.collectionDate < dayOf(now)) {
		return { ok: false, message: 'Das Einzugsdatum darf nicht in der Vergangenheit liegen.' };
	}
	if (!isValidCreditorId(request.creditorId)) {
		return {
			ok: false,
			message: 'Bitte gib eine gültige SEPA-Gläubiger-ID an (z. B. DE98ZZZ09999999999).'
		};
	}
	if (!sepaSequenceTypes.includes(request.sequenceType)) {
		return { ok: false, message: 'Bitte wähle eine gültige Sequenzart (RCUR, FRST, OOFF, FNAL).' };
	}
	if (request.items.length === 0) {
		return { ok: false, message: 'Wähle mindestens einen Mietvertrag für den Einzug aus.' };
	}
	for (const item of request.items) {
		const iban = normalizeIban(item.debtorIban);
		if (!iban || !isValidSepaIban(iban)) {
			return { ok: false, message: `Ungültige Mieter-IBAN für „${item.debtorName}“.` };
		}
		if (!isValidSepaBic(item.debtorBic)) {
			return { ok: false, message: `Ungültige BIC für „${item.debtorName}“.` };
		}
		if (!item.mandateId.trim()) {
			return { ok: false, message: `Bitte gib eine Mandatsreferenz für „${item.debtorName}“ an.` };
		}
	}
	try {
		const stamp = now.toISOString().slice(0, 10).replaceAll('-', '');
		const xml = buildSepaDirectDebitXml({
			messageId: `MK-DD-${stamp}-${crypto.randomUUID().slice(0, 8).toUpperCase()}`,
			createdAt: now,
			requestedCollectionDate: request.collectionDate,
			creditor: {
				name: account.holder,
				iban: account.iban,
				bic: account.bic ?? bankOfIban(account.iban)?.bic ?? null
			},
			creditorId: request.creditorId,
			sequenceType: request.sequenceType,
			batchBooking: request.batchBooking ?? true,
			debits: request.items.map((item) => ({
				...item,
				debtorIban: normalizeIban(item.debtorIban)!,
				debtorBic: item.debtorBic?.trim() || bankOfIban(item.debtorIban)?.bic || null
			}))
		});
		return {
			ok: true,
			xml,
			filename: `SEPA-Lastschrift-${request.collectionDate}.xml`
		};
	} catch (err) {
		return {
			ok: false,
			message: err instanceof Error ? err.message : 'SEPA-XML konnte nicht erstellt werden.'
		};
	}
}

export function sepaXmlResponse(xml: string, filename: string): Response {
	const safe = filename.replace(/[^A-Za-z0-9._-]/g, '_');
	return new Response(xml, {
		headers: {
			'Content-Type': 'application/xml; charset=utf-8',
			'Content-Disposition': `attachment; filename="${safe}"`,
			'Cache-Control': 'private, no-store'
		}
	});
}
