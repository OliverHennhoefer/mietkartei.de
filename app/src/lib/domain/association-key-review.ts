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

type ReceiptIdentity = {
	id: string;
	propertyId: string;
	categoryId: string;
	billingCircleId: string | null;
	periodStart: string;
	periodEnd: string;
	description: string;
	supplier: string | null;
};

export type AssociationReceipt = Snapshot & ReceiptIdentity;

export type KeyChange = {
	kind: 'association' | 'agreed';
	current: AssociationKey;
	template?: AssociationKeyVersion;
	previous?: AssociationKey;
	/** The previous tenant basis when switching between WEG and lease figures. */
	switchedFrom?: AssociationKey;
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

/** The tenant's basis is the lease key when provided, otherwise the WEG share. Do not
 * infer a switch from incomplete data on either receipt. */
function appliedKey(
	item?: AssociationReceipt
): { kind: KeyChange['kind']; key: AssociationKey } | undefined {
	if (!item || item.associationTotal === null) return;
	const association = keyOf(item, 'association');
	if (!association) return;
	if (item.agreedKey === null && item.agreedKeyShare === null && item.agreedKeyTotal === null) {
		return { kind: 'association', key: association };
	}
	const agreed = keyOf(item, 'agreed');
	return agreed ? { kind: 'agreed', key: agreed } : undefined;
}

function changedBasis(item: AssociationReceipt, prior?: AssociationReceipt) {
	const now = appliedKey(item);
	const before = appliedKey(prior);
	if (!now || !before || now.kind === before.kind) return;
	// Different units can describe the same fraction. Allow only floating point noise.
	const a = now.key.share / now.key.total;
	const b = before.key.share / before.key.total;
	return Math.abs(a - b) > Number.EPSILON * Math.max(a, b)
		? { kind: now.kind, from: before.key }
		: undefined;
}

/** Match the exact recurring period, supplier, category, circle and description. Advance
 * years in the description just as when copying the previous year's receipt.
 * Multiple candidates on either side are ambiguous, even if they happen to have the same key. */
function indexReceipts<T extends ReceiptIdentity>(items: readonly T[], prior: boolean) {
	const index = new Map<string, T | null>();
	const offset = prior ? 1 : 0;
	for (const item of items) {
		const year = yearOf(item.periodStart) + offset;
		// Compare month and day without clamping partial periods or leap-day starts.
		// For whole calendar months only, February ends on the 28th or 29th. Use
		// one token on both sides so a competing exact 28th is still ambiguous.
		const leapEnd = item.periodStart.endsWith('-01') && item.periodEnd.endsWith('-02-29');
		const description = prior
			? repeatDescription(item.description, item.periodStart, year)
			: item.description;
		const id = JSON.stringify([
			item.propertyId,
			item.categoryId,
			item.billingCircleId,
			year,
			item.periodStart.slice(5),
			yearOf(item.periodEnd) + offset,
			leapEnd ? '02-28' : item.periodEnd.slice(5),
			keyName(item.supplier ?? ''),
			keyName(description)
		]);
		index.set(id, index.has(id) ? null : item);
	}
	return index;
}

/** Import defaults and draft warnings must agree on which receipt recurs. */
export function previousReceipts<T extends ReceiptIdentity>(
	receipts: readonly ReceiptIdentity[],
	previous: readonly T[]
) {
	const before = indexReceipts(previous, true);
	const unique = indexReceipts(receipts, false);
	const byId = new Map<string, T>();
	for (const [id, item] of unique) {
		const prior = before.get(id);
		if (item && prior) byId.set(item.id, prior);
	}
	return byId;
}

/** Compare each number directly, including proportional changes such as 3/240 to 6/480.
 * The separate monetary reconciliation keeps its rounding tolerance. */
export function compareKeys(
	property: AssociationProperty,
	versions: PropertyKey[],
	receipts: AssociationReceipt[],
	previous: AssociationReceipt[]
) {
	const byId = previousReceipts(receipts, previous);

	const result = new Map<string, KeyChange[]>();
	const years = new Map<number, Map<string, AssociationKeyVersion>>();
	for (const item of receipts) {
		const year = yearOf(item.periodStart);
		if (!years.has(year)) years.set(year, effectiveKeys(versions, property, year));
		const changes: KeyChange[] = [];
		const previousItem = byId.get(item.id);
		const basis = changedBasis(item, previousItem);
		for (const kind of ['association', 'agreed'] as const) {
			const current = keyOf(item, kind);
			if (!current) continue;
			const differing = <T extends AssociationKey>(key?: T) =>
				key && (key.share !== current.share || key.total !== current.total) ? key : undefined;
			const template = differing(years.get(year)!.get(keyName(current.name)));
			const previous = differing(keyOf(previousItem, kind));
			const switchedFrom = basis?.kind === kind ? basis.from : undefined;
			if (template || previous || switchedFrom)
				changes.push({ kind, current, template, previous, switchedFrom });
		}
		if (changes.length) result.set(item.id, changes);
	}
	return result;
}

export function keyChangeHint(
	{ kind, current, template, previous, switchedFrom }: KeyChange,
	description: string
) {
	const label = kind === 'association' ? 'Schlüssel der WEG' : 'Schlüssel laut Mietvertrag';
	const figures = (key: AssociationKey) => decimal(key.share) + ' von ' + decimal(key.total);
	const references = [figures(current)];
	if (template) references.push('in der Vorlage ' + figures(template));
	if (previous) {
		const name = keyName(previous.name) === keyName(current.name) ? '' : previous.name + ' ';
		references.push('im Vorjahr ' + name + figures(previous));
	}
	let transition = '';
	if (switchedFrom) {
		const former = `„${switchedFrom.name}“ (${figures(switchedFrom)})`;
		transition =
			kind === 'association'
				? ` Im Vorjahr galt der Schlüssel laut Mietvertrag ${former}. Im neuen Beleg fehlt er. Prüfe, ob er weiterhin gilt.`
				: ` Im Vorjahr galt der Schlüssel der WEG ${former}. Prüfe die Änderung anhand des Mietvertrags.`;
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
			previous?.total ?? null,
			...(switchedFrom ? ['switch', switchedFrom.name, switchedFrom.share, switchedFrom.total] : [])
		],
		message: `„${description}“ · ${label} „${current.name}“: ${references.join(', ')}.${transition}`
	};
}
