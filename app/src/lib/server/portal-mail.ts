import { today } from '../dates';
import { contactOrder, type AddressedTenant } from '../domain/addressee';
import { portalOpenOn } from '../domain/tenant-portal';
import { auditEntry, type AuditContext } from './audit';
import type { Database } from './db';
import { getLease, leaseLabel } from './leases';
import { mailConfigured, sendMail, type Mail } from './mail';
import { layoutMail } from './mail-layout';
import { portalLink } from './tenant-portal';

export type PortalUpdateKind = 'reply' | 'document' | 'receipt';

const COPY: Record<
	PortalUpdateKind,
	{ subject: string; preview: string; heading: string; body: string; audit: string }
> = {
	reply: {
		subject: 'Neue Nachricht im Mieterportal',
		preview: 'Ihr Vermieter hat auf Ihr Anliegen im Mieterportal geantwortet.',
		heading: 'Neue Antwort im Mieterportal',
		body: 'Ihr Vermieter hat auf Ihr Anliegen zur Betriebskostenabrechnung im Mieterportal geantwortet. Bitte öffnen Sie Ihren bestehenden Mieterportal-Link, um die Nachricht zu lesen.',
		audit: 'Benachrichtigung über neue Antwort im Mieterportal per E-Mail gesendet'
	},
	document: {
		subject: 'Neues Dokument im Mieterportal',
		preview: 'Ihr Vermieter hat ein neues Dokument im Mieterportal freigegeben.',
		heading: 'Neues Dokument freigegeben',
		body: 'Ihr Vermieter hat ein neues Dokument für Ihren Mietvertrag im Mieterportal freigegeben. Bitte öffnen Sie Ihren bestehenden Mieterportal-Link, um es abzurufen.',
		audit: 'Benachrichtigung über neues Dokument im Mieterportal per E-Mail gesendet'
	},
	receipt: {
		subject: 'Neuer Beleg im Mieterportal',
		preview:
			'Ihr Vermieter hat einen Beleg zur Betriebskostenabrechnung im Mieterportal freigegeben.',
		heading: 'Neuer Beleg zur Einsicht',
		body: 'Ihr Vermieter hat einen Beleg zu Ihrer Betriebskostenabrechnung im Mieterportal freigegeben. Bitte öffnen Sie Ihren bestehenden Mieterportal-Link, um den Beleg einzusehen.',
		audit: 'Benachrichtigung über Belegfreigabe im Mieterportal per E-Mail gesendet'
	}
};

/**
 * Privacy-preserving German notification email for Mieterportal updates.
 * Never includes the secret portal URL, message bodies, internal notes, or financial amounts.
 */
export function portalUpdateMail(to: string, kind: PortalUpdateKind): Mail {
	const copy = COPY[kind];
	return layoutMail({
		to,
		subject: copy.subject,
		preview: copy.preview,
		heading: copy.heading,
		paragraphs: ['Guten Tag,', copy.body],
		note: 'Aus Sicherheitsgründen enthält diese E-Mail weder Ihren persönlichen Portal-Link noch vertrauliche Inhalte oder Beträge. Falls Sie den Link nicht mehr zur Hand haben, wenden Sie sich bitte direkt an Ihren Vermieter.'
	});
}

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** First valid deliverable tenant email address for a lease, following contactOrder(). */
export function portalTenantEmail(
	tenants: readonly (AddressedTenant & { email: string | null })[]
): string | null {
	return (
		contactOrder(tenants)
			.map((tenant) => tenant.email?.trim() ?? '')
			.find((email) => email.length <= 254 && EMAIL_PATTERN.test(email)) ?? null
	);
}

/**
 * Sends an opt-in notification email when a tenant has an email address, the portal link is
 * active, and outgoing mail is configured. Logs successful sends to the audit log without
 * recording message contents, amounts, or email addresses.
 */
export async function notifyTenantOfPortalUpdate(
	db: Database,
	context: AuditContext,
	leaseId: string,
	kind: PortalUpdateKind
): Promise<'sent' | 'skipped' | 'failed'> {
	if (!mailConfigured()) return 'skipped';
	const [lease, link] = await Promise.all([
		getLease(db, context.accountId, leaseId),
		portalLink(db, context.accountId, leaseId)
	]);
	if (!lease || !link || !portalOpenOn(lease.endDate, today())) return 'skipped';
	const to = portalTenantEmail(lease.tenants);
	if (!to) return 'skipped';
	try {
		await sendMail(db, portalUpdateMail(to, kind));
	} catch (error) {
		console.error(`[portal-mail] Failed to send ${kind} notification:`, error);
		return 'failed';
	}
	await auditEntry(
		db,
		context,
		'tenant_portal',
		lease.id,
		'update',
		`${COPY[kind].audit} (${leaseLabel(lease)})`
	);
	return 'sent';
}
