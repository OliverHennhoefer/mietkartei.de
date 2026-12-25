import { describe, it, expect } from 'vitest';
import { fromLayout, readSelection, inside, word } from './text-layout';
import { matching, readRegions, regionsFrom, readPolicy } from '#lib/domain/receipt-rules.ts';
import { readSuggestion, validDraft, initialFields } from '#lib/domain/receipt-draft.ts';
import { readInvoiceText } from '#lib/domain/invoice.ts';

const first = { page: 1, x: 0, y: 0, w: 1, h: 0.4 };
const total = { page: 1, x: 0.6, y: 0.7, w: 0.3, h: 0.1 };
const supplier = 'Nord GmbH';
const template = {
	supplier,
	propertyId: 'one',
	description: 'Reinigung',
	regions: { number: first, total }
};
describe('local invoice layout', () => {
	it('reconstructs adjacent columns, locates gross above a smaller balance and flags low certainty', () => {
		const f = fromLayout('Nord GmbH\nBruttobetrag\nZahlbetrag\n119,00\n19,00', 'Scan', [
			word(1, 'Nord', 0.1, 0.1, 0.15, 0.03),
			word(1, 'GmbH', 0.3, 0.1, 0.2, 0.03),
			word(1, 'Bruttobetrag', 0.1, 0.3, 0.3, 0.03),
			word(1, 'Zahlbetrag', 0.1, 0.5, 0.3, 0.03),
			word(1, '119,00', 0.6, 0.302, 0.13, 0.03, 72),
			word(1, '19,00', 0.6, 0.5, 0.13, 0.03, 98)
		]);
		expect(f).toMatchObject({
			supplier,
			total: '119,00',
			marks: { total: { page: 1, x: 0.6, confidence: 72 }, supplier: { x: 0.1 } }
		});
		expect(readSuggestion(f).marks?.total?.confidence).toBe(72);
		expect(
			validDraft(
				JSON.stringify({
					revision: '1',
					fields: initialFields(f),
					facts: f,
					hints: [],
					regions: { total }
				})
			)
		).toBe(true);
	});
	it('uses a unique template only for missing values, without authorizing the result', () => {
		const words = [
			word(1, 'INV-0815', 0.1, 0.12, 0.17, 0.03),
			word(1, '25,97', 0.63, 0.71, 0.12, 0.04),
			word(2, '82,00', 0.63, 0.71, 0.12, 0.04)
		];
		const result = fromLayout(supplier, 'PDF', words, [template]);
		expect(result).toMatchObject({
			number: 'INV-0815',
			total: '25,97',
			identity: '',
			marks: { number: first, total }
		});
		expect(result.warnings.join(' ')).toContain('markierten');
		expect(inside(words, total)).toBe('25,97');
		expect(fromLayout(supplier, 'Scan', words, [template, template]).total).toBe('');
		expect(fromLayout('Fern GmbH', 'Scan', words, [template]).number).toBe('');
		expect(fromLayout(supplier + '\nGesamtbetrag 12,00', 'PDF', words, [template]).total).toBe(
			'12,00'
		);
		expect(fromLayout(supplier + '\nGutschrift', 'Scan', words, [template]).total).toBe('');
		expect(
			fromLayout(supplier + '\nGesamtbetrag 12,00', 'PDF', [
				word(1, 'Gesamtbetrag 25,00', 0, 0, 0.3, 0.1)
			]).total
		).toBe('');
	});
	it('recognizes explicit periods and protects against ambiguous crops or invalid regions', () => {
		expect(
			readInvoiceText('Endsumme: 119.00 EUR\nLeistungszeitraum Februar 2024', 'PDF')
		).toMatchObject({ total: '119,00', start: '2024-02-01', end: '2024-02-29' });
		expect(readSelection('date', 'Rechnungsdatum 1.2.2026')).toBe('2026-02-01');
		expect(readSelection('end', '1.2.2026 bis 1.3.2026')).toBe('');
		expect(readSelection('supplier', 'Lieferant: Nord GmbH')).toBe(supplier);
		expect(readSelection('description', 'Leistung: Gartenpflege')).toBe('Gartenpflege');
		expect(readSelection('number', 'Rechnungsnummer: 84-A')).toBe('84-A');
		expect(readSelection('number', 'mehr als ein Wert')).toBe('');
		expect(readSelection('total', '')).toBe('');
		for (const raw of [
			'10,00 15,00',
			'Zahlbetrag 19,00',
			'Netto 100,00',
			'30,00 CHF',
			'12.34.56,00'
		])
			expect(readSelection('total', raw)).toBe('');
		expect(regionsFrom('{')).toBeUndefined();
		expect(regionsFrom(null)).toBeUndefined();
		expect(readRegions({ other: total })).toBeUndefined();
		expect(readRegions({ total: { ...total, page: 16 } })).toBeUndefined();
		expect(readRegions({ total: { ...total, x: 0.9 } })).toBeUndefined();
		expect(readRegions(null)).toBeUndefined();
		expect(readPolicy('[]')).toBeUndefined();
		expect(readPolicy('{')).toBeUndefined();
		expect(readPolicy('{"paused":true,"allocation":{}}')).toBeUndefined();
		const rule = { ...template, paused: false };
		expect(matching([rule], supplier, 'Reinigung', 'one')).toBe(rule);
		expect(matching([rule], supplier, 'Reinigung', 'two')).toBeUndefined();
		expect(matching([{ ...rule, paused: true }], supplier, 'Reinigung', 'one')).toBeUndefined();
		expect(
			matching([rule, { ...rule, description: '' }], supplier, 'Strom', 'one')?.description
		).toBe('');
	});
});

it('reconstructs missing amounts from the layout but respects contradictory or net-only text', () => {
	const words = [word(1, 'Gesamtbetrag 50,00', 0.1, 0.2, 0.4, 0.05)];
	expect(fromLayout('', 'PDF', words).total).toBe('50,00');
	expect(fromLayout(supplier, 'PDF', words).total).toBe('50,00');
	expect(fromLayout('Nettogesamtbetrag 50,00', 'PDF', words).total).toBe('');
	expect(
		fromLayout('Brutto 50,00', 'PDF', [
			...words,
			word(1, 'Gesamtbetrag 60,00', 0.1, 0.5, 0.4, 0.05)
		]).total
	).toBe('');
	const noMatch = fromLayout(
		supplier,
		'Scan',
		[word(1, 'nicht lesbar', 0.66, 0.71, 0.1, 0.04)],
		[template]
	);
	expect(noMatch.total).toBe('');
	expect(noMatch.warnings.join(' ')).not.toContain('markierten');
	expect(readSelection('date', '31.02.2026')).toBe('');
	expect(readSelection('supplier', 'A'.repeat(201))).toBe('');
	expect(readPolicy('{"paused":"false"}')).toBeUndefined();
	expect(matching([], '', 'Reinigung', 'one')).toBeUndefined();
});
