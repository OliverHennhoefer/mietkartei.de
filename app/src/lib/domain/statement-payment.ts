import { isValidIban } from '../forms/fields';
import { normalizeIban, normalizeText } from './bank-matching';
import { toWinAnsi } from './win-ansi';
import type { Landlord, LeaseStatement } from './statement';

/** Draft only. The bank id is for a direct repair link, never part of a letter. */
export type PaymentSource = {
	kind: 'lease' | 'property' | 'single' | 'none' | 'unassigned';
	bankId?: string;
};

type Destination =
	| { kind: 'manual'; issue: 'none' | 'unassigned' | 'holder' | 'iban' | 'spelling' }
	| { kind: 'transfer'; holder: string; iban: string };

/** A transfer needs the actual account holder. Never guess from the sender or let the PDF
 * silently spell the beneficiary differently from the bank and the machine-readable code. */
export function paymentDestination(
	landlord: Pick<Landlord, 'iban' | 'paymentHolder'>,
	source?: PaymentSource
): Destination {
	if (source?.kind === 'none' || source?.kind === 'unassigned') {
		return { kind: 'manual', issue: source.kind };
	}
	const holder = normalizeText(landlord.paymentHolder ?? '').normalize();
	if (!holder) return { kind: 'manual', issue: 'holder' };
	const iban = normalizeIban(landlord.iban);
	if (!iban || !isValidIban(iban)) return { kind: 'manual', issue: 'iban' };
	if (toWinAnsi(holder) !== holder) return { kind: 'manual', issue: 'spelling' };
	return { kind: 'transfer', holder, iban };
}

export type PaymentPreview = {
	leaseId: string;
	amount: number;
	justifiedAmount: number;
	destination: Destination | null;
};

export function paymentGroups(
	leases: LeaseStatement[],
	previews: Record<string, PaymentPreview>,
	justified: boolean
) {
	type Group = {
		key: string;
		destination: Destination;
		sharedBankId?: string;
		entries: { lease: LeaseStatement; amount: number }[];
	};
	const groups = new Map<string, Group>();
	for (const lease of leases) {
		const preview = previews[lease.leaseId];
		const { destination } = preview;
		const amount = justified ? preview.justifiedAmount : preview.amount;
		if (amount <= 0 || !destination) continue;
		const key =
			destination.kind === 'manual'
				? destination.issue
				: JSON.stringify([destination.holder, destination.iban]);
		// One link can repair every letter when the same account lacks its holder.
		const bankId = lease.paymentSource?.bankId;
		const group: Group = groups.get(key) ?? { key, destination, sharedBankId: bankId, entries: [] };
		if (group.sharedBankId !== bankId) group.sharedBankId = undefined;
		group.entries.push({ lease, amount });
		groups.set(key, group);
	}
	return [...groups.values()];
}
