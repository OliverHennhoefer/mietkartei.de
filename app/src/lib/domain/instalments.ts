import { isIsoDate, isIsoMonth, type IsoDate, type IsoMonth } from '../dates';
import { formatCents } from '../money';

export type Instalment = { dueDate: IsoDate; amount: number };

/** A single month's booked rent and the part still open when the agreement was recorded. */
export type RentArrears = {
	chargeId: string;
	rentMonth: IsoMonth;
	chargeDueDate: IsoDate;
	chargeAmount: number;
	designatedAtStart: number;
	amount: number;
};

export type InstalmentAgreement = RentArrears & {
	createdAt: Date;
	startDate: IsoDate;
	endDate: IsoDate | null;
	terms: Instalment[];
};

export const MAX_INSTALMENTS = 6;

export function termsError(terms: unknown, startDate: IsoDate, amount: number): string | undefined {
	if (!Array.isArray(terms) || terms.length < 2 || terms.length > MAX_INSTALMENTS)
		return `Gib zwei bis ${MAX_INSTALMENTS} Raten mit Datum und Betrag an.`;
	let total = 0;
	let previous = '';
	for (const term of terms) {
		if (
			typeof term?.dueDate !== 'string' ||
			Object.keys(term).some((key) => key !== 'dueDate' && key !== 'amount') ||
			!isIsoDate(term.dueDate) ||
			term.dueDate < startDate ||
			term.dueDate <= previous
		)
			return 'Die erste Rate darf frühestens heute fällig sein. Jedes weitere Datum muss später liegen.';
		if (
			!Number.isSafeInteger(term.amount) ||
			term.amount < 1 ||
			term.amount > amount ||
			term.amount > Number.MAX_SAFE_INTEGER - total
		)
			return 'Jede Rate muss mindestens einen Cent betragen und in den offenen Betrag passen.';
		previous = term.dueDate;
		total += term.amount;
	}
	if (total !== amount)
		return `Die Raten ergeben ${formatCents(total)}. Vereinbare genau den offenen Betrag von ${formatCents(amount)}.`;
	return undefined;
}

/** Restores can include corrected or removed source rents. Validate the immutable snapshot
 * and the agreement history, independent of today's ledger. Intervals are [start, end). */
export function validAgreements(
	rows: Record<string, unknown>[],
	charges: Record<string, unknown>[] = []
): boolean {
	if (!rows.length) return true;
	const originals = new Map(charges.map((row) => [row.id, row]));
	const lastEnd = new Map<string, string>();
	const seenMonths = new Set<string>();
	const ordered = [...rows].sort(
		(a, b) =>
			String(a.startDate).localeCompare(String(b.startDate)) ||
			String(a.endDate ?? '9999-12-31').localeCompare(String(b.endDate ?? '9999-12-31'))
	);
	for (const row of ordered) {
		const {
			chargeId,
			leaseId,
			rentMonth,
			chargeDueDate,
			chargeAmount,
			designatedAtStart,
			startDate,
			endDate,
			amount,
			terms
		} = row;
		const ended = endDate === undefined ? null : endDate;
		if (
			typeof chargeId !== 'string' ||
			!chargeId ||
			typeof leaseId !== 'string' ||
			typeof rentMonth !== 'string' ||
			!isIsoMonth(rentMonth) ||
			typeof chargeDueDate !== 'string' ||
			!isIsoDate(chargeDueDate) ||
			typeof startDate !== 'string' ||
			!isIsoDate(startDate) ||
			chargeDueDate >= startDate ||
			(ended !== null && (typeof ended !== 'string' || !isIsoDate(ended) || ended < startDate)) ||
			typeof amount !== 'number' ||
			!Number.isSafeInteger(amount) ||
			amount < 2 ||
			typeof chargeAmount !== 'number' ||
			!Number.isSafeInteger(chargeAmount) ||
			amount > chargeAmount ||
			typeof designatedAtStart !== 'number' ||
			!Number.isSafeInteger(designatedAtStart) ||
			designatedAtStart < 0 ||
			designatedAtStart > chargeAmount - amount ||
			termsError(terms, startDate, amount) ||
			startDate < (lastEnd.get(leaseId) ?? '')
		)
			return false;
		const monthKey = `${leaseId}\0${rentMonth}`;
		if (seenMonths.has(monthKey)) return false;
		seenMonths.add(monthKey);
		const source = originals.get(chargeId);
		if (
			source &&
			(source.leaseId !== leaseId || source.kind !== 'rent' || source.period !== rentMonth)
		)
			return false;
		lastEnd.set(leaseId, ended ?? '9999-12-31');
	}
	return true;
}

/** Earlier FIFO payments stay with the original rent. Only the excess beyond the
 * scheduled amount can release them when a new payment names that month. */
export function splitDesignation(
	agreement: Pick<RentArrears, 'amount' | 'designatedAtStart'>,
	designated: number
) {
	const scheduled = Math.min(
		agreement.amount,
		Math.max(0, designated - agreement.designatedAtStart)
	);
	return { prior: designated - scheduled, scheduled };
}

type Rent = { id: string; dueDate: IsoDate | null; amount: number };

export function matchesRent(agreement: InstalmentAgreement, rent: Rent | undefined) {
	return (
		rent?.id === agreement.chargeId &&
		rent.dueDate === agreement.chargeDueDate &&
		rent.amount === agreement.chargeAmount
	);
}

type RentPart = { amount: number; dueDate: IsoDate | null; label: string; prior?: true };

/**
 * Replace only the agreed part before applying any payment, even a designated one.
 * The paid part keeps its original place in FIFO, so its payment cannot settle a rate twice.
 * Ending an agreement requires confirmation that the remaining amount is due from today.
 */
export function scheduledRent(
	agreement: InstalmentAgreement,
	rent: Rent,
	asOf: IsoDate
): RentPart[] {
	const ended = agreement.endDate && agreement.endDate <= asOf ? agreement.endDate : null;
	if (!matchesRent(agreement, rent)) {
		// While the source is disputed keep at most its previously covered part in FIFO.
		// Closing explicitly releases the corrected claim, never before its own due date.
		if (!ended)
			return [
				{
					dueDate: rent.dueDate,
					amount: Math.min(rent.amount, agreement.chargeAmount - agreement.amount),
					label: 'Bis zur Vereinbarung',
					prior: true
				}
			];
		return [
			{
				dueDate: rent.dueDate && rent.dueDate > ended ? rent.dueDate : ended,
				amount: rent.amount,
				label: 'Nach Ratenvereinbarung'
			}
		];
	}
	const parts: RentPart[] = [
		{
			dueDate: agreement.chargeDueDate,
			amount: agreement.chargeAmount - agreement.amount,
			label: 'Bis zur Vereinbarung',
			prior: true
		}
	];
	let remainder = 0;
	for (const [index, term] of agreement.terms.entries()) {
		if (ended && term.dueDate > ended) remainder += term.amount;
		else parts.push({ ...term, label: `Rate ${index + 1}/${agreement.terms.length}` });
	}
	if (ended && remainder)
		parts.push({ dueDate: ended, amount: remainder, label: 'Rest nach Ratenvereinbarung' });
	return parts;
}
