import type { ApiKeyScope, UserRole } from './server/db/schema';

// These are alternatives, each including ordinary read access. Existing write grants do
// not acquire the new owner-only permissions when the application is upgraded.
export const scopeLabels: Record<ApiKeyScope, string> = {
	read: 'Nur lesen',
	capture: 'Lesen und erfassen',
	finance: 'Lesen und buchen',
	write: 'Lesen und schreiben',
	manage: 'Lesen und Konto verwalten',
	export: 'Lesen und Daten exportieren'
};
// Keep historic wording in audit entries, including exports that compare summaries.
export const auditScopeLabels = { ...scopeLabels, read: 'Lesen', write: 'Lesen und Schreiben' };

export const scopeHelp: Record<ApiKeyScope, string> = {
	read: 'Der Zugriff umfasst die Fachdaten des Kontos einschließlich der persönlichen Daten deiner Mieter.',
	capture:
		'Zusätzlich Aufgaben, Belege, Ausgaben, Zählerstände und Dokumente erfassen sowie Aufgaben erledigen.',
	finance: 'Zusätzlich Zahlungen und Kautionen buchen und Bankumsätze zuordnen.',
	write:
		'Zusätzlich Fachdaten anlegen, ändern und löschen, Buchungen vornehmen und Zugangslinks für Mieter oder Interessenten ersetzen.',
	manage:
		'Nur für Inhaber. Der Assistent kann Einstellungen, Absender, Zugänge und manuelle Bankkonten verwalten, Kontoauszüge importieren und das Empfängerkonto für neue Briefe und GiroCodes ändern. Er kann auch Eigentumsanteile und private Zahlungs- und Steuerdaten von Miteigentümern verwalten.',
	export:
		'Nur für Inhaber. Über REST die vollständige Datensicherung mit Dokumenten und das Steuerberaterpaket herunterladen.'
};

export function allowedScopes(role: UserRole): ApiKeyScope[] {
	if (role === 'viewer') return ['read'];
	const scopes: ApiKeyScope[] = ['read', 'capture', 'finance', 'write'];
	if (role === 'owner') scopes.push('manage', 'export');
	return scopes;
}

export function effectiveScope(role: UserRole, scope: ApiKeyScope): ApiKeyScope {
	return allowedScopes(role).includes(scope) ? scope : 'read';
}
