import { describe, expect, it } from 'vitest';
import {
	agreedFields,
	associationFields,
	decimal,
	effectiveKeys,
	keyFields
} from './association-keys';
import { repeatDescription } from './operating-costs';
import { compareKeys, keyChangeHint, type AssociationReceipt } from './association-key-review';

const property = { id: 'p', ownershipShare: 85, ownershipShareTotal: 1000 };
const earlier = {
	id: 'one',
	propertyId: 'p',
	fromYear: 2023,
	name: 'Rauchmelder',
	share: 3,
	total: 240
};
const current = { ...earlier, id: 'two', fromYear: 2025, total: 250 };
const area = { ...earlier, id: 'area', name: 'Wohnfläche', share: 72.345, total: 900 };
const prior: AssociationReceipt = {
	id: '2024',
	propertyId: 'p',
	categoryId: 'other',
	billingCircleId: null,
	supplier: 'Verwaltung',
	description: 'Wartung 2024',
	periodStart: '2024-01-01',
	periodEnd: '2024-12-31',
	associationTotal: 180000,
	associationKey: 'Rauchmelder',
	associationKeyShare: 3,
	associationKeyTotal: 240,
	agreedKey: 'Wohnfläche',
	agreedKeyShare: 72.345,
	agreedKeyTotal: 900
};
const receipt = {
	...prior,
	id: '2025',
	description: 'Wartung 2025',
	periodStart: '2025-01-01',
	periodEnd: '2025-12-31',
	associationKeyTotal: 250
};

describe('WEG key choices and snapshots', () => {
	it('chooses the latest applicable version per name and property, falling back to MEA only before an explicit version', () => {
		const mea = { ...earlier, id: 'mea', name: 'mea', share: 82, total: 1000, fromYear: 2025 };
		const keys = [current, area, mea, { ...current, propertyId: 'other', fromYear: 2026 }, earlier];
		expect(effectiveKeys(keys, property, 2022).size).toBe(1);
		expect(effectiveKeys(keys, property, 2024).get('mea')).toMatchObject({
			name: 'MEA',
			share: 85,
			total: 1000
		});
		expect(effectiveKeys(keys, property, 2024).get('rauchmelder')).toEqual(earlier);
		expect(effectiveKeys(keys, property, 2025).get('mea')).toEqual(mea);
		expect(effectiveKeys(keys, property, 2027).get('rauchmelder')).toEqual(current);
		expect(effectiveKeys(keys, { id: 'unknown' }, 2027).size).toBe(0);
		expect(effectiveKeys(keys, { id: 'p' }, 2025).size).toBe(3);
	});

	it('preserves editable decimals for both keys and clears stale fields including the MEA default', () => {
		expect(keyFields(area)).toEqual({
			associationKey: 'Wohnfläche',
			associationKeyShare: '72,345',
			associationKeyTotal: '900'
		});
		expect(agreedFields(area)).toEqual({
			agreedKey: 'Wohnfläche',
			agreedKeyShare: '72,345',
			agreedKeyTotal: '900'
		});
		expect(associationFields(prior, area)).toEqual({
			associationTotal: '1.800,00',
			...keyFields(earlier),
			...agreedFields(area)
		});
		expect(associationFields(undefined, area)).toEqual({
			associationTotal: '',
			...keyFields(area),
			...agreedFields()
		});
		expect(associationFields().associationKey).toBe('MEA');
		const cleared = associationFields(
			{
				associationTotal: null,
				associationKey: null,
				associationKeyShare: null,
				associationKeyTotal: null,
				agreedKey: null,
				agreedKeyShare: null,
				agreedKeyTotal: null
			},
			area
		);
		expect(Object.values(cleared)).toEqual(Array(7).fill(''));
		expect(decimal(0)).toEqual('0');
		expect(repeatDescription('Nr. 120240 / Wartung 2024', prior.periodStart, 2025)).toBe(
			'Nr. 120240 / Wartung 2025'
		);
	});
});

describe('draft checks on WEG figures', () => {
	it('distinguishes another item in the same category, compares to the previous year even if the current template matches', () => {
		const rent = { ...prior, id: 'rent', description: 'Miete 2024', associationKeyTotal: 900 };
		const changes = compareKeys(property, [current, earlier, area], [receipt], [rent, prior]).get(
			receipt.id
		)!;
		expect(changes).toHaveLength(1);
		const hint = keyChangeHint(changes[0], receipt.description);
		expect(hint.message).toContain('3 von 250, im Vorjahr 3 von 240');
		expect(hint.message).not.toContain('Vorlage');
	});

	it('reports both independently mismatching keys, including changed shares with the same ratio and changed names', () => {
		const changes = compareKeys(
			property,
			[earlier, area],
			[{ ...receipt, agreedKeyShare: 144.69, agreedKeyTotal: 1800 }],
			[{ ...prior, agreedKey: 'Wohnfläche gesamt' }]
		).get(receipt.id)!;
		expect(changes.map((change) => change.kind)).toEqual(['association', 'agreed']);
		const agreed = keyChangeHint(changes[1], receipt.description);
		expect(agreed.message).toContain('Schlüssel laut Mietvertrag');
		expect(agreed.message).toContain(
			'144,69 von 1800, in der Vorlage 72,345 von 900, im Vorjahr Wohnfläche gesamt 72,345 von 900'
		);
		expect(keyChangeHint(changes[0], receipt.description).facts).not.toEqual(agreed.facts);
	});

	it('compares a typed key without history and no other data, while ignoring a missing agreed key', () => {
		const actual = {
			...receipt,
			associationKey: 'woHnFlÄche',
			associationKeyShare: 72.346,
			associationKeyTotal: 900,
			agreedKey: null
		};
		const [change] = compareKeys(property, [area], [actual], []).get(actual.id)!;
		expect(keyChangeHint(change, actual.description).message).toContain(
			'72,346 von 900, in der Vorlage 72,345 von 900'
		);
		expect(compareKeys(property, [current], [receipt], []).size).toBe(0);
		const fallback = {
			...actual,
			associationKey: null,
			associationKeyShare: 85,
			associationKeyTotal: 1000
		};
		expect(compareKeys(property, [], [fallback], []).size).toBe(0);
	});

	it('ignores incomplete figures on either receipt without skipping the other key', () => {
		for (const missing of [{ associationKeyShare: null }, { associationKeyTotal: null }]) {
			const actual = { ...receipt, ...missing, agreedKeyTotal: 950 };
			const changes = compareKeys(property, [earlier], [actual], [prior]).get(receipt.id);
			expect(changes?.map((change) => change.kind)).toEqual(['agreed']);
			expect(compareKeys(property, [], [receipt], [{ ...prior, ...missing }]).size).toBe(0);
		}
	});

	it('never guesses when either side is ambiguous, unrelated or from the wrong period', () => {
		for (const other of [
			{ supplier: 'Andere Verwaltung' },
			{ categoryId: 'other-2' },
			{ propertyId: 'other' },
			{ description: 'Miete 2024' },
			{ billingCircleId: 'circle' },
			{ periodStart: '2024-02-01' },
			{ periodEnd: '2024-12-30' },
			{ periodStart: '2023-01-01', periodEnd: '2023-12-31' }
		]) {
			expect(compareKeys(property, [], [receipt], [{ ...prior, ...other }]).size).toBe(0);
		}
		expect(compareKeys(property, [], [receipt], [prior, { ...prior, id: 'duplicate' }]).size).toBe(
			0
		);
		expect(
			compareKeys(property, [], [receipt, { ...receipt, id: 'duplicate' }], [prior]).size
		).toBe(0);
	});
});
