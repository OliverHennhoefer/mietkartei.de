import { describe, expect, it } from 'vitest';
import { emptyFacts } from './invoice';
import {
	canonicalAmounts,
	difference,
	initialFields,
	invoiceKey,
	readFields,
	readSuggestion,
	validDraft
} from './receipt-draft';

describe('receipt drafts', () => {
	const facts = { ...emptyFacts('Scan'), supplier: 'Erde GmbH', number: 'E-1', total: '100,00' };
	const fields = initialFields(facts);
	const position = fields.positions[0];

	it('keeps partially typed amounts editable without treating them as balanced', () => {
		const incomplete = { ...fields, total: '?' };
		expect(canonicalAmounts(incomplete, 'datev').total).toBe('?');
		expect(difference(incomplete)).toBeUndefined();
		const split = {
			...fields,
			positions: [
				{ ...position, amount: '9900', itemId: 'first' },
				{ ...position, amount: '' }
			]
		};
		const stored = canonicalAmounts(split, 'datev');
		expect(difference(stored)).toBeUndefined();
		stored.positions[1].amount = '1,00';
		expect(readFields(stored)).toEqual(stored);
		expect(difference(stored)).toBe(0);
		expect(readFields({ ...fields, total: '75,00' })?.positions[0].amount).toBe('75,00');
	});

	it('rejects invalid headers, position references and malformed amounts at the form boundary', () => {
		expect(invoiceKey({ ...facts, number: '' })).toBeNull();
		expect(readFields({ ...fields, number: 'A'.repeat(101) })).toBeUndefined();
		expect(readFields({ ...fields, propertyId: null })).toBeUndefined();
		for (const bad of [
			null,
			{ ...position, allocable: 'true' },
			{ ...position, description: 'x'.repeat(201) },
			{ ...position, amount: 0 },
			{ ...position, itemId: 23 },
			{ ...position, itemId: 'x'.repeat(101) }
		]) {
			expect(readFields({ ...fields, positions: [bad] })).toBeUndefined();
		}
	});

	it('discards untrusted OCR payloads and refuses oversized or corrupted backups', () => {
		for (const patch of [
			{ date: 42 },
			{ source: 'unknown' },
			{ description: 'x'.repeat(201) },
			{ number: 'X'.repeat(101) },
			{ supplier: 'X'.repeat(201) }
		])
			expect(readSuggestion({ ...facts, ...patch })).toEqual(emptyFacts());
		const draft = { facts, fields, hints: [], revision: '1' };
		expect(validDraft(JSON.stringify(draft))).toBe(true);
		expect(validDraft(JSON.stringify(draft).padEnd(64001))).toBe(false);
		expect(
			validDraft(
				JSON.stringify({
					...draft,
					fields: { ...fields, positions: [{ ...position, itemId: 42 }] }
				})
			)
		).toBe(false);
	});
});
