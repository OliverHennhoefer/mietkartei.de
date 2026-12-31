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
const noAgreement = { agreedKey: null, agreedKeyShare: null, agreedKeyTotal: null };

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
	it('shows the applied figures when the lease key is removed or added', () => {
		const sameWeg = { ...receipt, associationKeyTotal: prior.associationKeyTotal };
		const [removed] = compareKeys(property, [], [{ ...sameWeg, ...noAgreement }], [prior]).get(
			receipt.id
		)!;
		const removal = keyChangeHint(removed, receipt.description);
		expect(removal.message).toContain('Schlüssel der WEG „Rauchmelder“: 3 von 240');
		expect(removal.message).toContain(
			'Im Vorjahr galt der Schlüssel laut Mietvertrag „Wohnfläche“ (72,345 von 900)'
		);
		expect(removal.message).toContain('Im neuen Beleg fehlt er');
		const [added] = compareKeys(property, [], [sameWeg], [{ ...prior, ...noAgreement }]).get(
			receipt.id
		)!;
		const addition = keyChangeHint(added, receipt.description);
		expect(addition.message).toContain('Schlüssel laut Mietvertrag „Wohnfläche“: 72,345 von 900');
		expect(addition.message).toContain(
			'Im Vorjahr galt der Schlüssel der WEG „Rauchmelder“ (3 von 240)'
		);
		expect(removal.facts).not.toEqual(addition.facts);
	});

	it('ignores floating point noise between units but reports small changes to the applicable share', () => {
		const item = { ...receipt, ...noAgreement, associationKeyShare: 0.1, associationKeyTotal: 1 };
		const old = {
			...prior,
			associationKeyShare: 0.1,
			associationKeyTotal: 1,
			agreedKeyShare: 0.3,
			agreedKeyTotal: 3
		};
		expect(compareKeys(property, [], [item], [old]).size).toBe(0);
		expect(compareKeys(property, [], [item], [{ ...old, agreedKeyShare: 0.30001 }]).size).toBe(1);
	});

	it('retains the WEG comparison and distinguishes a missing agreement from a changed WEG key alone', () => {
		const item = { ...receipt, ...noAgreement };
		const result = (before: AssociationReceipt) =>
			compareKeys(property, [earlier], [item], [before]).get(item.id)!;
		const changes = result(prior);
		expect(changes).toHaveLength(1);
		const hint = keyChangeHint(changes[0], receipt.description);
		expect(hint.message).toContain('3 von 250, in der Vorlage 3 von 240, im Vorjahr 3 von 240');
		expect(hint.message).toContain('Schlüssel laut Mietvertrag');
		const ordinary = keyChangeHint(result({ ...prior, ...noAgreement })[0], receipt.description);
		expect(hint.facts).not.toEqual(ordinary.facts);
	});

	it('does not infer a change from equal fractions, partial figures or an ambiguous previous receipt', () => {
		const item = { ...receipt, ...noAgreement, associationKeyTotal: 240 };
		const equal = { ...prior, agreedKeyShare: 1, agreedKeyTotal: 80 };
		expect(compareKeys(property, [], [item], [equal]).size).toBe(0);
		expect(compareKeys(property, [], [item], [prior, { ...prior, id: 'other' }]).size).toBe(0);
		for (const missing of [
			{ agreedKey: null },
			{ agreedKeyTotal: null },
			{ agreedKeyShare: null },
			{ associationKeyTotal: null }
		]) {
			expect(compareKeys(property, [], [item], [{ ...prior, ...missing }]).size).toBe(0);
			expect(
				compareKeys(
					property,
					[],
					[{ ...receipt, associationKeyTotal: 240, ...missing }],
					[{ ...prior, ...noAgreement }]
				).size
			).toBe(0);
		}
	});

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

describe('matching recurring WEG receipts', () => {
	it.each([
		['Wartung 2024/25', 'Wartung 2025/26'],
		['Wartung 2024/2025', 'Wartung 2025/2026']
	])('matches %s after copying but rejects a different year pair', (previous, next) => {
		const old = {
			...prior,
			description: previous,
			periodStart: '2024-04-01',
			periodEnd: '2025-03-31'
		};
		const item = {
			...receipt,
			description: next,
			periodStart: '2025-04-01',
			periodEnd: '2026-03-31'
		};
		expect(compareKeys(property, [], [item], [old]).size).toBe(1);
		expect(
			compareKeys(property, [], [{ ...item, description: 'Wartung 2025/25' }], [old]).size
		).toBe(0);
	});

	const february = (year: number, end: string, start = '02-01') => ({
		...prior,
		id: String(year),
		description: 'Wartung',
		periodStart: year + '-' + start,
		periodEnd: year + '-02-' + end,
		associationKeyTotal: year
	});
	const nonLeap = february(2023, '28');
	const leap = february(2024, '29');
	const exact = { ...february(2024, '28'), id: 'exact' };
	const next = february(2025, '28');

	it('matches full calendar months both ways across leap years, retaining exact date matches', () => {
		expect(compareKeys(property, [], [leap], [nonLeap]).size).toBe(1);
		expect(compareKeys(property, [], [next], [leap]).size).toBe(1);
		expect(compareKeys(property, [], [exact], [nonLeap]).size).toBe(1);
		expect(
			compareKeys(property, [], [february(2024, '29', '01-01')], [february(2023, '28', '01-01')])
				.size
		).toBe(1);
	});

	it('does not clamp partial dates or pick one of two plausible February receipts', () => {
		expect(compareKeys(property, [], [leap, exact], [nonLeap]).size).toBe(0);
		expect(compareKeys(property, [], [next], [leap, exact]).size).toBe(0);
		expect(compareKeys(property, [], [february(2024, '27')], [nonLeap]).size).toBe(0);
		expect(
			compareKeys(property, [], [february(2024, '29', '02-15')], [february(2023, '28', '02-15')])
				.size
		).toBe(0);
		expect(
			compareKeys(property, [], [february(2025, '28', '02-15')], [february(2024, '29', '02-15')])
				.size
		).toBe(0);
		expect(
			compareKeys(property, [], [february(2025, '28', '02-28')], [february(2024, '29', '02-29')])
				.size
		).toBe(0);
	});
});
