import type { IconName } from '#lib/components/Icon.svelte';

// The sections of the settings dialog. Each one is a page of its own, so a section can be linked
// to and reloaded; opened from the app it shows as a dialog over the page the user is on.

export type SettingsSection = {
	href: string;
	label: string;
	icon: IconName;
	/** A manager may not open it (requireOwner answers 403). */
	ownerOnly?: boolean;
	/** Only changes data, so viewers do not see it (the hook refuses their writes). */
	writesOnly?: boolean;
	/** Only where the instance bills its accounts. */
	billingOnly?: boolean;
	/** Only on self-hosted instances (Docker or Cloudflare), never on app.mietkartei.de or demo. */
	selfHostedOnly?: boolean;
	/** Only when INBOUND_EMAIL_SECRET is configured on the instance. */
	inboundEmailOnly?: boolean;
};

const sections: SettingsSection[] = [
	{ href: '/einstellungen/profil', label: 'Profil', icon: 'user' },
	{ href: '/einstellungen/sicherheit', label: 'Sicherheit', icon: 'key' },
	{ href: '/einstellungen/zugaenge', label: 'Zugänge', icon: 'people', ownerOnly: true },
	{ href: '/einstellungen/darstellung', label: 'Darstellung', icon: 'map' },
	{ href: '/einstellungen/benachrichtigungen', label: 'Benachrichtigungen', icon: 'bell' },
	{ href: '/einstellungen/kalender', label: 'Kalender', icon: 'calendar' },
	{ href: '/einstellungen/vpi', label: 'Verbraucherpreisindex', icon: 'trend' },
	{ href: '/einstellungen/protokoll', label: 'Protokoll', icon: 'history' },
	{ href: '/einstellungen/export', label: 'Export', icon: 'download', ownerOnly: true },
	{ href: '/einstellungen/ki-assistenten', label: 'KI-Assistenten', icon: 'key' },
	{
		href: '/einstellungen/datenuebernahme',
		label: 'Datenübernahme',
		icon: 'file',
		writesOnly: true
	},
	{ href: '/abo', label: 'Abo', icon: 'card', billingOnly: true },
	{
		href: '/einstellungen/updates',
		label: 'Updates',
		icon: 'update',
		ownerOnly: true,
		selfHostedOnly: true
	},
	{
		href: '/einstellungen/paperless',
		label: 'Paperless-ngx',
		icon: 'file',
		ownerOnly: true,
		selfHostedOnly: true
	},
	{
		href: '/einstellungen/e-mail-eingang',
		label: 'E-Mail-Eingang',
		icon: 'mail',
		ownerOnly: true,
		inboundEmailOnly: true
	},
	{ href: '/einstellungen/konto', label: 'Konto', icon: 'settings' }
];

/** The sections this user may open. */
export function settingsSections(
	role: string | undefined,
	billingEnabled: boolean,
	selfHosted = false,
	inboundEmailEnabled = false
) {
	return sections.filter(
		(section) =>
			(role === 'owner' || !section.ownerOnly) &&
			(role !== 'viewer' || !section.writesOnly) &&
			(billingEnabled || !section.billingOnly) &&
			(selfHosted || !section.selfHostedOnly) &&
			(inboundEmailEnabled || !section.inboundEmailOnly)
	);
}

/**
 * The dialog section a path belongs to, e.g. the export for "/einstellungen/export/herunterladen".
 */
export function settingsSectionOf(pathname: string): SettingsSection | undefined {
	return sections.find(
		(section) => pathname === section.href || pathname.startsWith(`${section.href}/`)
	);
}
