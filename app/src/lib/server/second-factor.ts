import { DEMO, TOTP_KEY_SECRET } from '$app/env/private';
import { and, eq, gt, lt, or, sql, type SQL } from 'drizzle-orm';
import { fromBase64, sha256Hex, toBase64 } from '../encoding';
import { auditEntry, type AuditContext } from './audit';
import { generateToken, hashToken, LOCKOUT_WINDOW, otherSessions } from './auth';
import type { Database } from './db';
import { runBatch } from './db/batch';
import { sessions, userFactors } from './db/schema';
import { secretBox } from './secret-box';
import { base32, matchingStep } from './totp';

const vault = secretBox('mietkartei TOTP', () => TOTP_KEY_SECRET);
export const CHALLENGE_SECONDS = 300;
const SETUP_LIFETIME = 10 * 60_000;
const emptyChallenge = { challengeHash: null, challengeExpires: null };

export function setupAvailable() {
	return !DEMO && (TOTP_KEY_SECRET?.length ?? 0) >= 32;
}

export type FactorStatus =
	{ enabled: false } | { enabled: true; readable: boolean; recoveryCount: number };

export async function factorEnabled(db: Database, userId: string) {
	const [row] = await db
		.select({ id: userFactors.userId })
		.from(userFactors)
		.where(eq(userFactors.userId, userId));
	return !!row;
}

/** Whether the user has an active factor, whether its secret decrypts under the current key,
 * and how many recovery codes remain. */
export async function factorStatus(db: Database, userId: string): Promise<FactorStatus> {
	const [row] = await db
		.select({
			ciphertext: userFactors.ciphertext,
			recoveryHashes: userFactors.recoveryHashes
		})
		.from(userFactors)
		.where(eq(userFactors.userId, userId));
	if (!row) return { enabled: false };
	const readable = Boolean(await vault.decrypt(userId, row.ciphertext));
	return { enabled: true, readable, recoveryCount: row.recoveryHashes.length };
}

/** The pending secret is only shown at setup, after password verification. The proof expires and
 * authenticates the secret for this browser session. It cannot change an active factor. */
export async function startSetup(session: string, userId: string, now = Date.now()) {
	const secret = crypto.getRandomValues(new Uint8Array(20));
	const proof = await vault.encrypt(`setup:${userId}:${session}`, `${now}:${toBase64(secret)}`);
	return { secret: base32(secret), proof };
}

function normalizeCode(code: string) {
	return code.replace(/[\s-]+/g, '').toUpperCase();
}

function recoveryCode() {
	const value = base32(crypto.getRandomValues(new Uint8Array(10)));
	return value.match(/.{4}/g)!.join('-');
}

async function createRecoverySet() {
	const codes = Array.from({ length: 10 }, recoveryCode);
	const recoveryHashes = await Promise.all(
		codes.map((code) => sha256Hex(code.replaceAll('-', '')))
	);
	return { codes, recoveryHashes };
}

type User = AuditContext & { userId: string };

export async function enableFactor(
	db: Database,
	context: User,
	session: string,
	proof: string,
	code: string,
	now = Date.now()
) {
	const { userId } = context;
	const opened = await vault.decrypt(`setup:${userId}:${session}`, proof);
	if (!opened || (await factorEnabled(db, userId))) return { status: 'expired' as const };
	const [issued, raw] = opened.split(':');
	if (now - Number(issued) >= SETUP_LIFETIME) return { status: 'expired' as const };
	const secret = fromBase64(raw);
	const step = await matchingStep(secret, normalizeCode(code), now);
	if (step === null)
		return { status: 'invalid' as const, setup: { secret: base32(secret), proof } };
	const { codes, recoveryHashes } = await createRecoverySet();
	const ciphertext = await vault.encrypt(userId, raw);
	await runBatch(db, [
		db.insert(userFactors).values({ userId, ciphertext, recoveryHashes, lastStep: step }),
		db.delete(sessions).where(await otherSessions(userId, session)),
		auditEntry(
			db,
			{ accountId: context.accountId, userId: null },
			'user',
			userId,
			'update',
			'Zwei-Faktor-Authentifizierung aktiviert'
		)
	]);
	return { status: 'enabled' as const, codes };
}

/** The first step issues a short-lived cookie, never a session. A new sign-in replaces it. */
export async function startChallenge(db: Database, userId: string, now = Date.now()) {
	const token = generateToken();
	const [active] = await db
		.update(userFactors)
		.set({
			challengeHash: await hashToken(token),
			challengeExpires: new Date(now + CHALLENGE_SECONDS * 1000)
		})
		.where(eq(userFactors.userId, userId))
		.returning({ id: userFactors.userId });
	return active ? token : null;
}

/** Whether a challenge cookie still matches an unexpired sign-in challenge. */
export async function hasActiveChallenge(db: Database, token: string, now = Date.now()) {
	const [row] = await db
		.select({ id: userFactors.userId })
		.from(userFactors)
		.where(
			and(
				eq(userFactors.challengeHash, await hashToken(token)),
				gt(userFactors.challengeExpires, new Date(now))
			)
		);
	return !!row;
}

/** Reserve an attempt before checking the code. The budget belongs to the user across
 * challenges and sessions, so getting a new cookie never resets it. */
async function verify(db: Database, where: SQL, code: string, now: number) {
	const fresh = lt(userFactors.windowStart, now - LOCKOUT_WINDOW);
	const [factor] = await db
		.update(userFactors)
		.set({
			windowStart: sql`case when ${fresh} then ${now} else ${userFactors.windowStart} end`,
			attempts: sql`case when ${fresh} then 1 else ${userFactors.attempts} + 1 end`
		})
		.where(and(where, or(fresh, lt(userFactors.attempts, 5))))
		.returning();
	if (!factor) {
		const [exists] = await db.select({ id: userFactors.userId }).from(userFactors).where(where);
		return { status: exists ? ('locked' as const) : ('expired' as const) };
	}
	const { userId, ciphertext, recoveryHashes } = factor;
	const invalid = { status: factor.attempts >= 5 ? ('locked' as const) : ('invalid' as const) };
	const normalized = normalizeCode(code);
	let lastStep = factor.lastStep;
	let remaining = recoveryHashes;
	if (/^\d{6}$/.test(normalized)) {
		const raw = await vault.decrypt(userId, ciphertext);
		if (!raw) {
			console.error(
				'[second-factor] Stored authenticator secret could not be decrypted; check TOTP_KEY_SECRET'
			);
			return invalid;
		}
		const step = await matchingStep(fromBase64(raw), normalized, now);
		if (step === null || step <= lastStep) return invalid;
		lastStep = step;
	} else {
		if (!/^[A-Z2-7]{16}$/.test(normalized)) return invalid;
		const hash = await sha256Hex(normalized);
		if (!recoveryHashes.includes(hash)) return invalid;
		remaining = recoveryHashes.filter((entry) => entry !== hash);
	}
	// Compare-and-set: neither a time step, nor a recovery code, nor a challenge can win twice.
	const [used] = await db
		.update(userFactors)
		.set({
			lastStep,
			recoveryHashes: remaining,
			attempts: 0,
			windowStart: 0,
			...emptyChallenge
		})
		.where(
			and(
				where,
				eq(userFactors.ciphertext, ciphertext),
				eq(userFactors.lastStep, factor.lastStep),
				eq(userFactors.recoveryHashes, recoveryHashes)
			)
		)
		.returning({ id: userFactors.userId });
	return used ? { status: 'ok' as const, userId, ciphertext } : invalid;
}

export async function finishChallenge(db: Database, token: string, code: string, now = Date.now()) {
	const verified = await verify(
		db,
		and(
			eq(userFactors.challengeHash, await hashToken(token)),
			gt(userFactors.challengeExpires, new Date(now))
		)!,
		code,
		now
	);
	return verified.status === 'ok'
		? { status: 'ok' as const, userId: verified.userId }
		: { status: verified.status };
}

export async function regenerateRecoveryCodes(
	db: Database,
	context: User,
	code: string,
	now = Date.now()
) {
	const { userId } = context;
	const verified = await verify(db, eq(userFactors.userId, userId), code, now);
	if (verified.status !== 'ok') return { status: verified.status };
	const { codes, recoveryHashes } = await createRecoverySet();
	const [updated] = await db
		.update(userFactors)
		.set({ recoveryHashes })
		.where(and(eq(userFactors.userId, userId), eq(userFactors.ciphertext, verified.ciphertext)))
		.returning({ id: userFactors.userId });
	if (!updated) return { status: 'expired' as const };
	await runBatch(db, [
		auditEntry(
			db,
			{ accountId: context.accountId, userId: null },
			'user',
			userId,
			'update',
			'Wiederherstellungscodes der Zwei-Faktor-Authentifizierung erneuert'
		)
	]);
	return { status: 'ok' as const, codes };
}

export async function disableFactor(
	db: Database,
	context: User,
	session: string,
	code: string,
	now = Date.now()
) {
	const { userId } = context;
	const verified = await verify(db, eq(userFactors.userId, userId), code, now);
	if (verified.status !== 'ok') return verified.status;
	await runBatch(db, [
		db
			.delete(userFactors)
			.where(and(eq(userFactors.userId, userId), eq(userFactors.ciphertext, verified.ciphertext))),
		db.delete(sessions).where(await otherSessions(userId, session)),
		auditEntry(
			db,
			{ accountId: context.accountId, userId: null },
			'user',
			userId,
			'update',
			'Zwei-Faktor-Authentifizierung deaktiviert'
		)
	]);
	return 'ok';
}
