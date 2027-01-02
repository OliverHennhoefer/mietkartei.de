import { today, type IsoDate } from '../dates';
import {
	buildCertificate,
	certificateKindFromSlug,
	type CertificateKind,
	type CertificatePreview,
	type WohnungsgeberMode
} from '../domain/certificates';
import { partiesOn } from '../domain/lease-parties';
import { personName } from '../format';
import { landlordAddress } from './accounts';
import type { Database } from './db';
import { listDepositMovements } from './deposits';
import { getLease } from './leases';
import { listBalances } from './ledger';
import { recipientLines } from './rent-adjustments';

export { certificateKindFromSlug };

export type LeaseCertificateOptions = {
	mode?: WohnungsgeberMode;
	owner?: boolean;
	asOf?: IsoDate;
};

export type LeaseCertificate = CertificatePreview & {
	leaseId: string;
	asOf: IsoDate;
	pdfPath: string;
	ledger?: {
		balance: number;
		overdue: number;
		openSinceDate: IsoDate | null;
		lastPaymentDate: IsoDate | null;
		instalmentActive: boolean;
		instalmentReview: boolean;
	};
};

/**
 * Builds a pre-filled German landlord certificate for a lease in the account.
 * Returns undefined when the lease is missing or when `kuendigung` is requested without an end date.
 */
export async function buildLeaseCertificate(
	db: Database,
	accountId: string,
	leaseId: string,
	kind: CertificateKind,
	options: LeaseCertificateOptions = {}
): Promise<LeaseCertificate | undefined> {
	const lease = await getLease(db, accountId, leaseId);
	if (!lease) return undefined;
	if (kind === 'kuendigung' && !lease.endDate) return undefined;

	const issueDate = today();
	const asOf = options.asOf ?? issueDate;
	const mode: WohnungsgeberMode = options.mode === 'auszug' ? 'auszug' : 'einzug';
	const owner = options.owner ?? true;

	const [landlord, balances, movements] = await Promise.all([
		landlordAddress(db, accountId),
		kind === 'mietschuldenfreiheit'
			? listBalances(db, accountId, { leaseIds: [leaseId], asOf })
			: Promise.resolve([]),
		kind === 'kuendigung' ? listDepositMovements(db, accountId, leaseId) : Promise.resolve([])
	]);

	// For § 19 BMG list everyone moving in on startDate or moving out on endDate; fall back to
	// the lease's current parties if date matching yields none.
	const relevantParties =
		kind === 'wohnungsgeber'
			? (() => {
					const targetDate = mode === 'auszug' ? lease.endDate : lease.startDate;
					const matched = targetDate ? partiesOn(lease.parties, targetDate) : lease.tenants;
					return matched.length > 0 ? matched : lease.tenants;
				})()
			: lease.tenants;

	const ledgerRow = balances[0];
	const ledger =
		kind === 'mietschuldenfreiheit' && ledgerRow
			? {
					balance: ledgerRow.balance,
					overdue: ledgerRow.overdue,
					openSinceDate: ledgerRow.openSinceDate,
					lastPaymentDate: ledgerRow.lastPaymentDate,
					instalmentActive: Boolean(ledgerRow.instalmentActive),
					instalmentReview: Boolean(ledgerRow.instalmentReview),
					asOf
				}
			: undefined;

	const filenameLabel =
		lease.tenants
			.map((tenant) => tenant.lastName)
			.filter(Boolean)
			.join(', ') || lease.unit.name;

	const preview = buildCertificate({
		kind,
		issueDate,
		landlord,
		recipient: recipientLines(lease),
		property: {
			name: lease.property.name,
			street: lease.property.street,
			postalCode: lease.property.postalCode,
			city: lease.property.city,
			unitName: lease.unit.name,
			floor: lease.unit.floor,
			extraUnitNames: lease.extraUnits.map((unit) => unit.name)
		},
		startDate: lease.startDate,
		endDate: lease.endDate,
		terminatedAt: lease.terminatedAt,
		terminatedBy: lease.terminatedBy,
		tenants: relevantParties.map((tenant) => {
			const party = lease.parties.find((entry) => entry.tenant.id === tenant.id);
			return {
				name: personName(tenant),
				joinedOn: party?.joinedOn ?? null,
				leftOn: party?.leftOn ?? null
			};
		}),
		mode,
		owner,
		ledger,
		hasDeposit: lease.securityDeposit > 0 || movements.length > 0,
		filenameLabel
	});
	if (!preview) return undefined;

	const params = new URLSearchParams();
	if (kind === 'wohnungsgeber' && mode === 'auszug') params.set('mode', 'auszug');
	if (kind === 'wohnungsgeber' && !owner) params.set('owner', 'false');
	if (kind === 'mietschuldenfreiheit' && options.asOf) params.set('asOf', options.asOf);
	const query = params.size ? `?${params}` : '';

	return {
		...preview,
		leaseId: lease.id,
		asOf,
		pdfPath: `/api/v1/leases/${lease.id}/certificates/${kind}/pdf${query}`,
		...(ledger
			? {
					ledger: {
						balance: ledger.balance,
						overdue: ledger.overdue,
						openSinceDate: ledger.openSinceDate,
						lastPaymentDate: ledger.lastPaymentDate,
						instalmentActive: ledger.instalmentActive,
						instalmentReview: ledger.instalmentReview
					}
				}
			: {})
	};
}
