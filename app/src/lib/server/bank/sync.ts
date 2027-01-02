import { and, asc, eq, isNotNull, isNull, lt, ne, or } from 'drizzle-orm';
import type { BatchItem } from 'drizzle-orm/batch';
import { BANK_SYNC_EMAILS } from '$app/env/private';
import { formatIban, normalizeIban } from '../../domain/bank-matching';
import { addDays, daysBetween, dayOf, formatDate, type IsoDate } from '../../dates';
import { toHex } from '../../encoding';
import { auditEntry, type AuditContext } from '../audit';
import type { Database } from '../db';
import { runBatch } from '../db/batch';
import { bankAccounts, bankConnections, memberships, users } from '../db/schema';
import { parseEmailList } from '../email-list';
import { publicIpAddress } from '../ip';
import { getBankAccount } from './accounts';
import {
	bankSyncEnabled,
	createSession,
	deleteSession,
	EnableBankingError,
	listTransactions,
	startAuthorization,
	toRow,
	type Aspsp,
	type PsuHeaders,
	type PsuType,
	type SessionAccount
} from './enable-banking';
import { commitImport, previewImport } from './imports';

// Bankabruf: instead of downloading a statement and importing it, the landlord authorizes
// Enable Banking once at the bank, and the app fetches the booked transactions itself. Like the
// Verbraucherpreisindex there is no scheduled job: opening the Umsätze fetches what is new, at
// most every six hours per bank account, and the button on the Konten tab fetches at once. The
// transactions go through the same import as a file, so duplicates, rules and suggestions work
// the same. An instance may offer it to a few accounts only (BANK_SYNC_EMAILS), as the hosted
// variant does: its Enable Banking application has no contract and only fetches linked accounts.

export type BankConnection = typeof bankConnections.$inferSelect;

export const SYNC_AFTER_MS = 6 * 60 * 60 * 1000;
/** Days before `validUntil` from which an active connection warns about renewal. */
export const BANK_CONSENT_ALERT_DAYS = 14;
const DAY_MS = 24 * 60 * 60 * 1000;
/** How far back the first fetch goes; most banks allow 90 days without a new authorization. */
const FIRST_FETCH_DAYS = 89;
/** Later fetches overlap the last one, so a booking the bank adds late is not missed. */
const OVERLAP_DAYS = 14;
const DEFAULT_CONSENT_DAYS = 90;
const MAX_CONSENT_DAYS = 180;

/** Maps common upstream Enable Banking errors to concise German hints for landlords. */
export function formatBankSyncError(raw: string): string {
	const lower = raw.toLowerCase();
	if (/\b401\b|unauthorized|session.?expired|consent.?expired|invalid.?session/.test(lower)) {
		return 'Die Freigabe ist abgelaufen oder wurde widerrufen. Bitte erneuere den Bankabruf.';
	}
	if (/\b429\b|quota|rate.?limit|too many requests/.test(lower)) {
		return 'Das tägliche Abruflimit der Bank ist erreicht. Versuche es morgen noch einmal oder rufe die Umsätze später erneut ab.';
	}
	if (/\b(?:503|504)\b|timeout|timed out|aborted|fetch failed|bank down/.test(lower)) {
		return 'Die Bank hat nicht rechtzeitig geantwortet. Bitte versuche es später noch einmal.';
	}
	return raw;
}

function sanitizeUserAgent(value: string | null): string | undefined {
	const cleaned = value
		?.replace(/[^\x20-\x7e]/g, '')
		.trim()
		.slice(0, 256);
	return cleaned || undefined;
}

/**
 * Extracts validated PSU headers for owner-initiated bank fetches. Enforces Enable Banking's
 * all-or-nothing rule: if no valid public client IP is available, returns `{}`.
 */
export function interactivePsuHeaders(event: {
	getClientAddress: () => string;
	request: Request;
}): PsuHeaders {
	let rawIp: string | undefined;
	try {
		rawIp = event.getClientAddress();
	} catch {
		return {};
	}
	const ipAddress = publicIpAddress(rawIp);
	if (!ipAddress) return {};
	const userAgent = sanitizeUserAgent(event.request.headers.get('user-agent'));
	return userAgent ? { ipAddress, userAgent } : { ipAddress };
}

/**
 * Whether the account gets the Bankabruf: the instance has an Enable Banking application, and
 * BANK_SYNC_EMAILS is unset or holds the owner's current address.
 */
export async function bankSyncOffered(
	db: Database,
	accountId: string,
	list = BANK_SYNC_EMAILS
): Promise<boolean> {
	if (!bankSyncEnabled()) return false;
	const emails = parseEmailList(list);
	if (emails.length === 0) return true;
	const [owner] = await db
		.select({ email: users.email })
		.from(users)
		.innerJoin(memberships, eq(memberships.userId, users.id))
		.where(and(eq(memberships.accountId, accountId), eq(memberships.role, 'owner')));
	return Boolean(owner?.email && emails.includes(owner.email.trim().toLowerCase()));
}

export async function listConnections(db: Database, accountId: string): Promise<BankConnection[]> {
	return db
		.select()
		.from(bankConnections)
		.where(eq(bankConnections.accountId, accountId))
		.orderBy(asc(bankConnections.createdAt));
}

/** Whether a connection may fetch at `now`: authorized and not expired. */
export function connectionActive(connection: BankConnection, now: Date): boolean {
	return Boolean(
		connection.sessionId &&
		connection.accountUid &&
		connection.validUntil &&
		connection.validUntil > now
	);
}

async function sessionStillUsed(
	db: Database,
	sessionId: string,
	excludeConnectionId?: string
): Promise<boolean> {
	const [row] = await db
		.select({ id: bankConnections.id })
		.from(bankConnections)
		.where(
			and(
				eq(bankConnections.sessionId, sessionId),
				excludeConnectionId ? ne(bankConnections.id, excludeConnectionId) : undefined
			)
		)
		.limit(1);
	return Boolean(row);
}

/** Ends a bank session only when no remaining connection row still references it. */
export async function deleteUnusedSession(db: Database, sessionId: string): Promise<void> {
	if (await sessionStillUsed(db, sessionId)) return;
	await deleteSession(sessionId).catch(() => undefined);
}

export type BankSyncAlert = {
	bankAccountId: string;
	bankAccountName: string;
	aspspName: string;
	reason: 'expired' | 'expiring' | 'error';
	date: IsoDate;
	overdue: boolean;
	title: string;
	detail: string;
	href: string;
};

/**
 * Computes owner-only alerts from authorized bank connection rows. Error alert dates are anchored
 * to `lastSyncedAt ?? createdAt` so daily retries stay deduplicated and snoozable; transient errors
 * within 24h of a successful sync stay on `/bank/konten` without sending overdue notifications.
 */
export function buildBankSyncAlerts(
	rows: readonly { connection: BankConnection; bankAccountName: string }[],
	today: IsoDate,
	now: Date
): BankSyncAlert[] {
	const alerts: BankSyncAlert[] = [];
	for (const { connection, bankAccountName } of rows) {
		if (!connection.sessionId) continue;
		const expiryDate = connection.validUntil ? dayOf(connection.validUntil) : null;
		const stableDate = dayOf(connection.lastSyncedAt ?? connection.createdAt);
		if (!connectionActive(connection, now)) {
			const errorNote = connection.lastError
				? ` Letzter Fehler: ${formatBankSyncError(connection.lastError)}`
				: '';
			const detail = expiryDate
				? `Die Freigabe bei ${connection.aspspName} ist seit dem ${formatDate(expiryDate)} abgelaufen. Erneuere sie unter Bank → Konten.${errorNote}`
				: `Die Freigabe bei ${connection.aspspName} ist nicht mehr gültig. Erneuere sie unter Bank → Konten.${errorNote}`;
			alerts.push({
				bankAccountId: connection.bankAccountId,
				bankAccountName,
				aspspName: connection.aspspName,
				reason: 'expired',
				date: expiryDate ?? stableDate,
				overdue: true,
				title: `Bankabruf abgelaufen: ${bankAccountName}`,
				detail,
				href: `/bank/konten/${connection.bankAccountId}/abruf`
			});
			continue;
		}
		if (expiryDate && daysBetween(today, expiryDate) <= BANK_CONSENT_ALERT_DAYS) {
			alerts.push({
				bankAccountId: connection.bankAccountId,
				bankAccountName,
				aspspName: connection.aspspName,
				reason: 'expiring',
				date: expiryDate,
				overdue: false,
				title: `Bankabruf läuft bald ab: ${bankAccountName}`,
				detail: `Die Freigabe bei ${connection.aspspName} gilt bis zum ${formatDate(expiryDate)}. Erneuere sie rechtzeitig unter Bank → Konten.`,
				href: `/bank/konten/${connection.bankAccountId}/abruf`
			});
		}
		const errorPersistent = Boolean(
			connection.lastError &&
			connection.lastAttemptAt &&
			(!connection.lastSyncedAt ||
				connection.lastAttemptAt.getTime() - connection.lastSyncedAt.getTime() >= DAY_MS)
		);
		if (errorPersistent && connection.lastError) {
			alerts.push({
				bankAccountId: connection.bankAccountId,
				bankAccountName,
				aspspName: connection.aspspName,
				reason: 'error',
				date: stableDate,
				overdue: true,
				title: `Bankabruf fehlgeschlagen: ${bankAccountName}`,
				detail: `${connection.aspspName}: ${formatBankSyncError(connection.lastError)}`,
				href: '/bank/konten'
			});
		}
	}
	return alerts.sort(
		(a, b) =>
			Number(b.overdue) - Number(a.overdue) ||
			a.date.localeCompare(b.date) ||
			a.title.localeCompare(b.title, 'de')
	);
}

/**
 * Owner-only alerts for authorized bank connections that have expired, expire within
 * `BANK_CONSENT_ALERT_DAYS`, or have been failing for at least 24 hours.
 */
export async function listBankSyncAlerts(
	db: Database,
	accountId: string,
	today: IsoDate = dayOf(new Date()),
	now: Date = new Date()
): Promise<BankSyncAlert[]> {
	if (!(await bankSyncOffered(db, accountId))) return [];
	const rows = await db
		.select({
			connection: bankConnections,
			bankAccountName: bankAccounts.name
		})
		.from(bankConnections)
		.innerJoin(bankAccounts, eq(bankAccounts.id, bankConnections.bankAccountId))
		.where(and(eq(bankConnections.accountId, accountId), isNotNull(bankConnections.sessionId)));
	return buildBankSyncAlerts(rows, today, now);
}

function randomState(linkMultiple: boolean): string {
	return `${linkMultiple ? 'multi' : 'single'}:${toHex(crypto.getRandomValues(new Uint8Array(24)))}`;
}

/**
 * Starts the authorization of a bank account at its bank and returns where to send the landlord.
 * A renewal keeps the running connection's session and bank metadata untouched until the callback
 * succeeds.
 */
export async function startConnection(
	db: Database,
	context: AuditContext,
	bankAccountId: string,
	aspsp: Aspsp,
	origin: string,
	now = new Date(),
	options: { psuType?: PsuType; linkMultiple?: boolean } = {}
): Promise<{ url: string; state: string; validUntil: Date } | undefined> {
	const bankAccount = await getBankAccount(db, context.accountId, bankAccountId);
	if (!bankAccount) return undefined;
	const [existing] = await db
		.select()
		.from(bankConnections)
		.where(
			and(
				eq(bankConnections.accountId, context.accountId),
				eq(bankConnections.bankAccountId, bankAccountId)
			)
		);
	const days = Math.min(
		MAX_CONSENT_DAYS,
		aspsp.maximum_consent_validity
			? Math.floor(aspsp.maximum_consent_validity / 86_400)
			: DEFAULT_CONSENT_DAYS
	);
	const validUntil = new Date(now.getTime() + days * DAY_MS);
	const state = randomState(Boolean(options.linkMultiple));
	const { url } = await startAuthorization({
		aspsp: { name: aspsp.name, country: aspsp.country },
		validUntil,
		state,
		redirectUrl: `${origin}/bank/abruf`,
		psuType: options.psuType
	});
	if (existing && connectionActive(existing, now)) {
		await db.update(bankConnections).set({ state }).where(eq(bankConnections.id, existing.id));
	} else {
		await db
			.insert(bankConnections)
			.values({
				accountId: context.accountId,
				bankAccountId,
				aspspName: aspsp.name,
				aspspCountry: aspsp.country,
				state
			})
			.onConflictDoUpdate({
				target: bankConnections.bankAccountId,
				set: { aspspName: aspsp.name, aspspCountry: aspsp.country, state }
			});
	}
	return { url, state, validUntil };
}

export type PendingBankAuth = {
	aspspName?: string;
	aspspCountry?: string;
	fallbackValidUntil?: Date;
};

export type FinishOutcome =
	| { ok: true; bankAccountId: string; linkedBankAccountIds: string[]; linkedCount: number }
	| { ok: false; reason: 'unknown' | 'iban'; iban?: string };

function resolveValidUntil(raw: string | undefined, fallback: Date | undefined, now: Date): Date {
	if (raw) {
		const parsed = new Date(raw);
		if (!Number.isNaN(parsed.getTime())) return parsed;
	}
	return fallback ?? new Date(now.getTime() + DEFAULT_CONSENT_DAYS * DAY_MS);
}

/**
 * Takes the code of the bank's redirect: opens the session, verifies the initiating bank account
 * is included by IBAN (preferring EUR accounts), and—only when opted in via `multi:` state—links
 * other matching bank accounts in the same landlord account that have no active connection or are
 * renewing the same bank. A session without the initiating IBAN is ended again and clears `state`.
 */
export async function finishConnection(
	db: Database,
	context: AuditContext,
	state: string,
	code: string,
	now = new Date(),
	pending?: PendingBankAuth
): Promise<FinishOutcome> {
	const [connection] = await db
		.select({ connection: bankConnections, iban: bankAccounts.iban, name: bankAccounts.name })
		.from(bankConnections)
		.innerJoin(bankAccounts, eq(bankAccounts.id, bankConnections.bankAccountId))
		.where(and(eq(bankConnections.accountId, context.accountId), eq(bankConnections.state, state)));
	if (!connection) return { ok: false, reason: 'unknown' };
	const session = await createSession(code);
	const initiatingIban = normalizeIban(connection.iban);
	const sessionByIban = new Map<string, SessionAccount>();
	for (const entry of session.accounts ?? []) {
		const iban = normalizeIban(entry.account_id?.iban);
		if (!iban) continue;
		const current = sessionByIban.get(iban);
		const isEur = entry.currency?.trim().toUpperCase() === 'EUR';
		if (!current || (isEur && current.currency?.trim().toUpperCase() !== 'EUR')) {
			sessionByIban.set(iban, entry);
		}
	}
	const account = initiatingIban ? sessionByIban.get(initiatingIban) : undefined;
	if (!account) {
		await db
			.update(bankConnections)
			.set({ state: null })
			.where(eq(bankConnections.id, connection.connection.id));
		await deleteSession(session.session_id).catch(() => undefined);
		return { ok: false, reason: 'iban', iban: formatIban(connection.iban) };
	}
	const validUntil = resolveValidUntil(
		session.access?.valid_until,
		pending?.fallbackValidUntil,
		now
	);
	const aspspName = pending?.aspspName ?? connection.connection.aspspName;
	const aspspCountry = pending?.aspspCountry ?? connection.connection.aspspCountry;
	const linkMultiple = state.startsWith('multi:');

	const previousSessions = new Set<string>();
	if (connection.connection.sessionId && connection.connection.sessionId !== session.session_id) {
		previousSessions.add(connection.connection.sessionId);
	}
	const linkedBankAccountIds = [connection.connection.bankAccountId];
	const statements: BatchItem<'sqlite'>[] = [
		db
			.update(bankConnections)
			.set({
				aspspName,
				aspspCountry,
				state: null,
				sessionId: session.session_id,
				accountUid: account.uid,
				validUntil,
				lastError: null
			})
			.where(eq(bankConnections.id, connection.connection.id)),
		auditEntry(
			db,
			context,
			'bankAccount',
			connection.connection.bankAccountId,
			'update',
			`Bankabruf für „${connection.name}“ bei ${aspspName} eingerichtet`
		)
	];

	if (linkMultiple) {
		const otherAccounts = await db
			.select({
				id: bankAccounts.id,
				name: bankAccounts.name,
				iban: bankAccounts.iban,
				connection: bankConnections
			})
			.from(bankAccounts)
			.leftJoin(
				bankConnections,
				and(
					eq(bankConnections.bankAccountId, bankAccounts.id),
					eq(bankConnections.accountId, context.accountId)
				)
			)
			.where(
				and(
					eq(bankAccounts.accountId, context.accountId),
					ne(bankAccounts.id, connection.connection.bankAccountId)
				)
			);

		for (const extra of otherAccounts) {
			const iban = normalizeIban(extra.iban);
			const matched = iban ? sessionByIban.get(iban) : undefined;
			if (!matched) continue;
			const existing = extra.connection;
			const sameBank =
				existing !== null &&
				existing.aspspName === aspspName &&
				existing.aspspCountry === aspspCountry;
			if (existing && connectionActive(existing, now) && !sameBank) continue;
			if (existing?.sessionId && existing.sessionId !== session.session_id) {
				previousSessions.add(existing.sessionId);
			}
			linkedBankAccountIds.push(extra.id);
			if (existing) {
				statements.push(
					db
						.update(bankConnections)
						.set({
							aspspName,
							aspspCountry,
							state: null,
							sessionId: session.session_id,
							accountUid: matched.uid,
							validUntil,
							lastError: null
						})
						.where(eq(bankConnections.id, existing.id))
				);
			} else {
				statements.push(
					db.insert(bankConnections).values({
						accountId: context.accountId,
						bankAccountId: extra.id,
						aspspName,
						aspspCountry,
						state: null,
						sessionId: session.session_id,
						accountUid: matched.uid,
						validUntil,
						lastError: null
					})
				);
			}
			statements.push(
				auditEntry(
					db,
					context,
					'bankAccount',
					extra.id,
					'update',
					`Bankabruf für „${extra.name}“ bei ${aspspName} mit derselben Freigabe eingerichtet`
				)
			);
		}
	}

	await runBatch(db, statements);
	for (const previous of previousSessions) {
		await deleteUnusedSession(db, previous);
	}
	return {
		ok: true,
		bankAccountId: connection.connection.bankAccountId,
		linkedBankAccountIds,
		linkedCount: linkedBankAccountIds.length
	};
}

export type SyncResult = { imported: number; assigned: number; invalid: number };

/**
 * Fetches the transactions of one connection and imports what is new. The fetch is claimed by
 * moving lastAttemptAt first, so two page loads at once fetch once; with `force` the six hours do
 * not count. Only a fetch that worked moves lastSyncedAt, where the next one starts. Undefined
 * when another request claimed it or the connection cannot fetch. A failure is kept in lastError
 * and thrown.
 */
export async function syncConnection(
	db: Database,
	context: AuditContext,
	connection: BankConnection,
	options: { now?: Date; force?: boolean; psuHeaders?: PsuHeaders } = {}
): Promise<SyncResult | undefined> {
	const now = options.now ?? new Date();
	if (!bankSyncEnabled() || !connectionActive(connection, now)) return undefined;
	const due = new Date(now.getTime() - SYNC_AFTER_MS);
	const claimed = await db
		.update(bankConnections)
		.set({ lastAttemptAt: now })
		.where(
			and(
				eq(bankConnections.id, connection.id),
				options.force
					? undefined
					: or(isNull(bankConnections.lastAttemptAt), lt(bankConnections.lastAttemptAt, due))
			)
		)
		.returning({ id: bankConnections.id });
	if (claimed.length === 0) return undefined;

	const from = connection.lastSyncedAt
		? addDays(dayOf(connection.lastSyncedAt), -OVERLAP_DAYS)
		: addDays(dayOf(now), -FIRST_FETCH_DAYS);
	try {
		const results = (await listTransactions(connection.accountUid!, from, options.psuHeaders)).map(
			toRow
		);
		const preview = await previewImport(db, context.accountId, connection.bankAccountId, results);
		const invalid = preview?.counts.invalid ?? 0;
		if (invalid > 0) {
			console.warn(`Bankabruf ${connection.aspspName}: ${invalid} invalid row(s) skipped`);
		}
		let outcome: SyncResult = { imported: 0, assigned: 0, invalid };
		if (preview && preview.counts.new + preview.counts.rules > 0) {
			const result = await commitImport(
				db,
				context,
				connection.bankAccountId,
				`Bankabruf ${connection.aspspName}`,
				results
			);
			if (result) outcome = { imported: result.imported, assigned: result.assigned, invalid };
		}
		await db
			.update(bankConnections)
			.set({ lastSyncedAt: now, lastError: null })
			.where(eq(bankConnections.id, connection.id));
		return outcome;
	} catch (cause) {
		const message = cause instanceof Error ? cause.message : String(cause);
		await db
			.update(bankConnections)
			.set({ lastError: message.slice(0, 500) })
			.where(eq(bankConnections.id, connection.id));
		throw cause;
	}
}

/**
 * Fetches every connection of the account whose last fetch is older than six hours. Failures
 * stay on the connection for the Konten tab and never break the page that asked.
 */
export async function syncDue(
	db: Database,
	context: AuditContext,
	now = new Date(),
	options: { psuHeaders?: PsuHeaders } = {}
) {
	if (!(await bankSyncOffered(db, context.accountId))) return;
	const due = new Date(now.getTime() - SYNC_AFTER_MS);
	const connections = await db
		.select()
		.from(bankConnections)
		.where(
			and(
				eq(bankConnections.accountId, context.accountId),
				isNotNull(bankConnections.sessionId),
				or(isNull(bankConnections.lastAttemptAt), lt(bankConnections.lastAttemptAt, due))
			)
		);
	for (const connection of connections) {
		try {
			await syncConnection(db, context, connection, { now, psuHeaders: options.psuHeaders });
		} catch (cause) {
			console.warn(`Bankabruf failed: ${cause instanceof Error ? cause.message : cause}`);
		}
	}
}

/**
 * Ends the Bankabruf of a bank account: the session at the bank first (unless another linked
 * connection shares it), then the row. When the bank side fails, the row stays so the landlord
 * can try again; a session Enable Banking no longer knows counts as ended.
 */
export async function endConnection(
	db: Database,
	context: AuditContext,
	bankAccountId: string
): Promise<boolean> {
	const [connection] = await db
		.select()
		.from(bankConnections)
		.where(
			and(
				eq(bankConnections.accountId, context.accountId),
				eq(bankConnections.bankAccountId, bankAccountId)
			)
		);
	if (!connection) return false;
	if (connection.sessionId && !(await sessionStillUsed(db, connection.sessionId, connection.id))) {
		await deleteSession(connection.sessionId).catch((cause) => {
			if (!(cause instanceof EnableBankingError && cause.status === 404)) throw cause;
		});
	}
	await runBatch(db, [
		db.delete(bankConnections).where(eq(bankConnections.id, connection.id)),
		auditEntry(
			db,
			context,
			'bankAccount',
			bankAccountId,
			'update',
			`Bankabruf bei ${connection.aspspName} beendet`
		)
	]);
	return true;
}
