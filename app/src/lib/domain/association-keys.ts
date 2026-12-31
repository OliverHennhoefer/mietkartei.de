import { formatCentsPlain } from '../money';

export type AssociationKey = { name: string; share: number; total: number };
export type AssociationKeyVersion = AssociationKey & { fromYear: number };
export type PropertyKey = AssociationKeyVersion & { propertyId: string; id: string };
export type AssociationProperty = {
	id: string;
	ownershipShare?: number | null;
	ownershipShareTotal?: number | null;
};

export function keyName(name: string) {
	return name.normalize().trim().replace(/\s+/g, ' ').toLowerCase();
}

/** One version per name, at the beginning of the cost period. A dated MEA overrides the
 * undated property default from that year onwards, without changing the property itself. */
export function effectiveKeys(
	versions: readonly PropertyKey[],
	property: AssociationProperty,
	year: number
): Map<string, AssociationKeyVersion> {
	const result = new Map<string, AssociationKeyVersion>();
	if (property.ownershipShare != null && property.ownershipShareTotal) {
		result.set('mea', {
			name: 'MEA',
			share: property.ownershipShare,
			total: property.ownershipShareTotal,
			fromYear: 0
		});
	}
	for (const version of versions) {
		if (version.propertyId !== property.id || version.fromYear > year) continue;
		const name = keyName(version.name);
		if (version.fromYear > (result.get(name)?.fromYear ?? 0)) result.set(name, version);
	}
	return result;
}

/** Keep all digits (including e.g. fractional ownership shares) in the editable fields. */
export function decimal(value: number | null | undefined) {
	return value == null ? '' : String(value).replace('.', ',');
}

export function keyFields(key: AssociationKey) {
	return {
		associationKey: key.name,
		associationKeyShare: decimal(key.share),
		associationKeyTotal: decimal(key.total)
	};
}

export function agreedFields(key?: AssociationKey) {
	return {
		agreedKey: key?.name ?? '',
		agreedKeyShare: decimal(key?.share),
		agreedKeyTotal: decimal(key?.total)
	};
}

export type Snapshot = {
	associationTotal: number | null;
	associationKey: string | null;
	associationKeyShare: number | null;
	associationKeyTotal: number | null;
	agreedKey: string | null;
	agreedKeyShare: number | null;
	agreedKeyTotal: number | null;
};

/** Explicit empty strings clear values from an earlier choice, including the default MEA. */
export function associationFields(item?: Snapshot, mea?: AssociationKey) {
	return {
		associationTotal: item?.associationTotal == null ? '' : formatCentsPlain(item.associationTotal),
		associationKey: item ? (item.associationKey ?? '') : (mea?.name ?? 'MEA'),
		associationKeyShare: decimal(item ? item.associationKeyShare : mea?.share),
		associationKeyTotal: decimal(item ? item.associationKeyTotal : mea?.total),
		agreedKey: item?.agreedKey ?? '',
		agreedKeyShare: decimal(item?.agreedKeyShare),
		agreedKeyTotal: decimal(item?.agreedKeyTotal)
	};
}

export type AssociationFields = ReturnType<typeof associationFields>;
