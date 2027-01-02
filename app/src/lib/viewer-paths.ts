// Where viewers (Lesezugriff) may still write, shared by the hook that refuses all other writes
// (#lib/server/roles.ts) and the layout, which keeps the forms of these pages usable.

/**
 * Paths that accept every POST of a viewer: signing out, their own display settings, Hinweise and
 * calendar link, API keys, connecting an app, which gets read access only, closing a Hinweis
 * on a page, which hides it only for them, and sending feedback or using the search or chat assistant,
 * which change nothing of the account.
 */
export const viewerPaths = new Set([
	'/abmelden',
	'/suche',
	'/assistent',
	'/assistent/entwurf',
	'/assistent/zustimmung',
	'/feedback',
	'/einstellungen/benachrichtigungen',
	'/einstellungen/darstellung',
	'/einstellungen/kalender',
	'/einstellungen/ki-assistenten',
	'/hinweise',
	'/oauth/authorize'
]);

/**
 * The pages of reset, address confirmation, registration, invitation, Selbstauskunft, viewing
 * booking and Mieterportal links, which secure the sign-in or have nothing to do with the signed-in account,
 * and the snooze of a Hinweis, which is the user's own (marking a task done there is refused to
 * viewers by the page).
 */
export const viewerPrefixes = [
	'/erinnerung/',
	'/selbstauskunft/',
	'/besichtigung/',
	'/termin/',
	'/mieterportal/',
	'/passwort-zuruecksetzen/',
	'/e-mail-bestaetigen/',
	'/registrieren/',
	'/einladung/'
];

/** Form actions a viewer may use: their own name, address and password, and leaving the account. */
export const viewerActions = new Map([
	['/einstellungen/profil', new Set(['profile', 'password'])],
	['/einstellungen/sicherheit', new Set(['setup', 'enable', 'regenerate', 'disable'])],
	['/einstellungen/konto', new Set(['leave'])]
]);

/** The path without a trailing slash, as the lists above spell it. */
export function normalizePath(pathname: string): string {
	return pathname.replace(/\/$/, '') || '/';
}

/** Whether a page has forms a viewer may submit, so the layout leaves them as they are. */
export function viewerWritesOn(pathname: string): boolean {
	const path = normalizePath(pathname);
	return (
		viewerPaths.has(path) ||
		viewerActions.has(path) ||
		viewerPrefixes.some((prefix) => path.startsWith(prefix))
	);
}
