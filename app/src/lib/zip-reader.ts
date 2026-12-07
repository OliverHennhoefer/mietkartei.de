import { Unzip, UnzipInflate, type UnzipFile } from 'fflate';

// Reads a ZIP (the export) as a stream in the browser, one file at a time, so an archive of
// many documents is never held whole. Folders are skipped.

/** Local file header of a ZIP archive: `PK\x03\x04`. */
export function isZip(bytes: Uint8Array): boolean {
	return bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04;
}

export function concatBytes(
	parts: Uint8Array[],
	total = parts.reduce((size, part) => size + part.byteLength, 0)
): Uint8Array<ArrayBuffer> {
	const bytes = new Uint8Array(total);
	let offset = 0;
	for (const part of parts) {
		bytes.set(part, offset);
		offset += part.byteLength;
	}
	return bytes;
}

export type UnpackZipResult =
	| { ok: true; files: Record<string, Uint8Array<ArrayBuffer>> }
	| { ok: false; reason: 'invalid' | 'too-large' };

/**
 * Unpacks selected entries from a ZIP buffer in 64 KiB chunks while enforcing actual inflated byte
 * limits (per entry and across the archive), so a forged header cannot expand into Worker memory.
 */
export function unpackZip(
	bytes: Uint8Array,
	options: {
		filter?: (name: string) => boolean;
		maxPartBytes?: number;
		maxTotalBytes: number;
	}
): UnpackZipResult {
	if (!isZip(bytes)) return { ok: false, reason: 'invalid' };
	const files: Record<string, Uint8Array<ArrayBuffer>> = {};
	let totalBytes = 0;
	let failure: 'invalid' | 'too-large' | undefined;
	const unzip = new Unzip((entry: UnzipFile) => {
		if (failure) return;
		if (options.filter && !options.filter(entry.name)) return;
		const chunks: Uint8Array[] = [];
		let partBytes = 0;
		entry.ondata = (error, chunk, final) => {
			if (failure) return;
			if (error) {
				failure = 'invalid';
				return;
			}
			partBytes += chunk.byteLength;
			totalBytes += chunk.byteLength;
			if (
				(options.maxPartBytes !== undefined && partBytes > options.maxPartBytes) ||
				totalBytes > options.maxTotalBytes
			) {
				failure = 'too-large';
				entry.terminate();
				return;
			}
			chunks.push(chunk);
			if (final) files[entry.name] = concatBytes(chunks, partBytes);
		};
		entry.start();
	});
	unzip.register(UnzipInflate);
	try {
		const step = 65_536;
		for (let offset = 0; offset < bytes.length; offset += step) {
			const end = Math.min(offset + step, bytes.length);
			unzip.push(bytes.subarray(offset, end), end === bytes.length);
			if (failure) return { ok: false, reason: failure };
		}
	} catch {
		return { ok: false, reason: 'invalid' };
	}
	return { ok: true, files };
}

/**
 * Calls `onFile` with each file of the archive in the order of the archive, and waits for it
 * before reading on. Throws when a file cannot be unpacked; what is not a ZIP at all yields no
 * files.
 */
export async function readZip(
	stream: ReadableStream<Uint8Array>,
	onFile: (path: string, bytes: Uint8Array<ArrayBuffer>) => Promise<void>
): Promise<void> {
	const ready: { path: string; bytes: Uint8Array<ArrayBuffer> }[] = [];
	let broken: Error | undefined;
	const unzip = new Unzip((entry: UnzipFile) => {
		if (entry.name.endsWith('/')) return;
		const parts: Uint8Array[] = [];
		entry.ondata = (error, chunk, final) => {
			if (error) {
				broken = error;
				return;
			}
			parts.push(chunk);
			if (final) ready.push({ path: entry.name, bytes: concatBytes(parts) });
		};
		entry.start();
	});
	unzip.register(UnzipInflate);

	const reader = stream.getReader();
	for (;;) {
		const { done, value } = await reader.read();
		unzip.push(value ?? new Uint8Array(0), done);
		if (broken) {
			await reader.cancel();
			throw broken;
		}
		for (const { path, bytes } of ready.splice(0)) await onFile(path, bytes);
		if (done) return;
	}
}
