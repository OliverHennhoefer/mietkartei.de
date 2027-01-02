import { and, desc, eq, gt, lt } from 'drizzle-orm';
import { addDays, monthOf, today, type IsoDate } from '../../dates';
import { leaseTenantName } from '../../domain/addressee';
import { formatIban, normalizeIban } from '../../domain/bank-matching';
import { total } from '../../domain/rents';
import {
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
import { statementPostings } from '../../domain/statement-payouts';
import type { Database } from '../db';
import { depositSettlements, operatingCostStatements, payments, rentCharges } from '../db/schema';
import { leaseLabel, listLeases } from '../leases';
import { listBankAccounts } from './accounts';
import { bankOfIban } from './bank-codes';
import { leasePaymentHistory } from './transactions';

// Server loader and XML builders for ISO 20022 SEPA exports (/bank/sepa and REST API).
// Strictly owner-only at route/operation boundaries because landlord and tenant IBANs are exposed.

export type SepaAccountOption = {
	id: string;
	name: string;
	holder: string;
	iban: string;
	bic: string | null;
};

export type SepaPayoutCandidate = {
	key: string;
	kind: 'statement_credit' | 'deposit_refund';
	referenceId: string;
	leaseId: string;
	label: string;
	recipientName: string;
	recipientIban: string;
	recipientBic: string;
	amountCents: number;
	date: IsoDate | null;
	purpose: string;
};

export type SepaDirectDebitCandidate = {
	leaseId: string;
	label: string;
	debtorName: string;
	debtorIban: string;
	debtorBic: string;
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

/** Latest counterpart IBAN per lease from matched rent or deposit bank transactions. */
export async function knownIbansByLease(
	db: Database,
	accountId: string
): Promise<Map<string, string>> {
	const { leaseByIban } = await leasePaymentHistory(db, accountId);
	const ibanByLease = new Map<string, string>();
	// `leasePaymentHistory` inserts oldest first, so iterating in order leaves the latest IBAN per lease.
	for (const [iban, leaseId] of leaseByIban) {
		ibanByLease.set(leaseId, iban);
	}
	return ibanByLease;
}

function bicFor(iban: string): string {
	return iban ? (bankOfIban(iban)?.bic ?? '') : '';
}

function tenantNameOf(tenants: Parameters<typeof leaseTenantName>[0]): string {
	return leaseTenantName(tenants) || 'Mieter';
}

function ibanFields(ibanByLease: Map<string, string>, leaseId: string) {
	const iban = ibanByLease.get(leaseId) ?? '';
	return { formatted: iban ? formatIban(iban) : '', bic: bicFor(iban) };
}

function defaultMandateId(leaseId: string): string {
	return `MK-${leaseId
		.replace(/[^A-Za-z0-9]/g, '')
		.slice(0, 12)
		.toUpperCase()}`;
}

/** Loads bank accounts, open credit/deposit payouts, and active lease direct-debit candidates. */
export async function loadSepaContext(
	db: Database,
	accountId: string,
	options: { statementId?: string | null; today?: IsoDate } = {}
): Promise<SepaPageContext> {
	const date = options.today ?? today();
	const defaultExecutionDate = addDays(date, 2);
	const [accounts, leases, ibanByLease, charges, refunds, settlements, statements] =
		await Promise.all([
			listBankAccounts(db, accountId),
			listLeases(db, accountId),
			knownIbansByLease(db, accountId),
			db
				.select({
					id: rentCharges.id,
					referenceId: rentCharges.referenceId,
					leaseId: rentCharges.leaseId,
					period: rentCharges.period,
					dueDate: rentCharges.dueDate,
					amount: rentCharges.amount,
					reversesChargeId: rentCharges.reversesChargeId
				})
				.from(rentCharges)
				.where(
					and(eq(rentCharges.accountId, accountId), eq(rentCharges.kind, 'statement_balance'))
				),
			db
				.select({ leaseId: payments.leaseId, amount: payments.amount })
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
					id: operatingCostStatements.id,
					periodStart: operatingCostStatements.periodStart,
					periodEnd: operatingCostStatements.periodEnd
				})
				.from(operatingCostStatements)
				.where(eq(operatingCostStatements.accountId, accountId))
		]);

	const leaseById = new Map(leases.map((lease) => [lease.id, lease]));
	const statementById = new Map(statements.map((row) => [row.id, row]));
	const paidRefunds = refunds.map((row) => `${row.leaseId}:${row.amount}`);

	const statementFilter = options.statementId
		? (statementById.get(options.statementId) ?? null)
		: null;

	const payouts: SepaPayoutCandidate[] = [];
	for (const { root: charge, amount, successor } of statementPostings(charges)) {
		if (charge.reversesChargeId !== null || successor || amount >= 0) continue;
		const paidIndex = paidRefunds.indexOf(`${charge.leaseId}:${amount}`);
		if (paidIndex >= 0) {
			paidRefunds.splice(paidIndex, 1);
			continue;
		}
		if (statementFilter && charge.referenceId !== statementFilter.id) continue;
		const lease = leaseById.get(charge.leaseId);
		if (!lease) continue;
		const bank = ibanFields(ibanByLease, lease.id);
		const statement = charge.referenceId ? statementById.get(charge.referenceId) : undefined;
		const periodText = statement
			? `${statement.periodStart.slice(0, 4)}`
			: charge.period.slice(0, 7);
		const recipientName = tenantNameOf(lease.tenants);
		payouts.push({
			key: `credit:${charge.id}`,
			kind: 'statement_credit',
			referenceId: charge.referenceId ?? charge.id,
			leaseId: lease.id,
			label: leaseLabel(lease),
			recipientName,
			recipientIban: bank.formatted,
			recipientBic: bank.bic,
			amountCents: Math.abs(amount),
			date: charge.dueDate,
			purpose: `BK-Guthaben ${periodText}, ${lease.unit.name}`
		});
	}

	if (!statementFilter) {
		for (const settlement of settlements) {
			const lease = leaseById.get(settlement.leaseId);
			if (!lease) continue;
			const bank = ibanFields(ibanByLease, lease.id);
			payouts.push({
				key: `deposit:${settlement.id}`,
				kind: 'deposit_refund',
				referenceId: settlement.id,
				leaseId: lease.id,
				label: leaseLabel(lease),
				recipientName: tenantNameOf(lease.tenants),
				recipientIban: bank.formatted,
				recipientBic: bank.bic,
				amountCents: settlement.payout,
				date: settlement.date,
				purpose: `Kautionsrueckzahlung, ${lease.unit.name}`
			});
		}
	}

	const currentMonth = monthOf(date);
	const debits: SepaDirectDebitCandidate[] = leases
		.filter((lease) => lease.active && total(lease.currentRent) > 0)
		.map((lease) => {
			const bank = ibanFields(ibanByLease, lease.id);
			return {
				leaseId: lease.id,
				label: leaseLabel(lease),
				debtorName: tenantNameOf(lease.tenants),
				debtorIban: bank.formatted,
				debtorBic: bank.bic,
				amountCents: total(lease.currentRent),
				mandateId: defaultMandateId(lease.id),
				mandateSignedDate: lease.startDate,
				purpose: `Miete ${currentMonth}, ${lease.unit.name}`
			};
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
