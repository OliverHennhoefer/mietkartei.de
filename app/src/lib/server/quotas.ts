import { error } from '@sveltejs/kit';
import { ACCOUNT_LIMITS, HOSTED } from '$app/env/private';
import { count, eq } from 'drizzle-orm';
import type { SQLiteColumn, SQLiteTable } from 'drizzle-orm/sqlite-core';
import type { Database } from './db';
import {
	allocationKeys,
	bankAccounts,
	billingCircles,
	bankTransactions,
	contraAccounts,
	otherBookings,
	co2CostSplits,
	costCategories,
	serviceProviders,
	costItems,
	depositTransactions,
	emailChanges,
	equipment,
	expenses,
	insurancePolicies,
	loans,
	lettings,
	letterTemplates,
	viewingSlots,
	applicants,
	appointments,
	appointmentSlots,
	appointmentBookings,
	associationKeys,
	associationStatements,
	associationStatementLines,
	taxSelfUse,
	taxYears,
	coOwners,
	propertyShares,
	invitations,
	leasePersons,
	leases,
	matchingRules,
	meterReadings,
	meters,
	operatingCostStatements,
	instalmentAgreements,
	paymentReminders,
	payments,
	properties,
	rentChanges,
	rentCharges,
	roomAgreements,
	roomPlans,
	senderProfiles,
	statementInquiries,
	statementInquiryMessages,
	statementReceiptShares,
	statementResults,
	tasks,
	tenants,
	unitRooms,
	units
} from './db/schema';

// Upper limits per account. A private landlord stays far below every one of them; they exist so
// that a script with one account cannot fill the shared hosted database, whose every list query
// and its cost grow with the rows of the account. Each check is one count over an indexed column.
// A self-hosted instance belongs to its landlord, so it has no limits unless ACCOUNT_LIMITS is on:
// its data must never outgrow what the app accepts, nor its export what a restore takes back.

/** Whether accounts have the limits of QUOTAS and of documents.ts. */
export function accountLimits(): boolean {
	return HOSTED || ACCOUNT_LIMITS;
}

type Quota = { table: SQLiteTable & { accountId: SQLiteColumn }; max: number; label: string };

export const QUOTAS = {
	properties: { table: properties, max: 500, label: 'Objekte' },
	units: { table: units, max: 5_000, label: 'Einheiten' },
	unitRooms: { table: unitRooms, max: 20_000, label: 'WG-Zimmer' },
	roomPlans: { table: roomPlans, max: 20_000, label: 'WG-Verteilungen' },
	roomAgreements: { table: roomAgreements, max: 50_000, label: 'WG-Vereinbarungen' },
	tenants: { table: tenants, max: 10_000, label: 'Mieter' },
	leases: { table: leases, max: 10_000, label: 'Mietverträge' },
	leasePersons: { table: leasePersons, max: 20_000, label: 'Einträge zur Personenzahl' },
	depositTransactions: { table: depositTransactions, max: 20_000, label: 'Kautionsbuchungen' },
	payments: { table: payments, max: 200_000, label: 'Zahlungen' },
	letterTemplates: { table: letterTemplates, max: 200, label: 'Briefvorlagen' },
	instalmentAgreements: { table: instalmentAgreements, max: 20_000, label: 'Ratenvereinbarungen' },
	paymentReminders: {
		table: paymentReminders,
		max: 50_000,
		label: 'Zahlungserinnerungen und Mahnungen'
	},
	/** Mostly the monthly rent charges, which every lease generates on its own. */
	rentCharges: { table: rentCharges, max: 1_000_000, label: 'Sollstellungen' },
	rentChanges: { table: rentChanges, max: 50_000, label: 'Mietänderungen' },
	bankAccounts: { table: bankAccounts, max: 50, label: 'Bankverbindungen' },
	matchingRules: { table: matchingRules, max: 2_000, label: 'Zuordnungsregeln' },
	bankTransactions: { table: bankTransactions, max: 100_000, label: 'Bankumsätze' },
	expenses: { table: expenses, max: 100_000, label: 'Ausgaben' },
	contraAccounts: { table: contraAccounts, max: 500, label: 'Gegenkonten' },
	otherBookings: { table: otherBookings, max: 100_000, label: 'Sonstige Buchungen' },
	costCategories: { table: costCategories, max: 200, label: 'Kostenarten' },
	/** Also bounds the shares: one per unit of the key's property. */
	allocationKeys: { table: allocationKeys, max: 200, label: 'Umlageschlüssel' },
	/** Also bounds the circle units: at most the units of the circle's property. */
	billingCircles: { table: billingCircles, max: 200, label: 'Abrechnungskreise' },
	meters: { table: meters, max: 20_000, label: 'Zähler' },
	meterReadings: { table: meterReadings, max: 500_000, label: 'Zählerstände' },
	/** Also bounds the unit amounts: one per unit of the item's property. */
	costItems: { table: costItems, max: 100_000, label: 'Belege' },
	operatingCostStatements: {
		table: operatingCostStatements,
		max: 10_000,
		label: 'Betriebskostenabrechnungen'
	},
	/** One per lease and approved statement. */
	statementResults: { table: statementResults, max: 200_000, label: 'Abrechnungsergebnisse' },
	statementInquiries: {
		table: statementInquiries,
		max: 100_000,
		label: 'Anliegen zu Abrechnungen'
	},
	statementInquiryMessages: {
		table: statementInquiryMessages,
		max: 500_000,
		label: 'Nachrichten zu Abrechnungsanliegen'
	},
	statementReceiptShares: { table: statementReceiptShares, max: 200_000, label: 'Belegfreigaben' },
	/** One per lease and year. */
	co2CostSplits: { table: co2CostSplits, max: 50_000, label: 'CO₂-Kostenaufteilungen' },
	tasks: { table: tasks, max: 20_000, label: 'Aufgaben' },
	equipment: { table: equipment, max: 20_000, label: 'Geräte' },
	serviceProviders: { table: serviceProviders, max: 2_000, label: 'Dienstleister' },
	loans: { table: loans, max: 2000, label: 'Darlehen' },
	insurancePolicies: { table: insurancePolicies, max: 2_000, label: 'Versicherungen' },
	lettings: { table: lettings, max: 2_000, label: 'Neuvermietungen' },
	/** Deleted with their letting after the retention period. */
	viewingSlots: { table: viewingSlots, max: 10_000, label: 'Besichtigungstermine' },
	/** Deleted again after the retention period, so this only bounds a burst. */
	applicants: { table: applicants, max: 20_000, label: 'Mietinteressenten' },
	appointments: { table: appointments, max: 2_000, label: 'Terminvergaben' },
	appointmentSlots: { table: appointmentSlots, max: 10_000, label: 'Termine' },
	appointmentBookings: { table: appointmentBookings, max: 50_000, label: 'Terminbuchungen' },
	associationKeys: { table: associationKeys, max: 50_000, label: 'WEG-Schlüssel' },
	associationStatements: {
		table: associationStatements,
		max: 5_000,
		label: 'Hausgeldabrechnungen'
	},
	associationStatementLines: {
		table: associationStatementLines,
		max: 200_000,
		label: 'Positionen der Hausgeldabrechnungen'
	},
	/** One per property and year. */
	taxYears: { table: taxYears, max: 50_000, label: 'Steuerjahre' },
	taxSelfUse: { table: taxSelfUse, max: 50_000, label: 'Zeiträume der Eigennutzung' },
	coOwners: { table: coOwners, max: 2_000, label: 'Eigentümerprofile' },
	propertyShares: { table: propertyShares, max: 50_000, label: 'Eigentumsanteile' },
	senderProfiles: { table: senderProfiles, max: 50, label: 'Absender' },
	/** Closed invitations stay until a month after their expiry; this bounds them in between. */
	invitations: { table: invitations, max: 500, label: 'Einladungen' },
	/** Requests to change an email address; each user may make five a day. */
	emailChanges: { table: emailChanges, max: 5_000, label: 'Änderungen der E-Mail-Adresse' }
} satisfies Record<string, Quota>;

export type QuotaKind = keyof typeof QUOTAS;

/** How many rows of the kind the account has. */
export async function usage(db: Database, accountId: string, kind: QuotaKind): Promise<number> {
	const { table } = QUOTAS[kind] as Quota;
	const [row] = await db
		.select({ value: count() })
		.from(table)
		.where(eq(table.accountId, accountId));
	return row.value;
}

/**
 * Refuses the request with 409 when `adding` more rows of the kind would take the account over
 * its limit. Thrown, not returned: hitting a limit is an abuse case, not a form error.
 */
export async function assertQuota(
	db: Database,
	accountId: string,
	kind: QuotaKind,
	adding = 1
): Promise<void> {
	if (!accountLimits()) return;
	const { max, label } = QUOTAS[kind];
	if ((await usage(db, accountId, kind)) + adding > max) {
		error(
			409,
			`Ein Konto fasst höchstens ${max.toLocaleString('de-DE')} ${label}. Diese Grenze ist erreicht.`
		);
	}
}
