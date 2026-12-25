import { parseGermanDate } from '#lib/dates.ts';
import { readInvoiceText, type Facts } from '#lib/domain/invoice.ts';
import {
	regionLabels,
	normalize,
	type Mark,
	type Marks,
	type Target,
	type Regions,
	type Region
} from '#lib/domain/receipt-rules.ts';
import { formatCentsPlain, parseCents } from '#lib/money.ts';

export type Word = Mark & { text: string };
export type Template = {
	supplier: string;
	propertyId: string;
	description: string;
	regions: Regions;
};
export const targets = Object.keys(regionLabels) as Target[];
export function word(
	page: number,
	text: string,
	x: number,
	y: number,
	w: number,
	h: number,
	confidence?: number
): Word {
	const left = Math.max(0, Math.min(x, 1));
	const top = Math.max(0, Math.min(y, 1));
	return {
		page,
		text,
		x: left,
		y: top,
		w: Math.min(1 - left, w),
		h: Math.min(1 - top, h),
		confidence
	};
}
// Join labels and values on the same baseline even if the PDF lists whole columns first.
export function rows(words: Word[]) {
	const lines: Word[][] = [];
	for (const current of words
		.filter((w) => w.w > 0 && w.h > 0 && w.text.trim())
		.sort((a, b) => a.page - b.page || a.y + a.h / 2 - (b.y + b.h / 2))) {
		const line = lines.at(-1);
		const first = line?.[0];
		if (
			first &&
			line &&
			current.page === first.page &&
			Math.abs(current.y + current.h / 2 - (first.y + first.h / 2)) <
				Math.min(current.h, first.h) * 0.55
		)
			line.push(current);
		else lines.push([current]);
	}
	return lines.map((line) => line.sort((a, b) => a.x - b.x));
}
const join = (line: Word[]) => line.map((w) => w.text.trim()).join(' ');
export function inside(words: Word[], r: Region) {
	return rows(
		words.filter(
			(w) =>
				w.page === r.page &&
				w.x + w.w / 2 >= r.x &&
				w.x + w.w / 2 <= r.x + r.w &&
				w.y + w.h / 2 >= r.y &&
				w.y + w.h / 2 <= r.y + r.h
		)
	)
		.map(join)
		.join(' ');
}
export function readSelection(target: Target, raw: string) {
	const text = raw.replace(/\s+/g, ' ').trim();
	if (!text) return '';
	if (target === 'total') {
		if (/netto|zzgl|zahlbetrag|abschlag|restbetrag|gutschrift|USD|GBP|CHF/i.test(text)) return '';
		const amounts = text.match(/(?<![\d.,])-?(?:\d{1,3}(?:\.\d{3})+,\d\d|\d+[,.]\d\d)(?![\d.,])/g);
		const amount = amounts?.length === 1 ? parseCents(amounts[0]) : undefined;
		return amount !== undefined ? formatCentsPlain(amount) : '';
	}
	if (target === 'date' || target === 'start' || target === 'end') {
		const dates = text.match(/\d{1,2}\.\d{1,2}\.\d{4}|\d{4}-\d\d-\d\d/g);
		return dates?.length === 1 ? (parseGermanDate(dates[0]) ?? '') : '';
	}
	if (target === 'number')
		return readInvoiceText(text, 'Scan').number || (/^[\w./-]{1,100}$/.test(text) ? text : '');
	const cleaned = text.replace(
		/^(lieferant|aussteller|leistungsort|lieferadresse|beschreibung|leistung)\s*:\s*/i,
		''
	);
	return cleaned.length <= 200 ? cleaned : '';
}
function matches(key: Target, text: string, value: string) {
	if (key === 'total' || key === 'date' || key === 'start' || key === 'end')
		return readSelection(key, text) === value;
	return !!normalize(value) && normalize(text).includes(normalize(value));
}
function box(line: Word[]): Mark {
	const x = Math.min(...line.map((w) => w.x)),
		y = Math.min(...line.map((w) => w.y));
	const w = Math.max(...line.map((w) => w.x + w.w)) - x,
		h = Math.max(...line.map((w) => w.y + w.h)) - y;
	const scores = line.flatMap((w) => (w.confidence === undefined ? [] : [w.confidence]));
	return {
		x,
		y,
		w,
		h,
		page: line[0].page,
		...(scores.length ? { confidence: Math.min(...scores) } : {})
	};
}
export function fromLayout(
	fallback: string,
	source: 'PDF' | 'Scan',
	words: Word[],
	templates: Template[] = []
) {
	const lines = rows(words);
	const text = lines.map(join).join('\n');
	const f = readInvoiceText(fallback || text, source);
	if (lines.length) {
		const spatial = readInvoiceText(text, source);
		for (const key of targets) {
			if (
				!f[key] &&
				spatial[key] &&
				(key !== 'total' || !f.warnings.some((w) => /Summen|Gutschrift|Netto/i.test(w)))
			)
				f[key] = spatial[key];
		}
		if (
			(spatial.total && f.total && spatial.total !== f.total) ||
			(spatial.warnings.some((w) => /Mehrere Summen|Gutschrift/.test(w)) && f.total)
		) {
			f.total = '';
			f.warnings.push('Widersprüchliche Beträge. Bitte prüfe das Original.');
		}
	}
	const marks: Marks = {};
	for (const target of targets) {
		const val = f[target];
		if (!val) continue;
		const linesWithValue = lines.filter(
			(line) => line.some((w) => matches(target, w.text, val)) || matches(target, join(line), val)
		);
		const preferred = linesWithValue.find(
			(l) =>
				f.evidence.includes(join(l)) &&
				(target !== 'total' ||
					/brutto|gesamt|rechnungssumme|rechnungsbetrag|endsumme/i.test(join(l)))
		);
		const line = preferred ?? (linesWithValue.length === 1 ? linesWithValue[0] : undefined);
		if (!line) continue;
		const specific = line.filter((w) => matches(target, w.text, val));
		marks[target] = box(specific.length === 1 ? specific : line);
	}
	const possible = templates.filter(
		(t) =>
			normalize(t.supplier) === normalize(f.supplier) &&
			normalize(f.supplier) &&
			(!f.description || !t.description || normalize(t.description) === normalize(f.description))
	);
	if (possible.length === 1) useTemplate(f, possible[0], words, marks);
	if (Object.keys(marks).length) f.marks = marks;
	if (targets.some((k) => f[k]))
		f.warnings = f.warnings.filter((w) => !w.startsWith('Keine eindeutigen'));
	return f;
}
function useTemplate(f: Facts, template: Template, words: Word[], marks: Marks) {
	const names: string[] = [];
	for (const key of targets) {
		const region = template.regions[key];
		if (!region || f[key] || (key === 'total' && f.warnings.length)) continue;
		const raw = inside(words, region);
		const value = readSelection(key, raw);
		if (!value) continue;
		f[key] = value;
		marks[key] = region;
		if (f.evidence.length < 16) f.evidence.push(raw.slice(0, 200));
		names.push(regionLabels[key]);
	}
	if (names.length)
		f.warnings.push(
			'Aus markierten Bereichen übernommen. Bitte prüfen – ' + names.join(', ') + '.'
		);
}
