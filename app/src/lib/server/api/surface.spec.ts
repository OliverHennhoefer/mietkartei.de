import { expect, it } from 'vitest';
import { apiKeyScopes } from '../db/schema';
import { ownerA } from '../testing';
import { listTools } from './mcp';
import { operations, permits } from './operations';

// Check the other direction of hasPageAction. An additional button in the UI is easy
// to miss when a test starts with the existing tools. Page adapters are discovered
// automatically. Classify other actions here after comparing them with their service,
// or note why the interaction belongs to an authenticated person or another system.
// This is an inventory of review decisions. It does not assert business equivalence.
const serviceActions = {
	'/aufgaben': 'create',
	'/auswertung/ausgaben': 'create',
	'/bank': 'assign expense other match',
	'/bank/datev': 'numbers',
	'/bank/datev/paket': 'attach',
	'/bank/gegenkonten': 'create update delete',
	'/bank/import': 'preview commit',
	'/bank/konten': 'create ledger delete',
	'/bank/regeln': 'create update delete confirm',
	'/betriebskosten/abrechnungen/[id]': 'roomEvidence',
	'/betriebskosten/abrechnungen/[id]/heizkosten': 'default',
	'/betriebskosten/belege/[id]': 'amounts pay link unlink upload deleteReceipt delete',
	'/betriebskosten/belege/neu': 'create',
	'/dienstleister': 'create update delete',
	'/dokumente': 'upload assign delete',
	'/einstellungen/benachrichtigungen': 'timing',
	'/einstellungen/kalender': 'create delete',
	'/einstellungen/profil': 'landlord createSender updateSender defaultSender deleteSender',
	'/einstellungen/zugaenge': 'revoke role',
	'/fristen': 'save',
	'/fristen/termine/[id]':
		'update deleteSlot cancelBooking rotateLink revokeLink resetNotice close delete',
	'/mietkonto': 'received',
	'/objekte': 'deleteProfile',
	'/objekte/[id]': 'rentAccount senderProfile',
	'/objekte/[id]/briefe': 'save delete file',
	'/objekte/[id]/eigentum': 'save remove profile',
	'/objekte/[id]/einheiten/[unitId]': 'deleteRoom',
	'/objekte/[id]/einheiten/[unitId]/umlage': 'save delete',
	'/objekte/[id]/finanzierung': 'save delete',
	'/objekte/[id]/hausgeld/schluessel': 'save delete',
	'/objekte/[id]/steuer':
		'rentYear selfUse removeSelfUse rentalShare treatment depreciation interest',
	'/objekte/[id]/wartung': 'create update delete plan link visit done upload',
	'/objekte/[id]/zaehler': 'createReading',
	'/objekte/eigentuemer': 'create update delete',
	'/vertraege/[id]': 'rentAccount',
	'/vertraege/[id]/dokumente': 'upload delete',
	'/vertraege/[id]/mieterportal': 'reply receipt',
	'/vertraege/[id]/mietkonto': 'agreement endAgreement payment',
	'/vertraege/[id]/uebergabe': 'photo save delete'
};

const interactiveActions = {
	'/abmelden': 'default',
	'/abo': 'checkout portal',
	'/anmelden': 'default',
	'/bank/konten': 'sync end',
	'/bank/konten/[id]/abruf': 'start',
	'/besichtigung/[token]': 'default',
	'/besichtigung/termin/[token]': 'move cancel',
	'/demo': 'default',
	'/e-mail-bestaetigen/[token]': 'default',
	'/einladung/[token]': 'default',
	'/einstellungen/benachrichtigungen': 'add push remove test mail',
	'/einstellungen/darstellung': 'default',
	'/einstellungen/e-mail-eingang': 'create defaults revoke',
	'/einstellungen/ki-assistenten': 'create revoke',
	'/einstellungen/konto': 'demo leave reset delete',
	'/einstellungen/paperless': 'connect import disconnect',
	'/einstellungen/profil': 'profile password',
	'/einstellungen/sicherheit': 'setup enable regenerate disable',
	'/einstellungen/updates': 'default',
	'/einstellungen/zugaenge':
		'invite resend assistantRole assistantKey deleteAssistantKey remove transfer',
	'/erinnerung/[key]': 'snooze done',
	'/mieterportal/[token]': 'meter damage',
	'/mieterportal/[token]/abrechnungen/[id]/details': 'default',
	'/oauth/authorize': 'default',
	'/passwort-vergessen': 'default',
	'/passwort-zuruecksetzen/[token]': 'default',
	'/registrieren': 'default',
	'/registrieren/[token]': 'default',
	'/selbstauskunft/[token]': 'default',
	'/termin/[code]': 'default',
	'/termin/buchung/[token]': 'move cancel',
	'/vertraege/[id]/uebergabe': 'signature deleteSignature'
};

// Review queues and bulk actions require a separate decision from their single-row
// operations. Keep these visible until a dedicated operation can be reviewed.
const separateWorkflows = {
	'/bank': 'assignSelected',
	'/betriebskosten/belege/eingang': 'upload check review',
	'/einstellungen/datenuebernahme': 'preview commit tool',
	'/mietkonto': 'receiveSelected',
	'/objekte/[id]/hausgeld/importieren': 'default',
	'/objekte/uebernehmen': 'default',
	'/suche': 'default'
};

function entries(group: Record<string, string>) {
	return Object.entries(group).flatMap(([route, actions]) =>
		actions.split(' ').map((action) => route + ' ' + action)
	);
}

const pages = import.meta.glob<{ actions?: Record<string, unknown> }>(
	'/src/routes/**/+page.server.ts'
);
it('accounts for every web action, including actions outside the agent interface', async () => {
	const actual: string[] = [];
	for (const [path, load] of Object.entries(pages)) {
		const route = path.slice('/src/routes'.length, -'/+page.server.ts'.length);
		for (const action of Object.keys((await load()).actions ?? {}))
			actual.push(route + ' ' + action);
	}
	const reviewed = new Set([
		...entries(serviceActions),
		...entries(interactiveActions),
		...entries(separateWorkflows)
	]);
	for (const { pageAction } of operations)
		if (pageAction) reviewed.add(pageAction.route + ' ' + pageAction.action);
	expect(actual.sort()).toEqual([...reviewed].sort());
}, 60000);

it('keeps new server pages and standalone endpoints visible for an agent coverage review', () => {
	const handlers = import.meta.glob([
		'/src/routes/**/+server.ts',
		'/src/routes/.well-known/**/+server.ts'
	]);
	const routes = [...Object.keys(pages), ...Object.keys(handlers)]
		.map((path) => path.slice('/src/routes'.length))
		.sort();
	expect(routes).toMatchSnapshot();
});

it('makes every operation discoverable via an allowed transport and grant', () => {
	const rest = operations.filter((op) => !op.mcpOnly);
	const visible = new Set<string>();
	for (const scope of apiKeyScopes) {
		const caller = { scope, user: ownerA, keyId: 'owner' };
		const tools = listTools(caller);
		const expected = operations.filter((op) => !op.restOnly && permits(caller, op));
		expect(tools.map((tool) => tool.name).sort()).toEqual(expected.map((op) => op.name).sort());
		for (const tool of tools) visible.add(tool.name);
		for (const op of rest) if (permits(caller, op)) visible.add(op.name);
	}
	expect(operations.filter((op) => !visible.has(op.name)).map((op) => op.name)).toEqual([]);
});

it('can route each concrete REST path without shadowing a more specific operation', () => {
	const routes = operations.filter((op) => !op.mcpOnly);
	const mismatches: string[] = [];
	for (const op of routes) {
		const example = op.path.replace(/\{\w+\}/g, 'example-id');
		const match = routes.find(
			(other) =>
				other.method === op.method &&
				new RegExp('^' + other.path.replace(/\{\w+\}/g, '[^/]+') + '$').test(example)
		);
		if (match !== op) mismatches.push(op.name + ' matched ' + match?.name);
	}
	expect(mismatches).toEqual([]);
});
