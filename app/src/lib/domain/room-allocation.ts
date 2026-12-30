import { addDays, daysInclusive, formatDate, type DateRange } from '../dates';
import { enDate, enNumber } from './statement-calculations';
import { distributeCents } from '../money';
import { formatArea, formatNumber } from '../format';
import type { StatementLease, PersonsEntry } from './statement';
import type { IsoDate } from '../dates';
/** The persons of the lease on a day: the latest entry valid by then, else the earliest one. */
export function personsOn(entries: readonly PersonsEntry[], day: IsoDate): number {
	let current: PersonsEntry | undefined;
	let earliest: PersonsEntry | undefined;
	for (const entry of entries) {
		if (!earliest || entry.validFrom < earliest.validFrom) earliest = entry;
		if (entry.validFrom <= day && (!current || entry.validFrom >= current.validFrom)) {
			current = entry;
		}
	}
	return (current ?? earliest)?.persons ?? 1;
}

export const roomKeys = ['area', 'equal', 'persons', 'fixed'] as const;
export type RoomKey = (typeof roomKeys)[number];
export type RentalRoom = {
	id: string;
	name: string;
	floorArea: number;
	startDate: string;
	endDate: string | null;
};
export type RoomPlan = {
	id?: string;
	validFrom: string;
	sharedKey: RoomKey;
	costKey: RoomKey;
	/** Contractual percentages in hundredths of one percent, indexed by room. */
	shares: Record<string, number>;
	vacancyPersons: number;
};
export type RoomAgreement = {
	id?: string;
	leaseId: string;
	categoryId: string;
	validFrom: string;
	costKey: RoomKey | 'plan';
	share: number | null;
	billing: 'contract' | 'flat' | 'prepayment';
};
export type RoomLayout = { rooms: RentalRoom[]; plans: RoomPlan[]; agreements: RoomAgreement[] };
export type RoomPart = DateRange & {
	unitId: string;
	roomId: string | null;
	roomName: string;
	privateArea?: number;
	sharedArea?: number;
	allocationArea?: number;
	key?: RoomKey;
	leaseId: string | null;
	amount: number;
	detail: string;
	translatedDetail?: string;
	billing: RoomAgreement['billing'];
};
type Weighted = RoomPart & { weight: number };
type Term = { startDate: string; endDate: string | null };
const active = (r: Term, day: string) => r.startDate <= day && (!r.endDate || r.endDate >= day);
function current<T extends { validFrom: string }>(rows: readonly T[], day: string) {
	let last: T | undefined;
	for (const row of rows)
		if (row.validFrom <= day && (!last || row.validFrom > last.validFrom)) last = row;
	return last;
}
const sum = (values: number[]) => values.reduce((a, b) => a + b, 0);

/** Undefined when the apartment as a whole determines vacancy on this day. */
export function roomVacancy(layout: RoomLayout, leases: StatementLease[], day: string) {
	const plan = current(layout.plans, day);
	if (!plan || leases.some((l) => !l.roomId && active(l, day))) return;
	const rooms = layout.rooms.filter((r) => active(r, day));
	if (!rooms.length) return;
	const empty = rooms.filter((r) => !leases.some((l) => l.roomId === r.id && active(l, day)));
	return empty.length * plan.vacancyPersons;
}

export type RoomSplitInput = {
	unitId: string;
	area: number | null;
	layout: RoomLayout;
	leases: StatementLease[];
	range: DateRange;
	categoryId: string;
	amount: number;
	persons: boolean;
	vacancyPersons: number;
};

// Only cut at actual changes. Round the amount for each room before splitting
// that room by tenancy, so a change cannot move a cent between neighbouring rooms.
export function splitRooms({
	unitId,
	area,
	layout,
	leases,
	range,
	amount,
	categoryId,
	vacancyPersons,
	persons
}: RoomSplitInput):
	{ parts: RoomPart[]; error?: undefined } | { error: string; parts?: undefined } {
	const { rooms, plans } = layout;
	const rules = layout.agreements.filter((r) => r.categoryId === categoryId);
	const cuts = new Set([range.start]);
	function add(date: string) {
		if (date > range.start && date <= range.end) cuts.add(date);
	}
	for (const r of [...rooms, ...leases]) {
		add(r.startDate);
		if (r.endDate && r.endDate < range.end) add(addDays(r.endDate, 1));
	}
	for (const change of [...plans, ...rules, ...leases.flatMap((l) => l.persons)])
		add(change.validFrom);
	const starts = [...cuts].sort();
	const slices: Weighted[] = [];
	for (const [index, start] of starts.entries()) {
		const end = index + 1 < starts.length ? addDays(starts[index + 1], -1) : range.end;
		const days = daysInclusive(start, end);
		const contracts = leases.filter((l) => active(l, start));
		const whole = contracts.find((l) => !l.roomId);
		const available = rooms
			.filter((r) => active(r, start))
			.sort((a, b) => a.id.localeCompare(b.id));
		const plan = current(plans, start);
		const problem = (message: string) => ({
			error: formatDate(start) + ' – ' + formatDate(end) + ' · ' + message
		});
		if (whole || !available.length || (!plan && !contracts.length)) {
			if (contracts.length > (whole ? 1 : 0))
				return problem('Prüfe die Vertragslaufzeiten der Zimmer.');
			slices.push({
				start,
				end,
				unitId,
				roomId: null,
				roomName: 'Ganze Wohnung',
				leaseId: whole?.id ?? null,
				billing: 'contract',
				amount: 0,
				weight: days * (persons ? (whole ? personsOn(whole.persons, start) : vacancyPersons) : 1),
				detail: 'Ganze Wohnung',
				...(whole?.letterLanguage === 'en' && { translatedDetail: 'Entire apartment' })
			});
			continue;
		}
		if (!plan) return problem('Lege die vereinbarte Verteilung der WG-Kosten fest.');
		if (!area) return problem('Die Wohnfläche fehlt.');
		const shared = area - sum(available.map((r) => r.floorArea));
		if (shared < -1e-8) return problem('Die Zimmer sind zusammen größer als die Wohnung.');
		const byRoom = new Map(contracts.map((l) => [l.roomId, l]));
		if (
			byRoom.size !== contracts.length ||
			contracts.some((l) => !available.some((r) => r.id === l.roomId))
		)
			return problem('Prüfe die Belegung der Zimmer.');
		const people = available.map((r) => {
			const lease = byRoom.get(r.id);
			return lease ? personsOn(lease.persons, start) : plan.vacancyPersons;
		});
		const heads = sum(people);
		const privateTotal = area - shared;
		const fixed = available.map((r) => (plan.shares[r.id] ?? NaN) / 10000);
		if (
			(plan.sharedKey === 'fixed' || plan.costKey === 'fixed') &&
			(fixed.some((v) => !Number.isFinite(v) || v < 0) || Math.abs(sum(fixed) - 1) > 1e-8)
		)
			return problem('Die festen Anteile müssen zusammen 100 % ergeben.');
		const fractions = available.map((r, i) => {
			switch (plan.sharedKey) {
				case 'equal':
					return 1 / available.length;
				case 'area':
					return r.floorArea / privateTotal;
				case 'persons':
					return people[i] / heads;
				case 'fixed':
					return fixed[i];
			}
		});
		const portions = available.map((room, i) => {
			const lease = byRoom.get(room.id);
			const agreement = lease
				? current(
						rules.filter((a) => a.leaseId === lease.id),
						start
					)
				: undefined;
			const key =
				agreement && agreement.costKey !== 'plan'
					? agreement.costKey
					: persons
						? 'persons'
						: plan.costKey;
			const areaShare = room.floorArea + shared * fractions[i];
			const ratio =
				key === 'area'
					? areaShare / area
					: key === 'persons'
						? people[i] / heads
						: key === 'equal'
							? 1 / available.length
							: agreement?.costKey === 'fixed'
								? (agreement.share ?? 0) / 10000
								: fixed[i];
			const label = (english: boolean) => {
				const of = english ? ' of ' : ' von ';
				const sqm = english ? (value: number) => `${enNumber(value)} m²` : formatArea;
				if (key === 'area') {
					const base = sqm(areaShare) + of + sqm(area);
					if (shared <= 1e-8) return base;
					return (
						base +
						' (' +
						sqm(room.floorArea) +
						(english ? ' room + ' : ' Zimmer + ') +
						sqm(shared * fractions[i]) +
						(english ? ' shared)' : ' Gemeinschaft)')
					);
				}
				if (key === 'persons') return people[i] + of + heads + (english ? ' people' : ' Personen');
				if (key === 'equal') return '1' + of + available.length + (english ? ' rooms' : ' Zimmern');
				return english ? enNumber(100 * ratio) + '%' : formatNumber(100 * ratio) + ' %';
			};
			return {
				ratio,
				part: {
					unitId,
					roomId: room.id,
					roomName: room.name,
					privateArea: room.floorArea,
					sharedArea: shared * fractions[i],
					allocationArea: areaShare,
					key,
					leaseId: lease?.id ?? null,
					start,
					end,
					amount: 0,
					billing: agreement?.billing ?? 'contract',
					weight: ratio * days * (persons ? heads : 1),
					detail: room.name + ' · ' + label(false),
					...(lease?.letterLanguage === 'en' && {
						translatedDetail: room.name + ' · ' + label(true)
					})
				}
			};
		});
		const total = sum(portions.map((p) => p.ratio));
		if (
			portions.some((p) => !Number.isFinite(p.ratio) || p.ratio < 0) ||
			!Number.isFinite(total) ||
			Math.abs(total - 1) > 1e-8
		) {
			return problem(
				'Prüfe die Vereinbarungen für ' +
					available.map((r) => r.name).join(', ') +
					'. Die Summe muss 100 % ergeben.'
			);
		}
		for (const p of portions) slices.push(p.part);
	}
	const groups = new Map<string, Weighted[]>();
	for (const part of slices) {
		const id = part.roomId ?? '';
		const group = groups.get(id) ?? [];
		groups.set(id, group);
		const last = group.at(-1);
		if (
			last &&
			last.leaseId === part.leaseId &&
			last.billing === part.billing &&
			last.detail === part.detail &&
			last.allocationArea === part.allocationArea &&
			addDays(last.end, 1) === part.start
		) {
			last.end = part.end;
			last.weight += part.weight;
		} else group.push(part);
	}
	const ordered = [...groups].sort(([a], [b]) => a.localeCompare(b)).map(([, g]) => g);
	const totals = distributeCents(
		amount,
		ordered.map((g) => sum(g.map((s) => s.weight)))
	);
	if (sum(totals) !== amount) return { error: 'Für die Verteilung fehlen Personentage.' };
	const parts = ordered.flatMap((group, i) => {
		const cents = distributeCents(
			totals[i],
			group.map((p) => p.weight)
		);
		return group.map(({ weight, ...p }, j) => ({
			...p,
			amount: cents[j],
			...(p.translatedDetail && {
				translatedDetail:
					p.translatedDetail +
					(persons && p.key === 'persons' ? ' · ' + enNumber(weight) + ' person-days' : '') +
					' · ' +
					enDate(p.start) +
					' – ' +
					enDate(p.end)
			}),
			detail:
				p.detail +
				(persons && p.key === 'persons' ? ' · ' + formatNumber(weight) + ' Personentage' : '') +
				' · ' +
				formatDate(p.start) +
				' – ' +
				formatDate(p.end)
		}));
	});
	return { parts };
}
