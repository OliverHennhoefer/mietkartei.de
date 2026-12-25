import { describe, expect, it } from 'vitest';
import { pageLines } from '../association-pdf';
import { maxImportLines, suggestAssociation, sumAssociationLines } from './association-import';

function read(...lines: string[]) {
	return suggestAssociation(
		lines.map((text, index) => ({ page: index + 1, top: 0, height: 0.02, text }))
	);
}

describe('WEG statements', () => {
	it('joins fragments drawn by column in page order and keeps the original location', () => {
		const fragments = [
			{ x: 200, y: 40, text: '357,00' },
			{ x: 200, y: 20, text: '42' },
			{ x: 210, y: 20, text: '0,00' },
			{ x: 10, y: 20, text: 'Hausreinigung' },
			{ x: 10, y: 39, text: 'Versicherung' }
		];
		const lines = pageLines(
			4,
			100,
			fragments.map((part) => ({ ...part, width: 10, height: 10 }))
		);
		expect(lines).toEqual([
			{ page: 4, top: 0.1, height: 0.13, text: 'Hausreinigung 420,00' },
			{ page: 4, top: 0.29, height: 0.13, text: 'Versicherung 357,00' }
		]);
	});
	it('uses the unit column, not the total or the weights, and distinguishes reserves from fees and costs', () => {
		const { period, suggestions } = read(
			'Hausgeldabrechnung 2025',
			'Zeitraum vom 1.7.2025 bis 30.6.26',
			'4110 Gebäudeversicherung 4.200,00 € MEA 85 / 1.000 357,00 €',
			'Hausreinigung 420 €',
			'Verwaltervergütung 360,-',
			'Erhaltungsrücklage 900,00',
			'Heizkosten 1.240 EUR',
			'Entnahme aus der Erhaltungsrücklage 176,21 €',
			'Hausgeld laut Wirtschaftsplan 3.500,00',
			'Guthaben 223,00',
			'Summe umlagefähige Kosten 2.017,00',
			'Nicht umlagefähige Kosten 360,00',
			'Gesamtkosten 3.277,00'
		);
		expect(period).toEqual({ periodStart: '2025-07-01', periodEnd: '2026-06-30' });
		expect(suggestions[0]).toMatchObject({
			description: 'Gebäudeversicherung',
			betrkvItem: 13,
			key: 'MEA',
			keyShare: 85,
			keyTotal: 1000,
			amount: 35700,
			associationTotal: 420000,
			source: { page: 3 }
		});
		expect(suggestions[1].betrkvItem).toBe(9);
		expect(suggestions[4].hint).toContain('Messdienst');
		expect(sumAssociationLines(suggestions)).toEqual({
			allocableCosts: 201700,
			nonAllocableCosts: 36000,
			reserveContribution: 90000,
			reserveWithdrawal: 17621,
			feesDue: 350000,
			total: 327700,
			computedBalance: -22300,
			statedBalance: -22300,
			warnings: []
		});
	});
	it('flags repeats, ignores balances, labor-only annexes and ambiguous rows, and warns about differences', () => {
		const { period, suggestions } = read(
			'Wirtschaftsjahr: 2024',
			'unlesbar',
			'1.200,00',
			'31.02.2024 – 31.12.2024',
			'Hauswart 1.200,00',
			'Hauswart 1.200,00',
			'Zwischensumme Hauswart 1.200,00',
			'Hauswart Arbeitskosten 800,00',
			'Endbestand Rücklage 5.000,00',
			'Rücklage Zinsen 200,00',
			'Hausgeld gezahlt 1.300,00',
			'Diverses 6,54',
			'Summe Kosten 1.500,00',
			'Abrechnungsspitze 100,00-'
		);
		expect(period).toEqual({ periodStart: '2024-01-01', periodEnd: '2024-12-31' });
		expect(suggestions[1].hint).toContain('Duplikat');
		expect(suggestions.slice(1, 8).every((s) => s.kind === 'ignore')).toBe(true);
		expect(sumAssociationLines(suggestions)).toMatchObject({
			total: 120000,
			statedBalance: -10000,
			warnings: [
				expect.stringContaining('300,00'),
				expect.stringContaining('1.300,00'),
				expect.stringContaining('Hausgeld')
			]
		});
	});
	it('identifies different WEG keys, credits and non-allocable repairs even for an allocable category', () => {
		const { suggestions, period } = read(
			'Gartenpflege Wohnfläche 72,50 von 725,00 1.100,00 110,00',
			'Müllabfuhr −8,04 €',
			'Reparatur Aufzug 200,00',
			'Zuführung Instandhaltungsrücklage 50,00'
		);
		expect(period).toBeUndefined();
		expect(suggestions[0]).toMatchObject({
			key: 'Wohnfläche',
			keyShare: 72.5,
			keyTotal: 725,
			amount: 11000,
			associationTotal: 110000
		});
		expect(suggestions[1]).toMatchObject({ betrkvItem: 8, amount: -804 });
		expect(suggestions[2].kind).toBe('nonAllocableCosts');
		expect(suggestions[3].kind).toBe('reserveContribution');
	});
	it('respects non-allocable sections and does not add a separate tax statement twice', () => {
		const { suggestions } = read(
			'Nicht umlagefähige Betriebskosten',
			'Hauswart 90,00',
			'Umlagefähige Kosten',
			'Gartenpflege 195,40',
			'Haushaltsnahe Dienstleistungen nach § 35a EStG',
			'Gartenpflege 125,00'
		);
		expect(suggestions.map((line) => line.kind)).toEqual([
			'nonAllocableCosts',
			'allocableCosts',
			'ignore'
		]);
		expect(sumAssociationLines(suggestions).total).toBe(28540);
	});

	it('keeps negative shares next to a positive total and treats subtotals as checks', () => {
		const { suggestions } = read(
			'Wasser 120,00 -10,00',
			'Hauswart 100,00',
			'Summe der umlagefähigen Kosten 90,00',
			'Gesamt nicht umlegbare Kosten 0,00',
			'Hausgeld Soll 100,00',
			'Abrechnungsergebnis 10,00-'
		);
		expect(suggestions[0]).toMatchObject({ amount: -1000, associationTotal: 12000 });
		expect(suggestions[2].kind).toBe('checkAllocable');
		expect(suggestions[3].kind).toBe('checkNonAllocable');
		expect(sumAssociationLines(suggestions)).toMatchObject({ total: 9000, warnings: [] });
	});

	it('reports overflow instead of silently importing a partial statement', () => {
		expect(read(...Array(maxImportLines + 3).fill('Versicherung 100,00')).suggestions).toHaveLength(
			maxImportLines + 1
		);
	});
});
