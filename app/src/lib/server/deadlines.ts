import { and, desc, eq, isNotNull, isNull } from 'drizzle-orm';
import {
	addDays,
	addMonths,
	addMonthsToMonth,
	daysBetween,
	firstOfMonth,
	formatDate,
	monthOf,
	today as todayInBerlin,
	type IsoDate
} from '../dates';
import { balanceAt } from '../domain/loans';
import { trackedFrom } from '../domain/charges';
import { EXACT_READING_DAYS } from '../domain/consumption';
import { co2Deadline } from '../domain/co2';
import { comparativeSchedule, consentDeadline, lawsuitDeadline } from '../domain/comparative-rent';
import { depositInstalments } from '../domain/deposit';
import {
	formatPercent,
	indexSituation,
	lastBaseRentChange,
	meetsIndexThreshold,
	type HistoryChange,
	type IndexValueRow
} from '../domain/index-rent';
import { nextCancellation, noticeDeadline } from '../domain/insurance';
import { leaseEndDeadlines } from '../domain/lease-end';
import { calibrationDeadline } from '../domain/meter-calibration';
import { objectionDeadline, periodLabel, statementDeadline } from '../domain/statement';
import { insuranceKindLabels } from '../labels';
import { leaseTenantName } from '../domain/addressee';
import { formatCents } from '../money';
import type { Database } from './db';
import {
	co2CostSplits,
	consumerPriceIndex,
	deadlineReminders,
	depositTransactions,
	equipment,
	insurancePolicies,
	loans,
	meterReadings,
	meters,
	operatingCostStatements,
	properties,
	rentChanges,
	statementResults,
	units
} from './db/schema';
import { listBankSyncAlerts, type BankSyncAlert } from './bank/sync';
import { cite, type Citation } from './law';
import { leaseLabel, listLeases, type LeaseSummary } from './leases';
import { meterLabel } from './operating-costs/meters';

// Fristen: deadlines that follow from the data, computed on every request and never stored. Each
// row links to the page where the matter is handled. Rows that only inform (a date to know,
// nothing the landlord has to do by then) leave the visible list after their reminder date; rows that name
// something to do stay and are marked overdue. A lease entered after it began is tracked from its
// ledger start ("Mietkonto führen ab"): what fell due before that day, such as the deposit
// instalments of a tenancy from 2015, was handled before the app and is not listed.

export type DeadlineKind =
	| 'statement'
	| 'objection'
	| 'lease_end'
	| 'deposit_instalment'
	| 'deposit_return'
	| 'graduated_step'
	| 'index_proposal'
	| 'comparative_possible'
	| 'comparative_consent'
	| 'co2_reimbursement'
	| 'meter_reading'
	| 'meter_calibration'
	| 'maintenance_contract'
	| 'loan_review'
	| 'insurance_notice'
	| 'insurance_end';

/**
 * The law each kind of deadline follows from; none where no statute sets it (the lease end, the
 * deposit return, insurance). The final meter reading has none either: § 9b HeizkostenV covers
 * heating and hot water meters only, the row also stands for cold water and electricity.
 */
export const deadlineLegalBasis: Record<DeadlineKind, Citation[]> = {
	statement: [cite('bgb-556', 'Abs. 3 Satz 2 und 3')],
	objection: [cite('bgb-556', 'Abs. 3 Satz 5 und 6')],
	lease_end: [],
	deposit_instalment: [cite('bgb-551', 'Abs. 2')],
	deposit_return: [],
	graduated_step: [cite('bgb-557a')],
	index_proposal: [cite('bgb-557b', 'Abs. 2 und 3')],
	comparative_possible: [cite('bgb-558', 'Abs. 1 und 3')],
	comparative_consent: [cite('bgb-558b', 'Abs. 1 und 2')],
	co2_reimbursement: [cite('co2kostaufg-6', 'Abs. 2')],
	meter_reading: [],
	// The individual date can have another basis. Only suggestions name § 34 MessEV.
	meter_calibration: [],
	maintenance_contract: [],
	loan_review: [],
	insurance_notice: [],
	insurance_end: []
};

export type Deadline = {
	kind: DeadlineKind;
	date: IsoDate;
	/** German, e.g. "Betriebskostenabrechnung 2025". */
	title: string;
	detail?: string;
	href: string;
	/** A statement keeps its billing period when a draft or correction changes its link. */
	statementPeriod?: string;
	/** Links used by earlier calendars for this statement, oldest first. */
	calendarHrefs?: string[];
	leaseId?: string;
	meterId?: string;
	calibrationSource?: 'record' | 'suggestion';
	propertyId: string;
	overdue: boolean;
	/** Set on the reminder views only. The source date remains the legal/contractual date. */
	originalDate?: IsoDate;
	/** A concrete increase meeting the lease's configured minimum, not the annual lead. */
	indexThresholdReached?: boolean;
	hidden?: boolean;
	note?: string;
};

/** A new billing year, instalment or renewal must never inherit an earlier dismissal. */
export function occurrence(deadline: Omit<Deadline, 'overdue'>) {
	return JSON.stringify([
		deadline.kind,
		deadline.propertyId,
		deadline.leaseId,
		deadline.originalDate ?? deadline.date,
		deadline.statementPeriod ?? deadline.href,
		// Different claim years may fall on the same day. No other key depends on a label.
		deadline.kind === 'co2_reimbursement' ? deadline.title : null
	]);
}

export type DeadlineFilter = {
	/** Statements and the public API always use the facts, without reminder settings. */
	reminders?: 'visible' | 'all';
	/** Earliest date to include; overdue rows are included whatever `from` says. */
	from?: IsoDate;
	/** Latest date to include. */
	to?: IsoDate;
	/** The current date; tests pass a fixed one. */
	today?: IsoDate;
};

function leaseDetail(lease: LeaseSummary): string {
	const names = leaseTenantName(lease.tenants);
	return names ? `${names} · ${leaseLabel(lease)}` : leaseLabel(lease);
}

/** Also identifies an earlier notice while a lower VPI or a draft suppresses the reminder. */
export function indexReminderLink(leaseId: string, propertyId: string) {
	return {
		kind: 'index_proposal' as const,
		leaseId,
		propertyId,
		title: 'Indexanpassung frühestens möglich',
		href: `/vertraege/${leaseId}/miethoehe`
	};
}

/** Keep the earliest sending date as the identity of this opportunity, even as the VPI changes. */
function indexReminder(
	lease: LeaseSummary,
	history: HistoryChange[],
	values: IndexValueRow[],
	today: IsoDate
) {
	const { waitingUntil, provisionalFrom, proposal, pending, refusal } = indexSituation(
		lease,
		history,
		values,
		today
	);
	if (!waitingUntil || pending) return;
	// A letter sent this month takes effect on the first of the month after next.
	const date = firstOfMonth(
		addMonthsToMonth(monthOf(waitingUntil), waitingUntil.endsWith('-01') ? -2 : -1)
	);
	const threshold = lease.indexThresholdPercent;
	if (!refusal && proposal && (!lease.endDate || provisionalFrom <= lease.endDate)) {
		if (threshold !== null && !meetsIndexThreshold(proposal, threshold)) return;
		return {
			date,
			mode: 'opportunity' as const,
			text: `VPI um ${formatPercent(proposal.percent)} gestiegen · neue Kaltmiete ${formatCents(proposal.newBaseRent)} bei Zugang heute ab ${formatDate(provisionalFrom)}`
		};
	}
	// Suppress the advance reminder only when a valid calculation exists under a threshold.
	if (threshold !== null && proposal) return;
	return {
		date,
		mode: 'info' as const,
		text: `Erhöhung kann ab ${formatDate(date)} verlangt werden und frühestens ab ${formatDate(waitingUntil)} gelten; letzte Änderung der Kaltmiete am ${formatDate(lastBaseRentChange(history)!)}`
	};
}

type Period = { start: IsoDate; end: IsoDate };

export function hasPrepayments(lease: LeaseSummary) {
	return lease.operatingCostModel === 'prepayment' || lease.heatingCostModel === 'prepayment';
}

/**
 * The ended billing periods of a property that overlap one of its leases, from the first lease
 * on: the periods of its statements as they are, calendar years before the first statement (the
 * last one cut short where that statement starts), and after a statement twelve months each in
 * its rhythm until the next statement or today.
 */
export function billingPeriods(
	statements: { periodStart: IsoDate; periodEnd: IsoDate }[],
	leases: Period[],
	today: IsoDate
): Period[] {
	if (leases.length === 0) return [];
	const known = [
		...new Map(
			statements.map((row) => [
				`${row.periodStart}:${row.periodEnd}`,
				{ start: row.periodStart, end: row.periodEnd }
			])
		).values()
	].sort((a, b) => a.start.localeCompare(b.start));
	const periods: Period[] = [];
	// From the first statement on, even one before every lease, so that its rhythm carries over.
	let cursor = leases.reduce(
		(min, lease) => (lease.start < min ? lease.start : min),
		known[0]?.start ?? '9999-12-31'
	);
	let previous: Period | undefined;
	while (cursor <= today) {
		const next = known.find((period) => period.end >= cursor);
		let period: Period;
		if (next && next.start <= cursor) {
			period = next;
		} else {
			period = previous
				? { start: cursor, end: addDays(addMonths(cursor, 12), -1) }
				: { start: `${cursor.slice(0, 4)}-01-01`, end: `${cursor.slice(0, 4)}-12-31` };
			if (next && period.end >= next.start) period.end = addDays(next.start, -1);
		}
		if (period.end > today) break;
		if (leases.some((lease) => lease.start <= period.end && lease.end >= period.start)) {
			periods.push(period);
		}
		previous = period;
		cursor = addDays(period.end, 1);
	}
	return periods;
}

/** Look ahead a full year so the period containing the last day is included even if still running. */
export function finalBillingPeriod(
	statements: { periodStart: IsoDate; periodEnd: IsoDate }[],
	end: IsoDate
) {
	const year = end.slice(0, 4);
	return (
		billingPeriods(statements, [{ start: end, end }], addMonths(end, 12))[0] ?? {
			start: `${year}-01-01`,
			end: `${year}-12-31`
		}
	);
}

/** Consumption is split at the start of the next occupancy (including a vacancy).
 * At the end of the billing period or the meter's lifetime the last day itself is the bound. */
export function finalReadingDate(
	end: IsoDate,
	periodEnd: IsoDate | undefined,
	removedAt: IsoDate | null
) {
	return periodEnd && end < periodEnd && removedAt !== end ? addDays(end, 1) : end;
}

/**
 * Every deadline of the account sorted by date: the ones to do (overdue ones included, whatever
 * `from` says) and the ones to know about that lie ahead. The number of queries is independent of account size.
 */
export async function listDeadlines(
	db: Database,
	accountId: string,
	filter: DeadlineFilter = {}
): Promise<Deadline[]> {
	const today = filter.today ?? todayInBerlin();
	const allLeases = await listLeases(db, accountId);
	const indexed = (lease: LeaseSummary) =>
		lease.rentModel === 'indexed' &&
		lease.kind === 'residential' &&
		(!lease.endDate || lease.endDate >= today);
	const [
		changeRows,
		indexValues,
		depositRows,
		statementRows,
		resultRows,
		splitRows,
		meterRows,
		readingRows,
		policyRows,
		contracts,
		loanRows,
		reminders
	] = await Promise.all([
		db.select().from(rentChanges).where(eq(rentChanges.accountId, accountId)),
		// The same newest stored value as on Miethöhe, once for all leases. This read never fetches.
		allLeases.some(indexed)
			? db
					.select()
					.from(consumerPriceIndex)
					.orderBy(desc(consumerPriceIndex.month), desc(consumerPriceIndex.baseYear))
					.limit(1)
			: [],
		db
			.select({
				leaseId: depositTransactions.leaseId,
				amount: depositTransactions.amount,
				kind: depositTransactions.kind
			})
			.from(depositTransactions)
			.where(eq(depositTransactions.accountId, accountId)),
		db
			.select({
				id: operatingCostStatements.id,
				propertyId: operatingCostStatements.propertyId,
				periodStart: operatingCostStatements.periodStart,
				periodEnd: operatingCostStatements.periodEnd,
				version: operatingCostStatements.version,
				status: operatingCostStatements.status
			})
			.from(operatingCostStatements)
			.where(eq(operatingCostStatements.accountId, accountId)),
		db
			.select({
				statementId: statementResults.statementId,
				leaseId: statementResults.leaseId,
				deliveredOn: statementResults.deliveredOn
			})
			.from(statementResults)
			.where(eq(statementResults.accountId, accountId)),
		db
			.select({
				leaseId: co2CostSplits.leaseId,
				year: co2CostSplits.year,
				amount: co2CostSplits.amount,
				claimedOn: co2CostSplits.claimedOn
			})
			.from(co2CostSplits)
			.where(eq(co2CostSplits.accountId, accountId)),
		db
			.select({
				id: meters.id,
				propertyId: meters.propertyId,
				propertyName: properties.name,
				archivedAt: properties.archivedAt,
				unitId: meters.unitId,
				unitName: units.name,
				kind: meters.kind,
				unit: meters.unit,
				serialNumber: meters.serialNumber,
				calibrationYear: meters.calibrationYear,
				calibrationDueDate: meters.calibrationDueDate,
				installedAt: meters.installedAt,
				removedAt: meters.removedAt
			})
			.from(meters)
			.innerJoin(
				properties,
				and(eq(properties.id, meters.propertyId), eq(properties.accountId, accountId))
			)
			.leftJoin(
				units,
				and(
					eq(units.id, meters.unitId),
					eq(units.accountId, accountId),
					eq(units.propertyId, meters.propertyId)
				)
			)
			.where(eq(meters.accountId, accountId)),
		db
			.select({ meterId: meterReadings.meterId, readAt: meterReadings.readAt })
			.from(meterReadings)
			.where(eq(meterReadings.accountId, accountId)),
		db
			.select({
				id: insurancePolicies.id,
				propertyId: insurancePolicies.propertyId,
				propertyName: properties.name,
				kind: insurancePolicies.kind,
				insurer: insurancePolicies.insurer,
				renewalDate: insurancePolicies.renewalDate,
				noticeMonths: insurancePolicies.noticeMonths,
				endDate: insurancePolicies.endDate
			})
			.from(insurancePolicies)
			.innerJoin(properties, eq(insurancePolicies.propertyId, properties.id))
			.where(eq(insurancePolicies.accountId, accountId)),
		db
			.select({
				id: equipment.id,
				name: equipment.name,
				propertyId: equipment.propertyId,
				property: properties.name,
				review: equipment.contractReviewOn
			})
			.from(equipment)
			.innerJoin(properties, eq(equipment.propertyId, properties.id))
			.where(
				and(
					eq(equipment.accountId, accountId),
					isNotNull(equipment.contractReviewOn),
					isNull(properties.archivedAt)
				)
			),
		db
			.select({ loan: loans, property: properties.name })
			.from(loans)
			.innerJoin(properties, eq(loans.propertyId, properties.id))
			.where(and(eq(loans.accountId, accountId), isNull(properties.archivedAt))),
		filter.reminders
			? db.select().from(deadlineReminders).where(eq(deadlineReminders.accountId, accountId))
			: []
	]);

	const leaseById = new Map(allLeases.map((lease) => [lease.id, lease]));
	const byOccurrence = new Map(reminders.map((row) => [row.occurrence, row]));
	const deadlines: Deadline[] = [];
	const openOpportunities = new Set<Deadline>();
	// A new occurrence can already be due while the previous reminder is still pending.
	const push = (
		deadline: Omit<Deadline, 'overdue'>,
		mode: 'action' | 'info' | 'postponed' | 'opportunity' = 'action'
	) => {
		const reminder = byOccurrence.size ? byOccurrence.get(occurrence(deadline)) : undefined;
		if (reminder?.hidden && filter.reminders === 'visible') return;
		const date =
			reminder?.remindOn && reminder.remindOn > deadline.date ? reminder.remindOn : deadline.date;
		if (mode === 'postponed' && (!reminder?.remindOn || date < today)) return;
		// A hidden opportunity remains editable while its source still applies.
		if (mode === 'info' && date < today && !reminder?.hidden) return;
		// Something to do that fell due before the lease's tracking start was done before the app.
		const lease =
			mode === 'action' && deadline.leaseId ? leaseById.get(deadline.leaseId) : undefined;
		if (lease && deadline.date < trackedFrom(lease)) return;
		const entry: Deadline = {
			...deadline,
			date,
			// A rent increase can still be proposed when the lease was entered after this date.
			// It is an opportunity, never a missed obligation.
			overdue: mode !== 'opportunity' && date < today,
			...(reminder && { hidden: reminder.hidden, note: reminder.note ?? undefined }),
			...(date !== deadline.date && {
				originalDate: deadline.date,
				detail: [
					`Erinnerung · Ursprünglicher Termin: ${formatDate(deadline.date)}`,
					deadline.detail
				]
					.filter(Boolean)
					.join(' · ')
			})
		};
		if (mode === 'opportunity' && date < today) openOpportunities.add(entry);
		deadlines.push(entry);
	};

	// Betriebskostenabrechnung (§ 556 Abs. 3 BGB): per property and ended billing period with a
	// residential lease, until an approved statement for that period exists; then per residential
	// lease of that statement until its delivery is recorded, since the deadline is about the
	// statement reaching the tenant. The periods are those of the property's statements; before the
	// first one they are calendar years, after the last one they continue its rhythm (a July to June
	// period is followed by the next July to June). Periods before a lease's ledger start are not the
	// app's business.
	const leasesByProperty = new Map<string, { start: IsoDate; end: IsoDate }[]>();
	for (const lease of allLeases) {
		if (lease.kind !== 'residential') continue;
		// A lease with Pauschale or Inklusivmiete for both cost groups gets no statement, nor one
		// with a Pauschale whose tenant buys the heat themselves.
		if (!hasPrepayments(lease)) continue;
		const start = trackedFrom(lease);
		let ranges = leasesByProperty.get(lease.property.id);
		if (!ranges) leasesByProperty.set(lease.property.id, (ranges = []));
		ranges.push({ start, end: lease.endDate ?? '9999-12-31' });
	}
	for (const [propertyId, ranges] of leasesByProperty) {
		const property = allLeases.find((lease) => lease.property.id === propertyId)?.property;
		const statements = statementRows.filter((row) => row.propertyId === propertyId);
		for (const period of billingPeriods(statements, ranges, today)) {
			const deadline = statementDeadline(period.end);
			const label = periodLabel(period.start, period.end);
			const statementPeriod = `${period.start}/${period.end}`;
			const approved = statements.filter(
				(row) =>
					row.status === 'approved' &&
					row.periodStart === period.start &&
					row.periodEnd === period.end
			);
			if (approved.length === 0) {
				const draft = statements.find(
					(row) =>
						row.status === 'draft' &&
						row.periodStart === period.start &&
						row.periodEnd === period.end
				);
				const create = `/betriebskosten?objekt=${propertyId}&von=${period.start}&bis=${period.end}&neu`;
				const href = draft ? `/betriebskosten/abrechnungen/${draft.id}` : create;
				push({
					kind: 'statement',
					statementPeriod,
					// 0.18.0 linked to the overview. Later builds linked straight to the form or draft.
					calendarHrefs: ['/betriebskosten', create, ...(draft ? [href] : [])],
					date: deadline,
					title: `Betriebskostenabrechnung ${label}`,
					detail: `${property?.name ?? 'Objekt'}: die Abrechnung muss den Mietern bis zum ${formatDate(deadline)} zugehen.`,
					href,
					propertyId
				});
				continue;
			}
			// A delivery of any version (the original or a correction) meets the deadline; an
			// undelivered lease links to the latest version.
			approved.sort((a, b) => b.version - a.version);
			const results = approved.flatMap((statement) =>
				resultRows.filter((row) => row.statementId === statement.id)
			);
			for (const [leaseId, versions] of Map.groupBy(results, (row) => row.leaseId)) {
				if (versions.some((row) => row.deliveredOn)) continue;
				const lease = leaseById.get(leaseId);
				if (!lease || lease.kind !== 'residential') continue;
				const links = versions.map((row) => `/betriebskosten/abrechnungen/${row.statementId}`);
				push({
					kind: 'statement',
					statementPeriod,
					calendarHrefs: links.toReversed(),
					date: deadline,
					title: `Betriebskostenabrechnung ${label} zustellen`,
					detail: `${leaseDetail(lease)}: die Abrechnung muss bis zum ${formatDate(deadline)} zugehen; trag die Zustellung ein.`,
					href: links[0],
					leaseId,
					propertyId
				});
			}
		}
	}

	// Einwendungsfrist: the tenant may object until the end of the twelfth month after receiving
	// the statement.
	const statementById = new Map(statementRows.map((row) => [row.id, row]));
	for (const result of resultRows) {
		const lease = leaseById.get(result.leaseId);
		const statement = statementById.get(result.statementId);
		if (!lease || !statement || !result.deliveredOn) continue;
		push(
			{
				kind: 'objection',
				date: objectionDeadline(result.deliveredOn),
				title: `Einwendungsfrist Betriebskostenabrechnung ${periodLabel(statement.periodStart, statement.periodEnd)}`,
				detail: `${leaseDetail(lease)} · zugestellt am ${formatDate(result.deliveredOn)}`,
				href: `/betriebskosten/abrechnungen/${statement.id}`,
				leaseId: lease.id,
				propertyId: lease.property.id
			},
			'info'
		);
	}

	// Per lease: end, deposit, Staffel, index, § 558, CO₂, meters.
	const changesByLease = Map.groupBy(changeRows, (change) => change.leaseId);
	for (const list of changesByLease.values()) {
		list.sort((a, b) => a.validFrom.localeCompare(b.validFrom));
	}
	const metersByUnit = new Map<string, typeof meterRows>();
	for (const meter of meterRows) {
		// Once per physical meter, even for an empty building or several leases of a unit.
		const calibration = calibrationDeadline(meter, today);
		if (calibration?.active && !meter.archivedAt && (!meter.unitId || meter.unitName !== null)) {
			const source = calibration.suggested
				? `Vorschlag ab ${meter.calibrationYear} (§ 34 MessEV)`
				: 'laut Nachweis';
			push({
				kind: 'meter_calibration',
				date: calibration.date,
				title: 'Eichfrist prüfen',
				detail: `${meter.propertyName} · ${meter.unitName ?? 'Gebäude'} · ${meterLabel(meter)} · ${source}`,
				href: `/objekte/${meter.propertyId}/zaehler?meter=${encodeURIComponent(meter.id)}#eichfrist`,
				propertyId: meter.propertyId,
				meterId: meter.id,
				calibrationSource: calibration.suggested ? 'suggestion' : 'record'
			});
		}
		if (!meter.unitId) continue;
		const list = metersByUnit.get(meter.unitId);
		if (list) list.push(meter);
		else metersByUnit.set(meter.unitId, [meter]);
	}

	for (const lease of allLeases) {
		const base = { leaseId: lease.id, propertyId: lease.property.id };
		const detail = leaseDetail(lease);
		const ended = lease.endDate !== null && lease.endDate < today;
		const movements = depositRows.filter((row) => row.leaseId === lease.id);

		if (lease.endDate) {
			const end = leaseEndDeadlines(lease.endDate);
			push(
				{
					kind: 'lease_end',
					date: lease.endDate,
					title: 'Vertragsende',
					detail,
					href: `/vertraege/${lease.id}`,
					...base
				},
				'info'
			);

			// Kaution abrechnen: 6 months after the end, until the movements net to zero. A lease
			// without any movement still has the agreed deposit to settle.
			const net = movements.reduce((sum, row) => sum + row.amount, 0);
			const settled = movements.length > 0 ? net === 0 : lease.securityDeposit === 0;
			if (!settled) {
				push({
					kind: 'deposit_return',
					date: end.settleDeposit,
					title: 'Kaution abrechnen',
					detail,
					href: `/vertraege/${lease.id}/kaution`,
					...base
				});
			}

			// Zählerstände ablesen at the end, when the unit has meters in place on that day and no
			// final reading yet. A meter removed before the end or installed after it is not read.
			const endDate = end.readMeters;
			const missingReading = [lease.unit, ...lease.extraUnits].some((unit) => {
				const active = (metersByUnit.get(unit.id) ?? []).filter(
					(meter) =>
						(meter.installedAt === null || meter.installedAt <= endDate) &&
						(meter.removedAt === null || meter.removedAt >= endDate)
				);
				if (!active.length) return false;
				const period = hasPrepayments(lease)
					? finalBillingPeriod(
							statementRows.filter((row) => row.propertyId === unit.propertyId),
							endDate
						)
					: null;
				return active.some((meter) => {
					const date = finalReadingDate(endDate, period?.end, meter.removedAt);
					return !readingRows.some(
						(reading) =>
							reading.meterId === meter.id &&
							Math.abs(daysBetween(date, reading.readAt)) <= EXACT_READING_DAYS
					);
				});
			});
			if (missingReading) {
				push({
					kind: 'meter_reading',
					date: endDate,
					title: 'Zählerstände ablesen',
					detail,
					href: `/objekte/${lease.property.id}/zaehler`,
					...base
				});
			}
		}

		// Kaution in drei Raten (§ 551 Abs. 2 BGB), due with the first three rents (not before the
		// lease starts), until the received amount covers them. An ended lease collects no deposit
		// any more.
		if (!ended) {
			const received = movements
				.filter((row) => row.kind === 'received')
				.reduce((sum, row) => sum + row.amount, 0);
			const instalments = depositInstalments({ ...lease, state: lease.property.state });
			let covered = 0;
			for (const [index, instalment] of instalments.entries()) {
				covered += instalment.amount;
				if (received >= covered) continue;
				push({
					kind: 'deposit_instalment',
					date: instalment.dueDate,
					title: `Kaution: ${index + 1}. Rate fällig`,
					detail: `${formatCents(instalment.amount)} von ${formatCents(lease.securityDeposit)} · ${detail}`,
					href: `/vertraege/${lease.id}/kaution`,
					...base
				});
			}
		}

		const history = changesByLease.get(lease.id) ?? [];

		// The next Staffel step, to know about.
		if (lease.rentModel === 'graduated' && !ended) {
			for (const next of history) {
				if (next.status !== 'approved' || next.reason !== 'graduated') continue;
				const upcoming = next.validFrom > today;
				if (!upcoming && !byOccurrence.size) continue;
				push(
					{
						kind: 'graduated_step',
						date: next.validFrom,
						title: upcoming ? 'Nächste Mietstaffel' : 'Mietstaffel',
						detail: `Kaltmiete ${formatCents(next.baseRent)} ab ${formatDate(next.validFrom)} · ${detail}`,
						href: `/vertraege/${lease.id}/miethoehe`,
						...base
					},
					upcoming ? 'info' : 'postponed'
				);
				if (upcoming) break;
			}
		}

		if (indexed(lease)) {
			const reminder = indexReminder(lease, history, indexValues, today);
			if (reminder) {
				push(
					{
						...indexReminderLink(lease.id, lease.property.id),
						date: reminder.date,
						...(filter.reminders &&
							reminder.mode === 'opportunity' &&
							lease.indexThresholdPercent !== null && { indexThresholdReached: true }),
						detail: `${reminder.text} · ${detail}`
					},
					reminder.mode
				);
			}
		}

		// § 558: the earliest day to ask for an increase to the Vergleichsmiete, to know about, and a
		// demand waiting for the tenant's consent: first the consent period, then the three months
		// to sue for it (§ 558b Abs. 2 BGB).
		if (lease.rentModel === 'fixed' && lease.kind === 'residential' && !ended) {
			const demands = history.filter(
				(change) =>
					change.status === 'proposed' && change.reason === 'comparative' && change.deliveredOn
			);
			const { cappingPercent } = lease.property;
			const next =
				!lease.roomId && demands.length === 0
					? comparativeSchedule(history, cappingPercent).next
					: undefined;
			if (next && (!lease.endDate || next.validFrom <= lease.endDate)) {
				push(
					{
						kind: 'comparative_possible',
						date: next.demandFrom,
						title: 'Mieterhöhung nach § 558 möglich',
						detail: `Zugang des Verlangens ab ${formatDate(next.demandFrom)}, höhere Miete frühestens ab ${formatDate(next.validFrom)} (${cappingPercent} % Kappungsgrenze). Prüfe die ortsübliche Vergleichsmiete. · ${detail}`,
						href: `/vertraege/${lease.id}/miethoehe`,
						...base
					},
					'info'
				);
			}
			for (const demand of demands) {
				const consentBy = consentDeadline(demand.deliveredOn!);
				const suing = consentBy < today;
				const consent = {
					kind: 'comparative_consent' as const,
					date: consentBy,
					title: 'Zustimmung zur Mieterhöhung',
					detail: `Kaltmiete ${formatCents(demand.baseRent)} ab ${formatDate(demand.validFrom)}; trag die Zustimmung ein, sobald sie vorliegt · ${detail}`,
					href: `/vertraege/${lease.id}/miethoehe`,
					...base
				};
				push(consent, suing ? 'postponed' : 'action');
				if (suing) {
					push({
						...consent,
						date: lawsuitDeadline(demand.deliveredOn!),
						title: 'Klagefrist Mieterhöhung',
						detail: `Der Mieter hat der Erhöhung auf ${formatCents(demand.baseRent)} bis zum ${formatDate(consentBy)} nicht zugestimmt; trag die Zustimmung ein, klag auf Zustimmung oder lösche das Verlangen · ${detail}`
					});
				}
			}
		}

		// CO₂ reimbursement for a tenant's own fuel contract: settle within 12 months of the claim.
		for (const split of splitRows) {
			if (split.leaseId !== lease.id) continue;
			push(
				{
					kind: 'co2_reimbursement',
					date: co2Deadline(split.claimedOn),
					title: `CO₂-Kostenanteil ${split.year} erstatten`,
					detail: `${formatCents(split.amount)} · ${detail}`,
					href: `/vertraege/${lease.id}/co2`,
					...base
				},
				'info'
			);
		}
	}

	// Versicherungen: the last day to cancel before the next renewal, to know about; a cancelled
	// policy shows the end of its cover instead.
	for (const policy of policyRows) {
		const base = {
			href: `/objekte/${policy.propertyId}/versicherungen/${policy.id}`,
			propertyId: policy.propertyId
		};
		const label = insuranceKindLabels[policy.kind];
		if (policy.endDate) {
			push(
				{
					kind: 'insurance_end',
					date: policy.endDate,
					title: `${label} endet`,
					detail: `${policy.insurer} · ${policy.propertyName}`,
					...base
				},
				'info'
			);
			continue;
		}
		const next = nextCancellation(policy.renewalDate, policy.noticeMonths, today);
		const notice = {
			kind: 'insurance_notice' as const,
			title: `Kündigungsfrist ${label}`,
			...base
		};
		// Recreate earlier notices only from the current policy, never from untrusted saved keys.
		if (byOccurrence.size) {
			for (let year = 0; ; year++) {
				const renewal = addMonths(policy.renewalDate, 12 * year);
				if (renewal >= next.renewal) break;
				push(
					{
						...notice,
						date: noticeDeadline(renewal, policy.noticeMonths),
						detail: `${policy.insurer} · ${policy.propertyName}`
					},
					'postponed'
				);
			}
		}
		push(
			{
				...notice,
				date: next.deadline,
				detail: `${policy.insurer} · ${policy.propertyName}: kündbar zum ${formatDate(addDays(next.renewal, -1))}, sonst verlängert sie sich um ein Jahr.`
			},
			'info'
		);
	}

	const replacedLoans = new Set(
		loanRows.flatMap(({ loan }) => (loan.replacesLoanId ? [loan.replacesLoanId] : []))
	);
	for (const { loan, property } of loanRows) {
		if (replacedLoans.has(loan.id) || loan.settledDate) continue;
		// After fixation only an explicitly postponed reminder can still be pending.
		const expired = loan.fixedUntilDate < today;
		if (expired && !byOccurrence.size) continue;
		if (!balanceAt(loan, loan.fixedUntilDate)) continue;
		const review = addMonths(loan.fixedUntilDate, -loan.leadMonths);
		push(
			{
				kind: 'loan_review',
				date: review < loan.disbursementDate ? loan.disbursementDate : review,
				title: 'Anschlussfinanzierung prüfen',
				detail: `${property} · ${loan.bank} · Zinsbindung bis ${formatDate(loan.fixedUntilDate)}`,
				propertyId: loan.propertyId,
				href: `/objekte/${loan.propertyId}/finanzierung#darlehen-${loan.id}`
			},
			expired ? 'postponed' : 'action'
		);
	}

	for (const contract of contracts) {
		push({
			kind: 'maintenance_contract',
			date: contract.review!,
			title: 'Wartungsvertrag prüfen',
			detail: `${contract.name} · ${contract.property}`,
			propertyId: contract.propertyId,
			href: `/objekte/${contract.propertyId}/wartung#geraet-${contract.id}`
		});
	}

	return deadlines
		.filter(
			(deadline) =>
				(deadline.overdue ||
					openOpportunities.has(deadline) ||
					!filter.from ||
					deadline.date >= filter.from) &&
				(!filter.to || deadline.date <= filter.to)
		)
		.sort((a, b) => a.date.localeCompare(b.date) || a.title.localeCompare(b.title, 'de'));
}

export type BankSyncDeadline = {
	kind: 'bank_sync';
	reason: BankSyncAlert['reason'];
	bankAccountId: string;
	date: IsoDate;
	title: string;
	detail: string;
	href: string;
	overdue: boolean;
};

/**
 * Owner-only alerts for bank connections that expire soon, have expired, or failed to sync.
 * Kept separate from `listDeadlines` because they have no propertyId and cannot be stored in
 * `deadlineReminders`.
 */
export async function listBankSyncDeadlines(
	db: Database,
	accountId: string,
	today: IsoDate = todayInBerlin(),
	now: Date = new Date()
): Promise<BankSyncDeadline[]> {
	const alerts = await listBankSyncAlerts(db, accountId, today, now);
	return alerts.map((alert) => ({
		kind: 'bank_sync',
		reason: alert.reason,
		bankAccountId: alert.bankAccountId,
		date: alert.date,
		title: alert.title,
		detail: alert.detail,
		href: alert.href,
		overdue: alert.overdue
	}));
}
