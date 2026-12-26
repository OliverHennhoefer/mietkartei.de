import type { IconName } from '#lib/components/Icon.svelte';

// An optional section can be explicitly hidden. Otherwise it either appears directly
// or starts under "Mehr Bereiche" until the account has a use for it.
export type NavigationContext = {
	analysis: boolean;
	letting: boolean;
	providers: boolean;
	bank: boolean;
	costs: boolean;
	documents: boolean;
};

export type NavSection = {
	href: string;
	label: string;
	icon: IconName;
	/** The user may hide it from the sidebar. */
	optional?: boolean;
	/** Without a condition, show the section directly. */
	when?: keyof NavigationContext;
};

export type NavGroup = { label: string; sections: NavSection[] };

export const navGroups: NavGroup[] = [
	{
		label: 'Alltag',
		sections: [
			{ href: '/aufgaben', label: 'Aufgaben', icon: 'check' },
			{ href: '/fristen', label: 'Termine & Fristen', icon: 'calendar', optional: true },
			{ href: '/auswertung', label: 'Auswertung', icon: 'trend', optional: true, when: 'analysis' }
		]
	},
	{
		label: 'Bestand',
		sections: [
			{ href: '/objekte', label: 'Objekte', icon: 'building' },
			{ href: '/mieter', label: 'Mieter', icon: 'people' },
			{ href: '/vermietung', label: 'Neuvermietung', icon: 'key', optional: true, when: 'letting' },
			{
				href: '/dienstleister',
				label: 'Dienstleister',
				icon: 'wrench',
				optional: true,
				when: 'providers'
			},
			{ href: '/vertraege', label: 'Mietverträge', icon: 'file' }
		]
	},
	{
		label: 'Verwaltung',
		sections: [
			{ href: '/mietkonto', label: 'Mietkonto', icon: 'wallet' },
			{ href: '/bank', label: 'Bank', icon: 'bank', optional: true, when: 'bank' },
			{
				href: '/betriebskosten',
				label: 'Betriebskosten',
				icon: 'receipt',
				optional: true,
				when: 'costs'
			},
			{ href: '/dokumente', label: 'Dokumente', icon: 'folder', optional: true, when: 'documents' }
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

/** A nested page belongs to its own section, even when opened from a saved address. */
export function currentSection(path: string) {
	return navGroups
		.flatMap((group) => group.sections)
		.find(({ href }) => path === href || path.startsWith(`${href}/`));
}

/** Explicit choices take precedence, including on a direct link to a hidden page. */
export function sidebar(
	hidden: readonly string[],
	context: NavigationContext | null,
	current: NavSection | undefined
) {
	const more: NavSection[] = [];
	const groups = visibleNavGroups(hidden);
	for (const group of groups) {
		group.sections = group.sections.filter((section) => {
			if (!context || !section.when || context[section.when] || section.href === current?.href)
				return true;
			more.push(section);
			return false;
		});
	}
	return { groups, more };
}
