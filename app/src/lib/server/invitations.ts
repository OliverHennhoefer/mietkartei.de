import {
	and,
	asc,
	count,
	desc,
	eq,
	exists,
	gt,
	gte,
	inArray,
	isNotNull,
	isNull,
	lt,
	lte,
	ne,
	notExists,
	notInArray,
	or,
	sql
} from 'drizzle-orm';
import { userRoleLabels, userRolePhrases } from '../labels';
import { auditEntry, type AuditContext } from './audit';
import { generateToken, hashPassword, hashToken, normalizeEmail } from './auth';
import type { Database } from './db';
import { runBatch } from './db/batch';
import { deleteWithDependents } from './db/dependents';
import {
	apiKeys,
	calendarFeeds,
	dismissedHints,
	emailChanges,
	invitations,
	memberships,
	notificationChannels,
	notificationDeliveries,
	notificationStates,
	oauthCodes,
	sessions,
	users,
	type MemberRole,
	type UserRole
} from './db/schema';
import type { Mail } from './mail';
import { layoutMail } from './mail-layout';
import { assertQuota } from './quotas';

// Invitations (Zugänge): the owner invites an address as a manager or a viewer; an account has
// exactly one owner. The mail holds a random token, the database only its SHA-256. The invitee
// registers through the link into the inviting account, whatever REGISTRATION_EMAILS says. Links
// are valid for seven days.

const DAY = 24 * 60 * 60 * 1000;
export const INVITATION_LIFETIME = 7 * DAY;
/**
 * Invitation mails an account may send per day, revoked and resent ones included. Low, because
 * the mail provider's daily allowance is shared by all accounts.
 */
export const MAX_INVITATIONS_PER_DAY = 5;
/** People per account, the owner and open invitations included. */
export const MAX_ACCOUNT_MEMBERS = 5;
/** Days after its expiry an invitation is deleted, so unused addresses do not stay forever. */
export const INVITATION_RETENTION = 30 * DAY;

export type AccountUser = {
	id: string;
	email: string;
	name: string | null;
	role: UserRole;
	createdAt: Date;
};

/** The users of the account, owners first, then by name. */
export async function listAccountUsers(db: Database, accountId: string): Promise<AccountUser[]> {
	return db
		.select({
			id: users.id,
			email: users.email,
			name: users.name,
			role: memberships.role,
			createdAt: memberships.createdAt
		})
		.from(memberships)
		.innerJoin(users, eq(users.id, memberships.userId))
		.where(eq(memberships.accountId, accountId))
		.orderBy(
			sql`case ${memberships.role} when 'owner' then 0 else 1 end`,
			asc(users.name),
			asc(users.email)
		);
}

/** The user as a member of the account, with their role there; undefined when they are not. */
async function accountMember(db: Database, accountId: string, userId: string) {
	const [member] = await db
		.select({ id: users.id, email: users.email, name: users.name, role: memberships.role })
		.from(memberships)
		.innerJoin(users, eq(users.id, memberships.userId))
		.where(and(eq(memberships.accountId, accountId), eq(memberships.userId, userId)));
	return member;
}

export type PendingInvitation = {
	id: string;
	email: string;
	role: MemberRole;
	expiresAt: Date;
	createdAt: Date;
	expired: boolean;
};

/**
 * Invitations of the account that are neither accepted nor revoked, newest first: the open ones and
 * the expired ones within INVITATION_RETENTION, which the owner may send again.
 */
export async function listPendingInvitations(
	db: Database,
	accountId: string,
	now = Date.now()
): Promise<PendingInvitation[]> {
	const rows = await db
		.select({
			id: invitations.id,
			email: invitations.email,
			role: invitations.role,
			expiresAt: invitations.expiresAt,
			createdAt: invitations.createdAt
		})
		.from(invitations)
		.where(
			and(
				eq(invitations.accountId, accountId),
				isNull(invitations.acceptedAt),
				isNull(invitations.revokedAt),
				// Past their retention they are only waiting for the next purge.
				gte(invitations.expiresAt, new Date(now - INVITATION_RETENTION))
			)
		)
		.orderBy(desc(invitations.createdAt));
	return rows.map((row) => ({ ...row, expired: row.expiresAt.getTime() <= now }));
}

/**
 * How many more people the account may invite: MAX_ACCOUNT_MEMBERS less users and open
 * invitations. Below zero only for a moment, when two invitations raced for the last seat.
 */
export async function freeSeats(
	db: Database,
	accountId: string,
	now = Date.now(),
	excluding?: string
): Promise<number> {
	const [[members], pending] = await Promise.all([
		db.select({ value: count() }).from(memberships).where(eq(memberships.accountId, accountId)),
		listPendingInvitations(db, accountId, now)
	]);
	const open = pending.filter(
		(invitation) => !invitation.expired && invitation.id !== excluding
	).length;
	return MAX_ACCOUNT_MEMBERS - members.value - open;
}

async function sentToday(db: Database, accountId: string, now: number): Promise<number> {
	const [recent] = await db
		.select({ value: count() })
		.from(invitations)
		.where(
			and(eq(invitations.accountId, accountId), gt(invitations.createdAt, new Date(now - DAY)))
		);
	return recent.value;
}

/**
 * Which limit the account is over after an invitation was stored. Checked again after the write,
 * because two requests may both pass the checks before either stores its invitation; the one
 * that finds itself over a limit takes its invitation back. `replacing` is the invitation a
 * resend is about to revoke, whose seat the new one takes over.
 */
async function exceededLimit(
	db: Database,
	accountId: string,
	now: number,
	replacing?: string
): Promise<'full' | 'too-many' | undefined> {
	if ((await freeSeats(db, accountId, now, replacing)) < 0) return 'full';
	if ((await sentToday(db, accountId, now)) > MAX_INVITATIONS_PER_DAY) return 'too-many';
	return undefined;
}

/** Deletes the invitations of all accounts that expired more than INVITATION_RETENTION ago. */
function purgeOldInvitations(db: Database, now: number) {
	return db
		.delete(invitations)
		.where(lt(invitations.expiresAt, new Date(now - INVITATION_RETENTION)));
}

/** Without a role the invitee becomes a manager. */
export type InvitationInput = { email: string; role?: MemberRole };

export type CreateInvitationResult =
	| { ok: true; id: string; email: string; role: MemberRole; token: string }
	| { ok: false; reason: 'member' | 'already-invited' | 'full' | 'too-many' };

/**
 * Invites an address as a manager or viewer. Refused when a user of the account has the address, when the
 * account has an invitation for it that is neither accepted nor revoked (the owner sends that one
 * again), when the account has no free seat or has sent MAX_INVITATIONS_PER_DAY within a day.
 * An address with a user in another account is invited all the same, so the answer says nothing
 * about other accounts; accepting refuses it later.
 * Returns the token for the mail, which is never stored.
 */
export async function createInvitation(
	db: Database,
	context: AuditContext,
	input: InvitationInput,
	now = Date.now()
): Promise<CreateInvitationResult> {
	await assertQuota(db, context.accountId, 'invitations');
	const email = normalizeEmail(input.email);
	const role = input.role ?? 'manager';
	const [member] = await db
		.select({ id: users.id })
		.from(users)
		.innerJoin(memberships, eq(memberships.userId, users.id))
		.where(and(eq(memberships.accountId, context.accountId), eq(users.email, email)));
	if (member) return { ok: false, reason: 'member' };
	const pending = await listPendingInvitations(db, context.accountId, now);
	if (pending.some((invitation) => invitation.email === email)) {
		return { ok: false, reason: 'already-invited' };
	}
	if ((await freeSeats(db, context.accountId, now)) < 1) return { ok: false, reason: 'full' };
	if ((await sentToday(db, context.accountId, now)) >= MAX_INVITATIONS_PER_DAY) {
		return { ok: false, reason: 'too-many' };
	}
	const id = crypto.randomUUID();
	const token = generateToken();
	await runBatch(db, [
		purgeOldInvitations(db, now),
		db.insert(invitations).values({
			id,
			accountId: context.accountId,
			email,
			role,
			tokenHash: await hashToken(token),
			expiresAt: new Date(now + INVITATION_LIFETIME),
			invitedBy: context.userId,
			createdAt: new Date(now)
		})
	]);
	const exceeded = await exceededLimit(db, context.accountId, now);
	if (exceeded) {
		await db.delete(invitations).where(eq(invitations.id, id));
		return { ok: false, reason: exceeded };
	}
	await auditEntry(
		db,
		context,
		'invitation',
		id,
		'invite',
		`${email} ${userRolePhrases[role]} eingeladen`
	);
	return { ok: true, id, email, role, token };
}

/**
 * Revokes an open invitation of the account; its link then leads nowhere. The row stays, so the
 * daily limit counts it. False when there is no such invitation.
 */
export async function revokeInvitation(
	db: Database,
	context: AuditContext,
	invitationId: string,
	now = Date.now()
): Promise<boolean> {
	const [invitation] = await db
		.select({ id: invitations.id, email: invitations.email })
		.from(invitations)
		.where(
			and(
				eq(invitations.accountId, context.accountId),
				eq(invitations.id, invitationId),
				isNull(invitations.acceptedAt),
				isNull(invitations.revokedAt)
			)
		);
	if (!invitation) return false;
	await runBatch(db, [
		db
			.update(invitations)
			.set({ revokedAt: new Date(now) })
			.where(eq(invitations.id, invitation.id)),
		auditEntry(
			db,
			context,
			'invitation',
			invitation.id,
			'delete',
			`Einladung an ${invitation.email} zurückgezogen`
		)
	]);
	return true;
}

export type ResendInvitationResult =
	| { ok: true; id: string; email: string; role: MemberRole; token: string }
	| { ok: false; reason: 'missing' | 'full' | 'too-many' };

/**
 * Sends an open or expired invitation again: it is replaced by a new one with a new link and a
 * new week of validity and then revoked, so the old link leads nowhere. Counts towards the daily limit;
 * an expired invitation needs a free seat again. Returns the new token for the mail.
 */
export async function resendInvitation(
	db: Database,
	context: AuditContext,
	invitationId: string,
	now = Date.now()
): Promise<ResendInvitationResult> {
	const invitation = (await listPendingInvitations(db, context.accountId, now)).find(
		(pending) => pending.id === invitationId
	);
	if (!invitation) return { ok: false, reason: 'missing' };
	if (invitation.expired && (await freeSeats(db, context.accountId, now)) < 1) {
		return { ok: false, reason: 'full' };
	}
	if ((await sentToday(db, context.accountId, now)) >= MAX_INVITATIONS_PER_DAY) {
		return { ok: false, reason: 'too-many' };
	}
	// The replacement is stored before the old invitation is revoked, so the old one keeps its
	// seat until then and no other request can take it in between.
	const id = crypto.randomUUID();
	const token = generateToken();
	await runBatch(db, [
		purgeOldInvitations(db, now),
		db.insert(invitations).values({
			id,
			accountId: context.accountId,
			email: invitation.email,
			role: invitation.role,
			tokenHash: await hashToken(token),
			expiresAt: new Date(now + INVITATION_LIFETIME),
			invitedBy: context.userId,
			createdAt: new Date(now)
		})
	]);
	const exceeded = await exceededLimit(db, context.accountId, now, invitation.id);
	if (exceeded) {
		await db.delete(invitations).where(eq(invitations.id, id));
		return { ok: false, reason: exceeded };
	}
	// Only one of two simultaneous resends revokes the old invitation; the other takes its
	// replacement back.
	const revoked = await db
		.update(invitations)
		.set({ revokedAt: new Date(now) })
		.where(
			and(
				eq(invitations.id, invitation.id),
				isNull(invitations.acceptedAt),
				isNull(invitations.revokedAt)
			)
		)
		.returning({ id: invitations.id });
	if (revoked.length === 0) {
		await db.delete(invitations).where(eq(invitations.id, id));
		return { ok: false, reason: 'missing' };
	}
	await auditEntry(
		db,
		context,
		'invitation',
		id,
		'invite',
		`Einladung an ${invitation.email} erneut geschickt`
	);
	return { ok: true, id, email: invitation.email, role: invitation.role, token };
}

/**
 * Sends the mail with the invitation link. When it cannot be sent, the invitation is revoked, so
 * the owner can invite the address again instead of being told it is already invited. False then.
 */
export async function deliverInvitation(
	db: Database,
	context: AuditContext,
	invitationId: string,
	mail: Mail,
	send: (mail: Mail) => Promise<void>
): Promise<boolean> {
	try {
		await send(mail);
		return true;
	} catch (error) {
		console.error('[mail] The invitation was not sent and is revoked:', error);
		await revokeInvitation(db, context, invitationId);
		return false;
	}
}

export type InvitationStatus = 'open' | 'expired' | 'accepted';

export type FoundInvitation = {
	id: string;
	accountId: string;
	email: string;
	role: MemberRole;
	status: InvitationStatus;
};

/**
 * The invitation behind a token, with whether it can still be used. Undefined for an unknown
 * token and for a revoked invitation.
 */
export async function findInvitation(
	db: Database,
	token: string,
	now = Date.now()
): Promise<FoundInvitation | undefined> {
	const [row] = await db
		.select({
			id: invitations.id,
			accountId: invitations.accountId,
			email: invitations.email,
			role: invitations.role,
			expiresAt: invitations.expiresAt,
			acceptedAt: invitations.acceptedAt,
			revokedAt: invitations.revokedAt
		})
		.from(invitations)
		.where(eq(invitations.tokenHash, await hashToken(token)));
	if (!row || row.revokedAt) return undefined;
	const status: InvitationStatus = row.acceptedAt
		? 'accepted'
		: row.expiresAt.getTime() <= now
			? 'expired'
			: 'open';
	return { id: row.id, accountId: row.accountId, email: row.email, role: row.role, status };
}

export type AcceptInvitationResult =
	| { ok: true; userId: string; accountId: string }
	| { ok: false; reason: 'invalid' | 'expired' | 'accepted' | 'email-taken' };

/**
 * Registers the invitee into the inviting account as a manager and marks the invitation
 * accepted, in one batch. The address comes from the invitation, never from the form. The checks
 * before the batch are only reads, and hashing the password takes a moment: the invitation may be
 * revoked, accepted or sent again in between, so the batch starts with a guard that fails it
 * unless the invitation is still open.
 */
export async function acceptInvitation(
	db: Database,
	token: string,
	input: { name: string; password: string },
	now = Date.now()
): Promise<AcceptInvitationResult> {
	const invitation = await findInvitation(db, token, now);
	if (!invitation) return { ok: false, reason: 'invalid' };
	if (invitation.status !== 'open') return { ok: false, reason: invitation.status };
	if (await emailTaken(db, invitation.email)) return { ok: false, reason: 'email-taken' };
	const userId = crypto.randomUUID();
	const name = input.name.trim();
	const passwordHash = await hashPassword(input.password);
	try {
		await runBatch(db, [
			openGuard(db, invitation.id, now),
			db.insert(users).values({ id: userId, email: invitation.email, passwordHash, name }),
			db
				.insert(memberships)
				.values({ userId, accountId: invitation.accountId, role: invitation.role }),
			db
				.update(invitations)
				.set({ acceptedAt: new Date(now) })
				.where(eq(invitations.id, invitation.id)),
			auditEntry(
				db,
				{ accountId: invitation.accountId, userId },
				'user',
				userId,
				'create',
				`${name} hat die Einladung angenommen und ist jetzt ${userRolePhrases[invitation.role]} dabei`
			)
		]);
	} catch (cause) {
		const current = await findInvitation(db, token, now);
		if (!current) return { ok: false, reason: 'invalid' };
		if (current.status !== 'open') return { ok: false, reason: current.status };
		if (await emailTaken(db, invitation.email)) return { ok: false, reason: 'email-taken' };
		throw cause;
	}
	return { ok: true, userId, accountId: invitation.accountId };
}

async function emailTaken(db: Database, email: string): Promise<boolean> {
	const [taken] = await db.select({ id: users.id }).from(users).where(eq(users.email, email));
	return Boolean(taken);
}

/**
 * A batch statement that fails the whole batch unless the invitation is still open: otherwise it
 * copies the row onto its own primary key, which the key refuses. It goes first in the batch.
 */
function openGuard(db: Database, invitationId: string, now: number) {
	return db.insert(invitations).select(
		db
			.select()
			.from(invitations)
			.where(
				and(
					eq(invitations.id, invitationId),
					or(
						isNotNull(invitations.acceptedAt),
						isNotNull(invitations.revokedAt),
						lte(invitations.expiresAt, new Date(now))
					)
				)
			)
	);
}

/**
 * Ends a user's membership in the account with what they have there: sessions, API keys,
 * channels, calendar feed and the like. A user who works in no other account goes entirely, with
 * their resets and address changes.
 */
function deleteMember(db: Database, accountId: string, userId: string) {
	// Every statement only touches a member who is not the owner when the batch runs, so a
	// handover that promoted them in the meantime is never undone by deleting the new owner.
	const member = db
		.select({ id: memberships.userId })
		.from(memberships)
		.where(
			and(
				eq(memberships.accountId, accountId),
				eq(memberships.userId, userId),
				ne(memberships.role, 'owner')
			)
		);
	const inAccount = <T extends AccountUserTable>(table: T) =>
		db.delete(table).where(and(inArray(table.userId, member), eq(table.accountId, accountId)));
	// The user goes entirely unless they own this account or are a member elsewhere. Neither
	// changes when the statements below delete the membership, so every statement deleting the
	// user's rows sees the same answer.
	const owners = db
		.select({ id: memberships.userId })
		.from(memberships)
		.where(and(eq(memberships.accountId, accountId), eq(memberships.role, 'owner')));
	const elsewhere = db
		.select({ id: memberships.userId })
		.from(memberships)
		.where(ne(memberships.accountId, accountId));
	return [
		inAccount(sessions),
		inAccount(apiKeys),
		inAccount(oauthCodes),
		inAccount(calendarFeeds),
		inAccount(emailChanges),
		inAccount(dismissedHints),
		inAccount(notificationStates),
		inAccount(notificationDeliveries),
		inAccount(notificationChannels),
		...deleteWithDependents(
			db,
			users,
			and(eq(users.id, userId), notInArray(users.id, owners), notInArray(users.id, elsewhere))
		),
		db
			.delete(memberships)
			.where(
				and(
					eq(memberships.accountId, accountId),
					eq(memberships.userId, userId),
					ne(memberships.role, 'owner')
				)
			)
	];
}

type AccountUserTable =
	| typeof sessions
	| typeof apiKeys
	| typeof oauthCodes
	| typeof calendarFeeds
	| typeof emailChanges
	| typeof dismissedHints
	| typeof notificationStates
	| typeof notificationDeliveries
	| typeof notificationChannels;

/**
 * Removes a manager or viewer of the account with their sessions, resets, API keys and address
 * changes. Neither oneself nor an owner can be removed, so the account always keeps its owner.
 * References to the user in other tables are set to null (see dependents); the audit log keeps the
 * name in its summaries.
 */
export async function removeUser(
	db: Database,
	context: AuditContext,
	userId: string
): Promise<'removed' | 'missing' | 'self' | 'owner'> {
	if (userId === context.userId) return 'self';
	const user = await accountMember(db, context.accountId, userId);
	if (!user) return 'missing';
	if (user.role === 'owner') return 'owner';
	await runBatch(db, [
		...deleteMember(db, context.accountId, user.id),
		auditEntry(
			db,
			context,
			'user',
			user.id,
			'delete',
			`${userRoleLabels[user.role]} ${user.name || user.email} entfernt`
		)
	]);
	return 'removed';
}

/**
 * The signed-in manager or viewer leaves the account: their access is deleted as removeUser
 * deletes it. The owner cannot leave; they delete the account or hand it over first.
 */
export async function leaveAccount(
	db: Database,
	context: AuditContext
): Promise<'left' | 'owner' | 'missing'> {
	const user = context.userId
		? await accountMember(db, context.accountId, context.userId)
		: undefined;
	if (!user) return 'missing';
	if (user.role === 'owner') return 'owner';
	await runBatch(db, [
		...deleteMember(db, context.accountId, user.id),
		auditEntry(
			db,
			{ accountId: context.accountId, userId: null },
			'user',
			user.id,
			'delete',
			`${user.name || user.email} hat das Konto verlassen`
		)
	]);
	return 'left';
}

export type TransferResult =
	| { ok: true; email: string; name: string | null }
	| { ok: false; reason: 'missing' | 'self' | 'not-owner' };

/**
 * Hands the account over to another member: they become its owner, the signing-in owner a
 * manager. Both changes run in one batch, the old owner first, so the account never has two
 * owners (the unique index refuses that). The demotion only happens while the member still
 * exists, so a member leaving or being removed concurrently cannot leave the account without an
 * owner; the outcome is read back afterwards. The subscription belongs to the account and stays.
 */
export async function transferOwnership(
	db: Database,
	context: AuditContext,
	userId: string
): Promise<TransferResult> {
	if (userId === context.userId) return { ok: false, reason: 'self' };
	const members = await listAccountUsers(db, context.accountId);
	const owner = members.find((member) => member.id === context.userId);
	if (owner?.role !== 'owner') return { ok: false, reason: 'not-owner' };
	const target = members.find((member) => member.id === userId);
	if (!target) return { ok: false, reason: 'missing' };
	const ofTarget = and(
		eq(memberships.accountId, context.accountId),
		eq(memberships.userId, target.id)
	);
	const formerOwner = db
		.select({ id: memberships.userId })
		.from(memberships)
		.where(
			and(
				eq(memberships.accountId, context.accountId),
				eq(memberships.userId, owner.id),
				eq(memberships.role, 'manager')
			)
		);
	await runBatch(db, [
		db
			.update(memberships)
			.set({ role: 'manager' })
			.where(
				and(
					eq(memberships.accountId, context.accountId),
					eq(memberships.userId, owner.id),
					eq(memberships.role, 'owner'),
					exists(db.select({ id: memberships.userId }).from(memberships).where(ofTarget))
				)
			),
		db
			.update(memberships)
			.set({ role: 'owner' })
			.where(
				and(
					ofTarget,
					notExists(
						db
							.select({ id: memberships.userId })
							.from(memberships)
							.where(
								and(eq(memberships.accountId, context.accountId), eq(memberships.role, 'owner'))
							)
					)
				)
			),
		// Owner-only grants do not survive a handover, so a later transfer back cannot revive them.
		db
			.delete(apiKeys)
			.where(
				and(
					inArray(apiKeys.userId, formerOwner),
					eq(apiKeys.accountId, context.accountId),
					inArray(apiKeys.scope, ['manage', 'export'])
				)
			),
		db
			.delete(oauthCodes)
			.where(
				and(
					inArray(oauthCodes.userId, formerOwner),
					eq(oauthCodes.accountId, context.accountId),
					inArray(oauthCodes.scope, ['manage', 'export'])
				)
			)
	]);
	const [promoted] = await db.select({ role: memberships.role }).from(memberships).where(ofTarget);
	if (promoted?.role !== 'owner') return { ok: false, reason: 'missing' };
	await auditEntry(
		db,
		context,
		'user',
		target.id,
		'update',
		`${target.name || target.email} ist jetzt ${userRolePhrases.owner} dabei, ${owner.name || owner.email} ${userRolePhrases.manager}`
	);
	return { ok: true, email: target.email, name: target.name };
}

/** The mail to a person whose access ended: removed by the owner, or with the whole account. */
export function accessEndedMail(to: string, reason: 'removed' | 'account-deleted'): Mail {
	const what =
		reason === 'removed'
			? 'Der Vermieter hat deinen Zugang zu seinem Konto in mietkartei entfernt.'
			: 'Der Vermieter hat sein Konto in mietkartei gelöscht, und damit auch deinen Zugang.';
	return layoutMail({
		to,
		subject: 'Dein Zugang zu mietkartei wurde beendet',
		preview: what,
		heading: 'Dein Zugang wurde beendet',
		paragraphs: ['Hallo,', `${what} Du kannst dich nicht mehr anmelden.`]
	});
}

/** The mail to the new owner after a handover. */
export function ownershipMail(to: string, from: string | null): Mail {
	const handover = `${inviterName(from)} hat dir das Konto in mietkartei übergeben.`;
	return layoutMail({
		to,
		subject: 'Du bist jetzt Vermieter in mietkartei',
		preview: handover,
		heading: 'Du bist jetzt Vermieter',
		paragraphs: [
			'Hallo,',
			`${handover} Du verwaltest jetzt die Zugänge, die Bankverbindungen und das Abo des Kontos.`
		]
	});
}

/**
 * Gives a manager or viewer of the account another member role; it applies from their next
 * request on. A viewer keeps no API key that may write, so a later promotion does not revive one.
 * Neither oneself nor the owner can be changed.
 */
export async function changeRole(
	db: Database,
	context: AuditContext,
	userId: string,
	role: MemberRole
): Promise<'changed' | 'unchanged' | 'missing' | 'self' | 'owner'> {
	if (userId === context.userId) return 'self';
	const user = await accountMember(db, context.accountId, userId);
	if (!user) return 'missing';
	if (user.role === 'owner') return 'owner';
	if (user.role === role) return 'unchanged';
	// Both statements leave an owner alone, so a handover to this member in the meantime stands.
	const ofMember = and(
		eq(memberships.accountId, context.accountId),
		eq(memberships.userId, user.id),
		ne(memberships.role, 'owner')
	);
	const viewer = db
		.select({ id: memberships.userId })
		.from(memberships)
		.where(
			and(
				eq(memberships.accountId, context.accountId),
				eq(memberships.userId, user.id),
				eq(memberships.role, 'viewer')
			)
		);
	await runBatch(db, [
		db.update(memberships).set({ role }).where(ofMember),
		...(role === 'viewer'
			? [
					db
						.delete(apiKeys)
						.where(
							and(
								inArray(apiKeys.userId, viewer),
								eq(apiKeys.accountId, context.accountId),
								ne(apiKeys.scope, 'read')
							)
						),
					db
						.delete(oauthCodes)
						.where(
							and(
								inArray(oauthCodes.userId, viewer),
								eq(oauthCodes.accountId, context.accountId),
								ne(oauthCodes.scope, 'read')
							)
						)
				]
			: []),
		auditEntry(
			db,
			context,
			'user',
			user.id,
			'update',
			`${user.name || user.email} ist jetzt ${userRolePhrases[role]} dabei`
		)
	]);
	return 'changed';
}

const INVITER_MAX_LENGTH = 60;

/**
 * The inviter's name as the mail may print it: one line, at most 60 characters and nothing that
 * a mail program would turn into a link, because the name is whatever the inviter typed into
 * their profile. 'Jemand' when nothing is left.
 */
export function inviterName(name: string | null): string {
	const cleaned = (name ?? '')
		.replace(/[a-z][a-z0-9+.-]*:\/\/\S*/gi, ' ')
		.replace(/\S*[\p{L}\p{N}-]\.\p{L}{2,}\S*/gu, ' ')
		.replace(/[@:/\\]/g, ' ')
		.replace(/\s+/g, ' ')
		.trim()
		.slice(0, INVITER_MAX_LENGTH)
		.trim();
	return cleaned || 'Jemand';
}

/** The mail with the invitation link; `link` is the absolute URL of /einladung/<token>. */
export function invitationMail(
	to: string,
	link: string,
	inviter: string | null,
	role: MemberRole
): Mail {
	const invites =
		role === 'viewer'
			? 'lädt dich ein, die Daten in mietkartei mit Lesezugriff einzusehen'
			: `lädt dich ein, in mietkartei ${userRolePhrases[role]} mitzuarbeiten`;
	const name = inviterName(inviter);
	return layoutMail({
		to,
		subject: 'Einladung zu mietkartei',
		preview: `${name} ${invites}.`,
		heading: 'Du bist eingeladen',
		paragraphs: ['Hallo,', `${name} ${invites}. Über den Link legst du dein Zugangskonto an.`],
		action: { label: 'Einladung annehmen', url: link, validity: 'Der Link gilt sieben Tage.' },
		note: 'Wenn du die Einladung nicht erwartet hast, kannst du diese E-Mail ignorieren.'
	});
}
