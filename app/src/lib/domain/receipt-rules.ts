import { type Position } from './receipt-draft';

export type Allocation = Pick<Position, 'categoryId' | 'allocationKeyId' | 'allocable'> & {
	billingCircleId: string | null;
};
export type Policy = { paused: boolean; allocation: Allocation };
export const regionLabels = {
	supplier: 'Lieferant',
	number: 'Rechnungsnummer',
	date: 'Rechnungsdatum',
	start: 'Leistung von',
	end: 'Leistung bis',
	total: 'Bruttobetrag',
	description: 'Beschreibung',
	address: 'Leistungsort'
};
export type Target = keyof typeof regionLabels;
export type Region = { page: number; x: number; y: number; w: number; h: number };
export type Regions = Partial<Record<Target, Region>>;
export type Mark = Region & { confidence?: number };
export type Marks = Partial<Record<Target, Mark>>;

export function readRegions(data: unknown, confidence = false): Marks | undefined {
	if (!data || typeof data !== 'object' || Array.isArray(data)) return;
	const result: Marks = {};
	for (const [key, r] of Object.entries(data)) {
		if (!Object.hasOwn(regionLabels, key) || !r || typeof r !== 'object') return;
		const { page, x, y, w, h } = r;
		if (
			!Number.isInteger(page) ||
			page < 1 ||
			page > 15 ||
			![x, y, w, h].every(Number.isFinite) ||
			x < 0 ||
			y < 0 ||
			w <= 0 ||
			h <= 0 ||
			x + w > 1.00001 ||
			y + h > 1.00001
		)
			return;
		result[key as Target] = {
			page,
			x,
			y,
			w,
			h,
			...(confidence && Number.isFinite(r.confidence) && r.confidence >= 0 && r.confidence <= 100
				? { confidence: r.confidence }
				: {})
		};
	}
	return result;
}
export function regionsFrom(raw: string | null): Regions | undefined {
	if (raw && raw.length <= 4000)
		try {
			return readRegions(JSON.parse(raw));
		} catch {
			return;
		}
	return;
}
export function readPolicy(raw: string | null): Policy | undefined {
	if (!raw || raw.length > 2000) return;
	try {
		const { paused, allocation: a } = JSON.parse(raw);
		if (
			typeof paused !== 'boolean' ||
			typeof a?.allocable !== 'boolean' ||
			typeof a.categoryId !== 'string' ||
			typeof a.allocationKeyId !== 'string' ||
			(a.billingCircleId !== null && typeof a.billingCircleId !== 'string')
		)
			return;
		return { paused, allocation: allocationOf(a) };
	} catch {
		return;
	}
}
export function allocationOf(a: Allocation): Allocation {
	return {
		categoryId: a.categoryId,
		allocationKeyId: a.allocationKeyId,
		billingCircleId: a.billingCircleId || null,
		allocable: a.allocable
	};
}
export function assignmentKey(supplier: string, description: string) {
	return JSON.stringify([normalize(supplier), normalize(description)]);
}
export function matching<
	T extends { supplier: string; description: string; propertyId: string; paused: boolean }
>(list: T[], supplier: string, description: string, propertyId: string) {
	if (!normalize(supplier)) return;
	const options = list.filter(
		(r) =>
			!r.paused &&
			(!propertyId || r.propertyId === propertyId) &&
			normalize(r.supplier) === normalize(supplier)
	);
	const exact = options.filter((r) => normalize(r.description) === normalize(description));
	const candidates = exact.length ? exact : options.filter((r) => !r.description);
	return candidates.length === 1 ? candidates[0] : undefined;
}
export function normalize(value: string) {
	return value.toLocaleLowerCase('de-DE').replace(/[^\p{L}\d]/gu, '');
}
