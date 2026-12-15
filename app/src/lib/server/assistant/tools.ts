import { and, eq, gt, lt } from 'drizzle-orm';
import type { ApiCaller } from '../api-keys';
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
import type { Database } from '../db';
import { assistantActions, type AssistantRole } from '../db/schema';
import { terms } from './knowledge';
import type { ToolSpec } from './providers';

// The chat assistant works in the account through the operations of the API, the same tools an
// MCP client gets (#lib/server/api/operations.ts), so the chat and outside assistants can do the
// same with the same checks. The model gets every reading operation as a tool of its own and two
// more for the ~110 that change data: one finds them for a task, the other calls one. Reading runs
// at once; a change is only proposed and waits in assistant_actions until the user confirms it in
// the chat.

/** Operations search_tools names at most per call. */
const SEARCH_RESULTS = 8;
/** Characters of a tool result the model gets; longer results are cut, the model may narrow the call. */
export const RESULT_MAX = 40_000;
/** How long a proposed change waits for the user's decision. */
export const ACTION_LIFETIME_MS = 60 * 60 * 1000;

/** The caller the operations see: the signed-in user, writing only with the role 'write'. */
export function chatCaller(user: SessionUser, role: AssistantRole): ApiCaller {
	return { user, scope: role === 'write' ? 'write' : 'read', keyId: `assistant:${user.id}` };
}

/** The reading operations the chat offers the model as tools of their own. */
function readOperations() {
	return operations.filter(
		(operation) => operation.readOnly && !operation.restOnly && !operation.mcpOnly
	);
}

/**
 * The input schema of an operation as every provider takes it: the plain JSON Schema subset that
 * Gemini's function declarations accept, without additionalProperties and string formats, which
 * the operation checks itself.
 */
function parametersOf(operation: Operation): Record<string, unknown> {
	const properties = Object.fromEntries(
		Object.entries(operation.input.properties).map(([key, field]) => {
			if (field.type !== 'string') return [key, field];
			const { format, ...rest } = field;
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
 * The tools of the model for the roles 'read' and 'write': every reading operation as a tool of its
 * own, so the model picks one by what the question means and fills in typed inputs; the ~110 that
 * change data stay behind search_tools and call_tool, as there are too many to send each time and
 * each waits for the user's confirmation anyway.
 */
export function chatTools(role: AssistantRole): ToolSpec[] {
	const writes = role === 'write';
	const reads: ToolSpec[] = readOperations().map((operation) => ({
		name: operation.name,
		description: operation.description,
		parameters: parametersOf(operation)
	}));
	return [
		...reads,
		{
			name: 'search_tools',
			description: writes
				? 'Finds the tools of mietkartei that change data, by the words of their names and descriptions, which are English with the German terms in brackets, e.g. "create task", "record payment" or "Zählerstand". Returns up to 8 tools with their description and input schema; then propose one with call_tool. The reading tools are your other tools; call them directly.'
				: 'Finds tools of mietkartei by the words of their names and descriptions. Your other tools already read everything you may read; call them directly.',
			parameters: {
				type: 'object',
				properties: {
					query: {
						type: 'string',
						description: 'What you want to do or read, a few words in English or German.'
					}
				},
				required: ['query']
			}
		},
		{
			name: 'call_tool',
			description: writes
				? 'Calls a tool found with search_tools. Reading tools answer at once. A tool that changes data is not run: the user sees your proposal with its input and confirms or discards it in the chat. Propose at most one change per answer.'
				: 'Calls a tool found with search_tools by its name. You may only read; tools that change data are refused.',
			parameters: {
				type: 'object',
				properties: {
					name: { type: 'string', description: 'The tool name from search_tools.' },
					arguments: {
						type: 'string',
						description: 'The input of the tool as a JSON object, e.g. {"id": "…"}; "{}" for none.'
					},
					...(writes
						? {
								summary: {
									type: 'string',
									description:
										'For a tool that changes data: what will change, as one short German sentence for the user, e.g. "Aufgabe „Rauchmelder prüfen“ bis 31.01.2027 anlegen".'
								}
							}
						: {})
				},
				required: ['name', 'arguments']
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

/** Whether a word of the query and a word of a tool match: "unprofitabelst" finds "profitabel". */
function matches(wanted: string, word: string): boolean {
	if (wanted === word) return true;
	return (
		(word.length >= PART_MIN && wanted.includes(word)) ||
		(wanted.length >= PART_MIN && word.includes(wanted))
	);
}

/** The operations that fit a query best, by the words of their name and, less, of their description. */
export function searchTools(caller: ApiCaller, query: string) {
	const wanted = [...new Set(terms(query))];
	const hits = (words: string[]) => {
		const set = new Set(words);
		return wanted.filter((term) => [...set].some((word) => matches(term, word))).length;
	};
	return usable(caller)
		.map((operation) => {
			// A word of the name counts more than one of the description.
			const name = terms(operation.name.replaceAll('_', ' '));
			const words = terms(operation.description);
			const score = 3 * hits(name) + hits(words);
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
	complete_task: 'Aufgabe als erledigt markieren',
	create_cost_item: 'Betriebskostenbeleg erfassen',
	create_expense: 'Ausgabe erfassen',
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
};

export type ToolOutcome = { output: string; pending?: PendingAction };

function cut(text: string): string {
	return text.length > RESULT_MAX
		? `${text.slice(0, RESULT_MAX)}… (gekürzt; frage gezielter, etwa mit einer id)`
		: text;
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
 * as text, so the model can read them and try again.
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
	if (call.name !== 'call_tool') return { output: `Unbekanntes Werkzeug "${call.name}".` };
	const name = String(call.input.name ?? '');
	const operation = operationByName.get(name);
	if (!operation || !usable(caller).includes(operation)) {
		return {
			output: !operation
				? `Kein Werkzeug "${name}". Suche zuerst mit search_tools.`
				: operation.restOnly || operation.mcpOnly
					? `"${name}" kann im Chat nicht aufgerufen werden (Dateiübertragung).`
					: `"${name}" ändert Daten; der Assistent darf in diesem Konto nur lesen.`
		};
	}
	const input = parseArguments(call.input.arguments);
	if (!input) return { output: 'arguments ist kein JSON-Objekt.' };
	if (!operation.readOnly) {
		if (!options.mayPropose)
			return { output: 'Pro Antwort nur eine Änderung. Erwähne die weitere im Text.' };
		const [row] = await db
			.insert(assistantActions)
			.values({
				accountId: caller.user.accountId,
				userId: caller.user.id,
				tool: operation.name,
				input: JSON.stringify(input)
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
				input
			}
		};
	}
	return runRead(db, caller, operation, input, options.origin);
}

/** Runs a reading operation; a refused input comes back as text, so the model can try again. */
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
			return { output: 'Das Ergebnis ist eine Datei, die der Chat nicht zeigen kann.' };
		return { output: cut(JSON.stringify(result)) };
	} catch (error) {
		if (error instanceof ApiError) return { output: `Fehler: ${error.message}` };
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
		return { ok: true, result: cut(JSON.stringify(result)) };
	} catch (error) {
		if (!(error instanceof ApiError)) throw error;
		return { ok: false, status: error.status, error: error.message };
	}
}
