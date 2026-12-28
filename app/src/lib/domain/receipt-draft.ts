import { formatCentsPlain, parseAmount, type AmountInput } from '../money';
import { emptyFacts, sources, type Facts } from './invoice';

export type Fields = {
	supplier: string;
	number: string;
	invoiceDate: string;
	periodStart: string;
	periodEnd: string;
	total: string;
	propertyId: string;
	description: string;
	categoryId: string;
	allocationKeyId: string;
	billingCircleId: string;
	allocable: boolean;
};

export type Draft = {
	revision: string;
	facts: Facts;
	fields: Fields;
	hints: string[];
};

export function normalize(value: string) {
	return value.toLocaleLowerCase('de-DE').replace(/[^\p{L}\d]/gu, '');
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
		description: f.description,
		categoryId: '',
		allocationKeyId: '',
		billingCircleId: '',
		allocable: false
	};
}

export function invoiceKey(fields: Pick<Fields, 'supplier' | 'number'>) {
	const supplier = normalize(fields.supplier);
	const number = normalize(fields.number);
	return supplier && number ? JSON.stringify([supplier, number]) : null;
}

// Drafts are shared by users who may enter cents with or without a decimal comma.
export function canonicalAmounts(fields: Fields, style: AmountInput): Fields {
	const amount = parseAmount(fields.total, style);
	return {
		...fields,
		total: amount === undefined ? fields.total : formatCentsPlain(amount)
	};
}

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
	if (!record(value) || typeof value.allocable !== 'boolean') return;
	const fields = readStrings(
		value,
		[
			'supplier',
			'number',
			'invoiceDate',
			'periodStart',
			'periodEnd',
			'total',
			'propertyId',
			'description',
			'categoryId',
			'allocationKeyId',
			'billingCircleId'
		],
		200
	);
	if (!fields || fields.number.length > 100) return;
	return { ...fields, allocable: value.allocable };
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
	return {
		...values,
		source,
		evidence: value.evidence,
		warnings: value.warnings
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

export type CategoryOption = {
	id: string;
	allocationKeyId: string | null;
	billingCircleId: string | null;
	allocable: boolean;
};

export type KeyOption = { id: string; propertyId: string | null };
export type CircleOption = { id: string; propertyId: string };

function keyApplies(keys: KeyOption[], keyId: string | null | undefined, propertyId: string) {
	if (!keyId) return false;
	return keys.some((k) => k.id === keyId && (!k.propertyId || k.propertyId === propertyId));
}

function circleApplies(
	circles: CircleOption[],
	circleId: string | null | undefined,
	propertyId: string
) {
	if (!circleId) return false;
	return circles.some((c) => c.id === circleId && c.propertyId === propertyId);
}

/** Applies a category's defaults filtered to the currently selected property (like getCategoryForProperty). */
export function applyCategorySelection(
	fields: Fields,
	categoryId: string,
	options: { categories: CategoryOption[]; keys: KeyOption[]; circles: CircleOption[] }
): Fields {
	const next: Fields = { ...fields, categoryId };
	const category = options.categories.find((c) => c.id === categoryId);
	if (!category) return next;
	if (keyApplies(options.keys, category.allocationKeyId, next.propertyId)) {
		next.allocationKeyId = category.allocationKeyId!;
	} else if (!keyApplies(options.keys, next.allocationKeyId, next.propertyId)) {
		next.allocationKeyId = '';
	}
	next.billingCircleId = circleApplies(options.circles, category.billingCircleId, next.propertyId)
		? category.billingCircleId!
		: '';
	next.allocable = category.allocable;
	return next;
}

/** Updates propertyId, clears defaults bound to another property, and fills matching category defaults. */
export function applyPropertySelection(
	fields: Fields,
	propertyId: string,
	options: { categories: CategoryOption[]; keys: KeyOption[]; circles: CircleOption[] }
): Fields {
	const next: Fields = { ...fields, propertyId };
	if (!keyApplies(options.keys, next.allocationKeyId, propertyId)) {
		next.allocationKeyId = '';
	}
	if (!circleApplies(options.circles, next.billingCircleId, propertyId)) {
		next.billingCircleId = '';
	}
	const category = options.categories.find((c) => c.id === next.categoryId);
	if (category) {
		if (!next.allocationKeyId && keyApplies(options.keys, category.allocationKeyId, propertyId)) {
			next.allocationKeyId = category.allocationKeyId!;
		}
		if (
			!next.billingCircleId &&
			circleApplies(options.circles, category.billingCircleId, propertyId)
		) {
			next.billingCircleId = category.billingCircleId!;
		}
	}
	return next;
}
