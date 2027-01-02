import { addMonths, type IsoDate } from '../dates';
import type { InquiryKind } from '../server/db/schema';
import { landlordLine, type Landlord } from './applicants';
import { formatDamageTriage, type DamageCategory, type DamageUrgency } from './damage-triage';

// Mieterportal: what the secret link of a lease opens for its tenants, and how long. The rules
// here are pure; the server module (server/tenant-portal.ts) applies them to the rows.

/** The link keeps working this many months after the lease ends, for the last statement. */
export const PORTAL_MONTHS_AFTER_END = 12;
/** Zählerstände a lease may have waiting for the landlord, so a link cannot flood the account. */
export const MAX_OPEN_METER_REPORTS = 20;
/** Open Schadensmeldungen of a lease, for the same reason. */
export const MAX_OPEN_DAMAGE_REPORTS = 10;
/** Photos one Schadensmeldung may carry. */
export const MAX_DAMAGE_PHOTOS = 3;
/** Only unanswered messages count, separately for each delivered statement. */
export const MAX_OPEN_INQUIRIES = 20;
/** Maximum total messages per inquiry thread (including the opening message and closing reply). */
export const MAX_INQUIRY_MESSAGES = 20;
export const inquiryLabels: Record<InquiryKind, string> = {
	question: 'Rückfrage',
	inspection: 'Belegeinsicht',
	objection: 'Einwendung'
};

/** The path of the portal page of a token. */
export const portalPath = (token: string) => `/mieterportal/${token}`;

/** The last day the link opens the portal: open-ended while the lease runs. */
export function portalOpenUntil(endDate: IsoDate | null): IsoDate | null {
	return endDate ? addMonths(endDate, PORTAL_MONTHS_AFTER_END) : null;
}

/** Whether the portal of a lease ending on `endDate` still opens on `day`. */
export function portalOpenOn(endDate: IsoDate | null, day: IsoDate): boolean {
	const until = portalOpenUntil(endDate);
	return until === null || day <= until;
}

/** Whether a link exists says nothing about whether it reached the tenants. */
export function portalLinkStatus(endDate: IsoDate | null, hasLink: boolean, day: IsoDate) {
	if (!portalOpenOn(endDate, day)) return 'expired';
	return hasLink ? 'created' : 'missing';
}

/**
 * Datenschutzhinweis nach Art. 13 DSGVO for the tenants on the portal page. The landlord is the
 * controller; the software and its hosting are processors.
 */
export function portalPrivacyNotice(landlord: Landlord): string[] {
	return [
		`Verantwortlich für diese Seite und Ihre Angaben ist ${landlordLine(landlord) || 'Ihr Vermieter'}.`,
		'Hier sehen Sie Abrechnungen, Zählerstände, Verbräuche und freigegebene Dokumente zu Ihrem Mietvertrag. Der Vermieter nutzt Ihre Nachrichten, Zählerstände, Schadensmeldungen, Fotos, Ihren Namen und Ihre Telefonnummer, um die Betriebs- und Heizkosten abzurechnen, Anliegen zu bearbeiten und Schäden zu beheben (Art. 6 Abs. 1 lit. b und c DSGVO). Alle Personen mit diesem Link können die Nachrichten zur Abrechnung und die Antworten lesen. Die Angaben sind freiwillig. Sie können den Vermieter auch auf anderem Weg kontaktieren.',
		`Der Vermieter speichert die Angaben in der Mietverwaltung mietkartei. Der Betreiber der Software und dessen Hosting-Anbieter verarbeiten sie nur im Auftrag des Vermieters (Art. 28 DSGVO). Die Angaben bleiben, solange sie für das Mietverhältnis und die gesetzlichen Aufbewahrungsfristen nötig sind. Der Link gilt, solange der Mietvertrag läuft, und noch ${PORTAL_MONTHS_AFTER_END} Monate nach seinem Ende. Die Seite setzt keine Cookies und speichert nichts in Ihrem Browser.`,
		'Sie haben das Recht auf Auskunft, Berichtigung, Löschung und Einschränkung der Verarbeitung sowie auf Widerspruch (Art. 15 bis 21 DSGVO). Wenden Sie sich dazu an den Vermieter. Sie können sich außerdem bei einer Datenschutz-Aufsichtsbehörde beschweren.'
	];
}

/** The note of the repair task a Schadensmeldung becomes. */
export function damageNote(report: {
	description: string;
	reporter: string;
	phone: string | null;
	reportedOn: string;
	category?: DamageCategory | null;
	urgency?: DamageUrgency | null;
	checks?: readonly string[];
}): string {
	const triage = formatDamageTriage(report);
	const body =
		triage.length > 0 ? `${triage.join('\n')}\n\n${report.description}` : report.description;
	const contact = report.phone ? `, Rückruf unter ${report.phone}` : '';
	return `${body}\n\nGemeldet über das Mieterportal von ${report.reporter} am ${report.reportedOn}${contact}.`;
}
