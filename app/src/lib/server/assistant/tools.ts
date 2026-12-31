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
import { runOperation } from '../api/request';
import type { SessionUser } from '../auth';
import { contraAccountLabel } from '../bank/contra-accounts';
import { apiReadOnly } from '../billing';
import type { Database } from '../db';
import { assistantActions, contraAccounts, type AssistantRole } from '../db/schema';
import { terms } from './knowledge';
import type { ToolSpec } from './providers';

// The chat assistant works in the account through the operations of the API, the same tools an
// MCP client gets (#lib/server/api/operations.ts), so the chat and outside assistants can do the
// same with the same checks. The model gets every reading operation as a native tool; in 'write'
// mode it also gets search_tools and call_tool for the ~110 write operations, which are validated
// up front and wait in assistant_actions until the user confirms them in the chat.

/** Operations search_tools names at most per call. */
const SEARCH_RESULTS = 8;
/** Characters of a tool result the model gets; longer results are trimmed cleanly at item boundaries. */
export const RESULT_MAX = 40_000;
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
		properties,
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
		.filter((operation) => !operation.ownerOnly || userRole === 'owner')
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
				'Finds the tools of mietkartei that create, update or delete data, by English or German words (e.g. "create task", "Zahlung verbuchen", "Beleg erfassen", "Mieterhöhung", "Zählerstand"). Returns up to 8 write tools with their description and input schema; then propose one with call_tool. Call all reading tools directly instead of searching for them.',
			parameters: {
				type: 'object',
				properties: {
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
			description:
				'Proposes a write tool found with search_tools. The tool is NOT executed immediately: its input is validated first, then shown to the user to confirm or discard in the chat. Look up all required IDs with your read tools first, and propose at most one change per answer.',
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

/**
 * The operations that fit a query best, by name, German action label, description and parameters.
 * In write mode, searches only write operations (read tools are already exposed natively) so the
 * 8 result slots are not crowded out by read tools.
 */
export function searchTools(caller: ApiCaller, query: string) {
	const raw = terms(query);
	const folded = terms(foldGerman(query));
	const wanted = raw.map((word, index) => [word, folded[index] ?? word]);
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
			const label = operation.readOnly ? [] : expandedTerms(actionLabelFor(operation.name));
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
	record_payment: 'Zahlung im Mietkonto verbuchen',
	create_task: 'Aufgabe anlegen',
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
	create_cost_item: 'Betriebskostenbeleg erfassen',
	create_expense: 'Ausgabe erfassen',
	link_expenses_to_cost_item: 'Ausgaben einem Betriebskostenbeleg zuordnen',
	record_meter_reading: 'Zählerstand erfassen',
	assign_bank_transaction: 'Bankumsatz einem Mietvertrag zuordnen',
	assign_bank_transaction_as_expense: 'Bankumsatz als Ausgabe verbuchen',
	assign_bank_transaction_as_other: 'Bankumsatz als sonstige Buchung verbuchen',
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

export type PendingAction = {
	id: string;
	tool: string;
	/** Authoritative German name of the operation that will run, independent of the model's summary. */
	actionLabel: string;
	/** True when the operation replaces or removes existing data/links. */
	destructive?: boolean;
	/** What will change, in German as the model put it, else the tool's description; for the card. */
	title: string;
	input: Record<string, unknown>;
	/** Account numbers and names for the confirmation card only. */
	contraAccountLabels?: Record<string, string>;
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

const TRUNCATION_HINT =
	'Ergebnis gekürzt – grenze die Abfrage ein (z. B. nach propertyId, id, year, from/to oder limit).';

function fitArray<T>(items: readonly T[], build: (slice: readonly T[]) => string): string | null {
	let lo = 0;
	let hi = items.length;
	let best: string | null = null;
	while (lo <= hi) {
		const mid = Math.floor((lo + hi) / 2);
		const candidate = build(items.slice(0, mid));
		if (candidate.length <= RESULT_MAX) {
			best = candidate;
			lo = mid + 1;
		} else {
			hi = mid - 1;
		}
	}
	return best;
}

/**
 * Serializes a tool result within RESULT_MAX, keeping valid JSON by trimming at array-item
 * boundaries where possible so the model always sees exact shown/total counts and a filter hint.
 */
export function serializeResult(value: unknown): string {
	const full = JSON.stringify(value);
	if (full.length <= RESULT_MAX) return full;
	if (Array.isArray(value)) {
		const fitted = fitArray(value, (slice) =>
			JSON.stringify({
				items: slice,
				_truncated: { shown: slice.length, total: value.length, hint: TRUNCATION_HINT }
			})
		);
		if (fitted) return fitted;
	} else if (value && typeof value === 'object') {
		const record = value as Record<string, unknown>;
		let largestKey: string | undefined;
		let largestLength = 0;
		for (const [key, entry] of Object.entries(record)) {
			if (Array.isArray(entry) && entry.length > largestLength) {
				largestKey = key;
				largestLength = entry.length;
			}
		}
		if (largestKey) {
			const list = record[largestKey] as unknown[];
			const fitted = fitArray(list, (slice) =>
				JSON.stringify({
					...record,
					[largestKey]: slice,
					_truncated: {
						field: largestKey,
						shown: slice.length,
						total: list.length,
						hint: TRUNCATION_HINT
					}
				})
			);
			if (fitted) return fitted;
		}
	}
	return `${full.slice(0, RESULT_MAX)}… (${TRUNCATION_HINT})`;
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
		return {
			output: found.length
				? JSON.stringify(found)
				: 'Nichts gefunden. Versuche andere Wörter, etwa das Fachwort aus der Oberfläche.'
		};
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
				output: 'Pro Antwort nur eine Änderung. Erwähne die weitere im Text.',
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
				...(operation.destructive ? { destructive: true } : {}),
				title:
					typeof call.input.summary === 'string' && call.input.summary.trim()
						? call.input.summary.trim().slice(0, 200)
						: title(operation.description),
				input: validated,
				contraAccountLabels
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
		const result = await runOperation(db, caller, operation, input, false, undefined, origin);
		if (result instanceof ToolFile || result instanceof Response)
			return {
				output: 'Das Ergebnis ist eine Datei, die der Chat nicht zeigen kann.',
				isError: true
			};
		return { output: serializeResult(result) };
	} catch (error) {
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
		return { ok: true, result: serializeResult(result) };
	} catch (error) {
		if (!(error instanceof ApiError)) throw error;
		return { ok: false, status: error.status, error: error.message };
	}
}
