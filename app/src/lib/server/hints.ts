import { and, eq, inArray } from 'drizzle-orm';
import type { HintIdentity } from '../domain/hints';
import { sha256Hex } from '../encoding';
import type { SessionUser } from './auth';
import type { Database } from './db';
import { chunk, chunkIds, rowsPerStatement, runBatch, selectInChunks } from './db/batch';
import { dismissedHints } from './db/schema';

// Hinweise a user closes with their x: the checks of a Nebenkostenabrechnung, a Hausgeldabrechnung
// or a Steuerübersicht that are worth a look but not wrong as such. Closing one only hides it for
// that user. Hinweise that block an approval cannot be closed.

/**
 * Keys one post may close or show again: "wieder anzeigen" sends every closed Hinweis of a box at
 * once, and a Nebenkostenabrechnung has a few, rarely dozens. The statements are chunked for D1.
 */
export const MAX_HINT_KEYS = 1000;

const KEY = /^[0-9a-f]{64}$/;

type HintSource = { message: string; blocking?: boolean; identity?: HintIdentity };

/** A Hinweis as the pages get it: with its key and whether the user closed it. */
export type Hint<T> = T & { key: string; dismissed: boolean };

/** Whether a posted key has the form of one: the hex SHA-256 of hintKey. */
export function isHintKey(value: unknown): value is string {
	return typeof value === 'string' && KEY.test(value);
}

/**
 * Keep the original text key for older frozen statements, Hausgeld and Steuer. Never look up
 * that key for a new finding: an old dismissal cannot tell two equal messages apart.
 */
export function hintKey(scope: string, hint: string | HintSource): Promise<string> {
	if (typeof hint !== 'string' && hint.identity) {
		return sha256Hex(JSON.stringify(['hint-v1', scope, hint.identity]));
	}
	const message = typeof hint === 'string' ? hint : hint.message;
	return sha256Hex(`${scope}\n${message}`);
}

/** Where the Hinweise of a Nebenkostenabrechnung stand: one year of a property, all versions. */
export function statementHintScope(propertyId: string, periodStart: string): string {
	return `abrechnung:${propertyId}:${periodStart}`;
}

/**
 * The Hinweise of one place with their keys, marked as the user closed them. Repeat findings
 * appear once, with a blocking version taking precedence.
 */
export async function withDismissals<T extends HintSource>(
	db: Database,
	userId: string,
	scope: string,
	hints: readonly T[]
): Promise<Hint<T>[]> {
	const keys = await Promise.all(hints.map((hint) => hintKey(scope, hint)));
	const byKey = new Map<string, T>();
	hints.forEach((hint, index) => {
		const key = keys[index];
		const known = byKey.get(key);
		if (!known || (hint.blocking && !known.blocking)) byKey.set(key, hint);
	});
	const keyed = [...byKey].map(([key, hint]) => ({ ...hint, key }));
	const closable = keyed.filter((hint) => !hint.blocking).map((hint) => hint.key);
	const rows = await selectInChunks(closable, (keys) =>
		db
			.select({ key: dismissedHints.key })
			.from(dismissedHints)
			.where(and(eq(dismissedHints.userId, userId), inArray(dismissedHints.key, keys)))
	);
	const closed = new Set(rows.map((row) => row.key));
	return keyed.map((hint) => ({ ...hint, dismissed: !hint.blocking && closed.has(hint.key) }));
}

/** Closes Hinweise for the user; closing one twice changes nothing. */
export async function dismissHints(
	db: Database,
	user: Pick<SessionUser, 'id' | 'accountId'>,
	keys: string[]
): Promise<void> {
	const rows = keys.map((key) => ({ accountId: user.accountId, userId: user.id, key }));
	await runBatch(
		db,
		chunk(rows, rowsPerStatement(dismissedHints)).map((group) =>
			db.insert(dismissedHints).values(group).onConflictDoNothing()
		)
	);
}

/** Shows closed Hinweise again for the user. */
export async function restoreHints(db: Database, userId: string, keys: string[]): Promise<void> {
	await runBatch(
		db,
		chunkIds(keys).map((group) =>
			db
				.delete(dismissedHints)
				.where(and(eq(dismissedHints.userId, userId), inArray(dismissedHints.key, group)))
		)
	);
}
