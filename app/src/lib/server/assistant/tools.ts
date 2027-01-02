import { and, eq, gt, inArray, lt } from 'drizzle-orm';
import type { ApiCaller } from '../api-keys';
import { InputError, parseInput, type InputObject } from '../api/input';
import {
	ApiError,
	operationByName,
	operations,
	permits,
	ToolFile,
	type Operation
} from '../api/operations';
import { permitsRole } from '../api/permissions';
import { runOperation } from '../api/request';
import type { SessionUser } from '../auth';
import { contraAccountLabel } from '../bank/contra-accounts';
import { apiReadOnly } from '../billing';
import type { Database } from '../db';
import { assistantActions, contraAccounts, type AssistantRole } from '../db/schema';
import { terms } from './knowledge';
import type { ToolSpec } from './providers';
import { parsePage, resultPage, RESULT_MAX, serializeResult } from './results';

export { RESULT_MAX, serializeResult };

// The chat assistant works in the account through the operations of the API, the same tools an
// MCP client gets (#lib/server/api/operations.ts), so the chat and outside assistants can do the
// same with the same checks. The model gets every reading operation as a native tool; in 'write'
// mode it also gets search_tools and call_tool for the ~110 write operations, which are validated
// up front and wait in assistant_actions until the user confirms them in the chat.

/** Operations search_tools names at most per call. */
const SEARCH_RESULTS = 8;
/** Maximum write actions the assistant may propose as a plan in one answer. */
export const MAX_PENDING_ACTIONS = 8;
/** How long a proposed change waits for the user's decision. */
export const ACTION_LIFETIME_MS = 60 * 60 * 1000;

/** The caller the operations see: the signed-in user, writing only with the role 'write'. */
export function chatCaller(user: SessionUser, role: AssistantRole): ApiCaller {
	return { user, scope: role === 'write' ? 'write' : 'read', keyId: `assistant:${user.id}` };
}

/** The reading operations the chat offers the model as native tools. */
function readOperations() {
	return operations.filter(
		(operation) =>
			operation.scope === 'read' && operation.readOnly && !operation.restOnly && !operation.mcpOnly
	);
}

/** Whether a tool call is side-effect-free and safe to execute concurrently with other read calls. */
export function isParallelSafeCall(name: string): boolean {
	if (name === 'search_tools') return true;
	const direct = operationByName.get(name);
	return Boolean(
		direct && direct.scope === 'read' && direct.readOnly && !direct.restOnly && !direct.mcpOnly
	);
}

/**
 * The input schema of an operation as every provider takes it: the plain JSON Schema subset that
 * Gemini's function declarations accept, without additionalProperties, string formats or maxLength,
 * which the operation validates itself.
 */
function parametersOf(operation: Operation): Record<string, unknown> {
	const properties = Object.fromEntries(
		Object.entries(operation.input.properties).map(([key, field]) => {
			if (field.type !== 'string') return [key, field];
			const { format, maxLength: _dropMaxLength, ...rest } = field;
			void _dropMaxLength;
			const hint = format === 'date' ? ' (YYYY-MM-DD)' : '';
			return [key, { ...rest, description: `${field.description}${hint}` }];
		})
	);
	return {
		type: 'object',
		properties: { ...properties, resultPage },
		...(operation.input.required?.length ? { required: [...operation.input.required] } : {})
	};
}

/**
 * The tools of the model: every reading operation as a native tool so the model picks one by what
 * the question means and fills in typed inputs. In 'read' mode no meta-tools are added; in 'write'
 * mode search_tools and call_tool give access to the ~110 write operations, each confirmed by the
 * user before it runs.
 */
export function chatTools(role: AssistantRole, userRole?: SessionUser['role']): ToolSpec[] {
	const reads: ToolSpec[] = readOperations()
		.filter((operation) => permitsRole(userRole, operation))
		.map((operation) => ({
			name: operation.name,
			description: operation.description,
			parameters: parametersOf(operation)
		}));
	if (role !== 'write') return reads;
	return [
		...reads,
		{
			name: 'search_tools',
			description:
				'Finds the tools of mietkartei that create, update or delete data, by English or German words (e.g. "create task", "Zahlung verbuchen", "Beleg erfassen", "Mieterhöhung", "Zählerstand"). Returns up to 8 write tools with their description and input schema; then propose one or a plan of steps with call_tool. Call all reading tools directly instead of searching for them.',
			parameters: {
				type: 'object',
				properties: {
					resultPage,
					query: {
						type: 'string',
						description:
							'What you want to create, change or delete, a few words in English or German.'
					}
				},
				required: ['query']
			}
		},
		{
			name: 'call_tool',
			description: `Proposes a write tool found with search_tools. The tool is NOT executed immediately: its input is validated first, then shown to the user to confirm or discard in the chat. Look up all required IDs with your read tools first. You may propose a multi-step action plan of up to ${MAX_PENDING_ACTIONS} changes per answer.`,
			parameters: {
				type: 'object',
				properties: {
					name: { type: 'string', description: 'The write tool name from search_tools.' },
					arguments: {
						type: 'string',
						description: 'The input of the tool as a JSON object, e.g. {"id": "…"}; "{}" for none.'
					},
					summary: {
						type: 'string',
						description:
							'What will change, as one short German sentence for the user, e.g. "Aufgabe „Rauchmelder prüfen“ bis 31.01.2027 anlegen".'
					}
				},
				required: ['name', 'arguments', 'summary']
			}
		}
	];
}

/** The operations the chat may use with the role: no file transfers, writes only for 'write'. */
function usable(caller: ApiCaller) {
	return operations.filter(
		(operation) => permits(caller, operation) && !operation.restOnly && !operation.mcpOnly
	);
}

/** Shorter words match only exactly; a longer one also inside another, as in German compounds. */
const PART_MIN = 5;

/** ASCII-folded form for German umlauts/ß before NFKD strips diacritics, so "Zaehler" matches "Zähler". */
function foldGerman(text: string): string {
	return text
		.toLowerCase()
		.replaceAll('ä', 'ae')
		.replaceAll('ö', 'oe')
		.replaceAll('ü', 'ue')
		.replaceAll('ß', 'ss');
}

function expandedTerms(text: string): string[] {
	return [...new Set([...terms(text), ...terms(foldGerman(text))])];
}

/** Whether a word of the query and a word of a tool match: "unprofitabelst" finds "profitabel". */
function matches(wanted: string, word: string): boolean {
	if (wanted === word) return true;
	return (
		(word.length >= PART_MIN && wanted.includes(word)) ||
		(wanted.length >= PART_MIN && word.includes(wanted))
	);
}

function normalizeSearch(text: string): string {
	return text
		.replace(/\b(anpassen|bearbeiten)\b/gi, 'ändern')
		.replace(/\bBankregel(n)?\b/gi, 'Zuordnungsregel');
}

/**
 * The operations that fit a query best, by name, German action label, description and parameters.
 * In write mode, searches only write operations (read tools are already exposed natively) so the
 * 8 result slots are not crowded out by read tools.
 */
export function searchTools(caller: ApiCaller, query: string) {
	const wanted = (normalizeSearch(query).match(/[\p{L}\p{N}]+/gu) ?? []).flatMap((token) => {
		const raw = terms(token);
		const folded = terms(foldGerman(token));
		if (raw.length) return [[raw[0], folded[0] ?? raw[0]] as const];
		// Keep 2-letter umlaut words like "Öl" whose folded form ("oel") survives terms().
		const stripped = token
			.toLowerCase()
			.normalize('NFKD')
			.replace(/[\u0300-\u036f]/g, '');
		return stripped.length < 3 && folded.length ? [[folded[0], folded[0]] as const] : [];
	});
	const hits = (words: string[]) => {
		const set = new Set(words);
		return wanted.filter(([a, b]) => [...set].some((word) => matches(a, word) || matches(b, word)))
			.length;
	};
	const candidates =
		caller.scope === 'write'
			? usable(caller).filter((operation) => !operation.readOnly)
			: usable(caller);
	return candidates
		.map((operation) => {
			// A word of the name or German action label counts more than one of the description or fields.
			const name = expandedTerms(operation.name.replaceAll('_', ' '));
			// Keep the noun in the query so "Mietänderung löschen" can match its full label.
			if (operation.name === 'record_rent_change') name.push(...expandedTerms('Mietänderung'));
			const label = operation.readOnly
				? []
				: expandedTerms(normalizeSearch(actionLabelFor(operation.name)));
			const words = expandedTerms(operation.description);
			const params = expandedTerms(
				Object.entries(operation.input.properties)
					.map(([key, field]) => `${key} ${field.description}`)
					.join(' ')
			);
			const score = 3 * hits(name) + 2 * hits(label) + hits(words) + 0.5 * hits(params);
			return { operation, score };
		})
		.filter((entry) => entry.score > 0)
		.sort((a, b) => b.score - a.score)
		.slice(0, SEARCH_RESULTS)
		.map(({ operation }) => ({
			name: operation.name,
			description: operation.description,
			changesData: !operation.readOnly,
			input: operation.input
		}));
}

/** Authoritative German labels for common write operations, shown on the confirmation card so a model summary cannot disguise what will run. */
export const writeToolLabels: Record<string, string> = {
	// Property financing and correspondence
	create_loan: 'Darlehen anlegen',
	update_loan: 'Darlehen ändern',
	delete_loan: 'Darlehen aus der Finanzierungsplanung löschen',
	save_letter_template: 'Briefvorlage für das gesamte Konto speichern',
	delete_letter_template: 'Briefvorlage für das gesamte Konto löschen',
	file_property_letters: 'Serienbriefe als Dokumente ablegen',

	record_payment: 'Zahlung im Mietkonto verbuchen',
	create_task: 'Aufgabe anlegen',
	update_task: 'Aufgabe ändern',
	save_deadline_reminder: 'Fristerinnerung ersetzen',
	record_cost_item_payment: 'Neue Zahlung zum Beleg als Ausgabe erfassen',
	set_task_expenses: 'Ausgabenzuordnungen der Aufgabe ersetzen',
	unlink_expense_from_cost_item: 'Zuordnung einer Ausgabe zum Beleg entfernen',
	delete_document: 'Dokument samt Freigaben löschen',
	create_appointment: 'Terminvergabe anlegen',
	create_equipment: 'Gerät anlegen',
	update_equipment: 'Gerät ändern',
	delete_equipment: 'Gerät löschen',
	create_maintenance_plan: 'Wartung planen',
	link_maintenance_task: 'Aufgabe einem Gerät zuordnen',
	record_maintenance_visit: 'Auftrag und Prüfprotokoll speichern',
	set_maintenance_done: 'Wartung erledigen oder wieder öffnen',
	add_appointment_slots: 'Zeitfenster zur Terminvergabe hinzufügen',
	update_appointment: 'Öffentliche Angaben der Terminvergabe ändern',
	plan_appointment_slots: 'Termine für mehrere Zeiträume anlegen',
	delete_appointment_slot: 'Freies Zeitfenster löschen',
	cancel_appointment_booking: 'Buchung ohne Benachrichtigung stornieren und Gästedaten löschen',
	rotate_appointment_link: 'Buchungslink und QR-Code ersetzen',
	revoke_appointment_link: 'Buchungslink sperren',
	update_appointment_notice: 'Text des Aushangs ersetzen',
	reset_appointment_notice: 'Eigenen Text des Aushangs verwerfen',
	close_appointment: 'Terminvergabe abschließen und Links sperren',
	delete_appointment: 'Terminvergabe mit allen Buchungen und Gästedaten löschen',
	save_handover: 'Übergabeprotokoll und Zählerstände speichern',
	delete_handover: 'Übergabeprotokoll löschen',
	complete_task: 'Aufgabe als erledigt markieren',
	set_statement_heating: 'Heizanlagen des Entwurfs ersetzen',
	set_statement_room_evidence: 'Nachweis für WG-Zimmer speichern',
	set_room_plan: 'WG-Umlage festlegen',
	set_room_agreement: 'Umlage eines Zimmervertrags festlegen',
	delete_room_rule: 'WG-Umlageregel löschen',
	delete_room: 'Zimmer löschen',
	save_association_key: 'WEG-Schlüssel speichern',
	delete_association_key: 'WEG-Schlüssel löschen',
	create_cost_item: 'Betriebskostenbeleg erfassen',
	create_allocation_key: 'Umlageschlüssel anlegen',
	update_allocation_key: 'Umlageschlüssel ändern',
	set_allocation_key_shares: 'Anteile des Umlageschlüssels festlegen',
	delete_allocation_key: 'Umlageschlüssel löschen',
	create_tenant_portal_link: 'Neuen Link zum Mieterportal erstellen',
	revoke_tenant_portal_link: 'Link zum Mieterportal widerrufen',
	create_booking_link: 'Neuen Buchungslink zur Besichtigung erstellen',
	revoke_booking_link: 'Buchungslink zur Besichtigung widerrufen',
	create_self_disclosure_link: 'Neuen Link zur Mieterselbstauskunft erstellen',
	revoke_self_disclosure_link: 'Link zur Mieterselbstauskunft widerrufen',
	record_rent_change: 'Monatliche Miete ändern',
	propose_index_rent_change: 'Indexmiete anpassen und als Entwurf speichern',
	approve_rent_change: 'Änderung der Indexmiete bestätigen',
	correct_rent_change_delivery: 'Zugang der Mietänderung korrigieren',
	record_rent_increase_consent: 'Zustimmung zur Mieterhöhung erfassen',
	delete_rent_change: 'Mietänderung löschen',
	accept_applicant: 'Mietinteressenten zusagen und als Mieter übernehmen',
	create_bank_rule: 'Zuordnungsregel für Bankumsätze anlegen',
	confirm_bank_rule: 'Zuordnungsregel für automatische Buchungen bestätigen',
	update_bank_rule: 'Zuordnungsregel für Bankumsätze ändern',
	delete_bank_rule: 'Zuordnungsregel für Bankumsätze löschen',
	create_contra_account: 'Gegenkonto anlegen',
	update_contra_account: 'Gegenkonto ändern',
	delete_contra_account: 'Gegenkonto löschen',
	undo_bank_transaction: 'Zuordnung des Bankumsatzes rückgängig machen',
	add_graduated_rent_step: 'Staffelmiete um eine Stufe ergänzen',
	demand_comparative_rent_increase: 'Mieterhöhung auf die Vergleichsmiete verlangen',
	create_lease: 'Mietvertrag anlegen',
	update_lease: 'Mietvertrag ändern',
	delete_lease: 'Mietvertrag löschen',
	create_expense: 'Ausgabe erfassen',
	link_expenses_to_cost_item: 'Ausgaben einem Betriebskostenbeleg zuordnen',
	set_depreciation: 'AfA und Anschaffungsdaten ändern',
	set_loan_interest: 'Schuldzinsen des Steuerjahres ändern',
	save_self_use: 'Zeitraum der Eigennutzung speichern',
	delete_self_use: 'Zeitraum der Eigennutzung löschen',
	set_rental_share: 'Vermietungsanteil des Steuerjahres ändern',
	set_tax_treatment: 'Vermietungsanteil oder Verteilung einer Kostenposition ändern',
	set_january_rent_year: 'Steuerjahr der Januarmiete ändern',
	record_meter_reading: 'Zählerstand erfassen',
	create_bank_account: 'Bankverbindung anlegen',
	update_bank_account: 'Bankverbindung ändern',
	delete_bank_account: 'Bankverbindung mit offenen und ignorierten Umsätzen löschen',
	match_bank_transaction: 'Bankumsatz mit erfasster Ausgabe verbinden',
	assign_bank_transaction: 'Bankumsatz einem oder zwei Mietverträgen zuordnen',
	assign_bank_transaction_as_expense: 'Bankumsatz als Ausgabe verbuchen',
	record_instalment_agreement: 'Vereinbarte Raten im Mietkonto erfassen',
	end_instalment_agreement: 'Ratenvereinbarung beenden und Restbetrag heute fällig stellen',
	reply_to_tenant_inquiry: 'Endgültige Antwort im Mieterportal veröffentlichen',
	share_statement_receipt: 'Belegfreigabe zur Abrechnung im Mieterportal ändern',
	assign_bank_transaction_as_other: 'Bankumsatz als sonstige Buchung verbuchen',
	update_lease_letter: 'Text eines Mieterschreibens ersetzen',
	assign_document: 'Dokumentzuordnungen ersetzen'
};

const verbLabels: Record<string, string> = {
	create: 'Anlegen',
	add: 'Hinzufügen',
	record: 'Erfassen',
	update: 'Ändern',
	set: 'Festlegen',
	correct: 'Korrigieren',
	complete: 'Erledigen',
	reopen: 'Wieder öffnen',
	approve: 'Freigeben',
	mark: 'Markieren',
	assign: 'Zuordnen',
	share: 'Freigeben',
	accept: 'Übernehmen',
	demand: 'Anfordern',
	propose: 'Vorschlagen',
	ignore: 'Ignorieren',
	archive: 'Archivieren',
	unarchive: 'Wiederherstellen',
	end: 'Beenden',
	remove: 'Entfernen',
	revoke: 'Widerrufen',
	discard: 'Verwerfen',
	undo: 'Rückgängig machen',
	delete: 'Löschen'
};

/** Authoritative label for a write operation, independent of the model's summary. */
export function actionLabelFor(name: string): string {
	if (writeToolLabels[name]) return writeToolLabels[name];
	const verb = name.split('_', 1)[0];
	return verbLabels[verb] ? `${verbLabels[verb]} (${name})` : name;
}

/** Consequences that must be visible even when the model's summary omits them. */
const actionWarnings: Record<string, string> = {
	accept_applicant:
		'Die Neuvermietung endet. Alle anderen offenen Bewerbungen werden als abgesagt markiert.',
	create_tenant_portal_link: 'Der bisherige Link zum Mieterportal wird sofort ungültig.',
	create_booking_link: 'Der bisherige Buchungslink zur Besichtigung wird sofort ungültig.',
	create_self_disclosure_link: 'Der bisherige Link zur Selbstauskunft wird sofort ungültig.',
	set_allocation_key_shares:
		'Die neuen Anteile ersetzen alle bisherigen. Nicht genannte Einheiten erhalten keinen Anteil.'
};

export type PendingAction = {
	id: string;
	tool: string;
	/** Authoritative German name of the operation that will run, independent of the model's summary. */
	actionLabel: string;
	/** True when the operation replaces or removes existing data/links. */
	destructive?: boolean;
	warning?: string;
	/** What will change, in German as the model put it, else the tool's description; for the card. */
	title: string;
	input: Record<string, unknown>;
	/** Account numbers and names for the confirmation card only. */
	contraAccountLabels?: Record<string, string>;
	/** Unix timestamp (ms) after which the proposal expires on the server. */
	expiresAt?: number;
};

export type ToolOutcome = { output: string; isError?: boolean; pending?: PendingAction };

/** Look up only the Gegenkonten named in this proposal, including its split parts. */
async function proposedAccountLabels(db: Database, accountId: string, input: InputObject) {
	const parts = Array.isArray(input.splits)
		? input.splits.filter((part) => typeof part !== 'string')
		: [];
	const ids = [input, ...parts]
		.map((part) => part.contraAccountId)
		.filter((id) => typeof id === 'string');
	if (!ids.length) return undefined;
	const rows = await db
		.select({ id: contraAccounts.id, number: contraAccounts.number, name: contraAccounts.name })
		.from(contraAccounts)
		.where(and(eq(contraAccounts.accountId, accountId), inArray(contraAccounts.id, ids)));
	return Object.fromEntries(rows.map((row) => [row.id, contraAccountLabel(row)]));
}

function parseArguments(value: unknown): Record<string, unknown> | undefined {
	if (typeof value !== 'string') return undefined;
	try {
		const parsed: unknown = JSON.parse(value || '{}');
		return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
			? (parsed as Record<string, unknown>)
			: undefined;
	} catch {
		return undefined;
	}
}

function title(description: string): string {
	// Not after "e.g.", which ends no sentence.
	return description.split(/(?<!e\.g\.)(?<=\.)\s/)[0];
}

/**
 * Runs one call of the model: a search, a read, or the proposal of a change. Failures come back
 * as text with `isError: true`, so the model can read them and self-correct.
 */
export async function runChatTool(
	db: Database,
	caller: ApiCaller,
	call: { name: string; input: Record<string, unknown> },
	options: { origin: string; mayPropose: boolean }
): Promise<ToolOutcome> {
	if (call.name === 'search_tools') {
		const found = searchTools(caller, String(call.input.query ?? ''));
		if (!found.length)
			return {
				output: 'Nichts gefunden. Versuche andere Wörter, etwa das Fachwort aus der Oberfläche.'
			};
		try {
			return { output: serializeResult(found, parsePage(call.input.resultPage)) };
		} catch (error) {
			if (error instanceof InputError) return { output: error.message, isError: true };
			throw error;
		}
	}
	const direct = operationByName.get(call.name);
	if (direct && readOperations().includes(direct))
		return runRead(db, caller, direct, call.input, options.origin);
	if (call.name !== 'call_tool')
		return { output: `Unbekanntes Werkzeug "${call.name}".`, isError: true };
	const name = String(call.input.name ?? '');
	const operation = operationByName.get(name);
	if (!operation || !usable(caller).includes(operation)) {
		return {
			output: !operation
				? `Kein Werkzeug "${name}". Suche zuerst mit search_tools.`
				: operation.restOnly || operation.mcpOnly
					? `"${name}" kann im Chat nicht aufgerufen werden (Dateiübertragung).`
					: operation.scope === 'manage' || operation.scope === 'export'
						? `"${name}" steht im Chat nicht zur Verfügung und erfordert einen eigenen Zugang unter Einstellungen → KI-Assistenten.`
						: operation.ownerOnly && caller.user.role !== 'owner'
							? `"${name}" darf nur der Inhaber des Kontos ausführen.`
							: `"${name}" ändert Daten; der Assistent darf in diesem Konto nur lesen.`,
			isError: true
		};
	}
	const rawInput = parseArguments(call.input.arguments);
	if (!rawInput) return { output: 'arguments ist kein JSON-Objekt.', isError: true };
	if (!operation.readOnly) {
		if (!options.mayPropose) {
			return {
				output: `Pro Antwort höchstens ${MAX_PENDING_ACTIONS} Änderungen. Erwähne die weiteren im Text.`,
				isError: true
			};
		}
		if (await apiReadOnly(db, caller.user.accountId)) {
			return {
				output:
					'Das Konto ist derzeit schreibgeschützt (kein aktives Abo). Änderungen sind erst nach Abschluss eines Abos möglich.',
				isError: true
			};
		}
		let validated: InputObject;
		try {
			validated = parseInput(rawInput, operation.input, false);
		} catch (error) {
			if (error instanceof InputError) {
				return {
					output: `Ungültige Eingabe für "${operation.name}": ${error.message} Erwartetes Schema: ${JSON.stringify(operation.input)}`,
					isError: true
				};
			}
			throw error;
		}
		const contraAccountLabels = await proposedAccountLabels(db, caller.user.accountId, validated);
		const [row] = await db
			.insert(assistantActions)
			.values({
				accountId: caller.user.accountId,
				userId: caller.user.id,
				tool: operation.name,
				input: JSON.stringify(validated)
			})
			.returning({ id: assistantActions.id });
		return {
			output:
				'Vorgeschlagen, nicht ausgeführt. Der Nutzer sieht die Änderung mit ihren Angaben und bestätigt oder verwirft sie. Sag in einem Satz, was passiert, wenn er bestätigt.',
			pending: {
				id: row.id,
				tool: operation.name,
				actionLabel: actionLabelFor(operation.name),
				...(operation.destructive || actionWarnings[operation.name] ? { destructive: true } : {}),
				warning: actionWarnings[operation.name],
				title:
					typeof call.input.summary === 'string' && call.input.summary.trim()
						? call.input.summary.trim().slice(0, 200)
						: title(operation.description),
				input: validated,
				contraAccountLabels,
				expiresAt: Date.now() + ACTION_LIFETIME_MS
			}
		};
	}
	return runRead(db, caller, operation, rawInput, options.origin);
}

/** Runs a reading operation; a refused input comes back as text with isError, so the model can try again. */
async function runRead(
	db: Database,
	caller: ApiCaller,
	operation: Operation,
	input: Record<string, unknown>,
	origin: string
): Promise<ToolOutcome> {
	try {
		const { resultPage, ...filters } = input;
		const page = parsePage(resultPage);
		const result = await runOperation(db, caller, operation, filters, false, undefined, origin);
		if (result instanceof ToolFile || result instanceof Response)
			return {
				isError: true,
				output: 'Das Ergebnis ist eine Datei, die der Chat nicht zeigen kann.'
			};
		// A partial preview must not supply the version for replacing the entire letter.
		if (operation.name === 'get_lease_letter' && JSON.stringify(result).length > RESULT_MAX)
			return {
				output:
					'Das Schreiben ist zu lang. Lies es absatzweise mit fromParagraph und maxParagraphs.',
				isError: true
			};
		return { output: serializeResult(result, page) };
	} catch (error) {
		if (error instanceof InputError) return { output: error.message, isError: true };
		if (error instanceof ApiError) return { output: `Fehler: ${error.message}`, isError: true };
		throw error;
	}
}

/**
 * Runs or discards a change the assistant proposed, for the user who asked, within an hour. The
 * role is checked again, as the owner may have taken writing away in the meantime.
 */
export async function decideAction(
	db: Database,
	caller: ApiCaller,
	id: string,
	confirm: boolean,
	origin: string
): Promise<{ ok: true; result?: string } | { ok: false; status: number; error: string }> {
	await db
		.delete(assistantActions)
		.where(lt(assistantActions.createdAt, new Date(Date.now() - ACTION_LIFETIME_MS)));
	const [action] = await db
		.delete(assistantActions)
		.where(
			and(
				eq(assistantActions.id, id),
				eq(assistantActions.accountId, caller.user.accountId),
				eq(assistantActions.userId, caller.user.id),
				gt(assistantActions.createdAt, new Date(Date.now() - ACTION_LIFETIME_MS))
			)
		)
		.returning();
	if (!action)
		return {
			ok: false,
			status: 404,
			error: 'Diese Änderung ist nicht mehr offen. Bitte frag den Assistenten noch einmal.'
		};
	if (!confirm) return { ok: true };
	const operation = operationByName.get(action.tool);
	if (!operation) return { ok: false, status: 404, error: 'Dieses Werkzeug gibt es nicht mehr.' };
	if (!permits(caller, operation))
		return {
			ok: false,
			status: 403,
			error: 'Der Assistent darf in diesem Konto nichts mehr ändern.'
		};
	try {
		const result = await runOperation(
			db,
			caller,
			operation,
			JSON.parse(action.input),
			false,
			undefined,
			origin
		);
		// Confirmations go only to the user's card. Never suggest repeating a write to fetch more.
		const text = JSON.stringify(result) ?? '{}';
		return {
			ok: true,
			result:
				text.length <= RESULT_MAX
					? text
					: JSON.stringify({
							_truncated: {
								total: text.length,
								unit: 'json',
								shown: 0,
								hint: 'Das vollständige Ergebnis findest du in der App.'
							}
						})
		};
	} catch (error) {
		if (!(error instanceof ApiError)) throw error;
		return { ok: false, status: error.status, error: error.message };
	}
}

export type BatchActionDecision = { id: string; confirm: boolean };
export type BatchActionResult = {
	id: string;
	ok: boolean;
	status?: number;
	result?: string;
	error?: string;
};

/** Executes or discards a batch of proposed actions sequentially in order. */
export async function decideActions(
	db: Database,
	caller: ApiCaller,
	actions: BatchActionDecision[],
	origin: string
): Promise<{ ok: true; results: BatchActionResult[] }> {
	const results: BatchActionResult[] = [];
	for (const item of actions) {
		try {
			const outcome = await decideAction(db, caller, item.id, item.confirm, origin);
			if (outcome.ok) {
				results.push({
					id: item.id,
					ok: true,
					...(outcome.result !== undefined ? { result: outcome.result } : {})
				});
			} else {
				results.push({ id: item.id, ok: false, status: outcome.status, error: outcome.error });
				if (item.confirm) break;
			}
		} catch (error) {
			console.error('assistant batch action failed', item.id, error);
			results.push({
				id: item.id,
				ok: false,
				status: 500,
				error: 'Die Änderung konnte nicht ausgeführt werden.'
			});
			if (item.confirm) break;
		}
	}
	return { ok: true, results };
}

const toolProgressLabels: Record<string, string> = {
	search_tools: 'Suche passendes Werkzeug …',
	list_properties: 'Prüfe Objekte …',
	get_property: 'Prüfe Objekt …',
	list_units: 'Prüfe Einheiten …',
	list_tenants: 'Prüfe Mieter …',
	get_tenant: 'Prüfe Mieterdaten …',
	list_leases: 'Prüfe Mietverträge …',
	get_lease: 'Prüfe Mietvertrag …',
	get_rent_ledger: 'Prüfe Mietkonto …',
	list_balances: 'Prüfe Mietkonten …',
	get_rent_increase_options: 'Prüfe Mieterhöhungsoptionen …',
	list_tasks: 'Prüfe Aufgaben …',
	get_task: 'Prüfe Aufgabe …',
	list_deadlines: 'Prüfe Fristen …',
	list_deadline_reminders: 'Prüfe Fristerinnerungen …',
	list_cost_items: 'Prüfe Belege …',
	get_cost_item_payments: 'Prüfe Belegzahlungen …',
	list_allocation_keys: 'Prüfe Umlageschlüssel …',
	list_statements: 'Prüfe Abrechnungen …',
	get_statement: 'Prüfe Abrechnung …',
	list_expenses: 'Prüfe Ausgaben …',
	list_bank_accounts: 'Prüfe Bankkonten …',
	list_bank_transactions: 'Prüfe Bankumsätze …',
	list_meters: 'Prüfe Zähler …',
	list_meter_readings: 'Prüfe Zählerstände …',
	list_documents: 'Prüfe Dokumente …',
	list_appointments: 'Prüfe Terminvergaben …',
	get_appointment: 'Prüfe Termine …',
	get_handover: 'Prüfe Übergabeprotokoll …',
	get_returns: 'Berechne Rendite …',
	get_forecast: 'Berechne Prognose …',
	get_lease_profitability: 'Vergleiche Mietverträge …',
	get_cost_benchmark: 'Prüfe Nebenkosten-Vergleich …',
	get_tax_overview: 'Prüfe Steuerübersicht …',
	list_audit_log: 'Prüfe Änderungsprotokoll …'
};

/** German status label emitted over SSE while the assistant executes a tool call. */
export function toolStatusLabel(name: string, input?: Record<string, unknown>): string {
	if (name === 'call_tool' && typeof input?.name === 'string') {
		const target = input.name;
		const op = operationByName.get(target);
		if (op && !op.readOnly) return `Bereite vor: ${actionLabelFor(target)} …`;
		return toolProgressLabels[target] ?? 'Prüfe Kontodaten …';
	}
	return toolProgressLabels[name] ?? 'Prüfe Kontodaten …';
}
