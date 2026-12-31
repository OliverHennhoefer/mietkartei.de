import { InputError, parseInput, schema } from '../api/input';

/** Maximum characters in a single tool result, including the paging instructions. */
export const RESULT_MAX = 40_000;

const pageFields = {
	path: { type: 'string', description: 'JSON Pointer within the result. Omit for the root.' },
	offset: { type: 'integer', minimum: 0, description: 'Start at this item, field or text offset.' }
} as const;

/** Only the chat consumes this parameter. Keep API filters and their offsets independent. */
export const resultPage = {
	type: 'object',
	description:
		'For a partial result only, repeat the read with the same filters and _truncated.next here.',
	properties: pageFields
};

type Page = { path?: string; offset?: number };
const PATH_MAX = 1024;

export function parsePage(raw: unknown): Page {
	const page = parseInput(raw, schema(pageFields)) as Page;
	if (
		page.path &&
		(!page.path.startsWith('/') || page.path.length > PATH_MAX || /~(?![01])/.test(page.path))
	)
		throw new InputError('Ungültiger Pfad in resultPage.');
	return page;
}

function section(value: unknown, path: string): unknown {
	for (const part of path.split('/').slice(1)) {
		const key = part.replaceAll('~1', '/').replaceAll('~0', '~');
		if (
			!value ||
			typeof value !== 'object' ||
			!Object.hasOwn(value, key) ||
			(Array.isArray(value) && key === 'length')
		)
			throw new InputError('Diesen Abschnitt gibt es im Ergebnis nicht.');
		value = (value as Record<string, unknown>)[key];
	}
	return value;
}

function childPath(path: string, key: string) {
	return path + '/' + key.replaceAll('~', '~0').replaceAll('/', '~1');
}

type Unit = 'items' | 'fields' | 'text' | 'json';

function metadata(path: string, offset: number, shown: number, total: number, unit: Unit) {
	const next = offset + shown;
	return {
		unit,
		offset,
		shown,
		total,
		next: next < total ? { ...(path && { path }), offset: next } : null,
		hint:
			next < total
				? 'Ergebnis gekürzt. Wiederhole die Leseabfrage mit denselben Filtern und next als resultPage.'
				: 'Letzter Abschnitt.'
	};
}

/** Fit complete rows or text including all JSON escaping and metadata. */
function fit(remaining: number, build: (size: number) => string): string | undefined {
	if (remaining > 0 && remaining <= RESULT_MAX) {
		const all = build(remaining);
		if (all.length <= RESULT_MAX) return all;
	}
	let lo = 1;
	let hi = Math.min(RESULT_MAX, remaining);
	let best: string | undefined;
	while (lo <= hi) {
		const mid = Math.floor((lo + hi) / 2);
		const candidate = build(mid);
		if (candidate.length <= RESULT_MAX) {
			best = candidate;
			lo = mid + 1;
		} else {
			hi = mid - 1;
		}
	}
	return best;
}

function checkOffset(offset: number, total: number) {
	if (offset >= total) throw new InputError('resultPage.offset liegt außerhalb des Ergebnisses.');
}

/** UTF-16 offsets, as in String.slice. Never split a surrogate pair across pages. */
function textPage(text: string, path: string, offset: number, unit: 'text' | 'json') {
	checkOffset(offset, text.length);
	const splitsPair = (end: number) => end > 0 && text.codePointAt(end - 1)! > 0xffff;
	if (splitsPair(offset)) throw new InputError('resultPage.offset liegt mitten in einem Zeichen.');
	return fit(text.length - offset, (size) => {
		const shown = splitsPair(offset + size) ? size - 1 : size;
		return JSON.stringify({
			text: text.slice(offset, offset + shown),
			_truncated: metadata(path, offset, shown, text.length, unit)
		});
	})!;
}

function stringify(value: unknown): string {
	return JSON.stringify(value) ?? 'null';
}

/**
 * A wide object or a single oversized row: retain small fields, give each large child its own
 * continuation. Paths select only data from a fresh, authorized read, never a stored response.
 */
function directory(
	value: Record<string, unknown> | unknown[],
	path: string,
	offset: number,
	full: string
) {
	const keys = Object.keys(value);
	// A key too long for a pointer would make the next page inaccessible. Page the exact JSON instead.
	if (keys.some((key) => childPath(path, key).length > PATH_MAX || key !== key.trim()))
		return textPage(full, path, offset, 'json');
	checkOffset(offset, keys.length);
	const parts: (readonly [string, unknown])[] = [];
	let size = 0;
	for (const key of keys.slice(offset)) {
		const item = (value as Record<string, unknown>)[key];
		let part: unknown = item;
		if (stringify(item).length > RESULT_MAX / 2) {
			const [total, unit] =
				typeof item === 'string'
					? ([item.length, 'text'] as const)
					: Array.isArray(item)
						? ([item.length, 'items'] as const)
						: ([Object.keys(item as object).length, 'fields'] as const);
			part = { _truncated: metadata(childPath(path, key), 0, 0, total, unit) };
		}
		parts.push([key, part] as const);
		size += stringify(part).length + key.length;
		if (size >= RESULT_MAX) break;
	}
	const array = Array.isArray(value);
	return fit(parts.length, (shown) => {
		const page = parts.slice(0, shown);
		return JSON.stringify({
			...(array ? { items: page.map(([, part]) => part) } : { fields: Object.fromEntries(page) }),
			_truncated: metadata(path, offset, shown, keys.length, array ? 'items' : 'fields')
		});
	})!;
}

/** Unchanged for small reads. Partial reads always contain a valid, independently usable JSON page. */
export function serializeResult(result: unknown, { path = '', offset = 0 }: Page = {}): string {
	const value = section(result, path);
	const full = stringify(value);
	if (!offset && full.length <= RESULT_MAX) return full;
	if (typeof value === 'string') return textPage(value, path, offset, 'text');
	if (!value || typeof value !== 'object')
		throw new InputError('Dieser Wert hat keine weiteren Seiten.');
	if (Array.isArray(value)) {
		if (Object.keys(value).some((key) => childPath(path, key).length > PATH_MAX))
			return textPage(full, path, offset, 'json');
		checkOffset(offset, value.length);
		const page = fit(value.length - offset, (shown) =>
			JSON.stringify({
				items: value.slice(offset, offset + shown),
				_truncated: metadata(path, offset, shown, value.length, 'items')
			})
		);
		return page ?? directory(value, path, offset, full);
	}
	const record = value as Record<string, unknown>;
	// Keep the familiar envelope and its totals when a single list dominates a report.
	if (!offset && !Object.hasOwn(record, '_truncated')) {
		const field = Object.keys(record)
			.filter((key) => Array.isArray(record[key]))
			.sort((a, b) => (record[b] as unknown[]).length - (record[a] as unknown[]).length)[0];
		if (field && field === field.trim() && childPath(path, field).length <= PATH_MAX) {
			const list = record[field] as unknown[];
			const page = fit(list.length, (shown) =>
				JSON.stringify({
					...record,
					[field]: list.slice(0, shown),
					_truncated: { field, ...metadata(childPath(path, field), 0, shown, list.length, 'items') }
				})
			);
			if (page) return page;
		}
	}
	return directory(record, path, offset, full);
}
