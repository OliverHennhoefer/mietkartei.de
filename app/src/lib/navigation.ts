import type { IconName } from '#lib/components/Icon.svelte';

// The sections of the sidebar. The ones every landlord needs always show; the others each user
// may hide under Einstellungen › Darstellung. A hidden section stays reachable by its links.

export type NavSection = {
	href: string;
	label: string;
	icon: IconName;
	/** The user may hide it from the sidebar. */
	optional?: boolean;
};

export type NavGroup = { label: string; sections: NavSection[] };

export const navGroups: NavGroup[] = [
	{
		label: 'Alltag',
		sections: [
			{ href: '/aufgaben', label: 'Aufgaben', icon: 'check' },
			{ href: '/fristen', label: 'Termine & Fristen', icon: 'calendar', optional: true },
			{ href: '/auswertung', label: 'Auswertung', icon: 'trend', optional: true }
		]
	},
	{
		label: 'Bestand',
		sections: [
			{ href: '/objekte', label: 'Objekte', icon: 'building' },
			{ href: '/mieter', label: 'Mieter', icon: 'people' },
			{ href: '/vermietung', label: 'Neuvermietung', icon: 'key', optional: true },
			{ href: '/dienstleister', label: 'Dienstleister', icon: 'wrench', optional: true },
			{ href: '/vertraege', label: 'Mietverträge', icon: 'file' }
		]
	},
	{
		label: 'Verwaltung',
		sections: [
			{ href: '/mietkonto', label: 'Mietkonto', icon: 'wallet' },
			{ href: '/bank', label: 'Bank', icon: 'bank', optional: true },
			{ href: '/betriebskosten', label: 'Betriebskosten', icon: 'receipt', optional: true },
			{ href: '/dokumente', label: 'Dokumente', icon: 'folder', optional: true }
		]
	}
];

/** The sections a user may hide, in the order of the sidebar. */
export const optionalNavSections = navGroups.flatMap((group) =>
	group.sections.filter((section) => section.optional)
);

/** The given paths that name a section the user may hide, each once and in sidebar order. */
export function hideableNavSections(hrefs: readonly unknown[]): string[] {
	return optionalNavSections.map((section) => section.href).filter((href) => hrefs.includes(href));
}

/** The sidebar without the hidden sections; a group left empty is left out. */
export function visibleNavGroups(hidden: readonly string[]): NavGroup[] {
	return navGroups
		.map((group) => ({
			...group,
			sections: group.sections.filter(
				(section) => !section.optional || !hidden.includes(section.href)
			)
		}))
		.filter((group) => group.sections.length > 0);
}
