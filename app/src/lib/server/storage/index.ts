// Where uploaded documents are kept: a directory on the node target, an R2 bucket on cloudflare.
// Keys are `<accountId>/<documentId>` so an account's files can never be addressed by another.

export interface Storage {
	put(key: string, body: Uint8Array | ReadableStream, contentType: string): Promise<void>;
	/** Undefined when the key does not exist. */
	get(
		key: string
	): Promise<{ body: ReadableStream; contentType: string; size: number } | undefined>;
	/** Missing keys are fine. */
	delete(key: string): Promise<void>;
	/**
	 * Deletes every object whose key starts with `prefix`, which ends in `/` (see accountPrefix).
	 * Account deletion uses it: it finds what was stored, not only what the rows knew of. The copies
	 * in the backup bucket go as well, so a deleted account leaves no documents behind.
	 */
	deletePrefix(prefix: string): Promise<void>;
	/**
	 * Moves the object to the trash (trashKey) instead of deleting it, so a document deleted by
	 * mistake, or one a database restore brings back, still has its file for TRASH_DAYS. Missing
	 * keys are fine.
	 */
	discard(key: string): Promise<void>;
	/** Deletes what went to the trash before `before`; returns how many files. */
	purgeTrash(before: Date): Promise<number>;
	/**
	 * Copies documents the backup bucket lacks, or has an aging copy of, into it, at most `limit`
	 * per call; returns how many. Only the hosted app has a backup bucket, elsewhere this is 0.
	 */
	backUp(now: Date, limit: number): Promise<number>;
}

/** How long a deleted document's file stays in the trash: as long as D1 Time Travel reaches. */
export const TRASH_DAYS = 30;

/** Where discarded files go: `trash/<accountId>/<documentId>`. */
export const TRASH_PREFIX = 'trash/';

export function trashKey(key: string): string {
	return `${TRASH_PREFIX}${key}`;
}

/** The start of every key of the account in the trash. */
export function trashPrefix(accountId: string): string {
	return `${TRASH_PREFIX}${accountId}/`;
}

/**
 * The backup bucket keeps each copy BACKUP_DAYS (its lifecycle rule, set by the deploy job), and
 * backUp copies a living document again after BACKUP_REFRESH_DAYS. A deleted document therefore
 * leaves the backup at most 12 weeks after it was deleted, like the weekly copies of the database.
 */
export const BACKUP_DAYS = 84;
export const BACKUP_REFRESH_DAYS = 70;

let storage: Promise<Storage> | undefined;

export function getStorage(): Promise<Storage> {
	storage ??= (async () => {
		if (__DEPLOY_TARGET__ === 'cloudflare') {
			const { openR2 } = await import('./r2');
			return openR2();
		}
		const { openFileStorage } = await import('./fs');
		return openFileStorage();
	})();
	return storage;
}

export function storageKey(accountId: string, documentId: string): string {
	return `${accountId}/${documentId}`;
}

/** The start of every key of the account. */
export function accountPrefix(accountId: string): string {
	return `${accountId}/`;
}
