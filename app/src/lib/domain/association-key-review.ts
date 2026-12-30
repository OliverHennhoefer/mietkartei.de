import { addMonths } from '../dates';
import {
	decimal,
	effectiveKeys,
	keyName,
	type AssociationKey,
	type AssociationKeyVersion,
	type AssociationProperty,
	type PropertyKey,
	type Snapshot
} from './association-keys';
import { repeatDescription, yearOf } from './operating-costs';

export type AssociationReceipt = Snapshot & {
	id: string;
	propertyId: string;
	categoryId: string;
	billingCircleId: string | null;
	periodStart: string;
	periodEnd: string;
	description: string;
	supplier: string | null;
};

export type KeyChange = {
	kind: 'association' | 'agreed';
	current: AssociationKey;
	template?: AssociationKeyVersion;
	previous?: AssociationKey;
};

function keyOf(row: AssociationReceipt | undefined, kind: KeyChange['kind']) {
	if (!row) return;
	const agreed = kind === 'agreed';
	const name = agreed ? row.agreedKey : (row.associationKey ?? 'MEA');
	const share = agreed ? row.agreedKeyShare : row.associationKeyShare;
	const total = agreed ? row.agreedKeyTotal : row.associationKeyTotal;
	if (!name || share === null || total === null) return;
	return { name, share, total };
}

/** Match the exact recurring period, supplier, category, circle and description. Only advance
 * the standalone year in the description, just as when copying the previous year's receipt.
 * Multiple candidates on either side are ambiguous, even if they happen to have the same key. */
function indexReceipts(items: AssociationReceipt[], prior: boolean) {
	const index = new Map<string, AssociationReceipt | null>();
	for (const item of items) {
		const start = prior ? addMonths(item.periodStart, 12) : item.periodStart;
		const end = prior ? addMonths(item.periodEnd, 12) : item.periodEnd;
		const description = prior
			? repeatDescription(item.description, item.periodStart, yearOf(start))
			: item.description;
		const id = JSON.stringify([
			item.propertyId,
			item.categoryId,
			item.billingCircleId,
			start,
			end,
			keyName(item.supplier ?? ''),
			keyName(description)
		]);
		index.set(id, index.has(id) ? null : item);
	}
	return index;
}

/** Compare each number directly, including proportional changes such as 3/240 to 6/480.
 * The separate monetary reconciliation keeps its rounding tolerance. */
export function compareKeys(
	property: AssociationProperty,
	versions: PropertyKey[],
	receipts: AssociationReceipt[],
	previous: AssociationReceipt[]
) {
	const before = indexReceipts(previous, true);
	const unique = indexReceipts(receipts, false);
	const byId = new Map<string, AssociationReceipt>();
	for (const [id, item] of unique) {
		const prior = before.get(id);
		if (item && prior) byId.set(item.id, prior);
	}

	const result = new Map<string, KeyChange[]>();
	const years = new Map<number, Map<string, AssociationKeyVersion>>();
	for (const item of receipts) {
		const year = yearOf(item.periodStart);
		if (!years.has(year)) years.set(year, effectiveKeys(versions, property, year));
		const changes: KeyChange[] = [];
		for (const kind of ['association', 'agreed'] as const) {
			const current = keyOf(item, kind);
			if (!current) continue;
			const differing = <T extends AssociationKey>(key?: T) =>
				key && (key.share !== current.share || key.total !== current.total) ? key : undefined;
			const template = differing(years.get(year)!.get(keyName(current.name)));
			const prior = differing(keyOf(byId.get(item.id), kind));
			if (template || prior) changes.push({ kind, current, template, previous: prior });
		}
		if (changes.length) result.set(item.id, changes);
	}
	return result;
}

export function keyChangeHint(
	{ kind, current, template, previous }: KeyChange,
	description: string
) {
	const label = kind === 'association' ? 'Schlüssel der WEG' : 'Schlüssel laut Mietvertrag';
	const figures = (key: AssociationKey) => decimal(key.share) + ' von ' + decimal(key.total);
	const references: string[] = [];
	if (template) references.push('in der Vorlage ' + figures(template));
	if (previous) {
		const name = keyName(previous.name) === keyName(current.name) ? '' : previous.name + ' ';
		references.push('im Vorjahr ' + name + figures(previous));
	}
	return {
		facts: [
			kind,
			current.name,
			current.share,
			current.total,
			template?.fromYear ?? null,
			template?.share ?? null,
			template?.total ?? null,
			previous?.name ?? null,
			previous?.share ?? null,
			previous?.total ?? null
		],
		message: `„${description}“ · ${label} „${current.name}“: ${figures(current)}, ${references.join(', ')}.`
	};
}
