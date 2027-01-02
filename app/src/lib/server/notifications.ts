import { and, desc, eq, inArray, isNull, lt, ne, or, sql } from 'drizzle-orm';
import { VAPID_PRIVATE_KEY } from '$app/env/private';
import { addDays, daysBetween, dayOf, formatDate, weekday, type IsoDate } from '../dates';
import { hmacSha256Hex } from '../encoding';
import { auditEntry, type AuditContext } from './audit';
import { generateToken } from './auth';
import { arrearsEntries } from './arrears-notices';
import { listBankSyncAlerts, syncDue } from './bank/sync';
import { apiReadOnly } from './billing';
import { calendarEntries, indexReminderKeys, type CalendarEntry } from './calendar';
import type { Database } from './db';
import { chunk, chunkIds, rowsPerStatement, runBatch, selectInChunks } from './db/batch';
import { deleteWithDependents } from './db/dependents';
import {
	memberships,
	notificationChannels,
	notificationDeliveries,
	notificationStates,
	users,
	type NotificationChannelKind,
	type NotificationStage,
	type StoredNotificationStage
} from './db/schema';
import { sendMail, type Mail } from './mail';
import {
	PushGoneError,
	sendPush,
	validPushEndpoint,
	validSubscriptionKeys,
	vapidKeys,
	type PushMessage,
	type PushSubscriptionKeys
} from './web-push';

// Hinweise: the app tells a user about a deadline or task by itself, at most three times per
// entry: some time ahead (lead), shortly before a statutory deadline (soon) and once it is overdue.
// What was told is remembered per user and entry, so a stage is never told twice, and everything
// of a day goes out together, at the hour the user chose and, if they wish, not at weekends. The
// channels are the user's own mail address, the Mitteilungen of their browsers (push) and
// webhooks. The job runs every hour, started like the Fristenübersicht (see jobs.ts). Besides the
// deadlines and tasks it tells about rent that did not come in (arrears-notices.ts), after a
// Bankabruf that is due, so the transactions are as new as they can be. Owners also get Hinweise
// when a bank connection is about to expire, has expired, or failed to sync.

/** Owner-only Hinweise about bank connections expiring soon, expired, or failing to sync. */
export async function bankSyncEntries(
	db: Database,
	accountId: string,
	origin: string,
	today: IsoDate
): Promise<CalendarEntry[]> {
	const alerts = await listBankSyncAlerts(db, accountId, today);
	return alerts.map((alert) => {
		const key =
			alert.reason === 'error'
				? `bank-sync-error-${alert.bankAccountId}`
				: `bank-sync-consent-${alert.bankAccountId}`;
		return {
			uid: `${key}@mietkartei.de`,
			key,
			kind: 'bank_sync' as const,
			date: alert.date,
			title: alert.title,
			overdue: alert.overdue,
			summary: alert.overdue ? `${alert.title} (überfällig)` : alert.title,
			description: alert.detail,
			url: `${origin}/bank/konten`
		};
	});
}

/** Everything a Hinweis can be about: the entries of the calendar feed, missing payments, and (for owners) bank sync alerts. */
export async function notificationEntries(
	db: Database,
	accountId: string,
	origin: string,
	today: IsoDate,
	options: { includeBankSync?: boolean } = {}
): Promise<CalendarEntry[]> {
	const [calendar, arrears, bankSync] = await Promise.all([
		calendarEntries(db, accountId, origin, today),
		// The deadlines go out even when the balances cannot be read.
		arrearsEntries(db, accountId, origin, today).catch((error) => {
			console.error(`[notifications] The arrears of account ${accountId} were not read:`, error);
			return [];
		}),
		options.includeBankSync
			? bankSyncEntries(db, accountId, origin, today).catch((error) => {
					console.error(
						`[notifications] The bank sync alerts of account ${accountId} were not read:`,
						error
					);
					return [];
				})
			: Promise.resolve([])
	]);
	return [...calendar, ...arrears, ...bankSync];
}

/** Failed sends in a row after which a channel is paused until a test goes through. */
export const MAX_FAILURES = 5;

/** Channels a user may add. */
export const MAX_CHANNELS = 5;

/** Days before a statutory deadline that its urgent Hinweis goes out. */
export const SOON_DAYS = 3;

/** The hours a user may choose for the day's Hinweise. */
export const NOTIFICATION_HOURS = { min: 6, max: 21 } as const;

/** How many entries a push names before it only counts the rest. */
const PUSH_ENTRIES = 8;

type Rule = { lead: number; soon: boolean };

/**
 * When each kind is told ahead (days) and whether it gets the urgent Hinweis shortly before. The
 * long leads are for what takes preparation: a statement, notice to an insurer, a rent increase.
 */
export const notificationRules: Record<CalendarEntry['kind'], Rule> = {
	statement: { lead: 42, soon: true },
	objection: { lead: 7, soon: false },
	lease_end: { lead: 30, soon: true },
	deposit_instalment: { lead: 7, soon: false },
	deposit_return: { lead: 30, soon: true },
	graduated_step: { lead: 30, soon: false },
	index_proposal: { lead: 14, soon: false },
	comparative_possible: { lead: 14, soon: false },
	comparative_consent: { lead: 14, soon: true },
	co2_reimbursement: { lead: 30, soon: true },
	meter_reading: { lead: 7, soon: true },
	meter_calibration: { lead: 28, soon: true },
	insurance_notice: { lead: 28, soon: true },
	maintenance_contract: { lead: 28, soon: true },
	loan_review: { lead: 0, soon: false },
	insurance_end: { lead: 28, soon: false },
	task: { lead: 7, soon: false },
	// Only ever overdue: told once the money should have arrived.
	arrears: { lead: 0, soon: false },
	// Consent expiry warns at 7 days (lead), 3 days (soon), and expired (overdue); errors are overdue immediately.
	bank_sync: { lead: 7, soon: true }
};

const stageRank: Record<StoredNotificationStage, number> = {
	lead: 1,
	index_threshold: 2,
	soon: 3,
	overdue: 4
};

export const stageLabels: Record<NotificationStage, string> = {
	lead: 'Neu anstehend',
	soon: 'In den nächsten Tagen fällig',
	overdue: 'Überfällig'
};

export const channelKindLabels: Record<NotificationChannelKind, string> = {
	email: 'E-Mail',
	push: 'Mitteilung',
	webhook: 'Webhook'
};

/** The stage an entry is in on `today`, or null while it is too far ahead (or passed and informal). */
export function stageOf(
	entry: Pick<CalendarEntry, 'kind' | 'date' | 'overdue' | 'originalDate'>,
	today: IsoDate
) {
	// An index increase is always non-urgent, even after the earliest possible date.
	// Moving it explicitly asks for a reminder on the chosen day, with no second lead time.
	if (entry.kind === 'index_proposal') {
		if (entry.date <= today) return 'lead' as const;
		if (entry.originalDate) return null;
	}
	if (entry.overdue) return 'overdue' as const;
	const days = daysBetween(today, entry.date);
	if (days < 0) return null;
	const rule = notificationRules[entry.kind];
	if (rule.soon && days <= SOON_DAYS) return 'soon' as const;
	if (days <= rule.lead) return 'lead' as const;
	return null;
}

export const isUrgent = (stage: NotificationStage) => stage !== 'lead';

export type NotificationState = {
	date: IsoDate;
	stage: StoredNotificationStage | null;
	snoozedUntil: IsoDate | null;
	updatedAt?: Date;
};

export type Notice = { entry: CalendarEntry; stage: NotificationStage };

/** Only the delivery record distinguishes a reached threshold from an annual lead. */
function storedStage(entry: CalendarEntry, stage: NotificationStage): StoredNotificationStage {
	return entry.indexThresholdReached ? 'index_threshold' : stage;
}

const entryKeys = (entry: CalendarEntry) => [entry.key, ...(entry.previousKeys ?? [])];

/** The last action by this user wins, even when it came from an older email link. */
function currentState(entry: CalendarEntry, states: Map<string, NotificationState>) {
	let state = states.get(entry.key);
	for (const key of entry.previousKeys ?? []) {
		const previous = states.get(key);
		if (
			previous &&
			(!state || (previous.updatedAt?.getTime() ?? 0) > (state.updatedAt?.getTime() ?? 0))
		) {
			state = previous;
		}
	}
	return state?.date === entry.date ? state : undefined;
}

/**
 * The entries to tell about on `today`: those whose stage is later than the one last told for the
 * same date, and not snoozed. Overdue ones first, then by date.
 */
export function dueNotices(
	entries: CalendarEntry[],
	states: Map<string, NotificationState>,
	today: IsoDate
): Notice[] {
	const notices: Notice[] = [];
	for (const entry of entries) {
		const stage = stageOf(entry, today);
		if (!stage) continue;
		const current = currentState(entry, states);
		if (current?.snoozedUntil && today < current.snoozedUntil) continue;
		if (current?.stage && stageRank[current.stage] >= stageRank[storedStage(entry, stage)])
			continue;
		notices.push({ entry, stage });
	}
	return notices.sort(
		(a, b) => stageRank[b.stage] - stageRank[a.stage] || a.entry.date.localeCompare(b.entry.date)
	);
}

/** "1 überfällig, 2 bald fällig, 3 neu", the subject and the history line of a send. */
export function noticeSummary(notices: Notice[]): string {
	const count = (stage: NotificationStage) => notices.filter((n) => n.stage === stage).length;
	return [
		[count('overdue'), 'überfällig'] as const,
		[count('soon'), 'bald fällig'] as const,
		[count('lead'), 'neu'] as const
	]
		.filter(([n]) => n > 0)
		.map(([n, label]) => `${n} ${label}`)
		.join(', ');
}

/** The page that snoozes an entry, or marks a task done. */
export const reminderPath = (key: string) => `/erinnerung/${key}`;

type Recipient = { email: string; name: string | null };

/** The mail of a day's Hinweise, grouped by stage, each with its link and one to snooze it. */
export function noticeMail(recipient: Recipient, notices: Notice[], origin: string): Mail {
	const line = ({ entry }: Notice) =>
		[
			`- ${formatDate(entry.date)}: ${entry.title}`,
			...(entry.description ? [`  ${entry.description}`] : []),
			`  ${entry.url}`,
			`  Später erinnern${entry.kind === 'task' ? ' oder erledigt' : ''}: ${origin}${reminderPath(entry.key)}`
		].join('\n');
	const sections = (['overdue', 'soon', 'lead'] as const).flatMap((stage) => {
		const rows = notices.filter((notice) => notice.stage === stage);
		return rows.length > 0 ? [`${stageLabels[stage]}\n\n${rows.map(line).join('\n\n')}`] : [];
	});
	const hasArrears = notices.some(({ entry }) => entry.kind === 'arrears');
	const hasBankSync = notices.some(({ entry }) => entry.kind === 'bank_sync');
	const intro = hasBankSync
		? hasArrears
			? 'in deiner Mietkartei hat sich bei diesen Fristen, Aufgaben, Mietzahlungen und dem Bankabruf etwas getan:'
			: 'in deiner Mietkartei hat sich bei diesen Fristen, Aufgaben und dem Bankabruf etwas getan:'
		: hasArrears
			? 'in deiner Mietkartei hat sich bei diesen Fristen, Aufgaben und Mietzahlungen etwas getan:'
			: 'in deiner Mietkartei hat sich bei diesen Fristen und Aufgaben etwas getan:';
	const paragraphs = [
		recipient.name ? `Hallo ${recipient.name},` : 'Hallo,',
		intro,
		...sections,
		'Zu jeder Frist kommt höchstens dreimal ein Hinweis: wenn sie ansteht, kurz vorher und wenn sie überfällig ist.',
		`Einstellen oder abbestellen: ${origin}/einstellungen/benachrichtigungen`
	];
	return {
		to: recipient.email,
		subject: `Fristen: ${noticeSummary(notices)} | mietkartei`,
		text: `${paragraphs.join('\n\n')}\n`
	};
}

/** What a webhook receives, by version 1 of the format. */
export type WebhookPayload = {
	version: 1;
	event: 'notices' | 'test';
	sentAt: string;
	summary: string;
	notices: {
		id: string;
		kind: CalendarEntry['kind'];
		stage: NotificationStage;
		urgent: boolean;
		date: IsoDate;
		title: string;
		detail?: string;
		url: string;
	}[];
};

/**
 * The title a push or webhook shows. A task's title or a bank sync title may include owner-defined
 * text (a tenant or bank account name), so without details they fall back to generic labels; the
 * titles of deadlines are made by the app and name no one.
 */
function outsideTitle(entry: CalendarEntry, details: boolean): string {
	if (!details && entry.kind === 'task') return 'Aufgabe';
	if (!details && entry.kind === 'bank_sync') return 'Bankabruf';
	return entry.title;
}

export function webhookPayload(
	notices: Notice[],
	details: boolean,
	now: Date,
	event: WebhookPayload['event'] = 'notices'
): WebhookPayload {
	return {
		version: 1,
		event,
		sentAt: now.toISOString(),
		summary: event === 'test' ? 'Test' : noticeSummary(notices),
		notices: notices.map(({ entry, stage }) => ({
			id: entry.key,
			kind: entry.kind,
			stage,
			urgent: isUrgent(stage),
			date: entry.date,
			title: outsideTitle(entry, details),
			...(details && entry.description ? { detail: entry.description } : {}),
			url: entry.url
		}))
	};
}

const encoder = new TextEncoder();

/** The signature header of a webhook: `t=<seconds>,v1=<hex HMAC-SHA256 of "<t>.<body>">`. */
export async function webhookSignature(secret: string, body: string, now: Date): Promise<string> {
	const timestamp = Math.floor(now.getTime() / 1000);
	return `t=${timestamp},v1=${await hmacSha256Hex(secret, `${timestamp}.${body}`)}`;
}

/** The longest line of a push; a long task note is cut. */
const PUSH_LINE = 160;

/**
 * Bytes the lines of a push may take in its JSON. An encrypted push holds 4096 bytes at most
 * (one record of #lib/server/web-push.ts), and title, path and the JSON around them need the rest.
 */
const PUSH_BYTES = 3000;

/**
 * The lines of a push: up to PUSH_ENTRIES entries, each with its date, then how many more. Lines
 * are cut to PUSH_LINE characters, and only as many go along as fit PUSH_BYTES, so a long note
 * never keeps the whole push from being sent.
 */
function pushLines(notices: Notice[], details: boolean): string[] {
	const lines: string[] = [];
	let bytes = 0;
	for (const { entry, stage } of notices.slice(0, PUSH_ENTRIES)) {
		const mark = stage === 'overdue' ? ' (überfällig)' : '';
		const detail = details && entry.description ? `, ${entry.description}` : '';
		const full = `${formatDate(entry.date)}: ${outsideTitle(entry, details)}${mark}${detail}`;
		const line = full.length > PUSH_LINE ? `${full.slice(0, PUSH_LINE - 1)}…` : full;
		// As the line stands in the JSON, with its escapes and the line break before it.
		const size = encoder.encode(JSON.stringify(line)).length;
		if (bytes + size > PUSH_BYTES) break;
		lines.push(line);
		bytes += size;
	}
	if (notices.length > lines.length) lines.push(`und ${notices.length - lines.length} weitere`);
	return lines;
}

/**
 * The Mitteilung of a browser. Its link is a path of the app the channel was added at: the
 * service worker opens nothing else.
 */
export function pushMessage(
	notices: Notice[],
	details: boolean,
	origin: string,
	test = false
): PushMessage {
	if (test) {
		return {
			title: 'mietkartei: Test',
			body: 'Hinweise zu Fristen und Aufgaben kommen hier an.',
			path: '/einstellungen/benachrichtigungen',
			tag: 'test'
		};
	}
	const single = notices.length === 1 ? notices[0].entry.url : '/aufgaben';
	return {
		title: `Fristen: ${noticeSummary(notices)}`,
		body: pushLines(notices, details).join('\n'),
		path: single.startsWith(origin) ? single.slice(origin.length) || '/' : single,
		tag: 'hinweise'
	};
}

/** The keys a push channel keeps in `secret`, or undefined when they are broken. */
function subscriptionKeys(secret: string | null): PushSubscriptionKeys | undefined {
	try {
		const keys = JSON.parse(secret ?? '') as PushSubscriptionKeys;
		return typeof keys?.p256dh === 'string' &&
			typeof keys.auth === 'string' &&
			validSubscriptionKeys(keys)
			? { p256dh: keys.p256dh, auth: keys.auth }
			: undefined;
	} catch {
		return undefined;
	}
}

/** Whether the instance can send Mitteilungen: only with its VAPID key. */
export async function pushKey(): Promise<string | undefined> {
	return (await vapidKeys(VAPID_PRIVATE_KEY))?.publicKey;
}

/**
 * Who the push services may contact about the sends (the VAPID `sub`): the app's own address
 * where it is public over https, the project's otherwise.
 */
function pushSubject(origin: string): string {
	return origin.startsWith('https://') ? origin : 'https://mietkartei.de';
}

export type Channel = typeof notificationChannels.$inferSelect;

/** Sends to one channel; throws with a German reason when it does not go through. */
async function deliver(
	channel: Channel,
	recipient: Recipient,
	notices: Notice[],
	db: Database,
	now: Date,
	test = false
): Promise<void> {
	if (channel.kind === 'email') {
		await sendMail(
			db,
			test
				? {
						to: recipient.email,
						subject: 'Test: Hinweise zu Fristen | mietkartei',
						text: `Hinweise zu Fristen und Aufgaben kommen hier an.\n\nEinstellungen: ${channel.origin}/einstellungen/benachrichtigungen\n`
					}
				: noticeMail(recipient, notices, channel.origin)
		);
		return;
	}
	if (channel.kind === 'push') {
		const vapid = await vapidKeys(VAPID_PRIVATE_KEY);
		if (!vapid) throw new Error('Mitteilungen sind auf diesem Server nicht eingerichtet.');
		const keys = subscriptionKeys(channel.secret);
		if (!channel.url || !keys) throw new Error('Die Mitteilung ist unvollständig eingerichtet.');
		await sendPush(
			{ endpoint: channel.url, keys },
			pushMessage(notices, channel.details, channel.origin, test),
			vapid,
			{
				subject: pushSubject(channel.origin),
				urgent: test || notices.some((notice) => isUrgent(notice.stage))
			}
		);
		return;
	}
	const headers: Record<string, string> = {
		'content-type': 'application/json',
		'user-agent': 'mietkartei'
	};
	if (!channel.url || !channel.secret) throw new Error('Der Webhook ist unvollständig.');
	const body = JSON.stringify(
		webhookPayload(notices, channel.details, now, test ? 'test' : 'notices')
	);
	headers['x-mietkartei-signature'] = await webhookSignature(channel.secret, body, now);
	let response: Response;
	try {
		response = await fetch(channel.url, {
			method: 'POST',
			headers,
			body,
			redirect: 'manual',
			signal: AbortSignal.timeout(10_000)
		});
	} catch (error) {
		throw new Error(
			`Nicht erreichbar: ${error instanceof Error ? error.message : String(error)}`.slice(0, 200),
			{ cause: error }
		);
	}
	// The body is not needed; reading it frees the connection.
	await response.body?.cancel();
	if (!response.ok) throw new Error(`Antwort ${response.status}`);
}

/** Sends to the channel and keeps the outcome: its failures, last error and the history row. */
async function deliverAndRecord(
	db: Database,
	channel: Channel,
	recipient: Recipient,
	notices: Notice[],
	now: Date,
	test = false
): Promise<boolean> {
	const summary = test ? 'Test' : noticeSummary(notices);
	try {
		await deliver(channel, recipient, notices, db, now, test);
	} catch (error) {
		// The browser unsubscribed or the app was removed from the device: nothing will ever
		// arrive there again, so the channel goes, with its history.
		if (error instanceof PushGoneError) {
			await runBatch(
				db,
				deleteWithDependents(db, notificationChannels, eq(notificationChannels.id, channel.id))
			);
			return false;
		}
		const message = (error instanceof Error ? error.message : String(error)).slice(0, 200);
		await runBatch(db, [
			db
				.update(notificationChannels)
				.set({ failures: sql`${notificationChannels.failures} + 1`, lastError: message })
				.where(eq(notificationChannels.id, channel.id)),
			db.insert(notificationDeliveries).values({
				accountId: channel.accountId,
				userId: channel.userId,
				channelId: channel.id,
				summary,
				error: message,
				createdAt: now
			})
		]);
		return false;
	}
	await runBatch(db, [
		db
			.update(notificationChannels)
			.set({ failures: 0, lastError: null, lastSentAt: now })
			.where(eq(notificationChannels.id, channel.id)),
		db.insert(notificationDeliveries).values({
			accountId: channel.accountId,
			userId: channel.userId,
			channelId: channel.id,
			summary,
			createdAt: now
		})
	]);
	return true;
}

const berlinHour = new Intl.DateTimeFormat('en-GB', {
	timeZone: 'Europe/Berlin',
	hour: 'numeric',
	hourCycle: 'h23'
});

/** Whether the user's Hinweise of the day are due at `now`. */
export function noticesDue(
	user: { notificationHour: number; notificationWeekends: boolean; checkedOn: IsoDate | null },
	now: Date
): boolean {
	const today = dayOf(now);
	if (user.checkedOn !== null && user.checkedOn >= today) return false;
	if (Number(berlinHour.format(now)) < user.notificationHour) return false;
	const day = weekday(today);
	return user.notificationWeekends || (day !== 0 && day !== 6);
}

async function loadStates(
	db: Database,
	userId: string,
	entry?: CalendarEntry
): Promise<Map<string, NotificationState>> {
	const read = (keys?: string[]) =>
		db
			.select({
				entry: notificationStates.entry,
				date: notificationStates.date,
				stage: notificationStates.stage,
				snoozedUntil: notificationStates.snoozedUntil,
				updatedAt: notificationStates.updatedAt
			})
			.from(notificationStates)
			.where(
				and(
					eq(notificationStates.userId, userId),
					keys ? inArray(notificationStates.entry, keys) : undefined
				)
			);
	const rows = entry ? await selectInChunks(entryKeys(entry), read) : await read();
	return new Map(rows.map(({ entry, ...state }) => [entry, state]));
}

/** Remembers the stage told for each notice; a snooze that led to it is used up. */
async function saveStates(
	db: Database,
	user: { id: string; accountId: string },
	notices: Notice[],
	now: Date
): Promise<void> {
	const rows = notices.map(({ entry, stage }) => ({
		accountId: user.accountId,
		userId: user.id,
		entry: entry.key,
		date: entry.date,
		stage: storedStage(entry, stage),
		snoozedUntil: null,
		updatedAt: now
	}));
	await runBatch(
		db,
		chunk(rows, rowsPerStatement(notificationStates)).map((group) =>
			db
				.insert(notificationStates)
				.values(group)
				.onConflictDoUpdate({
					target: [notificationStates.userId, notificationStates.entry],
					set: {
						date: sql`excluded.date`,
						stage: sql`excluded.stage`,
						snoozedUntil: sql`excluded.snoozed_until`,
						updatedAt: sql`excluded.updated_at`
					}
				})
		)
	);
}

/**
 * Sends the day's Hinweise to every user whose hour has come and who has a channel that is not
 * paused. Hinweise that no channel could take are tried again with the next run; once none is
 * left the day is done, and an urgent-only channel simply skips the rest. Returns the number of
 * sends.
 */
export async function sendDueNotifications(db: Database, now: Date = new Date()): Promise<number> {
	const today = dayOf(now);
	const candidates = await db
		.selectDistinct({
			id: users.id,
			accountId: notificationChannels.accountId,
			role: memberships.role,
			email: users.email,
			name: users.name,
			notificationHour: users.notificationHour,
			notificationWeekends: users.notificationWeekends,
			checkedOn: users.notificationsCheckedOn
		})
		.from(users)
		.innerJoin(notificationChannels, eq(notificationChannels.userId, users.id))
		.innerJoin(
			memberships,
			and(
				eq(memberships.userId, users.id),
				eq(memberships.accountId, notificationChannels.accountId)
			)
		)
		.where(
			and(
				lt(notificationChannels.failures, MAX_FAILURES),
				or(isNull(users.notificationsCheckedOn), lt(users.notificationsCheckedOn, today))
			)
		);
	let sent = 0;
	const entriesByAccount = new Map<string, ReturnType<typeof notificationEntries>>();
	const syncedAccounts = new Set<string>();
	for (const user of candidates) {
		if (!noticesDue(user, now)) continue;
		try {
			// Paused channels too: what only they would carry waits until they work again.
			const channels = await db
				.select()
				.from(notificationChannels)
				.where(eq(notificationChannels.userId, user.id));
			if (!channels.some((channel) => channel.failures < MAX_FAILURES)) continue;
			// Whether rent came in depends on the newest transactions: a Bankabruf that is due runs
			// first, as when someone opens the Umsätze. Its failure stays on the connection.
			if (!syncedAccounts.has(user.accountId)) {
				syncedAccounts.add(user.accountId);
				if (!(await apiReadOnly(db, user.accountId))) {
					await syncDue(db, { accountId: user.accountId, userId: null }, now).catch(
						() => undefined
					);
				}
			}
			// Relative links; each channel's lead to the address it was added at.
			// Cache owner and non-owner entry lists separately so bank alerts never reach members.
			const includeBankSync = user.role === 'owner';
			const cacheKey = `${user.accountId}\0${includeBankSync ? 'owner' : 'member'}`;
			let entriesPromise = entriesByAccount.get(cacheKey);
			if (!entriesPromise) {
				entriesPromise = notificationEntries(db, user.accountId, '', today, { includeBankSync });
				entriesByAccount.set(cacheKey, entriesPromise);
			}
			const [entries, states] = await Promise.all([entriesPromise, loadStates(db, user.id)]);
			const notices = dueNotices(entries, states, today);
			// A notice is handled once a channel took it, or when no channel wants it (nothing
			// urgent for an urgent-only channel). One whose working channels all failed is left for
			// the next run, which then sends only what is still open; the day is done when none
			// is. One that only a paused channel wants keeps waiting without holding up the day.
			const wanted = new Set<string>();
			const tried = new Set<string>();
			const taken = new Set<string>();
			for (const channel of channels) {
				const own = channel.urgentOnly ? notices.filter((n) => isUrgent(n.stage)) : notices;
				if (own.length === 0) continue;
				for (const notice of own) wanted.add(notice.entry.key);
				if (channel.failures >= MAX_FAILURES) continue;
				for (const notice of own) tried.add(notice.entry.key);
				const relinked = own.map((notice) => ({
					...notice,
					entry: { ...notice.entry, url: `${channel.origin}${notice.entry.url}` }
				}));
				if (await deliverAndRecord(db, channel, user, relinked, now)) {
					sent += 1;
					for (const notice of own) taken.add(notice.entry.key);
				}
			}
			const handled = notices.filter(({ entry }) => taken.has(entry.key) || !wanted.has(entry.key));
			if (handled.length > 0) await saveStates(db, user, handled, now);
			if ([...tried].some((key) => !taken.has(key))) continue;
			// States of entries that are gone (a task deleted or done, a deadline handled) are of
			// no use once their date lies long back; an entry still open keeps its state.
			const current = new Set(entries.flatMap(entryKeys));
			const stale = [...states]
				.filter(([key, state]) => !current.has(key) && state.date < addDays(today, -60))
				.map(([key]) => key);
			// A temporary dip below the threshold can hide an opportunity long past its date.
			const retained = stale.some((key) => key.startsWith('deadline-'))
				? await indexReminderKeys(db, user.accountId, today)
				: undefined;
			await runBatch(db, [
				db.update(users).set({ notificationsCheckedOn: today }).where(eq(users.id, user.id)),
				...chunkIds(stale.filter((key) => !retained?.has(key))).map((keys) =>
					db
						.delete(notificationStates)
						.where(
							and(eq(notificationStates.userId, user.id), inArray(notificationStates.entry, keys))
						)
				)
			]);
		} catch (error) {
			console.error(`[notifications] The Hinweise of user ${user.id} were not sent:`, error);
		}
	}
	return sent;
}

// The settings page.

export type NotificationSettings = {
	hour: number;
	weekends: boolean;
	/** Without their secrets, which never go to the page. */
	channels: (Omit<Channel, 'secret'> & { hasSecret: boolean })[];
	history: {
		id: string;
		channelId: string;
		summary: string;
		error: string | null;
		createdAt: Date;
	}[];
};

export async function getNotificationSettings(
	db: Database,
	userId: string
): Promise<NotificationSettings> {
	const [[user], channels, history] = await Promise.all([
		db
			.select({ hour: users.notificationHour, weekends: users.notificationWeekends })
			.from(users)
			.where(eq(users.id, userId)),
		db
			.select()
			.from(notificationChannels)
			.where(eq(notificationChannels.userId, userId))
			.orderBy(notificationChannels.createdAt),
		db
			.select({
				id: notificationDeliveries.id,
				channelId: notificationDeliveries.channelId,
				summary: notificationDeliveries.summary,
				error: notificationDeliveries.error,
				createdAt: notificationDeliveries.createdAt
			})
			.from(notificationDeliveries)
			.where(eq(notificationDeliveries.userId, userId))
			.orderBy(desc(notificationDeliveries.createdAt))
			.limit(20)
	]);
	return {
		hour: user?.hour ?? 7,
		weekends: user?.weekends ?? false,
		channels: channels.map(({ secret, ...channel }) => ({
			...channel,
			hasSecret: secret !== null
		})),
		history
	};
}

export async function setNotificationTiming(
	db: Database,
	userId: string,
	hour: number,
	weekends: boolean,
	context?: AuditContext
): Promise<void> {
	const update = db
		.update(users)
		.set({ notificationHour: hour, notificationWeekends: weekends })
		.where(eq(users.id, userId));
	if (context) {
		await runBatch(db, [
			update,
			auditEntry(
				db,
				context,
				'user',
				userId,
				'update',
				`Hinweis-Zeit auf ${hour} Uhr (${weekends ? 'auch am Wochenende' : 'werktags'}) gestellt`
			)
		]);
		return;
	}
	await update;
}

export type ChannelInput = {
	kind: NotificationChannelKind;
	/** The address of a webhook. */
	url?: string;
	/** The browser's subscription, for push. */
	subscription?: { endpoint: string; keys: PushSubscriptionKeys };
	/** The device of a push channel. */
	label?: string;
	urgentOnly: boolean;
	details: boolean;
};

export type ChannelError = 'limit' | 'email-exists' | 'url' | 'push-off';

/** Parses a dotted IPv4 address into its four octets, or undefined for anything else. */
function ipv4Octets(host: string): [number, number, number, number] | undefined {
	const parts = host.split('.');
	if (parts.length !== 4) return undefined;
	const numbers = parts.map((part) => (/^\d{1,3}$/.test(part) ? Number(part) : -1));
	if (numbers.some((octet) => octet < 0 || octet > 255)) return undefined;
	return numbers as [number, number, number, number];
}

/** Whether the IPv4 address is in link-local / cloud-metadata space (169.254.0.0/16). */
function isLinkLocalV4([a, b]: [number, number, number, number]): boolean {
	return a === 169 && b === 254;
}

/** Whether the IPv4 address is loopback, private, CGNAT, unspecified or link-local. */
function isPrivateV4([a, b]: [number, number, number, number]): boolean {
	return (
		a === 0 ||
		a === 10 ||
		a === 127 ||
		(a === 100 && b >= 64 && b <= 127) ||
		(a === 169 && b === 254) ||
		(a === 172 && b >= 16 && b <= 31) ||
		(a === 192 && b === 168) ||
		a >= 224
	);
}

/** Extracts an IPv4-mapped IPv6 address (WHATWG URL normalizes it to `::ffff:xxxx:yyyy`). */
function mappedIpv4(ipv6: string): [number, number, number, number] | undefined {
	const hex = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(ipv6);
	if (!hex) return undefined;
	const high = parseInt(hex[1], 16);
	const low = parseInt(hex[2], 16);
	return [high >> 8, high & 0xff, low >> 8, low & 0xff];
}

/**
 * Checks whether a URL host is allowed for webhooks: cloud-metadata/link-local addresses are
 * refused everywhere; when `allowPrivate` is false (HOSTED), loopback, private IPs and internal
 * hostnames are refused as well.
 */
function allowedWebhookHost(hostname: string, allowPrivate: boolean): boolean {
	const host = hostname.toLowerCase().replace(/\.$/, '');
	if (host.startsWith('[') && host.endsWith(']')) {
		const ipv6 = host.slice(1, -1);
		const mapped = mappedIpv4(ipv6);
		if (mapped) return allowPrivate ? !isLinkLocalV4(mapped) : !isPrivateV4(mapped);
		// Link-local fe80::/10 (fe80..febf) is refused everywhere.
		if (/^fe[89ab][0-9a-f]:/.test(ipv6)) return false;
		if (allowPrivate) return true;
		// Loopback (::1), unspecified (::), unique local (fc00::/7), multicast (ff00::/8).
		return !(ipv6 === '::' || ipv6 === '::1' || /^(?:fc|fd|ff)[0-9a-f]{2}:/.test(ipv6));
	}
	const ipv4 = ipv4Octets(host);
	if (ipv4) return allowPrivate ? !isLinkLocalV4(ipv4) : !isPrivateV4(ipv4);
	if (allowPrivate) return true;
	if (
		host === 'localhost' ||
		host.endsWith('.localhost') ||
		host.endsWith('.local') ||
		host.endsWith('.internal') ||
		!host.includes('.')
	) {
		return false;
	}
	return true;
}

/** Recognise local addresses in links shared with guests without looking up the host. */
export function isLocalHostname(hostname: string): boolean {
	return !allowedWebhookHost(hostname, false) || /\.(?:lan|home\.arpa)\.?$/i.test(hostname);
}

/**
 * Checks the address of a webhook: https, or http as well where the instance is self-hosted and
 * may post into its own network (Home Assistant, n8n at home).
 */
export function validChannelUrl(url: string, allowHttp: boolean): boolean {
	if (url.length > 500 || !URL.canParse(url)) return false;
	const parsed = new URL(url);
	if (parsed.protocol !== 'https:' && !(allowHttp && parsed.protocol === 'http:')) return false;
	if (parsed.username || parsed.password) return false;
	return allowedWebhookHost(parsed.hostname, allowHttp);
}

/**
 * Adds a channel. A webhook gets a new signing secret, returned once, so the receiver can check
 * the requests; the other kinds return none.
 */
export async function addChannel(
	db: Database,
	context: AuditContext,
	input: ChannelInput,
	origin: string,
	allowHttp: boolean
): Promise<{ ok: true; id: string; secret?: string } | { ok: false; reason: ChannelError }> {
	const { accountId, userId } = context;
	if (!userId) throw new Error('A channel belongs to a user.');
	const existing = await db
		.select({ kind: notificationChannels.kind })
		.from(notificationChannels)
		.where(eq(notificationChannels.userId, userId));
	// A browser that subscribes again keeps its channel, even when the user has the most.
	if (input.kind === 'push') return addPushChannel(db, context, input, origin, existing.length);
	if (existing.length >= MAX_CHANNELS) return { ok: false, reason: 'limit' };
	if (input.kind === 'email' && existing.some((channel) => channel.kind === 'email')) {
		return { ok: false, reason: 'email-exists' };
	}
	const url = input.kind === 'email' ? null : (input.url ?? '').trim();
	if (url !== null && !validChannelUrl(url, allowHttp)) return { ok: false, reason: 'url' };
	const secret = input.kind === 'webhook' ? `whsec_${generateToken()}` : null;
	const id = crypto.randomUUID();
	await runBatch(db, [
		db.insert(notificationChannels).values({
			id,
			accountId,
			userId,
			kind: input.kind,
			url,
			secret,
			origin,
			urgentOnly: input.urgentOnly,
			details: input.kind === 'email' ? true : input.details
		}),
		auditEntry(
			db,
			context,
			'notification_channel',
			id,
			'create',
			`Hinweise per ${channelKindLabels[input.kind]} eingeschaltet`
		)
	]);
	return input.kind === 'webhook' && secret ? { ok: true, id, secret } : { ok: true, id };
}

/**
 * Adds the Mitteilungen of a browser. A browser that subscribes again (after the app was added
 * to the home screen, say) keeps its channel with the new keys. The same browser can only belong
 * to one person: someone else's channel at that address goes, so a shared computer does not keep
 * showing the Hinweise of whoever used it before.
 */
async function addPushChannel(
	db: Database,
	context: AuditContext,
	input: ChannelInput,
	origin: string,
	channels: number
): Promise<{ ok: true; id: string } | { ok: false; reason: ChannelError }> {
	const { accountId, userId } = context;
	if (!userId) throw new Error('A channel belongs to a user.');
	if (!(await pushKey())) return { ok: false, reason: 'push-off' };
	const subscription = input.subscription;
	if (
		!subscription ||
		!validPushEndpoint(subscription.endpoint) ||
		!validSubscriptionKeys(subscription.keys)
	) {
		return { ok: false, reason: 'url' };
	}
	const secret = JSON.stringify({ p256dh: subscription.keys.p256dh, auth: subscription.keys.auth });
	const label = (input.label ?? '').trim().slice(0, 60) || null;
	const [same] = await db
		.select({ id: notificationChannels.id })
		.from(notificationChannels)
		.where(
			and(
				eq(notificationChannels.userId, userId),
				eq(notificationChannels.kind, 'push'),
				eq(notificationChannels.url, subscription.endpoint)
			)
		);
	const others = deleteWithDependents(
		db,
		notificationChannels,
		and(
			eq(notificationChannels.kind, 'push'),
			eq(notificationChannels.url, subscription.endpoint),
			ne(notificationChannels.userId, userId)
		)
	);
	if (same) {
		await runBatch(db, [
			db
				.update(notificationChannels)
				.set({ secret, label, origin, failures: 0, lastError: null })
				.where(eq(notificationChannels.id, same.id)),
			...others
		]);
		return { ok: true, id: same.id };
	}
	if (channels >= MAX_CHANNELS) return { ok: false, reason: 'limit' };
	const id = crypto.randomUUID();
	await runBatch(db, [
		...others,
		db.insert(notificationChannels).values({
			id,
			accountId,
			userId,
			kind: 'push',
			url: subscription.endpoint,
			secret,
			label,
			origin,
			urgentOnly: input.urgentOnly,
			details: input.details
		}),
		auditEntry(
			db,
			context,
			'notification_channel',
			id,
			'create',
			`Hinweise per Mitteilung eingeschaltet${label ? ` (${label})` : ''}`
		)
	]);
	return { ok: true, id };
}

export async function removeChannel(
	db: Database,
	context: AuditContext,
	channelId: string
): Promise<boolean> {
	const channel = await ownChannel(db, context, channelId);
	if (!channel) return false;
	await runBatch(db, [
		...deleteWithDependents(db, notificationChannels, eq(notificationChannels.id, channel.id)),
		auditEntry(
			db,
			context,
			'notification_channel',
			channel.id,
			'delete',
			`Hinweise per ${channelKindLabels[channel.kind]} ausgeschaltet`
		)
	]);
	return true;
}

async function ownChannel(
	db: Database,
	context: AuditContext,
	channelId: string
): Promise<Channel | undefined> {
	if (!context.userId) return undefined;
	const [channel] = await db
		.select()
		.from(notificationChannels)
		.where(
			and(eq(notificationChannels.id, channelId), eq(notificationChannels.userId, context.userId))
		);
	return channel;
}

/** Sends a test to the channel; one that goes through also ends a pause. */
export async function testChannel(
	db: Database,
	context: AuditContext,
	channelId: string,
	recipient: Recipient,
	now: Date = new Date()
): Promise<{ ok: boolean; error?: string } | undefined> {
	const channel = await ownChannel(db, context, channelId);
	if (!channel) return undefined;
	const ok = await deliverAndRecord(db, channel, recipient, [], now, true);
	if (ok) return { ok };
	const [after] = await db
		.select({ lastError: notificationChannels.lastError })
		.from(notificationChannels)
		.where(eq(notificationChannels.id, channel.id));
	// A push channel whose device unsubscribed is gone by now.
	return { ok, error: after ? (after.lastError ?? undefined) : 'Auf diesem Gerät abgemeldet.' };
}

// Snoozing, from the link in a Hinweis.

/** The entry behind a key, if the account still has it. */
export async function findEntry(
	db: Database,
	accountId: string,
	key: string,
	origin: string,
	today: IsoDate = dayOf(new Date()),
	options: { includeBankSync?: boolean } = {}
): Promise<CalendarEntry | undefined> {
	if (!/^(task|deadline|arrears|bank-sync)-[-\w]{1,80}$/.test(key)) return undefined;
	const entries = await notificationEntries(db, accountId, origin, today, options);
	return entries.find((entry) => entryKeys(entry).includes(key));
}

/** No Hinweis about the entry until `until`; then the stage it is in by then is told again. */
export async function snooze(
	db: Database,
	context: { accountId: string; userId: string },
	entry: CalendarEntry,
	until: IsoDate,
	now: Date = new Date()
): Promise<void> {
	await db
		.insert(notificationStates)
		.values({
			accountId: context.accountId,
			userId: context.userId,
			entry: entry.key,
			date: entry.date,
			stage: null,
			snoozedUntil: until,
			updatedAt: now
		})
		.onConflictDoUpdate({
			target: [notificationStates.userId, notificationStates.entry],
			set: { date: entry.date, stage: null, snoozedUntil: until, updatedAt: now }
		});
}

/** The day a snooze of the entry lasts until, if one is running. */
export async function snoozedUntil(
	db: Database,
	userId: string,
	entry: CalendarEntry,
	today: IsoDate
): Promise<IsoDate | undefined> {
	const state = currentState(entry, await loadStates(db, userId, entry));
	return state?.snoozedUntil && state.snoozedUntil > today ? state.snoozedUntil : undefined;
}
