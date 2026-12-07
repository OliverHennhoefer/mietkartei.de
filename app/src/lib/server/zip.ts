import { Zip, ZipPassThrough } from 'fflate';

/**
 * Replaces characters file systems mind (control characters, path separators, Windows' reserved
 * characters) with underscores, falling back to `fallback` when nothing remains.
 */
export function sanitizeFilename(name: string, fallback: string): string {
	return (
		Array.from(name, (char) =>
			char.charCodeAt(0) < 32 || '\\/:*?"<>|'.includes(char) ? '_' : char
		)
			.join('')
			.trim() || fallback
	);
}

export type ZipStreamHandle = {
	readonly zip: Zip;
	/** Starts streaming a stored (uncompressed) entry chunk by chunk on subsequent pulls. */
	stream(path: string, body: ReadableStream<Uint8Array>): void;
};

/**
 * Builds a `ReadableStream` of a ZIP archive pumped lazily on demand (`highWaterMark: 0`), so
 * large archives stay within Worker memory. `build` returns the `step` callback that adds the next
 * entry (or calls `zip.end()`) whenever no streamed entry is currently draining, and an optional
 * `cancel` hook for extra resources.
 */
export function createZipStream(
	build: (handle: ZipStreamHandle) => {
		step: () => Promise<void>;
		cancel?: (reason: unknown) => Promise<void>;
	}
): ReadableStream<Uint8Array> {
	const pending: Uint8Array[] = [];
	let finished = false;
	let failure: Error | undefined;
	const zip = new Zip((error, piece, final) => {
		if (error) failure = error;
		else pending.push(piece);
		if (final) finished = true;
	});
	let current:
		{ file: ZipPassThrough; reader: ReadableStreamDefaultReader<Uint8Array> } | undefined;

	const { step, cancel } = build({
		zip,
		stream(path, body) {
			const file = new ZipPassThrough(path);
			zip.add(file);
			current = { file, reader: body.getReader() };
		}
	});

	async function pump(): Promise<void> {
		if (current) {
			const { done, value } = await current.reader.read();
			if (done) {
				current.file.push(new Uint8Array(0), true);
				current = undefined;
			} else {
				current.file.push(value);
			}
			return;
		}
		await step();
	}

	return new ReadableStream<Uint8Array>(
		{
			async pull(controller) {
				try {
					while (pending.length === 0 && !finished && !failure) await pump();
				} catch (error) {
					await current?.reader.cancel(error).catch(() => undefined);
					current = undefined;
					await cancel?.(error).catch(() => undefined);
					zip.terminate();
					controller.error(error);
					return;
				}
				if (failure) {
					await current?.reader.cancel(failure).catch(() => undefined);
					current = undefined;
					await cancel?.(failure).catch(() => undefined);
					controller.error(failure);
					return;
				}
				for (const piece of pending.splice(0)) controller.enqueue(piece);
				if (finished) controller.close();
			},
			async cancel(reason) {
				await cancel?.(reason);
				await current?.reader.cancel(reason);
				current = undefined;
				zip.terminate();
			}
		},
		// No read ahead: pull runs only when the reader asks.
		{ highWaterMark: 0 }
	);
}
