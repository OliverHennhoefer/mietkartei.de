import { formatDate } from './dates';
import { expenseCategoryLabels, taskCategoryLabels } from './labels';
import { formatCents } from './money';
import type { PendingAction } from './server/assistant/tools';

export const IMAGE_MIME_TYPES = ['image/jpeg', 'image/png', 'image/webp'] as const;
export type ImageMimeType = (typeof IMAGE_MIME_TYPES)[number];

/** Strict attachment limits shared between client, parser, and provider adapters. */
export const MAX_IMAGE_ATTACHMENTS = 2;
export const MAX_IMAGE_BASE64_TOTAL = 3 * 1024 * 1024;
export const MAX_PDF_ATTACHMENTS = 2;
export const MAX_PDF_TEXT_CHARS = 12_000;
export const MAX_RAW_INPUT_BYTES = 15 * 1024 * 1024;

export type ImageAttachment = {
	kind: 'image';
	name: string;
	mimeType: ImageMimeType;
	/** Raw base64 payload without a data URL prefix. */
	data: string;
};

export type TextAttachment = {
	kind: 'pdf';
	name: string;
	text: string;
};

export type ChatAttachment = ImageAttachment | TextAttachment;

export type Pending = PendingAction & {
	state: 'open' | 'running' | 'done' | 'discarded' | 'failed';
	note?: string;
	result?: ActionResult;
};

export type Message = {
	role: 'user' | 'assistant';
	content: string;
	fixed?: boolean;
	error?: boolean;
	failed?: boolean;
	pending?: Pending;
	pendingActions?: Pending[];
	attachmentNames?: string[];
};

export type ChatThread = {
	id: string;
	title: string;
	updatedAt: number;
	messages: Message[];
};

export const MAX_STORED_THREADS = 10;
export const MAX_STORAGE_BYTES = 250 * 1024;
const MAX_THREAD_MESSAGES = 60;
const STORAGE_PREFIX = 'mietkartei:assistant:';
const SECRET_LINK_PATTERN = /\/(?:mieterportal|selbstauskunft|besichtigung)\/[\w-]{43}/;

/** Returns every proposed action attached to an assistant message, handling single and batch shapes. */
export function messageActions(message: Message): Pending[] {
	if (message.pendingActions?.length) return message.pendingActions;
	return message.pending ? [message.pending] : [];
}

/** Send eight earlier turns at most. Card contents, especially returned secrets, stay in the tab. */
export function conversation(messages: Message[], attachments?: ChatAttachment[]) {
	const turns = messages
		.filter((message) => !message.error && !message.failed)
		.slice(-9)
		.map(
			({ role, content }) =>
				({ role, content }) as {
					role: 'user' | 'assistant';
					content: string;
					attachments?: ChatAttachment[];
				}
		);
	if (attachments?.length) {
		const lastUser = turns.findLast((turn) => turn.role === 'user');
		if (lastUser) lastUser.attachments = attachments;
	}
	return turns;
}

export type SseFrame = { event: string; data: unknown };

/** Parses complete SSE frames from a streaming chunk buffer, returning any unfinished trailing frame. */
export function parseSseEvents(buffer: string): { events: SseFrame[]; rest: string } {
	const normalized = buffer.replace(/\r\n/g, '\n');
	const blocks = normalized.split('\n\n');
	const rest = blocks.pop() ?? '';
	const events: SseFrame[] = [];
	for (const block of blocks) {
		if (!block.trim()) continue;
		let event = 'message';
		const dataLines: string[] = [];
		for (const line of block.split('\n')) {
			if (line.startsWith(':')) continue;
			if (line.startsWith('event:')) event = line.slice(6).trim();
			else if (line.startsWith('data:')) dataLines.push(line.slice(5).trimStart());
		}
		if (!dataLines.length) continue;
		const raw = dataLines.join('\n');
		try {
			events.push({ event, data: JSON.parse(raw) });
		} catch {
			// Skip malformed frames without breaking the stream.
		}
	}
	return { events, rest };
}

/** sessionStorage key scoped per account and signed-in user so threads never leak across logins. */
export function threadStorageKey(accountId: string, userId: string): string {
	return `${STORAGE_PREFIX}v1:${accountId}:${userId}`;
}

/** Short German title derived from the first user prompt in a thread. */
export function deriveThreadTitle(messages: Message[]): string {
	const first = messages.find((message) => message.role === 'user' && message.content.trim());
	if (!first) return 'Neuer Chat';
	const text = first.content.replace(/\s+/g, ' ').trim();
	return text.length > 60 ? `${text.slice(0, 57)}…` : text;
}

/** Strips one-time secret link results, expires stale proposals, and clears running states before saving. */
export function sanitizePendingForStorage(pending: Pending, now = Date.now()): Pending {
	const isSecretLink =
		pending.result?.kind === 'link' ||
		Object.hasOwn(links, pending.tool) ||
		(pending.result?.text !== undefined && SECRET_LINK_PATTERN.test(pending.result.text));
	const expiresAt = typeof pending.expiresAt === 'number' ? pending.expiresAt : undefined;
	const expired = pending.state === 'open' && expiresAt !== undefined && expiresAt <= now;
	const next: Pending = {
		id: pending.id,
		tool: pending.tool,
		actionLabel: pending.actionLabel,
		...(pending.destructive ? { destructive: true } : {}),
		...(pending.warning ? { warning: pending.warning } : {}),
		...(expiresAt !== undefined ? { expiresAt } : {}),
		title: pending.title,
		input: pending.input,
		...(pending.contraAccountLabels ? { contraAccountLabels: pending.contraAccountLabels } : {}),
		state: pending.state === 'running' || expired ? 'failed' : pending.state
	};
	if (pending.state === 'running') {
		next.note = 'Aktion wurde beim Neuladen unterbrochen.';
	} else if (expired) {
		next.note = 'Dieser Vorschlag ist abgelaufen. Bitte frag den Assistenten erneut.';
	} else if (pending.note) {
		next.note = pending.note;
	}
	if (pending.result) {
		if (isSecretLink) {
			next.note ??= 'Einmaliger Link wurde aus Sicherheitsgründen nicht gespeichert.';
		} else {
			next.result = pending.result;
		}
	}
	return next;
}

/** Prepares messages for browser-tab storage without binary payloads or one-time secret links. */
export function sanitizeMessagesForStorage(messages: Message[], now = Date.now()): Message[] {
	return messages.slice(-MAX_THREAD_MESSAGES).map((message) => {
		const cleaned: Message = {
			role: message.role,
			content: message.content,
			...(message.fixed ? { fixed: true } : {}),
			...(message.error ? { error: true } : {}),
			...(message.failed ? { failed: true } : {}),
			...(message.attachmentNames?.length ? { attachmentNames: [...message.attachmentNames] } : {})
		};
		if (message.pending) cleaned.pending = sanitizePendingForStorage(message.pending, now);
		if (message.pendingActions?.length) {
			cleaned.pendingActions = message.pendingActions.map((item) =>
				sanitizePendingForStorage(item, now)
			);
		}
		return cleaned;
	});
}

function isStoredMessage(value: unknown): value is Message {
	if (!value || typeof value !== 'object') return false;
	const item = value as Record<string, unknown>;
	return (item.role === 'user' || item.role === 'assistant') && typeof item.content === 'string';
}

/** Loads and validates saved threads from sessionStorage, newest first. */
export function loadThreads(
	storage: Pick<Storage, 'getItem'> | undefined,
	key: string,
	now = Date.now()
): ChatThread[] {
	if (!storage || !key) return [];
	try {
		const raw = storage.getItem(key);
		if (!raw) return [];
		const parsed: unknown = JSON.parse(raw);
		if (!Array.isArray(parsed)) return [];
		return parsed
			.filter(
				(item): item is ChatThread =>
					!!item &&
					typeof item === 'object' &&
					typeof (item as ChatThread).id === 'string' &&
					typeof (item as ChatThread).title === 'string' &&
					typeof (item as ChatThread).updatedAt === 'number' &&
					Array.isArray((item as ChatThread).messages)
			)
			.map((thread) => ({
				id: thread.id,
				title: thread.title,
				updatedAt: thread.updatedAt,
				messages: sanitizeMessagesForStorage(thread.messages.filter(isStoredMessage), now)
			}))
			.filter((thread) => thread.messages.length > 0)
			.sort((a, b) => b.updatedAt - a.updatedAt)
			.slice(0, MAX_STORED_THREADS);
	} catch {
		return [];
	}
}

/** Inserts or updates a non-empty thread, sorts newest first, and caps total count. */
export function upsertThread(
	threads: ChatThread[],
	thread: ChatThread,
	now = Date.now()
): ChatThread[] {
	const cleanMessages = sanitizeMessagesForStorage(thread.messages, now);
	if (!cleanMessages.length) return threads.filter((item) => item.id !== thread.id);
	const next: ChatThread = {
		id: thread.id,
		title: thread.title || deriveThreadTitle(cleanMessages),
		updatedAt: thread.updatedAt,
		messages: cleanMessages
	};
	return [next, ...threads.filter((item) => item.id !== thread.id)]
		.sort((a, b) => b.updatedAt - a.updatedAt)
		.slice(0, MAX_STORED_THREADS);
}

function isQuotaExceeded(error: unknown): boolean {
	if (!error || typeof error !== 'object') return false;
	const err = error as { name?: string; code?: number };
	return (
		err.name === 'QuotaExceededError' ||
		err.name === 'NS_ERROR_DOM_QUOTA_REACHED' ||
		err.code === 22
	);
}

/** Saves sanitized threads to sessionStorage, enforcing count, byte-size, and quota caps by evicting oldest items. */
export function saveThreads(
	storage: Pick<Storage, 'setItem' | 'removeItem'> | undefined,
	key: string,
	threads: ChatThread[],
	now = Date.now()
): ChatThread[] {
	let list = threads
		.map((thread) => ({
			id: thread.id,
			title: thread.title,
			updatedAt: thread.updatedAt,
			messages: sanitizeMessagesForStorage(thread.messages, now)
		}))
		.filter((thread) => thread.messages.length > 0)
		.sort((a, b) => b.updatedAt - a.updatedAt)
		.slice(0, MAX_STORED_THREADS);
	const encodedSize = (items: ChatThread[]) =>
		new TextEncoder().encode(JSON.stringify(items)).length;
	while (list.length > 1 && encodedSize(list) > MAX_STORAGE_BYTES) {
		list = list.slice(0, -1);
	}
	if (list.length === 1 && encodedSize(list) > MAX_STORAGE_BYTES) {
		const single = { ...list[0], messages: [...list[0].messages] };
		while (single.messages.length > 1 && encodedSize([single]) > MAX_STORAGE_BYTES) {
			single.messages.shift();
		}
		list = encodedSize([single]) <= MAX_STORAGE_BYTES ? [single] : [];
	}
	if (!storage || !key) return list;
	for (;;) {
		try {
			if (!list.length) {
				storage.removeItem(key);
				return [];
			}
			storage.setItem(key, JSON.stringify(list));
			return list;
		} catch (error) {
			if (!isQuotaExceeded(error)) return list;
			if (list.length > 1) {
				list = list.slice(0, -1);
			} else if (list.length === 1 && list[0].messages.length > 1) {
				list = [{ ...list[0], messages: list[0].messages.slice(1) }];
			} else {
				try {
					storage.removeItem(key);
				} catch {
					// Ignore removal errors when storage is unavailable.
				}
				return [];
			}
		}
	}
}

/** Removes all persisted threads for the given account+user scope. */
export function deleteStoredThreads(
	storage: Pick<Storage, 'removeItem'> | undefined,
	key: string
): void {
	if (!storage || !key) return;
	try {
		storage.removeItem(key);
	} catch {
		// Ignore storage access failures.
	}
}

function clearPrefixedKeys(storage: Storage | undefined): void {
	if (!storage) return;
	try {
		const keys: string[] = [];
		for (let i = 0; i < storage.length; i++) {
			const key = storage.key(i);
			if (key?.startsWith(STORAGE_PREFIX)) keys.push(key);
		}
		for (const key of keys) storage.removeItem(key);
	} catch {
		// Ignore privacy-mode or unavailable storage failures.
	}
}

/** Clears every assistant thread key from sessionStorage and any legacy localStorage entries (used on logout). */
export function clearAllAssistantStorage(session?: Storage, local?: Storage): void {
	clearPrefixedKeys(
		session ?? (typeof sessionStorage !== 'undefined' ? sessionStorage : undefined)
	);
	clearPrefixedKeys(local ?? (typeof localStorage !== 'undefined' ? localStorage : undefined));
}

type ActionResult =
	| { kind: 'link'; text: string; label: string; expires?: string }
	| { kind: 'data'; text: string }
	| { kind: 'error'; text: string };

const links: Record<string, { key: string; path: string; label: string }> = {
	create_tenant_portal_link: {
		key: 'linkUrl',
		path: 'mieterportal',
		label: 'Link zum Mieterportal'
	},
	create_self_disclosure_link: {
		key: 'linkUrl',
		path: 'selbstauskunft',
		label: 'Link zur Selbstauskunft'
	},
	create_booking_link: {
		key: 'bookingUrl',
		path: 'besichtigung',
		label: 'Buchungslink zur Besichtigung'
	}
};

/** Treat action output as plain data. Only the expected one-time link gets its own copy field. */
export function actionResult(
	tool: string,
	raw: string | undefined,
	origin: string
): ActionResult | undefined {
	const invalid = {
		kind: 'error',
		text: 'Das Ergebnis konnte nicht angezeigt werden. Prüfe die Änderung in der App.'
	} as const;
	if (!raw) return invalid;
	let data;
	try {
		data = JSON.parse(raw);
	} catch {
		return invalid;
	}
	const link = links[tool];
	if (link) {
		const text = data?.[link.key];
		const prefix = [origin, link.path, ''].join('/');
		if (
			typeof text !== 'string' ||
			!text.startsWith(prefix) ||
			!/^[\w-]{43}$/.test(text.slice(prefix.length))
		)
			return invalid;
		return {
			kind: 'link',
			text,
			label: link.label,
			...(typeof data.linkExpires === 'string' ? { expires: data.linkExpires } : {})
		};
	}
	if (data?.ok === true && Object.keys(data).length === 1) return undefined;
	return { kind: 'data', text: raw };
}

/** Every top-level amount a write operation accepts, in euro cents. */
const amounts: Record<string, string> = {
	amount: 'Betrag',
	splitAmount: 'Zweiter Teilbetrag',
	...Object.fromEntries([1, 2, 3, 4, 5].map((i) => [`amount${i}`, `Einbehalt ${i}`])),
	baseRent: 'Kaltmiete',
	parkingRent: 'Stellplatzmiete',
	operatingCostPrepayment: 'Betriebskosten',
	heatingCostPrepayment: 'Heizkosten',
	comparativeRent: 'Vergleichsmiete je m²',
	securityDeposit: 'Kaution',
	openingBalance: 'Anfangssaldo',
	interest: 'Zinsen',
	co2Cost: 'CO₂-Kosten',
	laborCost: 'Arbeitskosten',
	associationTotal: 'Gesamtkosten (WEG)',
	annualPremium: 'Jahresbeitrag',
	allocableCosts: 'Umlagefähige Kosten',
	nonAllocableCosts: 'Nicht umlagefähige Kosten',
	associationIncome: 'Erträge der WEG',
	reserveContribution: 'Zuführung zur Rücklage',
	reserveWithdrawal: 'Entnahme aus der Rücklage',
	feesDue: 'Hausgeld',
	statedBalance: 'Saldo laut Verwalter',
	acquisitionCost: 'Anschaffungskosten',
	loanInterest: 'Darlehenszinsen',
	loanAmount: 'Darlehensbetrag',
	principal: 'Darlehensbetrag',
	payment: 'Monatliche Rate',
	netIncome: 'Nettoeinkommen'
};

/** German names of the input fields a proposed change has most often; others show as they are. */
const fieldLabels: Record<string, string> = {
	title: 'Titel',
	name: 'Name',
	field: 'Feld',
	pattern: 'Enthält',
	confirmed: 'Automatisch buchen',
	direction: 'Richtung',
	description: 'Beschreibung',
	note: 'Notiz',
	category: 'Kategorie',
	dueDate: 'Fällig am',
	date: 'Datum',
	...amounts,
	validFrom: 'Gültig ab',
	reason: 'Grund',
	shares: 'Anteile',
	unitAmounts: 'Beträge je Einheit',
	repeatMonths: 'Wiederholen alle (Monate)',
	propertyId: 'Objekt',
	leaseId: 'Mietvertrag',
	splitLeaseId: 'Zweiter Mietvertrag',
	rentPeriod: 'Mietmonat',
	expenseId: 'Ausgabe',
	unitId: 'Wohnung',
	tenantId: 'Mieter',
	id: 'Datensatz',
	reading: 'Zählerstand',
	meterId: 'Zähler',
	contraAccountId: 'Gegenkonto',
	splits: 'Aufteilung',
	terms: 'Vereinbarte Raten',
	systems: 'Heizanlagen',
	allocationConfirmed: 'Umlage geprüft und bestätigt',
	confirmDuplicate: 'Weitere gleich hohe Zahlung bestätigt',
	values: 'Werte je Zeile'
};

/** The fields of a proposed change with stable keys; the requestId of a retry is left out. */
export function fieldEntries(pending: PendingAction): [string, string, string][] {
	const agreement =
		pending.tool === 'record_instalment_agreement' || pending.tool === 'end_instalment_agreement';
	return Object.entries(pending.input)
		.filter(([key]) => key !== 'requestId')
		.map(([key, value]) => [
			key,
			key === 'confirmed' && agreement ? 'Vereinbarung bestätigt' : (fieldLabels[key] ?? key),
			shown(key, value, pending)
		]);
}

/** The fields of a proposed change, in German where known; the requestId of a retry is left out. */
export function fields(pending: PendingAction): [string, string][] {
	return fieldEntries(pending).map(([, label, value]) => [label, value]);
}

/** A value of a proposed change as the card shows it: amounts in euros, dates as TT.MM.JJJJ. */
function shown(
	key: string,
	value: unknown,
	{ tool, contraAccountLabels, input }: PendingAction
): string {
	// Tasks and expenses use the same key "maintenance" for different categories; document categories are free text.
	const categoryLabels: Record<string, string> = tool.endsWith('_task')
		? taskCategoryLabels
		: tool === 'assign_document'
			? {}
			: expenseCategoryLabels;
	const accountLabel = (id: string) => contraAccountLabels?.[id] ?? id;
	if (key === 'contraAccountId' && typeof value === 'string') return accountLabel(value);
	if (typeof value === 'number' && Object.hasOwn(amounts, key)) return formatCents(value);
	if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)) return formatDate(value);
	if (key === 'category' && typeof value === 'string') return categoryLabels[value] ?? value;
	if ((key === 'splits' || key === 'unitAmounts') && Array.isArray(value)) {
		if (!value.length) return 'Keine';
		return value
			.map((item) => {
				if (!item || typeof item !== 'object') return JSON.stringify(item);
				const part = item as Record<string, unknown>;
				const amount = typeof part.amount === 'number' ? formatCents(part.amount) : '';
				if (key === 'unitAmounts')
					return [part.unitId, part.leaseId, amount].filter(Boolean).join(' · ');
				const target =
					typeof part.category === 'string'
						? (categoryLabels[part.category] ?? part.category)
						: typeof part.contraAccountId === 'string'
							? accountLabel(part.contraAccountId)
							: '';
				return [target, amount].filter(Boolean).join(': ');
			})
			.join(', ');
	}
	if (key === 'terms' && Array.isArray(value) && tool === 'record_instalment_agreement')
		return value
			.map((part) =>
				typeof part?.dueDate === 'string' && typeof part?.amount === 'number'
					? formatDate(part.dueDate) + ' · ' + formatCents(part.amount)
					: JSON.stringify(part)
			)
			.join(', ');
	if (Array.isArray(value) && (key === 'systems' || key === 'values')) {
		// Keep the entire nested input visible, including non-monetary readings.
		return JSON.stringify(value, (field, raw) => {
			if (typeof raw !== 'number') return raw;
			if (tool === 'set_statement_heating' && (field === 'cost' || field === 'co2Cost'))
				return formatCents(raw);
			if (
				tool === 'set_statement_room_evidence' &&
				field === 'value' &&
				input.method !== 'readings'
			)
				return formatCents(raw);
			return raw;
		});
	}
	if (typeof value === 'string') return value;
	if (typeof value === 'boolean') return value ? 'ja' : 'nein';
	return JSON.stringify(value);
}
