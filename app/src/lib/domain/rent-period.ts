import { addMonthsToMonth, isIsoMonth, monthOf, type IsoDate, type IsoMonth } from '../dates';
import { trackedFrom, type ChargeTerm } from './charges';
import { monthlyAmounts, total as rentTotal, type RentChange } from './rents';

const months = [
	'januar',
	'februar',
	'märz',
	'april',
	'mai',
	'juni',
	'juli',
	'august',
	'september',
	'oktober',
	'november',
	'dezember'
];

/** Only an unambiguous single rent month near the booking. Never infer one from the amount. */
export function namedRentPeriod(purpose: string, date: IsoDate): IsoMonth | null {
	const match =
		/^(?:warm|kalt|wohnungs)?miete\s+(?:für\s+)?(?:(\p{L}+|\d{1,2})[ ./-]+(\d{4})|(\d{4})-(\d{2}))$/iu.exec(
			purpose.trim()
		);
	if (!match) return null;
	const name = match[1]?.toLowerCase();
	const month = match[4] ?? (Number(name) || months.indexOf(name) + 1);
	const period = `${match[2] ?? match[3]}-${String(month).padStart(2, '0')}`;
	const booked = monthOf(date);
	return isIsoMonth(period) &&
		period >= addMonthsToMonth(booked, -1) &&
		period <= addMonthsToMonth(booked, 1)
		? period
		: null;
}

/** Reserve designated rent before allocating the rest by age. A future charge
 * may not yet be materialised, but its payment still belongs to that month. */
export function designatedRent(
	charges: readonly { kind: string; period?: IsoMonth; amount: number }[],
	payments: readonly { date: IsoDate; amount: number; rentPeriod?: IsoMonth | null }[],
	asOf: IsoDate,
	terms?: Pick<ChargeTerm, 'startDate' | 'endDate' | 'ledgerStart'> & {
		changes: readonly RentChange[];
	}
) {
	const due = new Map(charges.filter((c) => c.kind === 'rent').map((c) => [c.period, c.amount]));
	const reserved = new Map<IsoMonth, number>();
	let total = 0;
	for (const { date, amount, rentPeriod } of payments) {
		if (!rentPeriod || date > asOf || amount <= 0) continue;
		// An early transfer can exceed next month's rent. Use the same approved
		// terms as the ledger even before that month's charge has been written.
		if (!due.has(rentPeriod) && terms) {
			const term = { startDate: trackedFrom(terms), endDate: terms.endDate };
			const amounts = monthlyAmounts(terms.changes, term, rentPeriod);
			if (amounts.days > 0) due.set(rentPeriod, rentTotal(amounts));
		}
		const limit = due.get(rentPeriod) ?? Infinity;
		const previous = reserved.get(rentPeriod) ?? 0;
		const share = Math.max(0, Math.min(amount, limit - previous));
		reserved.set(rentPeriod, previous + share);
		total += share;
	}
	return { reserved, total };
}
