import { count, eq } from 'drizzle-orm';
import { addDays, dayOf, daysBetween, formatDate, localMinute } from '../dates';
import { instalmentReviewHref } from '../arrears-summary';
import { leaseTenantName } from '../domain/addressee';
import { inquiryLabels } from '../domain/tenant-portal';
import { pluralize } from '../format';
import { formatCents } from '../money';
import { appointmentLabel, upcomingAppointmentDays } from './appointments';
import type { SessionUser } from './auth';
import { listBankAccounts } from './bank/accounts';
import {
	BANK_CONSENT_ALERT_DAYS,
	bankSyncOffered,
	connectionActive,
	listConnections
} from './bank/sync';
import { countUnmatched } from './bank/transactions';
import type { Database } from './db';
import { costCategories } from './db/schema';
import { countReceiptDrafts } from './documents';
import { leaseLabel, listLeases, listUnitsWithProperty } from './leases';
import { lettingLabel, lettingSuggestions, listLettings } from './lettings';
import { listBalances } from './ledger';
import { countOpenInquiries } from './portal-statements';
import { activeSelfUseUnitIds, listProperties } from './properties';
import { ADVANCE_DAYS, pendingPaymentsByLease } from './reminder-bank';
import { listTenants } from './tenants';
import { countMeterReports } from './tenant-portal';

// The checklist helps set up the first lease. Deadlines and reminders follow from the
// account's data independently, including while setting up or booking payments by hand.

export type FirstRun = {
	properties: boolean;
	units: boolean;
	tenants: boolean;
	offerBankAccount: boolean;
	/**
	 * The default cost categories are created when a Betriebskosten page is first opened, or with
	 * the demo data.
	 */
	categories: boolean;
	/** Where "Einheit anlegen" leads: the first property's page, which has the unit form. */
	firstPropertyId: string | null;
};

export type Reminder = {
	/** Unique within the list: the kind and what it is about. */
	id: string;
	kind:
		| 'receipt'
		| 'arrears'
		| 'bank'
		| 'bank_import'
		| 'vacancy'
		| 'letting'
		| 'portal'
		| 'appointment';
	title: string;
	detail?: string;
	/** Cents, for the arrears. */
	amount?: number;
	href: string;
};

/** Days after the newest transaction of a bank account until its statements count as not loaded. */
const STATEMENT_DAYS = 30;
/** Vacant units listed one by one. */
const VACANT_LISTED = 5;

/** Automatic reminders on Aufgaben and the rows the page needs for the first-run checklist and selectors. */
export async function taskOverview(db: Database, user: SessionUser, minute = localMinute()) {
	const { accountId, role } = user;
	const date = minute.slice(0, 10);
	const [
		properties,
		leases,
		tenants,
		units,
		balances,
		unmatched,
		bankAccounts,
		[categories],
		connections,
		lettings,
		suggestions
	] = await Promise.all([
		listProperties(db, accountId, { archived: true }),
		listLeases(db, accountId),
		listTenants(db, accountId, { archived: true }),
		listUnitsWithProperty(db, accountId, { archived: true }),
		listBalances(db, accountId, { asOf: date }),
		countUnmatched(db, accountId),
		listBankAccounts(db, accountId),
		db
			.select({ value: count() })
			.from(costCategories)
			.where(eq(costCategories.accountId, accountId)),
		// A Bankabruf the account no longer gets fetches nothing, so its statements are reminded.
		bankSyncOffered(db, accountId).then((offered) =>
			offered ? listConnections(db, accountId) : []
		),
		listLettings(db, accountId),
		lettingSuggestions(db, accountId)
	]);

	const [meterReports, inquiries, draftCount, appointmentDays, selfUsed] = await Promise.all([
		countMeterReports(db, accountId),
		countOpenInquiries(db, accountId),
		countReceiptDrafts(db, accountId),
		upcomingAppointmentDays(db, accountId, minute),
		activeSelfUseUnitIds(db, accountId, date)
	]);
	// Active and upcoming leases already cover their units, so they do not ask for a new lease.
	const occupied = new Set(
		leases
			.filter((lease) => lease.active || lease.upcoming)
			.flatMap((lease) => [lease.unitId, ...lease.extraUnits.map((unit) => unit.id)])
	);
	// Archived properties (sold) and self-used units count for the first steps, but not as vacancy.
	// Before the first lease the checklist already links to the lease form.
	const vacant =
		leases.length && role !== 'viewer'
			? units.filter(
					(row) =>
						!row.property.archivedAt && !occupied.has(row.unit.id) && !selfUsed.has(row.unit.id)
				)
			: [];
	const firstRun: FirstRun | null =
		leases.length || role === 'viewer'
			? null
			: {
					properties: properties.length > 0,
					units: units.length > 0,
					tenants: tenants.length > 0,
					offerBankAccount: role === 'owner' && bankAccounts.length === 0,
					categories: categories.value > 0,
					firstPropertyId: properties[0]?.id ?? null
				};
	// Automatic reminders: what the data says needs doing now. They sit in the task list without a
	// checkbox and go away once the matter is handled where they link to.
	const reminders: Reminder[] = [];
	// Review each disputed agreement once, even before bank setup. Only the remaining
	// leases contribute to the ordinary arrears reminder and its count.
	const reviewLeases = new Map(
		balances
			.filter((balance) => balance.instalmentReview)
			.map((balance) => [balance.leaseId, balance.overdue])
	);
	const arrears = balances.filter((balance) => !balance.instalmentReview && balance.overdue > 0);
	for (const lease of leases) {
		const overdue = reviewLeases.get(lease.id);
		if (overdue === undefined) continue;
		reminders.push({
			id: `instalment:${lease.id}`,
			kind: 'arrears',
			title: `Ratenvereinbarung prüfen · ${leaseLabel(lease)}`,
			detail: [leaseTenantName(lease.tenants), `Vorläufiger Rückstand ${formatCents(overdue)}`]
				.filter(Boolean)
				.join(' · '),
			href: instalmentReviewHref(lease.id)
		});
	}
	for (const { id, title, propertyId, day, from, to, bookings } of appointmentDays) {
		const property = properties.find((row) => row.id === propertyId) ?? null;
		reminders.push({
			id: `appointment:${id}:${day}`,
			kind: 'appointment',
			title: `${day === date ? 'Heute' : 'Morgen'} · ${appointmentLabel({ title, property })}`,
			detail: `${from}–${to} Uhr · ${pluralize(bookings, 'Buchung', 'Buchungen')}`,
			href: `/fristen/termine/${id}?tag=${day}#tag-${day}`
		});
	}
	if (draftCount > 0) {
		reminders.push({
			id: 'receipt',
			kind: 'receipt',
			title: draftCount === 1 ? '1 Beleg prüfen' : `${draftCount} Belege prüfen`,
			href: '/betriebskosten/belege/eingang'
		});
	}
	for (const inquiry of inquiries) {
		const lease = leases.find((row) => row.id === inquiry.leaseId);
		if (!lease) continue;
		reminders.push({
			id: `inquiry:${lease.id}:${inquiry.kind}`,
			kind: 'portal',
			title: `${inquiryLabels[inquiry.kind]} zur Abrechnung prüfen · ${leaseTenantName(lease.tenants) || leaseLabel(lease)}`,
			detail: `${pluralize(inquiry.count, 'offenes Anliegen', 'offene Anliegen')} · ${leaseLabel(lease)}`,
			href: `/vertraege/${lease.id}/mieterportal#abrechnungen`
		});
	}
	// Zählerstände the tenants sent through the Mieterportal wait to be taken over.
	for (const report of meterReports) {
		const lease = leases.find((row) => row.id === report.leaseId);
		if (!lease) continue;
		reminders.push({
			id: `portal:${lease.id}`,
			kind: 'portal',
			title: `Gemeldete Zählerstände prüfen: ${leaseTenantName(lease.tenants) || leaseLabel(lease)}`,
			detail: `${pluralize(report.count, 'Zählerstand', 'Zählerstände')} aus dem Mieterportal, ${leaseLabel(lease)}`,
			href: `/vertraege/${lease.id}/mieterportal`
		});
	}
	if (arrears.length > 0) {
		// An unassigned receipt or a ledger with no payment history calls for review.
		// Keep the total and the link in sync with the filtered Mietkonto either way.
		const pending =
			unmatched > 0
				? await pendingPaymentsByLease(
						db,
						accountId,
						arrears.map(({ leaseId, openSinceDate }) => ({
							leaseId,
							from: addDays(openSinceDate ?? date, -ADVANCE_DAYS)
						})),
						date,
						leases
					)
				: null;
		const review = pending?.size || arrears.some((balance) => !balance.lastPaymentDate);
		const leaseCount = pluralize(arrears.length, 'Mietvertrag', 'Mietverträgen');
		reminders.push({
			id: 'arrears',
			kind: 'arrears',
			title: review ? `Zahlungseingänge bei ${leaseCount} prüfen` : `Rückstände bei ${leaseCount}`,
			detail: arrears
				.map((balance) => leases.find((lease) => lease.id === balance.leaseId))
				.map((lease) => (lease ? leaseTenantName(lease.tenants) || leaseLabel(lease) : ''))
				.filter(Boolean)
				.join(' · '),
			amount: arrears.reduce((sum, balance) => sum + balance.overdue, 0),
			href: '/mietkonto?filter=rueckstaende'
		});
	}
	if (unmatched > 0) {
		reminders.push({
			id: 'bank',
			kind: 'bank',
			title: `${pluralize(unmatched, 'Bankumsatz', 'Bankumsätze')} zuordnen`,
			detail:
				'Mietzahlungen und Ausgaben, die noch keinem Mietvertrag oder keiner Kostenart zugeordnet sind',
			href: '/bank'
		});
	}
	// A bank account whose newest transaction is over a month old: its statements are not loaded.
	// One the Bankabruf fetches on its own needs nothing, unless its authorization runs out soon,
	// expired, or failed on the last fetch. Bank connection alerts are strictly owner-only.
	const now = new Date();
	for (const bankAccount of bankAccounts) {
		const connection = connections.find((row) => row.bankAccountId === bankAccount.id);
		const fetching = connection !== undefined && connectionActive(connection, now);
		if (role === 'viewer') continue;
		if (fetching) {
			if (role !== 'owner') continue;
			const expiryDate = connection.validUntil ? dayOf(connection.validUntil) : null;
			if (expiryDate && daysBetween(date, expiryDate) <= BANK_CONSENT_ALERT_DAYS) {
				reminders.push({
					id: `bank_consent:${bankAccount.id}`,
					kind: 'bank_import',
					title: `Bankabruf läuft bald ab: ${bankAccount.name}`,
					detail: `Die Freigabe bei ${connection.aspspName} gilt bis zum ${formatDate(expiryDate)}. Erneuere sie rechtzeitig.`,
					href: `/bank/konten/${bankAccount.id}/abruf`
				});
			}
			if (connection.lastError) {
				reminders.push({
					id: `bank_sync_error:${bankAccount.id}`,
					kind: 'bank_import',
					title: `Bankabruf fehlgeschlagen: ${bankAccount.name}`,
					detail: `${connection.lastError} – prüfe den Status unter Bank → Konten.`,
					href: '/bank/konten'
				});
			}
			continue;
		}
		if (connection?.sessionId) {
			if (role !== 'owner') continue;
			reminders.push({
				id: `bank_import:${bankAccount.id}`,
				kind: 'bank_import',
				title: `Bankabruf erneuern: ${bankAccount.name}`,
				detail: 'Die Freigabe bei der Bank ist abgelaufen, neue Umsätze kommen nicht mehr an.',
				href: `/bank/konten/${bankAccount.id}/abruf`
			});
			if (connection.lastError) {
				reminders.push({
					id: `bank_sync_error:${bankAccount.id}`,
					kind: 'bank_import',
					title: `Bankabruf fehlgeschlagen: ${bankAccount.name}`,
					detail: `${connection.lastError} – prüfe den Status unter Bank → Konten.`,
					href: '/bank/konten'
				});
			}
			continue;
		}
		const latest = bankAccount.lastBookingDate;
		if (bankAccount.fromProfile && !latest && !bankAccount.lastImportAt) continue;
		if (latest && daysBetween(latest, date) <= STATEMENT_DAYS) continue;
		reminders.push({
			id: `bank_import:${bankAccount.id}`,
			kind: 'bank_import',
			title: `Kontoauszug laden: ${bankAccount.name}`,
			detail: latest
				? `Der letzte Umsatz ist vom ${formatDate(latest)}.`
				: 'Auf diesem Konto sind noch keine Umsätze.',
			href: `/bank/import?konto=${encodeURIComponent(bankAccount.id)}`
		});
	}
	// A vacant unit asks for its lease; past five, one row leads to the rest.
	for (const row of vacant.slice(0, VACANT_LISTED)) {
		reminders.push({
			id: `vacancy:${row.unit.id}`,
			kind: 'vacancy',
			title: `Mietvertrag anlegen: ${row.unit.name} · ${row.property.name}`,
			detail: 'Die Einheit steht leer.',
			href: `/vertraege/neu?unitId=${row.unit.id}`
		});
	}
	// Neuvermietung has no section of its own: a letting is rare, so it shows up here while it
	// matters, from the lease that ends until the Zusage.
	for (const { unit, property, freeFrom } of suggestions) {
		if (!freeFrom || role === 'viewer') continue;
		reminders.push({
			id: `letting:${unit.id}`,
			kind: 'letting',
			title: `Neuvermietung anlegen: ${lettingLabel({ unit, property })}`,
			detail: `Frei ab ${formatDate(freeFrom)}. Sammle Interessenten und ihre Selbstauskunft.`,
			href: `/vermietung/neu?unitId=${unit.id}`
		});
	}
	for (const letting of lettings.filter((row) => row.closedAt === null)) {
		reminders.push({
			id: `letting:${letting.id}`,
			kind: 'letting',
			title: `Neuvermietung: ${lettingLabel(letting)}`,
			detail: letting.total
				? pluralize(letting.total, 'Mietinteressent', 'Mietinteressenten')
				: 'Noch keine Mietinteressenten eingetragen.',
			href: `/vermietung/${letting.id}`
		});
	}
	if (vacant.length > VACANT_LISTED) {
		reminders.push({
			id: 'vacancy',
			kind: 'vacancy',
			title: `${pluralize(vacant.length - VACANT_LISTED, 'weitere Einheit', 'weitere Einheiten')} ohne Mietvertrag`,
			href: '/objekte'
		});
	}
	return { reminders, firstRun, properties, leases };
}
