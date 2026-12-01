import { createReadStream } from 'node:fs';
import {
	mkdir,
	readdir,
	readFile,
	rename,
	rm,
	rmdir,
	stat,
	utimes,
	writeFile
} from 'node:fs/promises';
import { dirname, join, normalize, resolve } from 'node:path';
import { Readable } from 'node:stream';
import { DATABASE_PATH, DATA_DIR } from '$app/env/private';
import { TRASH_PREFIX, trashKey, type Storage } from './index';

/** DATA_DIR, or a `documents` directory next to the database file. */
export function documentsDirectory(): string {
	return DATA_DIR || join(dirname(DATABASE_PATH), 'documents');
}

/** Documents as files below DATA_DIR, with the content type kept next to each file. */
export function openFileStorage(root = documentsDirectory()): Storage {
	function path(key: string): string {
		const safe = normalize(key);
		if (safe.startsWith('..') || safe.includes('\0'))
			throw new Error(`Invalid storage key: ${key}`);
		return join(root, safe);
	}

	return {
		async put(key, body, contentType) {
			const file = path(key);
			await mkdir(dirname(file), { recursive: true });
			const bytes =
				body instanceof Uint8Array ? body : new Uint8Array(await new Response(body).arrayBuffer());
			await writeFile(file, bytes);
			await writeFile(`${file}.type`, contentType);
		},
		async get(key) {
			const file = path(key);
			let size: number;
			try {
				size = (await stat(file)).size;
			} catch (error) {
				// Only a file that is not there is missing; any other failure is not "no document".
				if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
				throw error;
			}
			const contentType = await readType(`${file}.type`);
			const body = Readable.toWeb(createReadStream(file)) as ReadableStream;
			return { body, contentType, size };
		},
		async delete(key) {
			const file = path(key);
			await rm(file, { force: true });
			await rm(`${file}.type`, { force: true });
			// The account's directory goes with its last file; a non-empty one stays.
			const directory = dirname(file);
			if (directory !== root) await rmdir(directory).catch(() => undefined);
		},
		async deletePrefix(prefix) {
			// A prefix is a directory of keys, so the directory goes with everything in it.
			if (!prefix.endsWith('/')) throw new Error(`Invalid storage prefix: ${prefix}`);
			const directory = path(prefix);
			if (resolve(directory) === resolve(root))
				throw new Error(`Invalid storage prefix: ${prefix}`);
			await rm(directory, { recursive: true, force: true });
		},
		async discard(key) {
			const file = path(key);
			const target = path(trashKey(key));
			await mkdir(dirname(target), { recursive: true });
			try {
				await rename(file, target);
			} catch (error) {
				if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
				throw error;
			}
			await rename(`${file}.type`, `${target}.type`).catch(() => undefined);
			// A rename keeps the time of the upload; the trash counts from the deletion.
			const now = new Date();
			await utimes(target, now, now);
			const directory = dirname(file);
			if (directory !== root) await rmdir(directory).catch(() => undefined);
		},
		async purgeTrash(before) {
			const trash = path(TRASH_PREFIX);
			let entries: string[];
			try {
				entries = (await readdir(trash, { recursive: true })) as string[];
			} catch (error) {
				if ((error as NodeJS.ErrnoException).code === 'ENOENT') return 0;
				throw error;
			}
			let purged = 0;
			for (const entry of entries) {
				if (entry.endsWith('.type')) continue;
				const file = join(trash, entry);
				const info = await stat(file).catch(() => undefined);
				if (!info?.isFile() || info.mtime >= before) continue;
				await rm(file, { force: true });
				await rm(`${file}.type`, { force: true });
				await rmdir(dirname(file)).catch(() => undefined);
				purged++;
			}
			return purged;
		},
		async backUp() {
			// A Docker installation backs up its data directory as a whole (SELF_HOSTING.md).
			return 0;
		}
	};
}

async function readType(file: string): Promise<string> {
	try {
		return (await readFile(file, 'utf8')).trim() || 'application/octet-stream';
	} catch {
		return 'application/octet-stream';
	}
}
