import { env } from 'cloudflare:workers';
import type { R2Bucket } from '@cloudflare/workers-types';
import { BACKUP_REFRESH_DAYS, TRASH_PREFIX, trashKey, type Storage } from './index';

/**
 * Documents in the R2 bucket bound as DOCUMENTS in wrangler.jsonc, backed up into the one bound
 * as DOCUMENT_BACKUP where there is one (app.mietkartei.de only).
 */
export function openR2(): Storage {
	const bucket = env.DOCUMENTS;
	if (!bucket) throw new Error('The R2 binding "DOCUMENTS" is not configured in wrangler.jsonc');
	return {
		async put(key, body, contentType) {
			await bucket.put(key, body as unknown as Parameters<typeof bucket.put>[1], {
				httpMetadata: { contentType }
			});
		},
		async get(key) {
			const object = await bucket.get(key);
			if (!object) return undefined;
			return {
				body: object.body as unknown as ReadableStream,
				contentType: object.httpMetadata?.contentType || 'application/octet-stream',
				size: object.size
			};
		},
		async delete(key) {
			await bucket.delete(key);
		},
		async deletePrefix(prefix) {
			await deleteAll(bucket, prefix);
			if (env.DOCUMENT_BACKUP) await deleteAll(env.DOCUMENT_BACKUP, prefix);
		},
		async discard(key) {
			// R2 cannot rename: a copy under the trash key, then the original goes.
			const object = await bucket.get(key);
			if (!object) return;
			await bucket.put(trashKey(key), object.body, { httpMetadata: object.httpMetadata });
			await bucket.delete(key);
		},
		async purgeTrash(before) {
			let purged = 0;
			for (const page of await pages(bucket, TRASH_PREFIX)) {
				const old = page.filter((object) => object.uploaded < before).map((object) => object.key);
				if (old.length > 0) await bucket.delete(old);
				purged += old.length;
			}
			return purged;
		},
		async backUp(now, limit) {
			const backup = env.DOCUMENT_BACKUP;
			if (!backup) return 0;
			const copies = new Map(
				(await pages(backup, '')).flat().map((object) => [object.key, object])
			);
			const refresh = new Date(now.getTime() - BACKUP_REFRESH_DAYS * 86_400_000);
			const due = (await pages(bucket, ''))
				.flat()
				.filter((object) => !object.key.startsWith(TRASH_PREFIX))
				.filter((object) => {
					const copy = copies.get(object.key);
					return (
						!copy ||
						copy.size !== object.size ||
						copy.uploaded < refresh ||
						copy.uploaded < object.uploaded
					);
				})
				.slice(0, limit);
			let copied = 0;
			for (const { key } of due) {
				const object = await bucket.get(key);
				if (!object) continue; // deleted since the listing
				await backup.put(key, object.body, { httpMetadata: object.httpMetadata });
				copied++;
			}
			return copied;
		}
	};
}

/**
 * One list and one bulk delete per 1000 objects, not a call per object: each call is a
 * subrequest. Every round lists from the start again, as the last one removed its page.
 */
async function deleteAll(bucket: R2Bucket, prefix: string) {
	for (;;) {
		const listed = await bucket.list({ prefix, limit: 1000 });
		if (listed.objects.length > 0) await bucket.delete(listed.objects.map((o) => o.key));
		if (!listed.truncated) return;
	}
}

type Listed = { key: string; size: number; uploaded: Date };

/** Every object under the prefix, in the pages of 1000 R2 lists them in. */
async function pages(bucket: R2Bucket, prefix: string): Promise<Listed[][]> {
	const result: Listed[][] = [];
	let cursor: string | undefined;
	do {
		const listed = await bucket.list({ prefix, limit: 1000, cursor });
		result.push(listed.objects);
		cursor = listed.truncated ? listed.cursor : undefined;
	} while (cursor);
	return result;
}
