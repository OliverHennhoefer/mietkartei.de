import { describe, expect, it } from 'vitest';
import { PDFDocument } from 'pdf-lib';
import { appendicesOf } from './letters';
import { statementLetter } from './statement-letter';
import { statementTranslations, translationFor } from './statement-locales';
import { renderLetter } from '../server/pdf';
import type { LeaseStatement } from './statement';

function sampleStatement(overrides: Partial<LeaseStatement> = {}): LeaseStatement {
	return {
		leaseId: 'lease-1',
		leaseKind: 'residential',
		letterLanguage: 'en',
		approvedOn: '2026-03-15',
		paymentRoute: 'transfer',
		property: {
			name: 'Lindenstraße 5',
			street: 'Lindenstraße 5',
			postalCode: '10115',
			city: 'Berlin'
		},
		period: { start: '2025-01-01', end: '2025-12-31', days: 365 },
		landlord: {
			name: 'Erika Vermieter',
			street: 'Hauptstraße 1',
			postalCode: '10115',
			city: 'Berlin',
			iban: 'DE89370400440532013000',
			bankName: 'Commerzbank',
			paymentHolder: 'Erika Vermieter'
		},
		tenants: [
			{
				salutation: 'Herr',
				firstName: 'Alex',
				lastName: 'Smith',
				street: null,
				postalCode: null,
				city: null,
				isMainTenant: true
			}
		],
		units: [{ id: 'u1', name: '1. OG links', floorArea: 72.5 }],
		occupancy: { start: '2025-01-01', end: '2025-12-31', days: 365 },
		persons: [{ from: '2025-01-01', to: '2025-12-31', persons: 2 }],
		lines: [
			{
				itemId: 'i1',
				description: 'Grundsteuerbescheid 2025',
				supplier: 'Finanzamt',
				categoryName: 'Grundsteuer',
				betrkvItem: 1,
				keyName: 'Wohnfläche',
				keyKind: 'area',
				heating: false,
				heizkv: false,
				itemTotal: 120000,
				allocated: 120000,
				keyTotal: '200 m²',
				share: '72,5 m² von 200 m² · 365 von 365 Tagen',
				amount: 43500
			},
			{
				itemId: 'i2',
				description: 'Sonderkosten',
				supplier: null,
				categoryName: 'Sonderkosten',
				betrkvItem: null,
				keyName: 'Einheiten',
				keyKind: 'units',
				heating: false,
				heizkv: false,
				itemTotal: 10000,
				allocated: 10000,
				keyTotal: '2 Einheiten',
				share: '1 von 2 Einheiten',
				amount: 5000
			}
		],
		excluded: [],
		prepayments: [
			{
				period: '2025-01',
				charged: 4000,
				operatingCostPrepayment: 4000,
				heatingCostPrepayment: 0,
				amount: 4000,
				source: 'ledger'
			}
		],
		costsTotal: 48500,
		prepaymentsTotal: 4000,
		unpaidPrepayments: 0,
		balance: 44500,
		deadline: '2026-12-31',
		late: false,
		warnings: [],
		comparison: null,
		dueDate: null,
		posted: null,
		...overrides
	};
}

describe('statementTranslations & statementLetter bilingual output', () => {
	it('returns undefined for German or missing language and resolves English', () => {
		expect(translationFor(undefined)).toBeUndefined();
		expect(translationFor('de')).toBeUndefined();
		expect(translationFor('en')).toBe(statementTranslations.en);
		expect(Object.keys(statementTranslations.en.betrkvCategories)).toHaveLength(17);
	});

	it('leaves German-only statements unchanged with a single appendix', () => {
		const letter = statementLetter(sampleStatement({ letterLanguage: 'de' }));
		expect(letter.pageFooter).toBeUndefined();
		expect(letter.appendices).toBeUndefined();
		expect(letter.appendix?.title).toBe('Anlage: Prüfprotokoll');
		expect(appendicesOf(letter)).toHaveLength(1);
		expect(JSON.stringify(letter)).not.toContain('English Translation');
	});

	it('appends an English translation with German kept as legally binding and renders a valid PDF', async () => {
		const statement = sampleStatement();
		const letter = statementLetter(statement);

		expect(letter.pageFooter).toBe('numeric');
		expect(letter.appendix).toBeUndefined();
		const appendices = appendicesOf(letter);
		expect(appendices).toHaveLength(2);
		expect(appendices[0].title).toBe('Anlage: Prüfprotokoll');
		expect(appendices[1].title).toContain('English Translation');
		expect(appendices[1].language).toBe('en-GB');
		expect(appendices[1].script).toBe('latin');

		const mainText = JSON.stringify(letter.blocks);
		expect(mainText).toContain('Rechtlich maßgeblich ist ausschließlich diese deutsche Fassung.');

		const enText = JSON.stringify(appendices[1]);
		expect(enText).toContain('Only the German version is legally binding.');
		expect(enText).toContain('Property tax (Grundsteuer)');
		expect(enText).toContain('§ 2 No. 1 BetrKV');
		expect(enText).toContain('Sonderkosten');
		expect(enText).toContain('January 2025');
		expect(enText).toContain('€485.00');
		expect(enText).toContain('€40.00');
		expect(enText).toContain('€445.00');
		expect(enText).toContain('DE89 3704 0044 0532 0130 00');
		expect(appendices[1].closing).toEqual(['Kind regards,', '', 'Erika Vermieter']);

		const pdfBytes = await renderLetter(letter);
		const doc = await PDFDocument.load(pdfBytes);
		expect(doc.getPageCount()).toBeGreaterThanOrEqual(3);

		await expect(
			renderLetter({
				...letter,
				appendices: [{ ...appendices[1], script: 'unicode' }]
			})
		).rejects.toThrow('Unsupported PDF script: unicode');
	});

	it('translates optional sections: CO2, HOA, own heating, unpaid prepayments, comparison, tax relief, and excluded lines', () => {
		const statement = sampleStatement({
			ownHeatingContract: true,
			persons: [
				{ from: '2025-01-01', to: '2025-06-30', persons: 1 },
				{ from: '2025-07-01', to: '2025-12-31', persons: 2 }
			],
			unpaidPrepayments: 2000,
			lines: [
				{
					itemId: 'i-co2',
					description: 'Gasrechnung',
					supplier: 'Stadtwerke',
					categoryName: 'Heizung',
					betrkvItem: 4,
					keyName: 'Heizung 70/30',
					keyKind: 'mixed',
					heating: true,
					heizkv: true,
					itemTotal: 200000,
					allocated: 190000,
					keyTotal: '1000 kWh',
					share: '500 kWh von 1000 kWh',
					amount: 95000,
					association: { total: 400000, key: 'MEA', keyTotal: 1000, keyShare: 500 },
					co2: {
						fuel: 'gas',
						fuelKwh: 25000,
						co2Kg: 5000,
						fromStock: true,
						buildingCo2Kg: 10000,
						area: 200,
						kgPerSquareMetre: 50,
						landlordPercent: 60,
						co2Cost: 16667,
						landlordAmount: 10000,
						tenantAmount: 6667,
						alreadyDeducted: false
					}
				},
				{
					itemId: 'i-35a-1',
					description: 'Hausmeister',
					supplier: null,
					categoryName: 'Hauswart',
					betrkvItem: 14,
					keyName: 'Wohnfläche',
					keyKind: 'area',
					heating: false,
					heizkv: false,
					itemTotal: 50000,
					allocated: 50000,
					keyTotal: '200 m²',
					share: '72,5 m² von 200 m²',
					amount: 18125,
					taxRelief: { kind: 'household_service', amount: 15000 }
				},
				{
					itemId: 'i-35a-2',
					description: 'Wartung',
					supplier: null,
					categoryName: 'Schornsteinreinigung',
					betrkvItem: 12,
					keyName: 'Wohnfläche',
					keyKind: 'area',
					heating: false,
					heizkv: false,
					itemTotal: 20000,
					allocated: 20000,
					keyTotal: '200 m²',
					share: '72,5 m² von 200 m²',
					amount: 7250,
					taxRelief: { kind: 'craftsman', amount: 7250 },
					co2: {
						fuel: 'gas',
						fuelKwh: 5000,
						co2Kg: 1000,
						fromStock: false,
						buildingCo2Kg: 2000,
						area: 200,
						kgPerSquareMetre: 10,
						landlordPercent: 0,
						co2Cost: 5000,
						landlordAmount: 0,
						tenantAmount: 5000,
						alreadyDeducted: true
					}
				}
			],
			excluded: [
				{
					itemId: 'i-ex',
					description: 'Müll',
					categoryName: 'Straßenreinigung und Müllbeseitigung',
					amount: 8000,
					reason: 'Betriebskostenpauschale'
				}
			],
			comparison: {
				previous: { start: '2024-01-01', end: '2024-12-31' },
				rows: [
					{ categoryName: 'Heizung', previous: 180000, current: 200000 },
					{ categoryName: 'Hauswart', previous: null, current: 50000 },
					{ categoryName: 'Wasserversorgung', previous: 30000, current: null }
				]
			}
		});

		const enAppendix = appendicesOf(statementLetter(statement))[1];
		const text = JSON.stringify(enAppendix);
		expect(text).toContain(
			'1 person from 01/01/2025 to 30/06/2025, 2 persons from 01/07/2025 to 31/12/2025'
		);
		expect(text).toContain('HOA');
		expect(text).toContain('for the consumed fuel');
		expect(text).toContain('per invoice');
		expect(text).toContain('already deducted this amount');
		expect(text).toContain('deducted from the total cost before allocation');
		expect(text).toContain('direct supply contract');
		expect(text).toContain('were not paid');
		expect(text).toContain(
			'Not included (flat rate for operating costs): Street cleaning and waste disposal (Straßenreinigung und Müllbeseitigung)'
		);
		expect(text).toContain('Water supply (Wasserversorgung)');
		expect(text).toContain('Comparison with statement 2024');
		expect(text).toContain('Tax relief certificate pursuant to § 35a EStG');
		expect(text).toContain('household-related services');
		expect(text).toContain('tradesperson services');
	});

	it.each([
		['Heizkostenpauschale', 'flat rate for heating costs'],
		['Inklusivmiete', 'included in rent'],
		['Pauschale für Gartendienst', 'flat rate for Gartendienst']
	])('translates the exclusion reason %s and dates outside calendar years', (reason, label) => {
		const period = { start: '2025-07-01', end: '2026-06-30', days: 365 };
		const statement = sampleStatement({
			period,
			excluded: [
				{
					itemId: 'extra',
					description: 'Gartendienst',
					categoryName: 'Gartendienst',
					amount: 1200,
					reason
				}
			]
		});
		const appendix = appendicesOf(statementLetter(statement))[1];
		expect(appendix.title).toContain('01/07/2025 – 30/06/2026');
		expect(JSON.stringify(appendix)).toContain(`Not included (${label}): Gartendienst €12.00`);
	});

	it('translates all settlement variants: credit, balanced, manual, legacy transfer, and late limits', () => {
		const creditText = JSON.stringify(
			appendicesOf(
				statementLetter(sampleStatement({ balance: -5000, posted: -5000, dueDate: '2026-04-14' }))
			)[1]
		);
		expect(creditText).toContain('credit (Guthaben) €50.00');
		expect(creditText).toContain('refund the credit of €50.00 by 14/04/2026');

		const balancedText = JSON.stringify(
			appendicesOf(statementLetter(sampleStatement({ balance: 0, posted: 0 })))[1]
		);
		expect(balancedText).toContain('costs and prepayments balance out');
		expect(balancedText).toContain('No payment or refund is due.');

		const manualText = JSON.stringify(
			appendicesOf(statementLetter(sampleStatement({ paymentRoute: 'manual' })))[1]
		);
		expect(manualText).toContain('coordinate the payment method with us');

		const legacyText = JSON.stringify(
			appendicesOf(statementLetter(sampleStatement({ paymentRoute: undefined })))[1]
		);
		expect(legacyText).toContain('to account IBAN DE89370400440532013000 (Commerzbank)');

		const lateZero = JSON.stringify(
			appendicesOf(statementLetter(sampleStatement({ balance: 10000, posted: 0 })))[1]
		);
		expect(lateZero).toContain('is not claimed');

		const lateUnpaid = JSON.stringify(
			appendicesOf(
				statementLetter(sampleStatement({ balance: 10000, unpaidPrepayments: 4000, posted: 4000 }))
			)[1]
		);
		expect(lateUnpaid).toContain('only claim the €40.00 in prepayments that were not paid');

		const latePrevious = JSON.stringify(
			appendicesOf(
				statementLetter(sampleStatement({ balance: 10000, unpaidPrepayments: 0, posted: 6000 }))
			)[1]
		);
		expect(latePrevious).toContain('timely settled balance remains binding');
	});
});
