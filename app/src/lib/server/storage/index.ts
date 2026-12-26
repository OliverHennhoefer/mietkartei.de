// Where uploaded documents are kept: a directory on the node target, an R2 bucket on cloudflare.
// Keys are `<accountId>/<documentId>` so an account's files can never be addressed by another.

export interface Storage {
	put(key: string, body: Uint8Array | ReadableStream, contentType: string): Promise<void>;
	/** Undefined when the key does not exist. */
	get(
		key: string
	): Promise<{ body: ReadableStream; contentType: string; size: number } | undefined>;
	/** Whether an object is stored under `key`, without reading its bytes. */
	exists?(key: string): Promise<boolean>;
	/** Missing keys are fine. */
	delete(key: string): Promise<void>;
	/**
	 * Deletes every object whose key starts with `prefix`, which ends in `/` (see accountPrefix).
	 * Account deletion uses it: it finds what was stored, not only what the rows knew of. The copies
	 * in the backup bucket go as well, so a deleted account leaves no documents behind.
	 */
	deletePrefix(prefix: string): Promise<void>;
	/** Deletes these keys, many per call where the storage allows; missing keys are fine. */
	deleteMany(keys: string[]): Promise<void>;
	/**
	 * Deletes what went to `trash/` before `before`; returns how many files. Version 0.4.0 moved
	 * the files of deleted documents there; since then they stay where they are and
	 * discarded_files counts their time. Needed until the last of those has expired.
	 */
	purgeTrash(before: Date): Promise<number>;
	/**
	 * Copies the file under `key` into the backup bucket and returns its size, or undefined when
	 * there is no such file. Only the hosted app has a backup bucket; elsewhere this is missing.
	 */
	backUp?: (key: string) => Promise<number | undefined>;
}

/**
 * How long the file of a deleted document stays (discarded_files): as long as D1 Time Travel
 * reaches, so a database restore finds the files of the documents it brings back.
 */
export const TRASH_DAYS = 30;

/** Where version 0.4.0 moved the files of deleted documents: `trash/<accountId>/<documentId>`. */
export const TRASH_PREFIX = 'trash/';

/** The start of every key of the account in that trash. */
export function trashPrefix(accountId: string): string {
	return `${TRASH_PREFIX}${accountId}/`;
}

/**
 * The backup bucket keeps each copy BACKUP_DAYS (its lifecycle rule, set by the deploy job), and
 * the hourly job copies a living document again after BACKUP_REFRESH_DAYS (document_backups). A deleted document therefore
 * leaves the backup at most 12 weeks after it was deleted, like the weekly copies of the database.
 */
export const BACKUP_DAYS = 84;
export const BACKUP_REFRESH_DAYS = 70;

let storage: Promise<Storage> | undefined;

export function getStorage(): Promise<Storage> {
	if (!storage) {
		const pending = (async () => {
			if (__DEPLOY_TARGET__ === 'cloudflare') {
				const { openR2 } = await import('./r2');
				return openR2();
			}
			const { openFileStorage } = await import('./fs');
			return openFileStorage();
		})();
		storage = pending;
		pending.catch(() => {
			if (storage === pending) storage = undefined;
		});
	}
	return storage;
}

export function storageKey(accountId: string, documentId: string): string {
	return `${accountId}/${documentId}`;
}

/** Check a receipt before referencing its file in a report or DATEV booking. */
export async function hasStoredObject(storage: Storage, key: string): Promise<boolean> {
	if (storage.exists) return storage.exists(key);
	const object = await storage.get(key);
	if (!object) return false;
	await object.body.cancel();
	return true;
}

/** The start of every key of the account. */
export function accountPrefix(accountId: string): string {
	return `${accountId}/`;
}
