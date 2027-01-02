import { DEMO, FEEDBACK_URL, HOSTED, MAIL_API_KEY } from '$app/env/private';
import { and, desc, eq, gt, lt, sql } from 'drizzle-orm';
import type { Database } from './db';
import { feedbackSends } from './db/schema';
import { sendMail } from './mail';

// The feedback form in the app: a title and a description, plus technical context the app adds
// itself. Every instance sends it to the developers of mietkartei: the hosted variant mails it to
// FEEDBACK_ADDRESS, a self-hosted one posts it to the central endpoint of the hosted variant
// (FEEDBACK_URL, routes/api/feedback), which mails it the same way. The context names the
// version, the kind of installation, the page (its route, without ids), the browser and its
// window, never anything of the records of the account. Only the hosted variant adds the account
// id and the sender's address as Reply-To: it holds both anyway, a self-hosted instance sends
// neither. Nothing of the feedback is stored; feedback_sends only counts for the limits below.

export const FEEDBACK_ADDRESS = 'feedback@mietkartei.de';

export const TITLE_MAX = 120;
export const DESCRIPTION_MAX = 4000;
/** A post to either endpoint with more than this many bytes is refused unread. */
export const BODY_MAX_BYTES = 16 * 1024;

/** Per user of an instance: one now and then is all anyone needs. */
export const USER_DAILY_LIMIT = 3;
/** Per address at the central endpoint: a self-hosted server sends for all of its users. */
export const RELAY_DAILY_LIMIT = 5;
/** All relayed feedback together, so a flood from many addresses cannot fill the mailbox. */
export const RELAY_GLOBAL_DAILY_LIMIT = 200;
/** Between two feedbacks of one sender, against double clicks and scripts. */
export const MIN_INTERVAL_MS = 60_000;
const DAY_MS = 24 * 60 * 60 * 1000;

/** How this instance handles feedback. */
export type FeedbackMode = 'hosted' | 'demo' | 'relay' | 'off';

export function feedbackMode(): FeedbackMode {
	if (DEMO) return 'demo';
	if (HOSTED) return 'hosted';
	return FEEDBACK_URL === 'off' ? 'off' : 'relay';
}

/** The kinds of installation the context may name. */
export type Installation = 'hosted' | 'demo' | 'docker' | 'cloudflare';

export function currentInstallation(): Installation {
	if (DEMO) return 'demo';
	if (HOSTED) return 'hosted';
	return __DEPLOY_TARGET__ === 'cloudflare' ? 'cloudflare' : 'docker';
}

/** What the browser adds; every field is optional and clipped, unknown fields are dropped. */
const browserFields = {
	route: 120,
	viewport: 20,
	screen: 20,
	pixelRatio: 8,
	language: 35,
	timeZone: 60,
	colorScheme: 10,
	standalone: 5
} as const;

/** What the instance adds itself. */
const serverFields = { version: 30, installation: 12, userAgent: 300, role: 12 } as const;

type ContextField = keyof typeof browserFields | keyof typeof serverFields;
export type FeedbackContext = Partial<Record<ContextField, string>>;

export type Feedback = { title: string; description: string; context: FeedbackContext };

/** One line of plain text: no control characters, no line breaks, whitespace collapsed. */
export function oneLine(value: string): string {
	return (
		value
			// eslint-disable-next-line no-control-regex -- control characters are what this removes
			.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, ' ')
			.replace(/\s+/g, ' ')
			.trim()
	);
}

/** Plain text with line breaks: other control characters removed, at most two empty lines. */
function paragraphs(value: string): string {
	return (
		value
			.replace(/\r\n?/g, '\n')
			// eslint-disable-next-line no-control-regex -- control characters are what this removes
			.replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u2028\u2029]/g, '')
			.replace(/\n{3,}/g, '\n\n')
			.trim()
	);
}

function pick(
	source: Record<string, unknown>,
	fields: Record<string, number>
): Record<string, string> {
	const picked: Record<string, string> = {};
	for (const [name, max] of Object.entries(fields)) {
		const value = source[name];
		if (typeof value !== 'string') continue;
		const clean = oneLine(value).slice(0, max);
		if (clean) picked[name] = clean;
	}
	return picked;
}

/** The browser's part of the context, as the form sends it. */
export function browserContext(source: unknown): FeedbackContext {
	if (!source || typeof source !== 'object') return {};
	const context = pick(source as Record<string, unknown>, browserFields);
	// A route of the app, e.g. "/mieter/[id]", never a full address with a query.
	if (context.route && !/^\/[\w\-/[\].()]*$/.test(context.route)) delete context.route;
	return context;
}

/** The context a relayed feedback brings, both parts, checked as if typed by anyone. */
function relayedContext(source: unknown): FeedbackContext {
	if (!source || typeof source !== 'object') return {};
	const context: FeedbackContext = {
		...browserContext(source),
		...pick(source as Record<string, unknown>, serverFields)
	};
	// A relay comes from a self-hosted instance; it cannot speak for the hosted variant.
	if (!(['docker', 'cloudflare'] as string[]).includes(context.installation ?? '')) {
		delete context.installation;
	}
	return context;
}

export type Parsed = { ok: true; feedback: Feedback } | { ok: false; error: string };

/** Checks title and description as the form and the central endpoint receive them. */
export function parseFeedback(
	title: unknown,
	description: unknown,
	context: FeedbackContext
): Parsed {
	const cleanTitle = typeof title === 'string' ? oneLine(title) : '';
	const cleanDescription = typeof description === 'string' ? paragraphs(description) : '';
	if (cleanTitle.length < 3) return { ok: false, error: 'Bitte gib einen kurzen Titel ein.' };
	if (cleanTitle.length > TITLE_MAX) {
		return { ok: false, error: `Der Titel darf höchstens ${TITLE_MAX} Zeichen lang sein.` };
	}
	if (cleanDescription.length < 10) {
		return { ok: false, error: 'Bitte beschreib dein Anliegen in ein paar Worten.' };
	}
	if (cleanDescription.length > DESCRIPTION_MAX) {
		return {
			ok: false,
			error: `Die Beschreibung darf höchstens ${DESCRIPTION_MAX} Zeichen lang sein.`
		};
	}
	return { ok: true, feedback: { title: cleanTitle, description: cleanDescription, context } };
}

/** A relayed post of the central endpoint, its JSON body already parsed. */
export function parseRelayed(body: unknown): Parsed {
	if (!body || typeof body !== 'object') return { ok: false, error: 'Ungültige Anfrage.' };
	const { title, description, context } = body as Record<string, unknown>;
	return parseFeedback(title, description, relayedContext(context));
}

const installationLabels: Record<Installation, string> = {
	hosted: 'app.mietkartei.de',
	demo: 'Demo (demo.mietkartei.de)',
	docker: 'selbst gehostet (Docker)',
	cloudflare: 'selbst gehostet (Cloudflare)'
};

/**
 * The mail: plain text only, so nothing a sender writes can turn into markup or links that look
 * like ours. The subject is one line, so no header can be smuggled in.
 */
export function feedbackMail(
	feedback: Feedback,
	extra: { accountId?: string; relayed?: boolean } = {}
): { subject: string; text: string } {
	const { context } = feedback;
	const installation = context.installation as Installation | undefined;
	const lines = [
		['Version', context.version],
		[
			'Installation',
			installation
				? `${installationLabels[installation] ?? installation}${extra.relayed ? ', über den zentralen Endpunkt' : ''}`
				: extra.relayed
					? 'unbekannt, über den zentralen Endpunkt'
					: undefined
		],
		['Seite', context.route],
		['Browser', context.userAgent],
		['Fenster', context.viewport],
		['Bildschirm', context.screen && `${context.screen} @${context.pixelRatio ?? '1'}x`],
		['Als App installiert', context.standalone],
		['Sprache', context.language],
		['Zeitzone', context.timeZone],
		['Farbschema', context.colorScheme],
		['Rolle', context.role],
		['Konto', extra.accountId]
	]
		.filter((line): line is [string, string] => Boolean(line[1]))
		.map(([label, value]) => `${label}: ${value}`);
	return {
		subject: `Feedback: ${feedback.title}`,
		text: `${feedback.title}\n\n${feedback.description}\n\n-- \nTechnischer Kontext\n${lines.join('\n')}\n`
	};
}

export type LimitReason = 'too-soon' | 'daily';
export type SlotResult = { ok: true; id: string } | { ok: false; reason: LimitReason };

/** Deletes rate-limit rows older than 24 hours; called by the hourly jobs and on every post. */
export async function purgeFeedbackSends(db: Database, now = Date.now()): Promise<number> {
	const removed = await db
		.delete(feedbackSends)
		.where(lt(feedbackSends.createdAt, new Date(now - DAY_MS)))
		.returning({ id: feedbackSends.id });
	return removed.length;
}

/**
 * Counts a feedback of `sender` if it is within its limits: at most `daily` in 24 hours, the
 * last at least MIN_INTERVAL_MS ago, and, with `global`, at most that many of all senders with
 * the same prefix. The checks and the insert are one statement, so parallel posts cannot all pass
 * on the same counts. Rows older than a day go.
 */
export async function takeFeedbackSlot(
	db: Database,
	sender: string,
	daily: number,
	global?: { prefix: string; limit: number },
	now = Date.now()
): Promise<SlotResult> {
	const since = now - DAY_MS;
	await purgeFeedbackSends(db, now);
	const globalCheck = global
		? sql`and (select count(*) from feedback_sends where sender like ${`${global.prefix}%`} and created_at > ${since}) < ${global.limit}`
		: sql``;
	const taken = await db.all<{ id: string }>(sql`
		insert into feedback_sends (id, sender, created_at)
		select ${crypto.randomUUID()}, ${sender}, ${now}
		where not exists (
			select 1 from feedback_sends
			where sender = ${sender} and created_at > ${now - MIN_INTERVAL_MS}
		)
		and (select count(*) from feedback_sends where sender = ${sender} and created_at > ${since}) < ${daily}
		${globalCheck}
		returning id`);
	if (taken.length) return { ok: true, id: taken[0].id };
	const [recent] = await db
		.select({ at: feedbackSends.createdAt })
		.from(feedbackSends)
		.where(and(eq(feedbackSends.sender, sender), gt(feedbackSends.createdAt, new Date(since))))
		.orderBy(desc(feedbackSends.createdAt))
		.limit(1);
	return {
		ok: false,
		reason: recent && now - recent.at.getTime() < MIN_INTERVAL_MS ? 'too-soon' : 'daily'
	};
}

/** Frees a reserved slot when delivering the feedback failed, so the sender can try again. */
export async function releaseFeedbackSlot(db: Database, id: string): Promise<void> {
	await db.delete(feedbackSends).where(eq(feedbackSends.id, id));
}

export const LIMIT_MESSAGES: Record<LimitReason, string> = {
	'too-soon': 'Du hast gerade schon Feedback geschickt. Bitte warte eine Minute.',
	daily: 'Für heute ist genug Feedback angekommen, danke! Bitte versuch es morgen wieder.'
};

/**
 * The key a client address counts under at the central endpoint: a keyed hash, so feedback_sends
 * never holds the address itself. The key is the mail provider's API key, a secret the endpoint
 * has whenever it can mail at all.
 */
export async function addressSender(address: string): Promise<string> {
	const key = await crypto.subtle.importKey(
		'raw',
		new TextEncoder().encode(`feedback:${MAIL_API_KEY}`),
		{ name: 'HMAC', hash: 'SHA-256' },
		false,
		['sign']
	);
	const mac = new Uint8Array(
		await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(address))
	);
	return `ip:${[...mac.slice(0, 16)].map((byte) => byte.toString(16).padStart(2, '0')).join('')}`;
}

export type Delivery = { ok: true } | { ok: false; error: string; status: number };

const FAILED =
	'Das Feedback konnte gerade nicht verschickt werden. Bitte versuch es später noch einmal.';

/** Sends a feedback the way the instance does it: mailed, kept in the demo's outbox or relayed. */
export async function deliverFeedback(
	db: Database,
	feedback: Feedback,
	sender: { accountId: string; email: string }
): Promise<Delivery> {
	const mode = feedbackMode();
	if (mode === 'off') return { ok: false, error: 'Feedback ist hier ausgeschaltet.', status: 404 };
	if (mode === 'relay') return relayFeedback(feedback);
	// The demo's MAIL_TRANSPORT is "outbox": its feedback stays there and is deleted with it.
	const mail = feedbackMail(feedback, mode === 'hosted' ? { accountId: sender.accountId } : {});
	try {
		await sendMail(db, {
			to: FEEDBACK_ADDRESS,
			...mail,
			...(mode === 'hosted' ? { replyTo: sender.email } : {})
		});
		return { ok: true };
	} catch (error) {
		console.error('[feedback] Not sent:', error);
		return { ok: false, error: FAILED, status: 502 };
	}
}

async function relayFeedback(feedback: Feedback): Promise<Delivery> {
	try {
		const response = await fetch(FEEDBACK_URL, {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify(feedback),
			redirect: 'error',
			signal: AbortSignal.timeout(10_000)
		});
		if (response.ok) return { ok: true };
		if (response.status === 429) {
			const answer = (await response.json().catch(() => null)) as { limit?: unknown } | null;
			const reason: LimitReason = answer?.limit === 'too-soon' ? 'too-soon' : 'daily';
			return { ok: false, error: LIMIT_MESSAGES[reason], status: 429 };
		}
		console.error(`[feedback] ${FEEDBACK_URL} answered ${response.status}`);
	} catch (error) {
		console.error(`[feedback] ${FEEDBACK_URL} not reached:`, error);
	}
	return { ok: false, error: FAILED, status: 502 };
}

/** The body of a post with its byte length, or null when it is larger than `max` bytes; reading stops there. */
export async function readLimited(
	request: Request,
	max = BODY_MAX_BYTES
): Promise<{ text: string; bytes: number } | null> {
	const declared = Number(request.headers.get('content-length'));
	if (declared > max) return null;
	if (!request.body) return { text: '', bytes: 0 };
	const reader = request.body.getReader();
	const chunks: Uint8Array[] = [];
	let size = 0;
	for (;;) {
		const { done, value } = await reader.read();
		if (done) break;
		size += value.byteLength;
		if (size > max) {
			await reader.cancel();
			return null;
		}
		chunks.push(value);
	}
	const body = new Uint8Array(size);
	let offset = 0;
	for (const chunk of chunks) {
		body.set(chunk, offset);
		offset += chunk.byteLength;
	}
	return { text: new TextDecoder().decode(body), bytes: size };
}

/** The JSON object of a post, or the status to refuse it with. */
export async function readJson(
	request: Request,
	max = BODY_MAX_BYTES
): Promise<{ ok: true; body: unknown } | { ok: false; status: number }> {
	const type = request.headers.get('content-type')?.split(';', 1)[0].trim().toLowerCase();
	if (type !== 'application/json') return { ok: false, status: 415 };
	const read = await readLimited(request, max);
	if (read === null) return { ok: false, status: 413 };
	try {
		return { ok: true, body: JSON.parse(read.text) };
	} catch {
		return { ok: false, status: 400 };
	}
}
