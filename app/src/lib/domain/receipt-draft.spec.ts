import { describe, expect, it } from 'vitest';
import { emptyFacts } from './invoice';
import {
	applyCategorySelection,
	applyPropertySelection,
	canonicalAmounts,
	initialFields,
	invoiceKey,
	readFields,
	readSuggestion,
	suggestedCategory,
	validDraft
} from './receipt-draft';

describe('receipt drafts', () => {
	const facts = { ...emptyFacts('Scan'), supplier: 'Erde GmbH', number: 'E-1', total: '100,00' };
	const fields = initialFields(facts);

	it('canonicalizes DATEV amounts without corrupting partial input', () => {
		expect(canonicalAmounts({ ...fields, total: '?' }, 'datev').total).toBe('?');
		expect(canonicalAmounts({ ...fields, total: '9900' }, 'datev').total).toBe('99,00');
		expect(invoiceKey({ supplier: 'Erde GmbH', number: 'E-1' })).toBe('["erdegmbh","e1"]');
		expect(invoiceKey({ ...facts, number: '' })).toBeNull();
	});

	it('rejects malformed fields at form boundaries and discards untrusted suggestions', () => {
		expect(readFields(fields)).toEqual(fields);
		expect(readFields({ ...fields, number: 'A'.repeat(101) })).toBeUndefined();
		expect(readFields({ ...fields, propertyId: null })).toBeUndefined();
		expect(readFields({ ...fields, allocable: 'true' })).toBeUndefined();
		expect(readFields({ ...fields, description: 'x'.repeat(201) })).toBeUndefined();

		for (const patch of [
			{ date: 42 },
			{ evidence: ['x'.repeat(201)] },
			{ warnings: Array(17).fill('warning') },
			{ source: 'unknown' },
			{ description: 'x'.repeat(201) },
			{ number: 'X'.repeat(101) },
			{ supplier: 'X'.repeat(201) }
		]) {
			expect(readSuggestion({ ...facts, ...patch })).toEqual(emptyFacts());
		}

		const draft = { facts, fields, hints: [], revision: '1' };
		expect(validDraft(JSON.stringify(draft))).toBe(true);
		expect(validDraft('{')).toBe(false);
		expect(validDraft(JSON.stringify({ ...draft, revision: '' }))).toBe(false);
		expect(validDraft(JSON.stringify({ ...draft, facts: { ...facts, source: 'other' } }))).toBe(
			false
		);
		expect(validDraft(JSON.stringify(draft).padEnd(64001))).toBe(false);
		expect(validDraft(JSON.stringify({ ...draft, fields: { ...fields, allocable: 'yes' } }))).toBe(
			false
		);
		expect(suggestedCategory('Gartenpflege')).toBe(10);
		expect(suggestedCategory('Heizung und Warmwasser')).toBeUndefined();
	});

	it('filters category defaults by selected property and clears incompatible defaults on property switch', () => {
		const options = {
			categories: [
				{
					id: 'cat-a',
					allocationKeyId: 'key-a',
					billingCircleId: 'circle-a',
					allocable: true
				},
				{
					id: 'cat-global',
					allocationKeyId: 'key-global',
					billingCircleId: 'circle-a',
					allocable: true
				}
			],
			keys: [
				{ id: 'key-global', propertyId: null },
				{ id: 'key-a', propertyId: 'prop-a' }
			],
			circles: [{ id: 'circle-a', propertyId: 'prop-a' }]
		};

		// Selecting a category whose defaults belong to prop-a while prop-b is active ignores prop-a defaults.
		const onB = applyCategorySelection({ ...fields, propertyId: 'prop-b' }, 'cat-a', options);
		expect(onB).toMatchObject({
			propertyId: 'prop-b',
			categoryId: 'cat-a',
			allocationKeyId: '',
			billingCircleId: '',
			allocable: true
		});

		// Global key still applies on prop-b while prop-a's circle is filtered out.
		const globalOnB = applyCategorySelection(
			{ ...fields, propertyId: 'prop-b' },
			'cat-global',
			options
		);
		expect(globalOnB).toMatchObject({
			allocationKeyId: 'key-global',
			billingCircleId: ''
		});

		// Switching from prop-b to prop-a fills prop-a's matching category defaults.
		const switchedToA = applyPropertySelection(onB, 'prop-a', options);
		expect(switchedToA).toMatchObject({
			propertyId: 'prop-a',
			allocationKeyId: 'key-a',
			billingCircleId: 'circle-a'
		});

		// Switching from prop-a back to prop-b clears prop-a's key and circle.
		const switchedBackToB = applyPropertySelection(switchedToA, 'prop-b', options);
		expect(switchedBackToB).toMatchObject({
			propertyId: 'prop-b',
			allocationKeyId: '',
			billingCircleId: ''
		});
		// Explicit choices still available on the property survive a re-selection.
		const manual = { ...switchedToA, allocationKeyId: 'key-global' };
		expect(applyPropertySelection(manual, 'prop-a', options)).toEqual(manual);
		expect(applyCategorySelection(manual, '', options)).toEqual({ ...manual, categoryId: '' });
		expect(applyCategorySelection(manual, 'cat-a', options)).toEqual(switchedToA);
		expect(
			applyCategorySelection({ ...manual, propertyId: 'prop-b' }, 'cat-a', options)
		).toMatchObject({
			allocationKeyId: 'key-global',
			billingCircleId: ''
		});
	});
});
