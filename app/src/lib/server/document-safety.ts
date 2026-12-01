import { getStorage, TRASH_DAYS, type Storage } from './storage';

// The hourly upkeep of the documents (routes/api/jobs): files deleted more than TRASH_DAYS ago
// leave the trash, and documents go to the backup bucket of app.mietkartei.de a batch at a time.

/**
 * How many documents one run copies at most: each takes two subrequests of the Worker, and an
 * hourly run catches up with a large backlog within a day.
 */
export const BACKUP_BATCH = 200;

/** Deletes the files that went to the trash more than TRASH_DAYS ago; returns how many. */
export async function purgeTrash(options?: { storage?: Storage; now?: Date }): Promise<number> {
	const storage = options?.storage ?? (await getStorage());
	const now = options?.now ?? new Date();
	return storage.purgeTrash(new Date(now.getTime() - TRASH_DAYS * 86_400_000));
}

/** Copies the next batch of documents into the backup bucket; 0 where there is none. */
export async function backUpDocuments(options?: {
	storage?: Storage;
	now?: Date;
}): Promise<number> {
	const storage = options?.storage ?? (await getStorage());
	return storage.backUp(options?.now ?? new Date(), BACKUP_BATCH);
}
