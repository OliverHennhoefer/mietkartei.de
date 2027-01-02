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

/** Extracts PSU headers for user-initiated bank fetches; returns empty values if unavailable. */
export function interactivePsuHeaders(event: {
	getClientAddress: () => string;
	request: Request;
}): PsuHeaders {
	let ipAddress: string | undefined;
	try {
		ipAddress = event.getClientAddress() || undefined;
	} catch {
		// Some adapters or synthetic test events cannot report a client address.
	}
	const userAgent = event.request.headers.get('user-agent') || undefined;
	return { ipAddress, userAgent };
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
 * Owner-only alerts for authorized bank connections that have expired, expire within
 * `BANK_CONSENT_ALERT_DAYS`, or failed during their last fetch.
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
	const alerts: BankSyncAlert[] = [];
	for (const { connection, bankAccountName } of rows) {
		const expiryDate = connection.validUntil ? dayOf(connection.validUntil) : null;
		const expired = Boolean(connection.validUntil && connection.validUntil <= now);
		if (expired && expiryDate) {
			const errorNote = connection.lastError ? ` Letzter Fehler: ${connection.lastError}` : '';
			alerts.push({
				bankAccountId: connection.bankAccountId,
				bankAccountName,
				aspspName: connection.aspspName,
				reason: 'expired',
				date: expiryDate,
				overdue: true,
				title: `Bankabruf abgelaufen: ${bankAccountName}`,
				detail: `Die Freigabe bei ${connection.aspspName} ist seit dem ${formatDate(expiryDate)} abgelaufen. Erneuere sie unter Bank → Konten.${errorNote}`,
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
		if (connection.lastError) {
			alerts.push({
				bankAccountId: connection.bankAccountId,
				bankAccountName,
				aspspName: connection.aspspName,
				reason: 'error',
				date: connection.lastAttemptAt ? dayOf(connection.lastAttemptAt) : today,
				overdue: true,
				title: `Bankabruf fehlgeschlagen: ${bankAccountName}`,
				detail: `${connection.aspspName}: ${connection.lastError}`,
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

function randomState(): string {
	return toHex(crypto.getRandomValues(new Uint8Array(24)));
}

/**
 * Starts the authorization of a bank account at its bank and returns where to send the
 * landlord. A renewal keeps the running session until the new one arrives.
 */
export async function startConnection(
	db: Database,
	context: AuditContext,
	bankAccountId: string,
	aspsp: Aspsp,
	origin: string,
	now = new Date(),
	options: { psuType?: PsuType } = {}
): Promise<{ url: string } | undefined> {
	const bankAccount = await getBankAccount(db, context.accountId, bankAccountId);
	if (!bankAccount) return undefined;
	const days = Math.min(
		MAX_CONSENT_DAYS,
		aspsp.maximum_consent_validity
			? Math.floor(aspsp.maximum_consent_validity / 86_400)
			: DEFAULT_CONSENT_DAYS
	);
	const state = randomState();
	const { url } = await startAuthorization({
		aspsp: { name: aspsp.name, country: aspsp.country },
		validUntil: new Date(now.getTime() + days * DAY_MS),
		state,
		redirectUrl: `${origin}/bank/abruf`,
		psuType: options.psuType
	});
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
	return { url };
}

export type FinishOutcome =
	| { ok: true; bankAccountId: string; linkedBankAccountIds: string[]; linkedCount: number }
	| { ok: false; reason: 'unknown' | 'iban'; iban?: string };

/**
 * Takes the code of the bank's redirect: opens the session, verifies the initiating bank account
 * is included by IBAN, and also links any other matching bank accounts in the same landlord account
 * that have no active connection or are renewing the same bank. A session without the initiating
 * IBAN is ended again, since it is of no use.
 */
export async function finishConnection(
	db: Database,
	context: AuditContext,
	state: string,
	code: string,
	now = new Date()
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
		if (iban && !sessionByIban.has(iban)) sessionByIban.set(iban, entry);
	}
	const account = initiatingIban ? sessionByIban.get(initiatingIban) : undefined;
	if (!account) {
		await deleteSession(session.session_id).catch(() => undefined);
		return { ok: false, reason: 'iban', iban: formatIban(connection.iban) };
	}
	const validUntil = session.access?.valid_until ? new Date(session.access.valid_until) : null;
	const { aspspName, aspspCountry } = connection.connection;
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

	const previousSessions = new Set<string>();
	if (connection.connection.sessionId && connection.connection.sessionId !== session.session_id) {
		previousSessions.add(connection.connection.sessionId);
	}
	const linkedBankAccountIds = [connection.connection.bankAccountId];
	const statements: BatchItem<'sqlite'>[] = [
		db
			.update(bankConnections)
			.set({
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

export type SyncResult = { imported: number; assigned: number };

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
		let outcome: SyncResult = { imported: 0, assigned: 0 };
		if (preview && preview.counts.new + preview.counts.rules > 0) {
			const result = await commitImport(
				db,
				context,
				connection.bankAccountId,
				`Bankabruf ${connection.aspspName}`,
				results
			);
			if (result) outcome = { imported: result.imported, assigned: result.assigned };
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
