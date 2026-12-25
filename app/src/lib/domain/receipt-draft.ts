import { parseAmount, formatCentsPlain, parseCents, type AmountInput } from '../money';
import { normalize, readRegions, type Regions } from './receipt-rules';
import { emptyFacts, sources, type Facts } from './invoice';

export type Position = {
	itemId?: string;
	description: string;
	amount: string;
	categoryId: string;
	allocationKeyId: string;
	billingCircleId: string;
	allocable: boolean;
};
export type Fields = {
	supplier: string;
	number: string;
	invoiceDate: string;
	periodStart: string;
	periodEnd: string;
	total: string;
	propertyId: string;
	positions: Position[];
};
export type Draft = {
	regions?: Regions;
	revision: string;
	facts: Facts;
	fields: Fields;
	hints: string[];
};
export function blankPosition(): Position {
	return {
		description: '',
		amount: '',
		categoryId: '',
		allocationKeyId: '',
		billingCircleId: '',
		allocable: false
	};
}
export function initialFields(f: Facts): Fields {
	return {
		supplier: f.supplier,
		number: f.number,
		invoiceDate: f.date,
		periodStart: f.start,
		periodEnd: f.end,
		total: f.total,
		propertyId: '',
		positions: [{ ...blankPosition(), description: f.description, amount: f.total }]
	};
}
export function invoiceKey(fields: Pick<Fields, 'supplier' | 'number'>) {
	const supplier = normalize(fields.supplier);
	const number = normalize(fields.number);
	return supplier && number ? JSON.stringify([supplier, number]) : null;
}
export { normalize } from './receipt-rules';
// Drafts are shared by users who may enter cents with or without a decimal comma.
export function canonicalAmounts(fields: Fields, style: AmountInput): Fields {
	const canonical = (s: string) => {
		const amount = parseAmount(s, style);
		return amount === undefined ? s : formatCentsPlain(amount);
	};
	return {
		...fields,
		total: canonical(fields.total),
		positions: fields.positions.map((p) => ({ ...p, amount: canonical(p.amount) }))
	};
}
export function difference(fields: Fields) {
	const total = parseCents(fields.total);
	if (total === undefined) return;
	let sum = 0;
	for (const p of fields.positions) {
		const amount = parseCents(p.amount);
		if (amount === undefined) return;
		sum += amount;
	}
	return total - sum;
}
export const MAX_POSITIONS = 10;
function record(value: unknown): value is Record<string, unknown> {
	return !!value && typeof value === 'object' && !Array.isArray(value);
}
function strings(value: unknown, max: number): value is string[] {
	return (
		Array.isArray(value) &&
		value.length <= 16 &&
		value.every((s) => typeof s === 'string' && s.length <= max)
	);
}
function readStrings<T extends string>(raw: Record<string, unknown>, keys: T[], limit: number) {
	const result = {} as Record<T, string>;
	for (const key of keys) {
		const s = raw[key];
		if (typeof s !== 'string' || s.length > limit) return;
		result[key] = s.trim();
	}
	return result;
}
// All client supplied fields, including suggestions, are untrusted. Keep unknown fields out of storage.
export function readFields(value: unknown): Fields | undefined {
	if (
		!record(value) ||
		!Array.isArray(value.positions) ||
		!value.positions.length ||
		value.positions.length > MAX_POSITIONS
	)
		return;
	const header = readStrings(
		value,
		['supplier', 'number', 'invoiceDate', 'periodStart', 'periodEnd', 'total', 'propertyId'],
		200
	);
	if (!header || header.number.length > 100) return;
	const positions: Position[] = [];
	for (const raw of value.positions) {
		if (!record(raw) || typeof raw.allocable !== 'boolean') return;
		const p = readStrings(
			raw,
			['description', 'amount', 'categoryId', 'allocationKeyId', 'billingCircleId'],
			200
		);
		if (!p) return;
		if (raw.itemId !== undefined && (typeof raw.itemId !== 'string' || raw.itemId.length > 100))
			return;
		positions.push({
			...p,
			allocable: raw.allocable,
			...(raw.itemId ? { itemId: raw.itemId } : {})
		});
	}
	if (positions.length === 1) positions[0].amount = header.total;
	return { ...header, positions };
}
export function readSuggestion(value: unknown): Facts {
	const blank = emptyFacts();
	if (!record(value) || !strings(value.evidence, 200) || !strings(value.warnings, 250))
		return blank;
	const values = readStrings(
		value,
		['supplier', 'number', 'date', 'start', 'end', 'total', 'description', 'address'],
		300
	);
	const source = sources.find((s) => s === value.source);
	if (
		!values ||
		!source ||
		values.number.length > 100 ||
		values.supplier.length > 200 ||
		values.description.length > 200
	)
		return blank;
	const marks = readRegions(value.marks, true);
	return {
		...values,
		source,
		...(marks ? { marks } : {}),
		evidence: value.evidence,
		warnings: value.warnings,
		identity: ''
	};
}

// Backups may be edited outside the app. Validate nested fields before importing a draft.
export function validDraft(raw: string): boolean {
	if (raw.length > 64000) return false;
	try {
		const d: unknown = JSON.parse(raw);
		if (
			!record(d) ||
			!record(d.facts) ||
			!strings(d.hints, 250) ||
			typeof d.revision !== 'string' ||
			!d.revision ||
			d.revision.length > 64
		)
			return false;
		const f = d.facts;
		return (
			!!readFields(d.fields) &&
			(d.regions === undefined || !!readRegions(d.regions)) &&
			(f.marks === undefined || !!readRegions(f.marks, true)) &&
			typeof f.identity === 'string' &&
			(!f.identity || /^[a-f0-9]{64}$/.test(f.identity)) &&
			!!readStrings(
				f,
				['supplier', 'number', 'date', 'start', 'end', 'total', 'description', 'address'],
				300
			) &&
			sources.some((s) => s === f.source) &&
			strings(f.evidence, 200) &&
			strings(f.warnings, 250)
		);
	} catch {
		return false;
	}
}
const categories: [number, RegExp][] = [
	[1, /grundsteuer/i],
	[2, /wasserversorgung|trinkwasser|frischwasser/i],
	[3, /abwasser|entwässerung|schmutzwasser/i],
	[4, /heizöl|erdgas|heizung|fernwärme/i],
	[5, /warmwasser/i],
	[7, /aufzug|fahrstuhl/i],
	[8, /müll|abfall|straßenreinigung/i],
	[9, /gebäudereinigung|treppenhausreinigung/i],
	[10, /gartenpflege|grünpflege/i],
	[11, /beleuchtung|allgemeinstrom|hausstrom/i],
	[12, /schornstein/i],
	[13, /gebäudeversicherung|haftpflicht/i],
	[14, /hausmeister|hauswart/i]
];
export function suggestedCategory(text: string) {
	const matches = categories.filter(([, pattern]) => pattern.test(text));
	return matches.length === 1 ? matches[0][0] : undefined;
}
