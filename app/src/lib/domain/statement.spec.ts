import { describe, expect, it } from 'vitest';
import type { Meter, Reading } from './consumption';
import { prepaymentBasis, projectPrepayments } from './prepayment-forecast';
import {
	balanceLabel,
	changeLabel,
	computeStatement,
	leaseLabel,
	objectionDeadline,
	periodLabel,
	personsOn,
	statementDeadline,
	suggestedPrepayments,
	taxReliefTotals,
	validatePeriod,
	type LeaseStatement,
	type LedgerCharge,
	type LedgerPayment,
	type StatementInput,
	type StatementItem,
	type StatementKey,
	type StatementLease,
	type StatementWarning
} from './statement';

// The reference scenario: Lindenstraße 4 (residential, vacancyPersons 1) with three units and the
// year 2025. Every lease pays its rent of 600 € plus prepayments in full each month.
//
//   EG  72,5 m², lease all year, 2 persons, prepayments 150 + 50 € (ledger from February, so
//       January's prepayment comes from the rent history: 11 paid months + 1 from history)
//   OG  64 m², tenant change on 30 June: lease A (2 persons, 120 + 60 €) until 30 June, lease B
//       (1 person, 100 + 50 €) from 1 July; the heat meter was read on 30 June
//   DG  48 m², lease (1 person, 80 + 40 €) until 31 August, vacant from 1 September, no reading
//       at the change
//
// Cost items: Grundsteuer 1.200 € (area), Müll 600 € (persons), Hausmeister 900 € (units),
// Heizung 3.000 € (mixed 70/30 on heat meters EG 1.000 kWh, OG 600 + 400 kWh, DG 200 kWh; CO₂
// data 25.000 kWh gas, 5.025 kg, 300 € CO₂ cost), Verwaltung 500 € (not allocable).

const period = { start: '2025-01-01', end: '2025-12-31' };

const reading = (readAt: string, value: number, estimated = false): Reading => ({
	readAt,
	value,
	estimated
});

const meter = (id: string, unitId: string, readings: Reading[], overrides: Partial<Meter> = {}) =>
	({
		id,
		unitId,
		kind: 'heat',
		unit: 'kWh',
		installedAt: null,
		removedAt: null,
		readings,
		...overrides
	}) as Meter;

/** `rent` charges for the months, 600 € base rent and the same prepayments every month. */
function charges(months: string[], operating: number, heating: number): LedgerCharge[] {
	return months.map((period) => ({
		kind: 'rent',
		period,
		dueDate: `${period}-03`,
		amount: 60000 + operating + heating,
		operatingCostPrepayment: operating,
		heatingCostPrepayment: heating
	}));
}

/** Pays every charge in full on the 5th of its month. */
function paidInFull(rows: LedgerCharge[]): LedgerPayment[] {
	return rows.map((charge) => ({ date: `${charge.period}-05`, amount: charge.amount }));
}

const months = (from: number, to: number) =>
	Array.from({ length: to - from + 1 }, (_, i) => `2025-${String(from + i).padStart(2, '0')}`);

function lease(
	id: string,
	unitIds: string[],
	range: { start: string; end: string | null },
	persons: number,
	prepayments: { operating: number; heating: number; months: string[] },
	tenant: { salutation: string; firstName: string; lastName: string },
	overrides: Partial<StatementLease> = {}
): StatementLease {
	return {
		id,
		kind: 'residential',
		startDate: range.start,
		endDate: range.end,
		operatingCostModel: 'prepayment',
		heatingCostModel: 'prepayment',
		ledgerStart: null,
		unitIds,
		tenants: [{ ...tenant, street: null, postalCode: null, city: null }],
		persons: [{ validFrom: range.start, persons }],
		rentHistory: [
			{
				validFrom: range.start,
				baseRent: 60000,
				parkingRent: 0,
				operatingCostPrepayment: prepayments.operating,
				heatingCostPrepayment: prepayments.heating,
				status: 'approved'
			}
		],
		charges: charges(prepayments.months, prepayments.operating, prepayments.heating),
		payments: paidInFull(charges(prepayments.months, prepayments.operating, prepayments.heating)),
		...overrides
	};
}

function item(
	id: string,
	description: string,
	categoryId: string,
	allocationKeyId: string,
	amount: number,
	overrides: Partial<StatementItem> = {}
): StatementItem {
	return {
		id,
		description,
		supplier: null,
		categoryId,
		allocationKeyId,
		billingCircleId: null,
		periodStart: '2025-01-01',
		periodEnd: '2025-12-31',
		amount,
		allocable: true,
		fuel: null,
		fuelKwh: null,
		co2Kg: null,
		co2Cost: null,
		unitAmounts: [],
		association: null,
		...overrides
	};
}

const key = (
	id: string,
	name: string,
	kind: StatementKey['kind'],
	extra: Partial<StatementKey> = {}
) =>
	({
		id,
		name,
		kind,
		meterKind: null,
		consumptionPercent: null,
		heatedArea: false,
		shares: [],
		...extra
	}) as StatementKey;

function scenario(): StatementInput {
	return {
		property: {
			id: 'p',
			name: 'Lindenstraße 4',
			street: 'Lindenstraße 4',
			postalCode: '10115',
			city: 'Berlin',
			vacancyPersons: 1,
			buildingUse: 'residential'
		},
		period,
		units: [
			{ id: 'eg', name: 'EG', kind: 'apartment', floorArea: 72.5, heatedArea: null },
			{ id: 'og', name: 'OG', kind: 'apartment', floorArea: 64, heatedArea: null },
			{ id: 'dg', name: 'DG', kind: 'apartment', floorArea: 48, heatedArea: null }
		],
		leases: [
			lease(
				'l-eg',
				['eg'],
				{ start: '2024-06-01', end: null },
				2,
				{ operating: 15000, heating: 5000, months: months(2, 12) },
				{ salutation: 'Herr', firstName: 'Max', lastName: 'Müller' },
				{ ledgerStart: '2025-02-01' }
			),
			lease(
				'l-og-a',
				['og'],
				{ start: '2023-01-01', end: '2025-06-30' },
				2,
				{ operating: 12000, heating: 6000, months: months(1, 6) },
				{ salutation: 'Frau', firstName: 'Anna', lastName: 'Alt' }
			),
			lease(
				'l-og-b',
				['og'],
				{ start: '2025-07-01', end: null },
				1,
				{ operating: 10000, heating: 5000, months: months(7, 12) },
				{ salutation: 'Herr', firstName: 'Bernd', lastName: 'Neu' }
			),
			lease(
				'l-dg',
				['dg'],
				{ start: '2022-01-01', end: '2025-08-31' },
				1,
				{ operating: 8000, heating: 4000, months: months(1, 8) },
				{ salutation: 'Frau', firstName: 'Dora', lastName: 'Dach' }
			)
		],
		items: [
			item('i-grundsteuer', 'Grundsteuer 2025', 'c-grundsteuer', 'k-area', 120000),
			item('i-muell', 'Müllabfuhr', 'c-muell', 'k-persons', 60000),
			item('i-hausmeister', 'Hausmeister', 'c-hausmeister', 'k-units', 90000),
			item('i-heizung', 'Gasrechnung', 'c-heizung', 'k-heat', 300000, {
				fuel: 'gas',
				fuelKwh: 25000,
				co2Kg: 5025,
				co2Cost: 30000
			}),
			item('i-verwaltung', 'Hausverwaltung', 'c-verwaltung', 'k-units', 50000)
		],
		categories: [
			{
				id: 'c-grundsteuer',
				name: 'Grundsteuer',
				betrkvItem: 1,
				allocable: true,
				consumptionBased: false
			},
			{
				id: 'c-muell',
				name: 'Müllbeseitigung',
				betrkvItem: 8,
				allocable: true,
				consumptionBased: false
			},
			{
				id: 'c-hausmeister',
				name: 'Hauswart',
				betrkvItem: 14,
				allocable: true,
				consumptionBased: false
			},
			{ id: 'c-heizung', name: 'Heizung', betrkvItem: 4, allocable: true, consumptionBased: true },
			{
				id: 'c-verwaltung',
				name: 'Verwaltungskosten (nicht umlagefähig)',
				betrkvItem: null,
				allocable: false,
				consumptionBased: false
			}
		],
		keys: [
			key('k-area', 'Wohnfläche', 'area'),
			key('k-persons', 'Personen', 'persons'),
			key('k-units', 'Einheiten', 'units'),
			key('k-heat', 'Heizung 70/30', 'mixed', { meterKind: 'heat', consumptionPercent: 70 })
		],
		circles: [],
		meters: [
			meter('m-eg', 'eg', [reading('2025-01-01', 0), reading('2025-12-31', 1000)]),
			meter('m-og', 'og', [
				reading('2025-01-01', 0),
				reading('2025-06-30', 600),
				reading('2025-12-31', 1000)
			]),
			meter('m-dg', 'dg', [reading('2025-01-01', 0), reading('2025-12-31', 200)])
		],
		landlord: {
			name: 'Erika Vermieter',
			street: 'Musterstraße 1',
			postalCode: '10115',
			city: 'Berlin',
			iban: 'DE02120300000000202051',
			bankName: 'DKB'
		}
	};
}

const options = { today: '2026-03-15' };

/**
 * The warnings without the Mieterbund hints, which the small test houses with round amounts set
 * off; they have their own test.
 */
function findings(result: { property: { warnings: StatementWarning[] } }): StatementWarning[] {
	return result.property.warnings.filter((warning) => warning.code !== 'above_benchmark');
}

function lineAmounts(statement: LeaseStatement): Record<string, number> {
	return Object.fromEntries(statement.lines.map((line) => [line.categoryName, line.amount]));
}

describe('computeStatement with the reference scenario', () => {
	const result = computeStatement(scenario(), options);
	const byLease = Object.fromEntries(result.leases.map((lease) => [lease.leaseId, lease]));

	it('derives the property totals', () => {
		// Costs 1.200 + 600 + 900 + 3.000 + 500 = 6.200 €; Verwaltung is not allocable.
		expect(result.property.costsTotal).toBe(620000);
		expect(result.property.allocableTotal).toBe(570000);
		expect(result.property.nonAllocableTotal).toBe(50000);
		// CO₂: 5.025 kg / 184,5 m² = 27,24 kg/m² → tier 27–32 → landlord 40 % of 300 € = 120 €.
		expect(result.property.landlordCo2Share).toBe(12000);
		expect(result.property.items.find((i) => i.itemId === 'i-heizung')?.co2).toMatchObject({
			fuel: 'gas',
			co2Kg: 5025,
			co2Cost: 30000,
			area: 184.5,
			landlordPercent: 40,
			landlordAmount: 12000,
			tenantAmount: 18000
		});
		expect(result.property.leaseCount).toBe(4);
		expect(result.property.deadline).toBe('2026-12-31');
		expect(result.property.late).toBe(false);
		// Only the DG change without a Zwischenablesung is reported.
		expect(findings(result).map((warning) => warning.code)).toEqual(['no_interim_reading']);
		expect(findings(result)[0]).toMatchObject({
			blocking: false,
			unitId: 'dg',
			href: '/objekte/p/zaehler?meter=m-dg'
		});
	});

	it('allocates the EG share: area, persons, units and the 70/30 heating split', () => {
		const eg = byLease['l-eg'];
		expect(eg.occupancy).toEqual({ start: '2025-01-01', end: '2025-12-31', days: 365 });
		expect(eg.persons).toEqual([{ from: '2025-01-01', to: '2025-12-31', persons: 2 }]);
		expect(lineAmounts(eg)).toEqual({
			// Grundsteuer 1.200 € × 72,5 / 184,5 m² = 471,544… → 471,54 € (largest remainder goes to DG).
			Grundsteuer: 47154,
			// Person-days: EG 2 × 365 = 730, OG 2 × 181 + 1 × 184 = 546, DG 1 × 243 + vacancy 1 × 122 = 365,
			// total 1.641; Müll 600 € × 730 / 1.641 = 266,910… → 266,91 €.
			Müllbeseitigung: 26691,
			// Hausmeister 900 € / 3 units = 300 €.
			Hauswart: 30000,
			// Heizung: 3.000 € − 120 € CO₂ landlord share = 2.880 €; 70 % = 2.016 € by consumption
			// (EG 1.000 of 2.200 kWh → 916,363… → 916,37 € with the remainder), 30 % = 864 € by area
			// (72,5 / 184,5 → 339,512… → 339,51 €): 916,37 + 339,51 = 1.255,88 €.
			Heizung: 125588
		});
		const heating = eg.lines.find((line) => line.categoryName === 'Heizung')!;
		expect(heating).toMatchObject({
			heating: true,
			itemTotal: 300000,
			allocated: 288000,
			keyName: 'Heizung 70/30',
			keyKind: 'mixed',
			keyTotal: '70 % nach Verbrauch: 2.200 kWh · 30 % nach Fläche: 184,5 m²'
		});
		expect(heating.share).toBe(
			'70 % nach Verbrauch: 1.000 von 2.200 kWh · 30 % nach Fläche: 72,5 m² von 184,5 m² · 365 von 365 Tagen'
		);
		expect(heating.co2?.landlordPercent).toBe(40);
		expect(eg.lines.find((line) => line.categoryName === 'Grundsteuer')).toMatchObject({
			keyTotal: '184,5 m²',
			share: '72,5 m² von 184,5 m² · 365 von 365 Tagen',
			betrkvItem: 1
		});
		expect(eg.lines.find((line) => line.categoryName === 'Müllbeseitigung')).toMatchObject({
			keyTotal: '1.641 Personentage',
			share: '730 von 1.641 Personentagen'
		});
		// 471,54 + 266,91 + 300,00 + 1.255,88 = 2.294,33 €.
		expect(eg.costsTotal).toBe(229433);
		// Prepayments: 11 paid months (February to December) plus January from the rent history,
		// each 150 + 50 € = 200 €: 2.400 €.
		expect(eg.prepayments).toHaveLength(12);
		expect(eg.prepayments[0]).toEqual({
			period: '2025-01',
			charged: 20000,
			operatingCostPrepayment: 15000,
			heatingCostPrepayment: 5000,
			amount: 20000,
			source: 'history'
		});
		expect(eg.prepayments[1]).toMatchObject({ source: 'ledger', charged: 20000, amount: 20000 });
		expect(eg.prepaymentsTotal).toBe(240000);
		expect(eg.unpaidPrepayments).toBe(0);
		// 2.294,33 − 2.400,00 = −105,67 € Guthaben.
		expect(eg.balance).toBe(-10567);
		expect(balanceLabel(eg.balance)).toBe('Guthaben');
		expect(eg.excluded).toEqual([]);
		expect(eg.warnings).toEqual([]);
		expect(eg.deadline).toBe('2026-12-31');
	});

	it('splits the OG unit between lease A and B by the interim reading and by days', () => {
		const a = byLease['l-og-a'];
		const b = byLease['l-og-b'];
		expect(a.occupancy).toEqual({ start: '2025-01-01', end: '2025-06-30', days: 181 });
		expect(b.occupancy).toEqual({ start: '2025-07-01', end: '2025-12-31', days: 184 });
		expect(lineAmounts(a)).toEqual({
			// OG Grundsteuer 1.200 € × 64 / 184,5 = 416,26 €; A 181 / 365 days = 206,418… → 206,42 €.
			Grundsteuer: 20642,
			// OG Müll 600 € × 546 / 1.641 = 199,63 €; A 362 of 546 person-days = 132,355… → 132,36 €.
			Müllbeseitigung: 13236,
			// OG Hausmeister 300 €; A 181 / 365 = 148,767… → 148,77 €.
			Hauswart: 14877,
			// OG heating: consumption 2.016 € × 1.000 / 2.200 = 916,36 €, A 600 of 1.000 kWh by the
			// reading of 30 June = 549,816 → 549,82 €; area 864 € × 64 / 184,5 = 299,71 €, A 181 / 365
			// days = 148,623… → 148,62 €: 698,44 €.
			Heizung: 69844
		});
		expect(lineAmounts(b)).toEqual({
			// 416,26 − 206,42
			Grundsteuer: 20984,
			// 199,63 − 132,36
			Müllbeseitigung: 6727,
			// 300,00 − 148,77
			Hauswart: 15123,
			// 916,36 − 549,82 = 366,54 and 299,71 − 148,62 = 151,09
			Heizung: 51763
		});
		const heatingA = a.lines.find((line) => line.categoryName === 'Heizung')!;
		expect(heatingA.method).toBe('readings');
		expect(heatingA.share).toContain('davon 600 kWh laut Zwischenablesung');
		expect(heatingA.share).toContain('181 von 365 Tagen');
		expect(a.lines.find((line) => line.categoryName === 'Müllbeseitigung')?.share).toBe(
			'546 von 1.641 Personentagen · davon 362 Personentage'
		);
		// A: 206,42 + 132,36 + 148,77 + 698,44 = 1.185,99 €; prepayments 6 × 180 € = 1.080 €.
		expect(a.costsTotal).toBe(118599);
		expect(a.prepaymentsTotal).toBe(108000);
		expect(a.balance).toBe(10599);
		// B: 209,84 + 67,27 + 151,23 + 517,63 = 945,97 €; prepayments 6 × 150 € = 900 €.
		expect(b.costsTotal).toBe(94597);
		expect(b.prepaymentsTotal).toBe(90000);
		expect(b.balance).toBe(4597);
	});

	it('splits the DG unit between the lease and the vacancy by Gradtagszahlen', () => {
		const dg = byLease['l-dg'];
		expect(dg.occupancy.days).toBe(243);
		expect(lineAmounts(dg)).toEqual({
			// DG Grundsteuer 312,20 €; 243 / 365 days = 207,848… → 207,85 €.
			Grundsteuer: 20785,
			// DG Müll 133,46 €; 243 of 365 person-days = 88,851… → 88,85 € (vacancy 44,61 €).
			Müllbeseitigung: 8885,
			// DG Hausmeister 300 €; 243 / 365 = 199,726… → 199,73 €.
			Hauswart: 19973,
			// DG heating: consumption 2.016 € × 200 / 2.200 = 183,27 €, no reading on 31 August, so
			// Gradtagszahlen January–August 610 of 1.000: 111,794… → 111,79 €; area 864 € × 48 / 184,5
			// = 224,78 €, 243 / 365 days = 149,648… → 149,65 €: 261,44 €.
			Heizung: 26144
		});
		const heating = dg.lines.find((line) => line.categoryName === 'Heizung')!;
		expect(heating.method).toBe('degree_days');
		expect(heating.share).toContain('davon 61 % nach Gradtagszahlen');
		// 207,85 + 88,85 + 199,73 + 261,44 = 757,87 €; prepayments 8 × 120 € = 960 €.
		expect(dg.costsTotal).toBe(75787);
		expect(dg.prepaymentsTotal).toBe(96000);
		expect(dg.balance).toBe(-20213);
		expect(dg.warnings.map((warning) => warning.code)).toEqual(['no_interim_reading']);
		// The vacancy: 104,35 + 44,61 + 100,27 + 71,48 + 75,13 = 395,84 € stay with the landlord.
		expect(result.property.vacancyShare).toBe(39584);
		expect(result.property.items.find((i) => i.itemId === 'i-muell')?.vacancyShare).toBe(4461);
	});

	it('adds up: every allocated cent lands on a lease or the vacancy', () => {
		const leaseSum = result.leases.reduce((sum, lease) => sum + lease.costsTotal, 0);
		// 2.294,33 + 1.185,99 + 945,97 + 757,87 + 395,84 = 5.580,00 = 5.700 − 120 € CO₂.
		expect(leaseSum + result.property.vacancyShare).toBe(558000);
		expect(result.property.nachzahlungen).toBe(10599 + 4597);
		expect(result.property.guthaben).toBe(10567 + 20213);
		expect(result.property.excludedTotal).toBe(0);
		expect(result.property.unallocatedTotal).toBe(0);
		expect(result.property.leases.map((lease) => lease.label)).toEqual([
			'DG · Dora Dach',
			'OG · Anna Alt',
			'EG · Max Müller',
			'OG · Bernd Neu'
		]);
	});

	it('leaves the approval fields empty', () => {
		expect(result.property.approvedOn).toBeNull();
		for (const lease of result.leases) {
			expect(lease.landlord.name).toBe('Erika Vermieter');
			expect(lease.property.name).toBe('Lindenstraße 4');
			expect(lease.approvedOn).toBeNull();
			expect(lease.dueDate).toBeNull();
			expect(lease.posted).toBeNull();
		}
	});

	it('is deterministic', () => {
		expect(computeStatement(scenario(), options)).toEqual(result);
	});
});

describe('computeStatement by heated area (§ 7 Abs. 1 Satz 5 HeizKV)', () => {
	// EG has a heated Hobbyraum (82,5 m² heated of 72,5 m²), OG an unheated Wintergarten (54 of
	// 64 m²), DG none: it counts with its 48 m² floor area. Total 82,5 + 54 + 48 = 184,5 m².
	function heated() {
		const input = scenario();
		input.units = input.units.map((unit) =>
			unit.id === 'eg'
				? { ...unit, heatedArea: 82.5 }
				: unit.id === 'og'
					? { ...unit, heatedArea: 54 }
					: unit
		);
		return input;
	}

	it('weighs the area part of a heating key by the heated area, the floor area where none', () => {
		const input = heated();
		input.keys = input.keys.map((k) => (k.id === 'k-heat' ? { ...k, heatedArea: true } : k));
		const eg = computeStatement(input, options).leases.find((l) => l.leaseId === 'l-eg')!;
		const heating = eg.lines.find((line) => line.categoryName === 'Heizung')!;
		expect(heating.keyTotal).toBe(
			'70 % nach Verbrauch: 2.200 kWh · 30 % nach beheizter Fläche: 184,5 m²'
		);
		expect(heating.share).toBe(
			'70 % nach Verbrauch: 1.000 von 2.200 kWh · 30 % nach beheizter Fläche: 82,5 m² von 184,5 m² · 365 von 365 Tagen'
		);
		// 864 € × 82,5 / 184,5 = 386,341… → 386,34 € by area, plus the same 916,37 € by consumption.
		expect(heating.amount).toBe(91637 + 38634);
		// The Grundsteuer stays on the floor area.
		expect(lineAmounts(eg).Grundsteuer).toBe(47154);
	});

	it('keeps the floor area for a key that does not choose the heated area', () => {
		const eg = computeStatement(heated(), options).leases.find((l) => l.leaseId === 'l-eg')!;
		expect(lineAmounts(eg).Heizung).toBe(125588);
	});

	it('takes the heated area for an area key that chooses it', () => {
		const input = heated();
		input.keys = input.keys.map((k) => (k.id === 'k-area' ? { ...k, heatedArea: true } : k));
		const eg = computeStatement(input, options).leases.find((l) => l.leaseId === 'l-eg')!;
		expect(eg.lines.find((line) => line.categoryName === 'Grundsteuer')).toMatchObject({
			keyTotal: 'nach beheizter Fläche: 184,5 m²',
			share: 'nach beheizter Fläche: 82,5 m² von 184,5 m² · 365 von 365 Tagen'
		});
	});

	it('does not block a unit with a heated area but no floor area', () => {
		const input = heated();
		input.units[0].floorArea = null;
		input.keys = input.keys.map((k) =>
			k.id === 'k-heat' || k.id === 'k-area' ? { ...k, heatedArea: true } : k
		);
		const codes = computeStatement(input, options).property.warnings.map((w) => w.code);
		expect(codes).not.toContain('missing_area');
	});
});

describe('computeStatement prepayments', () => {
	// EG alone, rent account from January: 600 + 150 + 50 € charged each month of 2025.
	function eg(payments: LedgerPayment[], extra: LedgerCharge[] = []): LeaseStatement {
		const input = scenario();
		input.leases[0] = {
			...input.leases[0],
			ledgerStart: null,
			startDate: '2025-01-01',
			charges: [...charges(months(1, 12), 15000, 5000), ...extra],
			payments
		};
		return computeStatement(input, options).leases.find((lease) => lease.leaseId === 'l-eg')!;
	}
	const pay = (date: string, amount: number): LedgerPayment => ({ date, amount });
	const elevenMonths = months(1, 11).map((month) => pay(`${month}-05`, 80000));

	it('credits no prepayments when the main unit lies in another property', () => {
		// A parking space here, the flat (and the prepayments) in another property: crediting
		// them in both statements would refund them twice.
		const input = scenario();
		input.leases[0] = { ...input.leases[0], prepaymentsElsewhere: true };
		const result = computeStatement(input, options);
		const statement = result.leases.find((lease) => lease.leaseId === 'l-eg')!;
		expect(statement.prepayments).toEqual([]);
		expect(statement.prepaymentsTotal).toBe(0);
		expect(statement.balance).toBe(statement.costsTotal);
		expect(statement.warnings).toContainEqual(
			expect.objectContaining({ code: 'prepayments_elsewhere', blocking: false })
		);
	});

	it('credits only the prepayments that were paid', () => {
		// December unpaid: 11 × 200 € = 2.200 € paid, the 200 € of December are open.
		const unpaid = eg(elevenMonths);
		expect(unpaid.prepayments[11]).toEqual({
			period: '2025-12',
			charged: 20000,
			operatingCostPrepayment: 0,
			heatingCostPrepayment: 0,
			amount: 0,
			source: 'ledger'
		});
		expect(unpaid.prepaymentsTotal).toBe(220000);
		expect(unpaid.unpaidPrepayments).toBe(20000);
		// 2.294,33 − 2.200,00 = 94,33 € Nachzahlung instead of a Guthaben of 105,67 €.
		expect(unpaid.balance).toBe(9433);
	});

	it('takes a partial payment of a month for its prepayments first', () => {
		// 500 € of December's 800 €: the 200 € of prepayments are paid, 300 € of the rent are not.
		const mostly = eg([...elevenMonths, pay('2025-12-05', 50000)]);
		expect(mostly.prepayments[11]).toMatchObject({ amount: 20000, operatingCostPrepayment: 15000 });
		expect(mostly.unpaidPrepayments).toBe(0);
		// 100 € of December's 800 €: half of the prepayments, split 3 : 1 like 150 : 50 €.
		const little = eg([...elevenMonths, pay('2025-12-05', 10000)]);
		expect(little.prepayments[11]).toMatchObject({
			charged: 20000,
			operatingCostPrepayment: 7500,
			heatingCostPrepayment: 2500,
			amount: 10000
		});
		expect(little.prepaymentsTotal).toBe(230000);
		expect(little.unpaidPrepayments).toBe(10000);
	});

	it('settles the oldest charges first, with due credits but without later payments', () => {
		// No payment in March: the eleven payments cover January to November, so it is December
		// that stays open, as on the rent account.
		const noMarch = months(1, 12)
			.filter((month) => month !== '2025-03')
			.map((month) => pay(`${month}-05`, 80000));
		const statement = eg(noMarch);
		expect(statement.prepayments.map((month) => month.amount)).toEqual([
			...Array(11).fill(20000),
			0
		]);
		// A Guthaben of the year before (due) settles 200 € more; a payment after today does not.
		const credit: LedgerCharge = {
			kind: 'statement_balance',
			period: '2024-12',
			dueDate: '2025-04-15',
			amount: -20000,
			operatingCostPrepayment: 0,
			heatingCostPrepayment: 0
		};
		expect(eg([...noMarch, pay('2026-03-20', 60000)], [credit]).prepaymentsTotal).toBe(240000);
		expect(eg([...noMarch, pay('2026-03-20', 60000)]).prepaymentsTotal).toBe(220000);
		// A Nachzahlung of 700 € due on 02.01.2025 is settled before the months of 2025, so only
		// 100 € are left for December; one that is not due yet comes last.
		const twelveMonths = [...elevenMonths, pay('2025-12-05', 80000)];
		const due = { ...credit, dueDate: '2025-01-02', amount: 70000 };
		expect(eg(twelveMonths, [due]).prepayments[11].amount).toBe(10000);
		expect(eg(twelveMonths, [{ ...due, dueDate: null }]).prepaymentsTotal).toBe(240000);
	});

	it('credits an ended lease only what it paid', () => {
		// DG ran until 31 August and paid six of its eight months: 6 × 120 € instead of 8 × 120 €.
		const input = scenario();
		const dg = input.leases.find((lease) => lease.id === 'l-dg')!;
		dg.payments = dg.payments.slice(0, 6);
		const statement = computeStatement(input, options).leases.find((l) => l.leaseId === 'l-dg')!;
		expect(statement.prepaymentsTotal).toBe(72000);
		expect(statement.unpaidPrepayments).toBe(24000);
		// 757,87 − 720,00 = 37,87 € Nachzahlung.
		expect(statement.balance).toBe(3787);
	});

	it('counts no Pauschale as a prepayment', () => {
		const input = scenario();
		input.leases[0].heatingCostModel = 'flat';
		const statement = computeStatement(input, options).leases.find((l) => l.leaseId === 'l-eg')!;
		expect(statement.prepayments[5]).toMatchObject({
			charged: 15000,
			operatingCostPrepayment: 15000,
			heatingCostPrepayment: 0
		});
	});
});

describe('computeStatement warnings', () => {
	function small(overrides: Partial<StatementInput> = {}): StatementInput {
		const base = scenario();
		return {
			...base,
			units: [
				{ id: 'eg', name: 'EG', kind: 'apartment', floorArea: 60, heatedArea: null },
				{ id: 'og', name: 'OG', kind: 'apartment', floorArea: 40, heatedArea: null }
			],
			leases: [
				lease(
					'l-eg',
					['eg'],
					{ start: '2025-01-01', end: null },
					2,
					{ operating: 10000, heating: 5000, months: months(1, 12) },
					{ salutation: 'Herr', firstName: 'Max', lastName: 'Müller' }
				),
				lease(
					'l-og',
					['og'],
					{ start: '2025-01-01', end: null },
					1,
					{ operating: 10000, heating: 5000, months: months(1, 12) },
					{ salutation: 'Frau', firstName: 'Anna', lastName: 'Alt' }
				)
			],
			items: [item('i-grundsteuer', 'Grundsteuer', 'c-grundsteuer', 'k-area', 100000)],
			meters: [
				meter('m-eg', 'eg', [reading('2025-01-01', 0), reading('2025-12-31', 600)]),
				meter('m-og', 'og', [reading('2025-01-01', 0), reading('2025-12-31', 400)])
			],
			...overrides
		};
	}

	it('blocks approval while a floor area is missing, since the other units would carry its share', () => {
		const input = small();
		input.units[1].floorArea = null;
		const result = computeStatement(input, options);
		expect(result.property.warnings).toEqual([
			{
				code: 'missing_area',
				identity: expect.any(Array),
				blocking: true,
				unitId: 'og',
				href: '/objekte/p/einheiten/og/bearbeiten',
				message:
					'Für die Einheit OG fehlt die Wohnfläche; ohne sie bekämen die anderen Einheiten ihren Anteil nach Fläche. Trag die Fläche ein, bevor du die Abrechnung freigibst.'
			}
		]);
		// Unblocked, EG would carry the whole 1.000 €, OG nothing.
		expect(result.leases.find((l) => l.leaseId === 'l-eg')?.costsTotal).toBe(100000);
		expect(result.leases.find((l) => l.leaseId === 'l-og')?.costsTotal).toBe(0);
	});

	it('blocks approval while a reading is lower than the one before it', () => {
		// EG 1.000 → 100 (a typo), OG 0 → 100: without the block OG would carry everything.
		const result = computeStatement(
			small({
				items: [item('i-heizung', 'Fernwärme', 'c-heizung', 'k-consumption', 60000)],
				keys: [key('k-consumption', 'Wärme', 'consumption', { meterKind: 'heat' })],
				meters: [
					meter('m-eg', 'eg', [reading('2025-01-01', 1000), reading('2025-12-31', 100)]),
					meter('m-og', 'og', [reading('2025-01-01', 0), reading('2025-12-31', 100)])
				]
			}),
			options
		);
		expect(result.property.warnings).toMatchObject([
			{
				code: 'decreasing_reading',
				blocking: true,
				unitId: 'eg',
				meterId: 'm-eg',
				href: '/objekte/p/zaehler?meter=m-eg'
			}
		]);
	});

	it('blocks approval while a reading is missing and clears it with an estimate', () => {
		const heat = (meters: Meter[]) =>
			small({
				items: [item('i-heizung', 'Fernwärme', 'c-heizung', 'k-consumption', 100000)],
				keys: [key('k-consumption', 'Wärme', 'consumption', { meterKind: 'heat' })],
				meters
			});
		const missing = computeStatement(
			heat([
				meter('m-eg', 'eg', [reading('2025-01-01', 0)]),
				meter('m-og', 'og', [reading('2025-01-01', 0), reading('2025-12-31', 400)])
			]),
			options
		);
		expect(missing.property.warnings).toMatchObject([
			{
				code: 'missing_reading',
				blocking: true,
				unitId: 'eg',
				meterId: 'm-eg',
				href: '/objekte/p/zaehler?meter=m-eg'
			}
		]);
		// Without a value EG weighs 0, so OG carries everything for now.
		expect(missing.leases.find((l) => l.leaseId === 'l-og')?.costsTotal).toBe(100000);

		const estimated = computeStatement(
			heat([
				meter('m-eg', 'eg', [reading('2025-01-01', 0), reading('2025-12-31', 900, true)]),
				meter('m-og', 'og', [reading('2025-01-01', 0), reading('2025-12-31', 400)])
			]),
			options
		);
		// § 9a HeizKV: the estimate is reported, not blocking. EG's estimate covers 60 of 100 m²,
		// more than 25 % of the area, so § 9a Abs. 2 splits the cost by area alone: EG 60 % =
		// 600 € instead of 900 / 1.300 kWh = 692,31 € by the estimated consumption.
		expect(estimated.property.warnings.map((w) => [w.code, w.blocking])).toEqual([
			['estimated_reading', false],
			['estimated_share', false]
		]);
		expect(estimated.property.warnings[1].message).toContain('nur nach Fläche verteilt');
		const eg = estimated.leases.find((l) => l.leaseId === 'l-eg')!;
		expect(eg.costsTotal).toBe(60000);
		expect(eg.lines[0].share).toBe(
			'nach Fläche statt Verbrauch (§ 9a Abs. 2 HeizKV): 60 m² von 100 m² · 365 von 365 Tagen'
		);
		expect(eg.lines[0].keyTotal).toBe('nach Fläche statt Verbrauch (§ 9a Abs. 2 HeizKV): 100 m²');
		// Not split by consumption after all, so the Prüfprotokoll does not certify it.
		expect(eg.lines[0].heizkv).toBe(false);
		const measured = computeStatement(
			heat([
				meter('m-eg', 'eg', [reading('2025-01-01', 0), reading('2025-12-31', 900)]),
				meter('m-og', 'og', [reading('2025-01-01', 0), reading('2025-12-31', 400)])
			]),
			options
		);
		expect(measured.leases.every((lease) => lease.lines.every((line) => line.heizkv))).toBe(true);

		// Estimates on 40 of 100 m² (OG) under a 70/30 key: the 70 % part moves to the area too.
		const mixed = computeStatement(
			small({
				items: [item('i-heizung', 'Fernwärme', 'c-heizung', 'k-mixed', 100000)],
				keys: [
					key('k-mixed', 'Heizung 70/30', 'mixed', { meterKind: 'heat', consumptionPercent: 70 })
				],
				meters: [
					meter('m-eg', 'eg', [reading('2025-01-01', 0), reading('2025-12-31', 600)]),
					meter('m-og', 'og', [reading('2025-01-01', 0), reading('2025-12-31', 400, true)])
				]
			}),
			options
		);
		// 700 € × 60 % + 300 € × 60 % = 600 €.
		expect(mixed.leases.find((l) => l.leaseId === 'l-eg')?.costsTotal).toBe(60000);
	});

	it('applies the HeizKV fallback only to hot water when water bills share its meter', () => {
		// Each flat used 20 m³. Only the hot water charge falls back to the 60/40 floor areas.
		const waterMeter = (
			id: string,
			unitId: string,
			kind: Meter['kind'],
			value: number,
			estimated = false
		) =>
			meter(id, unitId, [reading(period.start, 0), reading(period.end, value, estimated)], {
				kind,
				unit: 'm³'
			});
		const input = small({
			meters: [
				waterMeter('cold-eg', 'eg', 'cold_water', 10),
				waterMeter('hot-eg', 'eg', 'hot_water', 10, true),
				waterMeter('cold-og', 'og', 'cold_water', 15),
				waterMeter('hot-og', 'og', 'hot_water', 5)
			],
			categories: [
				{
					id: 'water',
					name: 'Wasserversorgung',
					betrkvItem: 2,
					allocable: true,
					consumptionBased: false
				},
				{
					id: 'sewage',
					name: 'Entwässerung',
					betrkvItem: 3,
					allocable: true,
					consumptionBased: false
				},
				{ id: 'hot', name: 'Warmwasser', betrkvItem: 5, allocable: true, consumptionBased: true }
			],
			keys: [
				key('total', 'Wasser gesamt', 'consumption', { meterKind: 'water' }),
				key('mixed', 'Wasser 80/20', 'mixed', { meterKind: 'water', consumptionPercent: 80 }),
				key('hot', 'Warmwasser 70/30', 'mixed', { meterKind: 'hot_water', consumptionPercent: 70 })
			],
			items: [
				item('i-water', 'Frischwasser', 'water', 'total', 10000),
				item('i-sewage', 'Abwasser', 'sewage', 'mixed', 10000),
				item('i-hot', 'Warmwasser', 'hot', 'hot', 10000)
			]
		});
		const result = computeStatement(input, options);
		const eg = result.leases.find((lease) => lease.leaseId === 'l-eg')!;
		expect(lineAmounts(eg)).toEqual({
			Wasserversorgung: 5000,
			Entwässerung: 5200,
			Warmwasser: 6000
		});
		expect(eg.lines[0].share).toBe('20 von 40 m³ (geschätzt)');
		expect(findings(result)).toMatchObject([
			{ code: 'estimated_reading', meterId: 'hot-eg', href: '/objekte/p/zaehler?meter=hot-eg' },
			{ code: 'estimated_share', message: expect.stringContaining('Warmwasser') }
		]);
	});

	it('requires a water meter that can measure consumption during the period', () => {
		const input = small({
			categories: [
				{
					id: 'water',
					name: 'Wasserversorgung',
					betrkvItem: 2,
					allocable: true,
					consumptionBased: false
				}
			],
			items: [item('i-water', 'Wasser', 'water', 'total', 10000)],
			keys: [key('total', 'Wasser gesamt', 'consumption', { meterKind: 'water' })],
			meters: [
				meter('old', 'eg', [], { kind: 'hot_water', unit: 'm³', removedAt: '2024-12-31' }),
				meter('future', 'eg', [], { kind: 'cold_water', unit: 'm³', installedAt: '2026-01-01' }),
				meter('og', 'og', [reading(period.start, 0), reading(period.end, 20)], {
					kind: 'cold_water',
					unit: 'm³'
				})
			]
		});
		expect(findings(computeStatement(input, options))).toMatchObject([
			{ code: 'missing_meter', blocking: true, unitId: 'eg' }
		]);
		// A replacement during the period counts, even when it measured zero.
		input.meters.push(
			meter('active', 'eg', [reading('2025-03-01', 0), reading(period.end, 0)], {
				kind: 'cold_water',
				unit: 'm³',
				installedAt: '2025-03-01'
			})
		);
		const active = computeStatement(input, options);
		expect(findings(active)).toEqual([]);
		expect(active.leases.find((lease) => lease.leaseId === 'l-eg')!.lines[0].share).toBe(
			'0 von 20 m³'
		);
	});

	it('links to the meter list when no meter was in service at the tenant change', () => {
		const input = scenario();
		// OG changed tenants on 1 July, between removal and installation.
		input.meters[1] = meter('old', 'og', [reading(period.start, 0), reading('2025-06-15', 600)], {
			removedAt: '2025-06-15'
		});
		input.meters.push(
			meter('new', 'og', [reading('2025-07-15', 0), reading(period.end, 400)], {
				installedAt: '2025-07-15'
			})
		);
		const result = computeStatement(input, options);
		expect(result.property.warnings.filter((w) => w.unitId === 'og')).toMatchObject([
			{ code: 'no_interim_reading', href: '/objekte/p/zaehler' }
		]);
		const og = result.leases.find((lease) => lease.leaseId === 'l-og-a')!;
		expect(og.lines.find((line) => line.heating)?.share).toContain('1.000 von 2.200 kWh');
	});

	it('warns about a unit without a meter of the kind, but not for a parking space', () => {
		const input = small({
			items: [item('i-heizung', 'Fernwärme', 'c-heizung', 'k-consumption', 100000)],
			keys: [key('k-consumption', 'Wärme', 'consumption', { meterKind: 'heat' })],
			meters: [meter('m-eg', 'eg', [reading('2025-01-01', 0), reading('2025-12-31', 600)])]
		});
		expect(computeStatement(input, options).property.warnings).toMatchObject([
			{ code: 'missing_meter', blocking: true, unitId: 'og', href: '/objekte/p/zaehler' }
		]);
		input.units[1].kind = 'parking';
		expect(computeStatement(input, options).property.warnings).toEqual([]);
	});

	it('keeps the non-heating shares of a Pauschale lease with the landlord', () => {
		const input = small({
			items: [
				item('i-grundsteuer', 'Grundsteuer', 'c-grundsteuer', 'k-area', 100000),
				item('i-heizung', 'Fernwärme', 'c-heizung', 'k-consumption', 100000)
			],
			keys: [
				key('k-area', 'Wohnfläche', 'area'),
				key('k-consumption', 'Wärme', 'consumption', { meterKind: 'heat' })
			]
		});
		input.leases[1].operatingCostModel = 'flat';
		const result = computeStatement(input, options);
		const og = result.leases.find((l) => l.leaseId === 'l-og')!;
		// OG gets the heating line only (400 of 1.000 kWh = 400 €); the 40 % area share of the
		// Grundsteuer (400 €) is excluded and the heating prepayment alone counts.
		expect(og.lines.map((line) => [line.categoryName, line.amount])).toEqual([['Heizung', 40000]]);
		expect(og.excluded).toEqual([
			{
				itemId: 'i-grundsteuer',
				description: 'Grundsteuer',
				categoryName: 'Grundsteuer',
				amount: 40000,
				reason: 'Betriebskostenpauschale'
			}
		]);
		expect(og.prepaymentsTotal).toBe(12 * 5000);
		expect(og.balance).toBe(40000 - 60000);
		expect(result.property.excludedTotal).toBe(40000);
		expect(findings(result)).toMatchObject([
			{ code: 'flat_lease', leaseId: 'l-og', href: '/vertraege/l-og' }
		]);

		// Both Pauschale: the lease gets no statement at all.
		input.leases[1].heatingCostModel = 'flat';
		const both = computeStatement(input, options);
		expect(both.leases.map((l) => l.leaseId)).toEqual(['l-eg']);
		expect(both.property.excludedTotal).toBe(80000);
	});

	it('bills the Wartung of an Etagenheizung with the operating costs of a tenant with an own gas contract', () => {
		// Both flats heat with their own Etagenheizung and buy the gas themselves; the landlord
		// only pays the yearly Wartung (§ 2 Nr. 4d BetrKV), 120 € per heater.
		const input = small({
			items: [
				item('i-grundsteuer', 'Grundsteuer', 'c-grundsteuer', 'k-area', 100000),
				item('i-wartung', 'Wartung Gasthermen', 'c-heizung', 'k-units', 24000)
			]
		});
		for (const lease of input.leases) {
			lease.heatingCostModel = 'tenant_contract';
			lease.rentHistory[0].heatingCostPrepayment = 0;
			lease.charges = charges(months(1, 12), 10000, 0);
			lease.payments = paidInFull(lease.charges);
		}
		const result = computeStatement(input, options);
		const eg = result.leases.find((l) => l.leaseId === 'l-eg')!;
		expect(eg.ownHeatingContract).toBe(true);
		expect(eg.excluded).toEqual([]);
		expect(eg.lines.map((line) => [line.categoryName, line.amount, line.heating])).toEqual([
			['Grundsteuer', 60000, false],
			['Heizung', 12000, false]
		]);
		expect(eg.prepaymentsTotal).toBe(12 * 10000);
		expect(eg.balance).toBe(60000 + 12000 - 120000);
		// The Wartung is an operating cost: it raises the operating prepayment, not a heating one.
		expect(suggestedPrepayments(eg)).toEqual({ operating: 6000, heating: null });
		// The HeizKV does not apply to heaters the tenants supply themselves.
		expect(findings(result)).toEqual([]);
	});

	it('follows the Betriebskostenpauschale for the heating lines of a tenant with an own contract', () => {
		const input = small({
			items: [item('i-wartung', 'Wartung Gasthermen', 'c-heizung', 'k-units', 24000)]
		});
		input.leases[1].operatingCostModel = 'flat';
		input.leases[1].heatingCostModel = 'tenant_contract';
		const result = computeStatement(input, options);
		// Nothing to settle for OG: the Pauschale covers the Wartung, and no statement is made.
		expect(result.leases.map((l) => l.leaseId)).toEqual(['l-eg']);
		expect(result.property.excludedTotal).toBe(12000);
	});

	it('warns when a tenant with an own heating contract shares the fuel of the central heating', () => {
		const input = small({
			items: [item('i-heizung', 'Fernwärme', 'c-heizung', 'k-consumption', 60000)],
			keys: [key('k-consumption', 'Wärme', 'consumption', { meterKind: 'heat' })]
		});
		input.leases[1].heatingCostModel = 'tenant_contract';
		const result = computeStatement(input, options);
		expect(findings(result)).toEqual([
			{
				code: 'own_heating_share',
				identity: expect.any(Array),
				blocking: false,
				itemId: 'i-heizung',
				leaseId: 'l-og',
				href: '/betriebskosten/belege/i-heizung',
				message:
					'Beim Mietvertrag OG · Anna Alt zahlt der Mieter die Heizkosten direkt an den Versorger, er bekommt aber einen Anteil am Beleg „Fernwärme“ (240,00\u00a0€). Gehört die Wohnung nicht zur Zentralheizung, nimm sie über einen Abrechnungskreis aus diesem Beleg heraus; sonst stell die Heizkosten im Mietvertrag um.'
			}
		]);
		// EG keeps its normal heating line; the HeizKV warning stays away, EG is centrally heated.
		const eg = result.leases.find((l) => l.leaseId === 'l-eg')!;
		expect(eg.lines[0]).toMatchObject({ heating: true, heizkv: true, amount: 36000 });
		expect(eg.ownHeatingContract).toBe(false);
	});

	it('takes the amounts of a direct key from the cost item', () => {
		const input = small({
			items: [
				item('i-messdienst', 'Abrechnung Messdienst', 'c-heizung', 'k-direct', 100000, {
					unitAmounts: [
						{ unitId: 'eg', leaseId: null, amount: 65000 },
						{ unitId: 'og', leaseId: null, amount: 35000 }
					]
				})
			],
			keys: [key('k-direct', 'Beträge je Einheit', 'direct')]
		});
		const result = computeStatement(input, options);
		expect(result.leases.map((l) => [l.leaseId, l.costsTotal])).toEqual([
			['l-eg', 65000],
			['l-og', 35000]
		]);
		expect(result.leases[0].lines[0]).toMatchObject({
			keyKind: 'direct',
			keyTotal: 'laut Beleg',
			share: 'Betrag laut Beleg · 365 von 365 Tagen'
		});
		expect(result.property.warnings).toEqual([]);

		// Amounts that do not add up to the item leave the difference with the landlord.
		input.items[0].unitAmounts[1].amount = 30000;
		const short = computeStatement(input, options);
		expect(short.property.unallocatedTotal).toBe(5000);
		expect(short.property.warnings).toMatchObject([
			{ code: 'direct_mismatch', itemId: 'i-messdienst', blocking: false }
		]);

		// Amounts above the bill (650 + 380 = 1.030 € of 1.000 €) would bill the tenants for more
		// than the landlord paid: that blocks the approval.
		input.items[0].unitAmounts[1].amount = 38000;
		const over = computeStatement(input, options);
		expect(over.property.warnings).toMatchObject([
			{
				code: 'direct_mismatch',
				itemId: 'i-messdienst',
				blocking: true,
				message: expect.stringContaining(
					'ergeben 1.030,00\u00a0€, mehr als der Beleg über 1.000,00\u00a0€'
				)
			}
		]);
	});

	it('blocks a credit note whose direct amounts pass on less than the credit', () => {
		// A credit note of −1.000 €: amounts of −650 and −350 € pass it on in full.
		const input = small({
			items: [
				item('i-gutschrift', 'Gutschrift Messdienst', 'c-heizung', 'k-direct', -100000, {
					unitAmounts: [
						{ unitId: 'eg', leaseId: null, amount: -65000 },
						{ unitId: 'og', leaseId: null, amount: -35000 }
					]
				})
			],
			keys: [key('k-direct', 'Beträge je Einheit', 'direct')]
		});
		const full = computeStatement(input, options);
		expect(full.leases.map((l) => l.costsTotal)).toEqual([-65000, -35000]);
		expect(full.property.warnings).toEqual([]);

		// −650 − 300 = −950 €: the landlord would keep 50 € of the credit, so the tenants would pay
		// more than the bill. That blocks, like amounts above a bill.
		input.items[0].unitAmounts[1].amount = -30000;
		const short = computeStatement(input, options);
		expect(short.property.warnings).toEqual([
			{
				code: 'direct_mismatch',
				identity: expect.any(Array),
				blocking: true,
				itemId: 'i-gutschrift',
				href: '/betriebskosten/belege/i-gutschrift',
				message:
					'Die Beträge je Einheit der Gutschrift „Gutschrift Messdienst“ ergeben -950,00 €, die Gutschrift -1.000,00 €; die Mieter erhielten weniger als die Gutschrift. Korrigiere die Beträge, bevor du die Abrechnung freigibst.'
			}
		]);

		// −650 − 400 = −1.050 €: the tenants get 50 € more than the credit, which the landlord
		// bears, like amounts below a bill.
		input.items[0].unitAmounts[1].amount = -40000;
		const over = computeStatement(input, options);
		expect(over.property.warnings).toMatchObject([
			{ code: 'direct_mismatch', itemId: 'i-gutschrift', blocking: false }
		]);
		expect(over.property.unallocatedTotal).toBe(5000);
		expect(over.leases.map((l) => l.costsTotal)).toEqual([-65000, -40000]);
	});

	it('takes the landlord CO₂ share of a credit note off its direct amounts in proportion', () => {
		// An oil bill of 3.000 € (3.000 kg, 200 € CO₂ cost) and a credit note of −300 € (−300 kg,
		// −20 € CO₂ cost), both by amounts per unit: the building emits 2.700 kg / 100 m² = 27 kg/m²
		// → 40 %. The landlord bears 80 € of the bill's CO₂ cost (48 + 32 € off EG and OG) and gets
		// −8 € of the credit's (−4,80 and −3,20 € off the credit amounts), 72 € in all.
		const input = small({
			items: [
				item('i-oel', 'Heizöl', 'c-heizung', 'k-direct', 300000, {
					fuel: 'oil',
					co2Kg: 3000,
					co2Cost: 20000,
					unitAmounts: [
						{ unitId: 'eg', leaseId: null, amount: 180000 },
						{ unitId: 'og', leaseId: null, amount: 120000 }
					]
				}),
				item('i-gutschrift', 'Gutschrift Heizöl', 'c-heizung', 'k-direct', -30000, {
					fuel: 'oil',
					co2Kg: -300,
					co2Cost: -2000,
					unitAmounts: [
						{ unitId: 'eg', leaseId: null, amount: -18000 },
						{ unitId: 'og', leaseId: null, amount: -12000 }
					]
				})
			],
			keys: [key('k-direct', 'Beträge je Einheit', 'direct')]
		});
		const result = computeStatement(input, options);
		const credit = result.property.items.find((entry) => entry.itemId === 'i-gutschrift');
		expect(credit).toMatchObject({ landlordCo2Share: -800, allocated: -29200 });
		expect(result.property.landlordCo2Share).toBe(7200);
		// EG 1.800 − 48 − (180 − 4,80) = 1.576,80 €; OG 1.200 − 32 − (120 − 3,20) = 1.051,20 €.
		expect(result.leases.map((l) => l.costsTotal)).toEqual([157680, 105120]);
		expect(result.property.unallocatedTotal).toBe(0);
		expect(result.property.warnings).toEqual([]);
	});

	it('keeps the sum of direct amounts when the item is prorated', () => {
		// 1.000 € for 1 October 2024 to 30 September 2025 (365 days, 273 in 2025) split as 333,33 +
		// 666,67 €; the item's share is 1.000 × 273 / 365 = 747,945… → 747,95 €. Prorated one by
		// one, 249,314… → 249,31 and 498,630… → 498,63 € miss a cent; rounded on the running sum,
		// 249,31 and 747,95 − 249,31 = 498,64 € add up to the item.
		const input = small({
			items: [
				item('i-messdienst', 'Abrechnung Messdienst', 'c-heizung', 'k-direct', 100000, {
					periodStart: '2024-10-01',
					periodEnd: '2025-09-30',
					unitAmounts: [
						{ unitId: 'eg', leaseId: null, amount: 33333 },
						{ unitId: 'og', leaseId: null, amount: 66667 }
					]
				})
			],
			keys: [key('k-direct', 'Beträge je Einheit', 'direct')]
		});
		const result = computeStatement(input, options);
		expect(result.property.items[0].total).toBe(74795);
		expect(result.leases.map((l) => l.costsTotal)).toEqual([24931, 49864]);
		expect(result.property.unallocatedTotal).toBe(0);
		expect(result.property.warnings).toEqual([]);
	});

	it('splits a unit that changed tenants by the amounts per lease of the Messdienst', () => {
		// OG: Alt until 30 June, vacant in July, Neu from 1 August. The Messdienst read the meters
		// at each change: 300 € for Alt, 40 € for the vacant July, 260 € for Neu (600 € in all).
		const input = small({
			items: [
				item('i-messdienst', 'Abrechnung Messdienst', 'c-heizung', 'k-direct', 100000, {
					unitAmounts: [
						{ unitId: 'eg', leaseId: null, amount: 40000 },
						{ unitId: 'og', leaseId: 'l-og', amount: 30000 },
						{ unitId: 'og', leaseId: 'l-og-neu', amount: 26000 }
					]
				})
			],
			keys: [key('k-direct', 'Beträge je Einheit', 'direct')]
		});
		input.leases[1].endDate = '2025-06-30';
		input.leases.push(
			lease(
				'l-og-neu',
				['og'],
				{ start: '2025-08-01', end: null },
				1,
				{ operating: 10000, heating: 5000, months: months(8, 12) },
				{ salutation: 'Frau', firstName: 'Nina', lastName: 'Neu' }
			)
		);
		const result = computeStatement(input, options);
		expect(result.leases.map((l) => [l.leaseId, l.costsTotal])).toEqual([
			['l-eg', 40000],
			['l-og', 30000],
			['l-og-neu', 26000]
		]);
		expect(result.leases[1].lines[0].share).toBe(
			'Betrag laut Beleg · davon Betrag laut Beleg für diesen Mietvertrag'
		);
		// The vacant July has no amount: the 40 € the Messdienst did not assign stay with the
		// landlord, and no warning asks for amounts per lease.
		expect(result.property.unallocatedTotal).toBe(4000);
		expect(result.property.warnings.map((warning) => warning.code)).toEqual(['direct_mismatch']);

		// One amount for the whole OG is split by days (Alt 181, the vacant July 31, Neu 153 of 365
		// days: 297,53 €, 50,96 € and 251,51 €) and asks for the amounts per lease.
		input.items[0].unitAmounts = [
			{ unitId: 'eg', leaseId: null, amount: 40000 },
			{ unitId: 'og', leaseId: null, amount: 60000 }
		];
		const byDays = computeStatement(input, options);
		expect(byDays.leases.map((l) => l.costsTotal)).toEqual([40000, 29753, 25151]);
		expect(byDays.property.vacancyShare).toBe(5096);
		expect(byDays.property.warnings).toMatchObject([
			{ code: 'direct_by_days', unitId: 'og', itemId: 'i-messdienst', blocking: false }
		]);
	});

	it('prorates each amount per lease to the lease’s own days in the period', () => {
		// 100 € for 1 October 2024 to 30 September 2025: 40 € for a tenant who left on 31 December
		// 2024, 60 € for OG's tenant from 1 January. The 2025 statement takes OG's 60 € in full:
		// all of OG's days in the item lie in 2025, and nothing counts as vacancy.
		const input = small({
			items: [
				item('i-messdienst', 'Abrechnung Messdienst', 'c-heizung', 'k-direct', 10000, {
					periodStart: '2024-10-01',
					periodEnd: '2025-09-30',
					unitAmounts: [
						{ unitId: 'og', leaseId: 'l-og-alt', amount: 4000 },
						{ unitId: 'og', leaseId: 'l-og', amount: 6000 }
					]
				})
			],
			keys: [key('k-direct', 'Beträge je Einheit', 'direct')]
		});
		input.leases.push(
			lease(
				'l-og-alt',
				['og'],
				{ start: '2023-01-01', end: '2024-12-31' },
				1,
				{ operating: 10000, heating: 5000, months: [] },
				{ salutation: 'Herr', firstName: 'Otto', lastName: 'Alt' }
			)
		);
		const result = computeStatement(input, options);
		expect(result.leases.find((l) => l.leaseId === 'l-og')!.costsTotal).toBe(6000);
		expect(result.property.vacancyShare).toBe(0);
		expect(result.property.items[0].total).toBe(7479);
	});

	it('splits a credit note per lease by the size of its amounts', () => {
		const input = small({
			items: [
				item('i-gutschrift', 'Gutschrift Messdienst', 'c-heizung', 'k-direct', -10000, {
					unitAmounts: [
						{ unitId: 'og', leaseId: 'l-og', amount: -6000 },
						{ unitId: 'og', leaseId: 'l-og-neu', amount: -4000 }
					]
				})
			],
			keys: [key('k-direct', 'Beträge je Einheit', 'direct')]
		});
		input.leases[1].endDate = '2025-06-30';
		input.leases.push(
			lease(
				'l-og-neu',
				['og'],
				{ start: '2025-07-01', end: null },
				1,
				{ operating: 10000, heating: 5000, months: months(7, 12) },
				{ salutation: 'Frau', firstName: 'Nina', lastName: 'Neu' }
			)
		);
		const result = computeStatement(input, options);
		expect(result.leases.map((l) => [l.leaseId, l.costsTotal])).toEqual([
			['l-eg', 0],
			['l-og', -6000],
			['l-og-neu', -4000]
		]);
		expect(result.property.warnings).toEqual([]);
	});

	it('distributes by the shares of a custom key', () => {
		const input = small({
			items: [item('i-versicherung', 'Gebäudeversicherung', 'c-grundsteuer', 'k-custom', 100000)],
			keys: [
				key('k-custom', 'Miteigentumsanteile', 'custom', {
					shares: [
						{ unitId: 'eg', share: 750 },
						{ unitId: 'og', share: 250 }
					]
				})
			]
		});
		const result = computeStatement(input, options);
		expect(result.leases.map((l) => [l.leaseId, l.costsTotal])).toEqual([
			['l-eg', 75000],
			['l-og', 25000]
		]);
		expect(result.leases[0].lines[0]).toMatchObject({
			keyTotal: '1.000 Anteile',
			share: '750 von 1.000 Anteilen · 365 von 365 Tagen'
		});

		input.keys[0].shares.pop();
		expect(findings(computeStatement(input, options))).toMatchObject([
			{ code: 'missing_share', blocking: false, unitId: 'og', href: '/betriebskosten/schluessel' }
		]);
	});

	it('warns when a heating item does not follow the HeizKV', () => {
		const input = small({
			items: [item('i-heizung', 'Fernwärme', 'c-heizung', 'k-area', 100000)]
		});
		expect(computeStatement(input, options).property.warnings).toMatchObject([
			{
				code: 'heizkv_key',
				blocking: false,
				itemId: 'i-heizung',
				href: '/betriebskosten/schluessel'
			}
		]);
		const badPercent = small({
			items: [item('i-heizung', 'Fernwärme', 'c-heizung', 'k-mixed', 100000)],
			keys: [
				key('k-mixed', 'Heizung 80/20', 'mixed', { meterKind: 'heat', consumptionPercent: 80 })
			]
		});
		expect(computeStatement(badPercent, options).property.warnings).toMatchObject([
			{ code: 'heizkv_key' }
		]);
	});

	it('warns when a vacancy counts with no persons', () => {
		const input = scenario();
		input.property.vacancyPersons = 0;
		const result = computeStatement(input, options);
		// DG stood empty from September: its Müll share now goes to the tenants.
		expect(result.property.warnings).toContainEqual(
			expect.objectContaining({ code: 'vacancy_without_persons', blocking: false })
		);
		expect(
			computeStatement(scenario(), options).property.warnings.map((warning) => warning.code)
		).not.toContain('vacancy_without_persons');
	});

	it('reports a unit without a lease and the passed deadline', () => {
		const input = small();
		input.leases.pop();
		const result = computeStatement(input, { today: '2027-01-01' });
		expect(findings(result).map((w) => w.code)).toEqual(['no_lease', 'deadline_passed']);
		expect(findings(result)[0]).toMatchObject({
			unitId: 'og',
			href: '/objekte/p/einheiten/og'
		});
		expect(result.property.late).toBe(true);
		expect(result.leases[0].late).toBe(true);
		// The vacancy keeps OG's 40 %.
		expect(result.property.vacancyShare).toBe(40000);
		// A commercial lease is not bound by § 556 Abs. 3 BGB.
		input.leases[0].kind = 'commercial';
		const commercial = computeStatement(input, { today: '2027-01-01' });
		expect(commercial.property.late).toBe(false);
		expect(commercial.leases[0].late).toBe(false);
	});

	it('prorates a cost item that overlaps the period only in part', () => {
		const input = small({
			// 1 October 2024 to 30 September 2025: 365 days, 273 of them in 2025.
			items: [
				item('i-grundsteuer', 'Grundsteuer', 'c-grundsteuer', 'k-area', 36500, {
					periodStart: '2024-10-01',
					periodEnd: '2025-09-30'
				})
			]
		});
		const result = computeStatement(input, options);
		expect(result.property.costsTotal).toBe(27300);
	});

	it('shares a cost item that covers part of the period by the occupancy within it', () => {
		// Grundsteuer (area) and Müll (persons) for January to September 2025, 273 days, 273 € each.
		// OG changes tenants on 1 July (A: 2 persons until 30 June, B: 1 person until 30 November)
		// and is vacant in December, after the items end.
		const input = small({
			leases: [
				small().leases[0],
				lease(
					'l-og-a',
					['og'],
					{ start: '2024-01-01', end: '2025-06-30' },
					2,
					{ operating: 10000, heating: 5000, months: months(1, 6) },
					{ salutation: 'Frau', firstName: 'Anna', lastName: 'Alt' }
				),
				lease(
					'l-og-b',
					['og'],
					{ start: '2025-07-01', end: '2025-11-30' },
					1,
					{ operating: 10000, heating: 5000, months: months(7, 11) },
					{ salutation: 'Herr', firstName: 'Bernd', lastName: 'Neu' }
				)
			],
			items: [
				item('i-grundsteuer', 'Grundsteuer', 'c-grundsteuer', 'k-area', 27300, {
					periodEnd: '2025-09-30'
				}),
				item('i-muell', 'Müllabfuhr', 'c-muell', 'k-persons', 27300, { periodEnd: '2025-09-30' })
			]
		});
		const result = computeStatement(input, options);
		const byLease = Object.fromEntries(result.leases.map((l) => [l.leaseId, l]));
		// OG's 40 % of the Grundsteuer, 109,20 €, by the days of January to September: A 181 and
		// B 92 of 273, not 181 and 153 of 365 with 31 days of vacancy.
		expect(lineAmounts(byLease['l-og-a']).Grundsteuer).toBe(7240);
		expect(lineAmounts(byLease['l-og-b']).Grundsteuer).toBe(3680);
		expect(byLease['l-og-b'].lines[0].share).toBe('40\u00a0m² von 100\u00a0m² · 92 von 273 Tagen');
		// Person-days of January to September: EG 2 × 273 = 546, OG 2 × 181 + 1 × 92 = 454, no
		// vacancy. OG 273 € × 454 / 1.000 = 123,942 → 123,94 €; A 362 / 454 = 98,824… → 98,82 €, B 92 / 454 = 25,115… →
		// 25,12 € (the remaining cent goes to the larger remainder).
		expect(lineAmounts(byLease['l-eg']).Müllbeseitigung).toBe(14906);
		expect(lineAmounts(byLease['l-og-a']).Müllbeseitigung).toBe(9882);
		expect(lineAmounts(byLease['l-og-b']).Müllbeseitigung).toBe(2512);
		expect(byLease['l-og-b'].lines[1]).toMatchObject({
			keyTotal: '1.000 Personentage',
			share: '454 von 1.000 Personentagen · davon 92 Personentage'
		});
		// The December vacancy lies outside both items.
		expect(result.property.vacancyShare).toBe(0);
		const leaseSum = result.leases.reduce((sum, l) => sum + l.costsTotal, 0);
		expect(leaseSum).toBe(2 * 27300);
	});

	it('blocks an item that no weight of its key carries', () => {
		// No unit has a floor area: by area, the 1.000 € would reach nobody.
		const input = small();
		for (const unit of input.units) unit.floorArea = null;
		const result = computeStatement(input, options);
		expect(result.leases.map((l) => l.costsTotal)).toEqual([0, 0]);
		expect(result.property.items[0]).toMatchObject({
			total: 100000,
			allocated: 0,
			unallocated: 100000
		});
		expect(result.property.unallocatedTotal).toBe(100000);
		expect(result.property.warnings.filter((w) => w.code === 'no_weight')).toEqual([
			{
				code: 'no_weight',
				identity: expect.any(Array),
				blocking: true,
				itemId: 'i-grundsteuer',
				href: '/betriebskosten/belege/i-grundsteuer',
				message:
					'Der Beleg „Grundsteuer“ lässt sich nach dem Umlageschlüssel „Wohnfläche“ nicht verteilen, weil danach niemand einen Anteil hat (1.000,00 €); ergänze die Angaben oder wähle einen anderen Schlüssel, bevor du die Abrechnung freigibst.'
			}
		]);

		// Under a 70/30 key the consumption part still reaches the tenants; the 30 % by area do not.
		const mixed = small({
			items: [item('i-heizung', 'Fernwärme', 'c-heizung', 'k-mixed', 100000)],
			keys: [
				key('k-mixed', 'Heizung 70/30', 'mixed', { meterKind: 'heat', consumptionPercent: 70 })
			]
		});
		for (const unit of mixed.units) unit.floorArea = null;
		const heating = computeStatement(mixed, options);
		expect(heating.leases.map((l) => l.costsTotal)).toEqual([42000, 28000]);
		expect(heating.property.unallocatedTotal).toBe(30000);
		expect(heating.property.warnings.filter((w) => w.blocking).map((w) => w.code)).toEqual([
			'missing_area',
			'missing_area',
			'no_weight'
		]);
	});

	it('refuses a period longer than twelve months or one that cuts a month', () => {
		expect(validatePeriod('2025-01-01', '2025-12-31')).toBeUndefined();
		expect(validatePeriod('2025-07-01', '2026-06-30')).toBeUndefined();
		expect(validatePeriod('2025-01-01', '2026-01-31')).toBe(
			'Der Abrechnungszeitraum darf höchstens 12 Monate umfassen (§ 556 Abs. 3 BGB).'
		);
		// 15.01.2025–14.01.2026 would count January 2025 and January 2026 in full: 13 months of
		// prepayments against 365 days of costs.
		const cut =
			'Der Abrechnungszeitraum muss am Ersten eines Monats beginnen und am Letzten eines Monats enden.';
		expect(validatePeriod('2025-01-15', '2026-01-14')).toBe(cut);
		expect(validatePeriod('2025-01-01', '2025-12-30')).toBe(cut);
		expect(validatePeriod('2024-03-01', '2025-02-28')).toBeUndefined();
		expect(() =>
			computeStatement(small({ period: { start: '2025-01-15', end: '2026-01-14' } }), options)
		).toThrow('am Ersten eines Monats');
		expect(validatePeriod('2025-12-31', '2025-01-01')).toBe(
			'Das Ende des Zeitraums liegt vor dem Beginn.'
		);
		expect(() =>
			computeStatement(small({ period: { start: '2025-01-01', end: '2026-01-31' } }), options)
		).toThrow('höchstens 12 Monate');
	});
});

describe('computeStatement CO₂ split (CO2KostAufG)', () => {
	const scenarioWith = (items: StatementItem[]) => {
		const input = scenario();
		input.items = [...input.items.filter((entry) => entry.id !== 'i-heizung'), ...items];
		return computeStatement(input, options);
	};
	const heating = (id: string, overrides: Partial<StatementItem>) =>
		item(id, 'Heizöl', 'c-heizung', 'k-heat', 150000, { fuel: 'oil', ...overrides });

	it('takes the tier from the emissions of all fuel bills of the year', () => {
		// The year's fuel as two oil deliveries of 1.500 € with 2.512,5 kg and 150 € CO₂ cost each.
		// Each alone gives 2.512,5 / 184,5 = 13,6 kg/m² (10 %); the building emits 5.025 kg =
		// 27,24 kg/m² → 40 %: 60 € of each delivery's CO₂ cost, 120 € in all, as with one bill.
		const result = scenarioWith([
			heating('i-oel-1', { co2Kg: 2512.5, co2Cost: 15000 }),
			heating('i-oel-2', { co2Kg: 2512.5, co2Cost: 15000 })
		]);
		expect(result.property.landlordCo2Share).toBe(12000);
		for (const id of ['i-oel-1', 'i-oel-2']) {
			expect(result.property.items.find((entry) => entry.itemId === id)?.co2).toMatchObject({
				co2Kg: 2512.5,
				buildingCo2Kg: 5025,
				area: 184.5,
				landlordPercent: 40,
				landlordAmount: 6000,
				tenantAmount: 9000
			});
		}
	});

	it('prorates the kg of a bill that covers more than the period', () => {
		// One bill for 2024 and 2025 (731 days): 10.050 kg, 600 € CO₂ cost. In 2025 (365 days):
		// 10.050 × 365 / 731 = 5.018,1 kg = 27,2 kg/m² → 40 % of 600 × 365 / 731 = 299,59 € =
		// 119,84 €; the whole bill's kg would give 54,5 kg/m² → 95 %.
		const result = scenarioWith([
			heating('i-oel', {
				periodStart: '2024-01-01',
				periodEnd: '2025-12-31',
				amount: 600000,
				co2Kg: 10050,
				co2Cost: 60000
			})
		]);
		expect(result.property.items.find((entry) => entry.itemId === 'i-oel')?.co2).toMatchObject({
			co2Kg: 10050,
			buildingCo2Kg: 5018.1,
			co2Cost: 29959,
			landlordPercent: 40,
			landlordAmount: 11984
		});
	});

	it('blocks the approval when the floor area for the CO₂ tier is missing', () => {
		const input = scenario();
		input.units = input.units.map((unit) => ({ ...unit, floorArea: null }));
		const result = computeStatement(input, options);
		const warning = result.property.warnings.find((entry) => entry.code === 'co2_missing_area');
		expect(warning).toMatchObject({ blocking: true, itemId: 'i-heizung' });
	});

	it('blocks the approval when one unit lacks the floor area for the CO₂ tier', () => {
		// Without the OG's 64 m² the building would have 120,5 m²: 5.025 / 120,5 = 41,7 kg/m² → 60 %
		// instead of 40 %, taking too much from the tenants. A parking space needs no area.
		const input = scenario();
		input.units = [
			...input.units.map((unit) => (unit.id === 'og' ? { ...unit, floorArea: null } : unit)),
			{ id: 'sp', name: 'Stellplatz 1', kind: 'parking', floorArea: null, heatedArea: null }
		];
		const result = computeStatement(input, options);
		expect(result.property.warnings.filter((entry) => entry.code === 'co2_missing_area')).toEqual([
			{
				code: 'co2_missing_area',
				identity: expect.any(Array),
				blocking: true,
				itemId: 'i-heizung',
				href: '/objekte/p/einheiten/og/bearbeiten',
				message:
					'Für die CO₂-Kostenaufteilung des Belegs „Gasrechnung“ fehlt die Wohnfläche der Einheit OG; ohne sie lässt sich der Anteil des Vermieters nicht bestimmen.'
			}
		]);

		input.units = input.units.map((unit) => (unit.id === 'og' ? { ...unit, floorArea: 64 } : unit));
		expect(
			computeStatement(input, options).property.warnings.some(
				(entry) => entry.code === 'co2_missing_area'
			)
		).toBe(false);
	});
});

describe('helpers', () => {
	it('counts the § 556 Abs. 3 deadlines to the end of the twelfth month', () => {
		expect(statementDeadline('2025-12-31')).toBe('2026-12-31');
		expect(statementDeadline('2025-06-30')).toBe('2026-06-30');
		expect(statementDeadline('2025-06-15')).toBe('2026-06-30');
		// Received on 15.03.2026: objections until 31.03.2027, not 15.03.2027.
		expect(objectionDeadline('2026-03-15')).toBe('2027-03-31');
		expect(objectionDeadline('2026-02-01')).toBe('2027-02-28');
	});

	it('requires a confirmed split for partial heating allocated by area without fuel data', () => {
		const input = scenario();
		input.period = { start: '2025-01-01', end: '2025-04-30' };
		input.units = input.units.slice(0, 1);
		input.leases = input.leases.slice(0, 1);
		input.items = [
			item('heat', 'Heizung', 'c-heizung', 'k-area', 636_00, { periodEnd: input.period.end })
		];
		const [lease] = computeStatement(input, options).leases;
		expect(lease.lines[0].heatingSplit).toBeUndefined();
		const basis = prepaymentBasis(lease);
		expect(projectPrepayments(basis).heating).toBeNull();
		expect(projectPrepayments(basis, { consumption: 636_00 }).heating).toBe(100_00);
		expect(projectPrepayments(basis, { consumption: 0 }).heating).toBe(161_21);
	});

	it('suggests the new prepayments per kind, scaled to a year', () => {
		const result = computeStatement(scenario(), options);
		const byLease = Object.fromEntries(result.leases.map((lease) => [lease.leaseId, lease]));
		// EG, all year: operating 471,54 + 266,91 + 300,00 = 1.038,45 € / 12 = 86,54 €; heating
		// 1.255,88 € / 12 = 104,656… → 104,66 €. Not 2.294,33 / 12 = 191,19 € into one field.
		expect(suggestedPrepayments(byLease['l-eg'])).toEqual({ operating: 8654, heating: 10466 });
		// OG B, 184 days: operating 209,84 + 67,27 + 151,23 = 428,34 € × 365 / 184 / 12 = 70,808… →
		// 70,81 €; July to December account for 417‰ of space heating. The actual consumption
		// share is 366,54 €, not 70 % of 517,63 €. (366,54 / 0.417 + 151,09 × 365 / 184) / 12.
		const b = byLease['l-og-b'];
		expect(b.lines.find((line) => line.heating)?.heatingSplit).toEqual({
			consumption: 36654,
			hotWater: 0
		});
		expect(suggestedPrepayments(b)).toEqual({ operating: 7081, heating: 9823 });
		// Without heating lines (a Heizkostenpauschale) the heating prepayment is left alone.
		const flat = { ...byLease['l-eg'], lines: byLease['l-eg'].lines.filter((l) => !l.heating) };
		expect(suggestedPrepayments(flat)).toEqual({ operating: 8654, heating: null });
	});

	it('labels periods, balances and leases', () => {
		expect(periodLabel('2025-01-01', '2025-12-31')).toBe('2025');
		expect(periodLabel('2025-07-01', '2026-06-30')).toBe('01.07.2025 – 30.06.2026');
		expect(balanceLabel(1)).toBe('Nachzahlung');
		expect(balanceLabel(-1)).toBe('Guthaben');
		expect(balanceLabel(0)).toBe('ausgeglichen');
		expect(
			leaseLabel(
				[{ name: 'EG' }, { name: 'Stellplatz 1' }],
				[
					{
						salutation: null,
						firstName: 'Max',
						lastName: 'Müller',
						street: null,
						postalCode: null,
						city: null
					}
				]
			)
		).toBe('EG + Stellplatz 1 · Max Müller');
	});

	it('finds the persons valid on a day, falling back to the earliest entry', () => {
		const entries = [
			{ validFrom: '2025-01-01', persons: 2 },
			{ validFrom: '2025-07-01', persons: 3 }
		];
		expect(personsOn(entries, '2024-12-31')).toBe(2);
		expect(personsOn(entries, '2025-06-30')).toBe(2);
		expect(personsOn(entries, '2025-07-01')).toBe(3);
		expect(personsOn([], '2025-01-01')).toBe(1);
	});
});

describe('computeStatement Vorjahresvergleich', () => {
	const previous = {
		start: '2024-01-01',
		end: '2024-12-31',
		categories: [
			{ name: 'Grundsteuer', total: 100000 },
			{ name: 'Heizung', total: 330000 },
			{ name: 'Hauswart', total: 90000 },
			{ name: 'Aufzug', total: 40000 }
		]
	};

	it('compares the allocable Kostenarten with the previous statement', () => {
		const result = computeStatement({ ...scenario(), previous }, options);
		// In the order of the items; Verwaltung is not allocable, the Aufzug only in 2024.
		expect(result.property.comparison).toEqual({
			previous: { start: '2024-01-01', end: '2024-12-31' },
			rows: [
				{ categoryName: 'Grundsteuer', previous: 100000, current: 120000 },
				{ categoryName: 'Müllbeseitigung', previous: null, current: 60000 },
				{ categoryName: 'Hauswart', previous: 90000, current: 90000 },
				{ categoryName: 'Heizung', previous: 330000, current: 300000 },
				{ categoryName: 'Aufzug', previous: 40000, current: null }
			]
		});
		// A lease shows the Kostenarten of its own lines only: no Aufzug.
		const eg = result.leases.find((lease) => lease.leaseId === 'l-eg')!;
		expect(eg.comparison?.rows.map((row) => row.categoryName)).toEqual([
			'Grundsteuer',
			'Müllbeseitigung',
			'Hauswart',
			'Heizung'
		]);
	});

	it('has no comparison without a previous statement', () => {
		const result = computeStatement(scenario(), options);
		expect(result.property.comparison).toBeNull();
		expect(result.leases.every((lease) => lease.comparison === null)).toBe(true);
	});

	it('labels the change in whole percent', () => {
		expect(changeLabel(100000, 120000)).toBe('+20\u00a0%');
		expect(changeLabel(330000, 300000)).toBe('−9\u00a0%');
		expect(changeLabel(90000, 90000)).toBe('±0\u00a0%');
		expect(changeLabel(90000, 90100)).toBe('±0\u00a0%');
		expect(changeLabel(null, 60000)).toBe('–');
		expect(changeLabel(40000, null)).toBe('–');
		expect(changeLabel(0, 100)).toBe('–');
	});
});

describe('statement hint identities', () => {
	it('distinguishes equal unit and lease labels without carrying names into the identities', () => {
		const input = scenario();
		input.items = [];
		input.units.forEach((unit) => (unit.name = 'Zimmer'));
		input.leases = input.leases.filter((lease) => lease.unitIds.includes('og'));
		for (const lease of input.leases) {
			lease.prepaymentsElsewhere = true;
			lease.tenants = input.leases[0].tenants;
		}
		const { property, leases } = computeStatement(input, options);
		const [vacantA, vacantB, leaseA, leaseB] = property.warnings;
		expect(vacantA.message).toBe(vacantB.message);
		expect(leaseA.message).toBe(leaseB.message);
		expect(vacantA.identity).not.toEqual(vacantB.identity);
		expect(leaseA.identity).not.toEqual(leaseB.identity);
		expect(JSON.stringify(leaseA.identity)).not.toMatch(/Zimmer|Anna|Alt/);
		expect(leases[0].warnings[0]).not.toHaveProperty('identity');
		input.units[0].name = 'Erdgeschoss';
		input.leases[0].tenants[0].lastName = 'Beispiel';
		const renamed = computeStatement(input, options).property.warnings;
		expect(renamed.map((w) => w.identity)).toEqual(property.warnings.map((w) => w.identity));
		input.period = { ...period, end: '2025-11-30' };
		expect(computeStatement(input, options).property.warnings[0].identity).not.toEqual(
			vacantA.identity
		);
	});

	it('reports a missing share once per key and unit, even if the key names match', () => {
		const input = scenario();
		const shares = [
			{ unitId: 'eg', share: 1 },
			{ unitId: 'og', share: 1 }
		];
		input.keys = ['a', 'b'].map((id) => key(id, 'Anteile', 'custom', { shares }));
		input.items = ['a', 'b', 'a'].map((id, i) => item(String(i), 'Müll', 'c-muell', id, 1000));
		const warnings = computeStatement(input, options).property.warnings;
		expect(warnings).toHaveLength(2);
		expect(warnings[0].message).toBe(warnings[1].message);
		expect(warnings[0].identity).not.toEqual(warnings[1].identity);
	});

	it('ignores the row order but catches a changed split with an unchanged total', () => {
		const input = scenario();
		const unitAmounts = [
			{ unitId: 'eg', leaseId: null, amount: 1000 },
			{ unitId: 'og', leaseId: null, amount: 2000 }
		];
		input.keys = [key('d', 'Direkt', 'direct')];
		input.items = [item('bill', 'Müll', 'c-muell', 'd', 4000, { unitAmounts })];
		const mismatch = () =>
			computeStatement(input, options).property.warnings.find((w) => w.code === 'direct_mismatch')!;
		const original = mismatch();
		unitAmounts.reverse();
		expect(mismatch().identity).toEqual(original.identity);
		unitAmounts[0].amount++;
		unitAmounts[1].amount--;
		expect(mismatch().message).toBe(original.message);
		expect(mismatch().identity).not.toEqual(original.identity);
	});

	it('tracks the affected fuel stock without the name of the heating system', () => {
		const input = scenario();
		const lot = { quantity: '45', cost: '37,50', co2Kg: '12', co2Cost: '1,10' };
		input.previous = {
			start: '2024-01-01',
			end: '2024-12-31',
			categories: [],
			fuelStocks: [{ name: 'Keller', source: 'oil', circleId: '', closing: [lot] }]
		};
		const stock = () =>
			computeStatement(input, options).property.warnings.find((w) => w.code === 'heating_setup')!;
		const before = stock();
		expect(JSON.stringify(before.identity)).not.toContain('Keller');
		lot.quantity = '46';
		expect(stock().message).toBe(before.message);
		expect(stock().identity).not.toEqual(before.identity);
	});

	it('keeps every benchmark group and notices cents hidden by rounding', () => {
		const input = scenario();
		input.units.forEach((unit, i) => (unit.floorArea = [72.1, 64.2, 48.3][i]));
		input.items[1].amount = 120000;
		input.items[2].amount = 120000;
		const benchmarks = () =>
			computeStatement(input, options).property.warnings.filter(
				(w) => w.code === 'above_benchmark'
			);
		const before = benchmarks();
		expect(before).toHaveLength(2);
		input.units.reverse();
		expect(benchmarks()).toEqual(before);
		input.items[2].amount++;
		const after = benchmarks();
		expect(after.map((w) => w.message)).toEqual(before.map((w) => w.message));
		expect(after[0].identity).not.toEqual(before[0].identity);
		expect(after[1].identity).toEqual(before[1].identity);
	});
});

describe('computeStatement Mieterbund hint', () => {
	it('names the Kostenarten far above the Betriebskostenspiegel, without blocking', () => {
		// 184,5 m²: a Hauswart of 1.200 € is 0,54 € per m² and month (Mieterbund 0,21 €). Müll
		// 600 € = 0,27 € (0,20 €) is not twice; the Grundsteuer (0,54 €, Mieterbund 0,18 €) is
		// the town's and never named.
		const input = scenario();
		input.items.find((i) => i.id === 'i-hausmeister')!.amount = 120000;
		const result = computeStatement(input, options);
		const hints = result.property.warnings.filter((w) => w.code === 'above_benchmark');
		expect(hints).toEqual([
			{
				code: 'above_benchmark',
				identity: expect.any(Array),
				blocking: false,
				href: '/auswertung/nebenkosten?jahr=2025&objekt=p',
				message: expect.stringMatching(
					/^Hauswart: 0,54\u00a0€ je m² und Monat, der Betriebskostenspiegel des Deutschen Mieterbundes nennt 0,21\u00a0€ \(bundesweit, 2024\)/
				)
			}
		]);
		// Without the area of a flat there is nothing to compare.
		input.units[0].floorArea = null;
		expect(
			computeStatement(input, options).property.warnings.some((w) => w.code === 'above_benchmark')
		).toBe(false);
	});
});

describe('computeStatement edge cases', () => {
	it('takes 70 % for a mixed key without a share and heat meters for a key without a kind', () => {
		const reference = computeStatement(scenario(), options);
		const defaults = scenario();
		defaults.keys[3] = key('k-heat', 'Heizung', 'mixed', { meterKind: null });
		const result = computeStatement(defaults, options);
		expect(result.leases.map((lease) => lease.costsTotal)).toEqual(
			reference.leases.map((lease) => lease.costsTotal)
		);
	});

	it('names a meter by its number when a reading is missing', () => {
		const input = scenario();
		input.meters[2] = meter('m-dg', 'dg', [reading('2025-01-01', 0)], { serialNumber: '4711' });
		const messages = computeStatement(input, options).property.warnings.map((w) => w.message);
		expect(messages.some((message) => message.includes('Zähler Wärme 4711 der Einheit DG'))).toBe(
			true
		);
	});

	it('splits water by days at a change without a reading', () => {
		// Wasser 100 € by cold water: EG 50, OG 40, DG 10 m³. The OG was not read on 30 June, so
		// its 40 € split by days: A 181 of 365 days = 19,836… → 19,84 €, B 184 days → 20,16 €.
		const input = scenario();
		const water = (id: string, unitId: string, value: number) =>
			meter(id, unitId, [reading('2025-01-01', 0), reading('2025-12-31', value)], {
				kind: 'cold_water',
				unit: 'm³'
			});
		input.meters = [water('w-eg', 'eg', 50), water('w-og', 'og', 40), water('w-dg', 'dg', 10)];
		input.categories.push({
			id: 'c-wasser',
			name: 'Wasser',
			betrkvItem: 2,
			allocable: true,
			consumptionBased: true
		});
		input.keys.push(key('k-water', 'Kaltwasser', 'consumption', { meterKind: 'cold_water' }));
		input.items = [item('i-wasser', 'Wasserrechnung', 'c-wasser', 'k-water', 10000)];
		const result = computeStatement(input, options);
		const line = (leaseId: string) =>
			result.leases.find((lease) => lease.leaseId === leaseId)!.lines[0];
		expect(line('l-og-a')).toMatchObject({ amount: 1984, method: 'days' });
		expect(line('l-og-a').share).toContain('davon 181 von 365 Tagen');
		expect(line('l-og-b')).toMatchObject({ amount: 2016 });
		expect(result.property.warnings.find((warning) => warning.unitId === 'og')?.message).toContain(
			'nach Tagen aufgeteilt'
		);
	});

	it('sums cold and hot water meters for a total water allocation key', () => {
		// Wasser 100 € by total water: EG has cold (30) + hot (20) = 50 m³, OG has only cold (40 m³)
		// with an interim reading at 15 m³, DG has no water meter at all (warns with "Wasser").
		const input = scenario();
		const cold = (id: string, unitId: string, readings: ReturnType<typeof reading>[]) =>
			meter(id, unitId, readings, { kind: 'cold_water', unit: 'm³' });
		const hot = (id: string, unitId: string, readings: ReturnType<typeof reading>[]) =>
			meter(id, unitId, readings, { kind: 'hot_water', unit: 'm³' });
		input.meters = [
			cold('cw-eg', 'eg', [reading('2025-01-01', 100), reading('2025-12-31', 130)]),
			hot('hw-eg', 'eg', [reading('2025-01-01', 50), reading('2025-12-31', 70)]),
			cold('cw-og', 'og', [
				reading('2025-01-01', 0),
				reading('2025-06-30', 15),
				reading('2025-12-31', 40)
			])
		];
		input.categories.push({
			id: 'c-wasser',
			name: 'Wasserversorgung',
			betrkvItem: 2,
			allocable: true,
			consumptionBased: false
		});
		input.keys.push(key('k-total-water', 'Wasser gesamt', 'consumption', { meterKind: 'water' }));
		input.items = [item('i-wasser', 'Wasserrechnung', 'c-wasser', 'k-total-water', 9000)];
		const result = computeStatement(input, options);
		const line = (leaseId: string) =>
			result.leases.find((lease) => lease.leaseId === leaseId)!.lines[0];
		expect(line('l-eg')).toMatchObject({ amount: 5000, share: '50 von 90 m³' });
		expect(line('l-og-a')).toMatchObject({ amount: 1500, method: 'readings' });
		expect(line('l-og-b')).toMatchObject({ amount: 2500, method: 'readings' });
		expect(result.property.warnings).toContainEqual(
			expect.objectContaining({
				code: 'missing_meter',
				unitId: 'dg',
				message: expect.stringContaining('im Abrechnungszeitraum keinen Zähler für Wasser')
			})
		);

		// Add a hot water meter for DG (10 m³) so all units have water meters and no blocking warning remains.
		input.meters.push(hot('hw-dg', 'dg', [reading('2025-01-01', 0), reading('2025-12-31', 10)]));
		const complete = computeStatement(input, options);
		expect(complete.property.warnings.filter((w) => w.blocking)).toEqual([]);
		expect(complete.leases.find((lease) => lease.leaseId === 'l-eg')!.lines[0]).toMatchObject({
			amount: 4500,
			share: '50 von 100 m³'
		});

		// Only the new hot water meter lacks the interim reading for the tenant change in OG.
		input.meters.push(hot('hw-og', 'og', [reading(period.start, 0), reading(period.end, 10)]));
		const change = computeStatement(input, options);
		expect(change.property.warnings.filter((w) => w.unitId === 'og')).toMatchObject([
			{ code: 'no_interim_reading', meterId: 'hw-og', href: '/objekte/p/zaehler?meter=hw-og' }
		]);
		expect(change.leases.find((lease) => lease.leaseId === 'l-og-a')!.lines[0].method).toBe('days');
	});

	it('leaves the operating costs of an Inklusivmiete with the landlord', () => {
		const input = scenario();
		input.leases[0].operatingCostModel = 'inclusive';
		const eg = computeStatement(input, options).leases.find((lease) => lease.leaseId === 'l-eg')!;
		expect(new Set(eg.excluded.map((line) => line.reason))).toEqual(new Set(['Inklusivmiete']));
		expect(eg.lines.map((line) => line.categoryName)).toEqual(['Heizung']);
	});

	it('blocks items whose category or key is gone and skips items outside the period', () => {
		const input = scenario();
		input.items = [
			...input.items,
			item('i-ohne-art', 'Ohne Kostenart', 'c-geloescht', 'k-area', 10000),
			item('i-ohne-schluessel', 'Ohne Schlüssel', 'c-grundsteuer', 'k-geloescht', 10000),
			item('i-2024', 'Grundsteuer 2024', 'c-grundsteuer', 'k-area', 120000, {
				periodStart: '2024-01-01',
				periodEnd: '2024-12-31'
			})
		];
		const result = computeStatement(input, options);
		expect(
			result.property.warnings
				.filter((warning) => warning.blocking)
				.map((warning) => [warning.code, warning.itemId])
		).toEqual([
			['unknown_category', 'i-ohne-art'],
			['unknown_key', 'i-ohne-schluessel']
		]);
		expect(result.property.items.map((entry) => entry.itemId)).not.toContain('i-2024');
		// The two broken items count as costs but go to no lease.
		expect(result.property.costsTotal).toBe(620000 + 20000);
		expect(result.leases.reduce((sum, lease) => sum + lease.costsTotal, 0)).toBe(
			computeStatement(scenario(), options).leases.reduce((sum, lease) => sum + lease.costsTotal, 0)
		);
	});

	it('shares a circle item among the circle units only and splits CO₂ per circle', () => {
		const input = scenario();
		input.circles = [{ id: 'c-og-dg', name: 'Hinterhaus', unitIds: ['og', 'dg'] }];
		input.items = input.items.map((entry) =>
			entry.id === 'i-hausmeister' ? { ...entry, billingCircleId: 'c-og-dg' } : entry
		);
		const result = computeStatement(input, options);
		const hausmeister = (leaseId: string) =>
			lineAmounts(result.leases.find((lease) => lease.leaseId === leaseId)!).Hauswart ?? 0;
		// 900 € over two units: EG pays nothing, OG and DG 450 € each by the days of their leases.
		expect(hausmeister('l-eg')).toBe(0);
		expect(hausmeister('l-og-a') + hausmeister('l-og-b')).toBe(45000);
	});

	it('cannot split CO₂ for a circle of parking spaces without area', () => {
		const input = scenario();
		input.units = [
			...input.units,
			{ id: 'sp', name: 'Stellplatz', kind: 'parking', floorArea: null, heatedArea: null }
		];
		input.circles = [{ id: 'c-sp', name: 'Tiefgarage', unitIds: ['sp'] }];
		input.items = input.items.map((entry) =>
			entry.id === 'i-heizung' ? { ...entry, billingCircleId: 'c-sp' } : entry
		);
		const result = computeStatement(input, options);
		expect(result.property.warnings).toContainEqual({
			code: 'co2_missing_area',
			identity: expect.any(Array),
			blocking: true,
			itemId: 'i-heizung',
			href: '/objekte/p',
			message:
				'Für die CO₂-Kostenaufteilung des Belegs „Gasrechnung“ fehlt die Wohnfläche der Einheiten; ohne sie lässt sich der Anteil des Vermieters nicht bestimmen.'
		});
	});

	it('leaves out the share of a parking space without area that is let with the flat', () => {
		const input = scenario();
		input.units = [
			...input.units,
			{ id: 'sp', name: 'Stellplatz', kind: 'parking', floorArea: null, heatedArea: null }
		];
		input.leases = input.leases.map((entry) =>
			entry.id === 'l-eg' ? { ...entry, unitIds: [...entry.unitIds, 'sp'] } : entry
		);
		const eg = computeStatement(input, options).leases.find((entry) => entry.leaseId === 'l-eg')!;
		// Not "72,5 m² von 184,5 m² · 365 von 365 Tagen · 0 m² von 184,5 m² · 365 von 365 Tagen".
		expect(eg.lines.filter((line) => line.keyKind === 'area').map((line) => line.share)).toEqual([
			'72,5\u00a0m² von 184,5\u00a0m² · 365 von 365 Tagen'
		]);
	});

	it('counts the persons of a lease once when it rents a parking space with the flat', () => {
		const persons = (input: StatementInput) =>
			computeStatement(input, options)
				.leases.find((entry) => entry.leaseId === 'l-eg')!
				.lines.find((line) => line.keyKind === 'persons')!;
		const input = scenario();
		input.units = [
			...input.units,
			{ id: 'sp', name: 'Stellplatz', kind: 'parking', floorArea: null, heatedArea: null }
		];
		input.leases = input.leases.map((entry) =>
			entry.id === 'l-eg' ? { ...entry, unitIds: [...entry.unitIds, 'sp'] } : entry
		);
		// The two persons live in the flat: 730 of 1.641 person-days as without the parking space,
		// not 1.460 of 2.371 with their days counted again for the parking space.
		expect(persons(input)).toMatchObject({
			keyTotal: '1.641 Personentage',
			share: '730 von 1.641 Personentagen',
			amount: persons(scenario()).amount
		});
	});

	it('shares a parking space by the persons only of the leases that live there', () => {
		const input = scenario();
		input.units = [
			...input.units,
			{ id: 'sp', name: 'Stellplatz', kind: 'parking', floorArea: null, heatedArea: null }
		];
		// Lease A of the OG rents the parking space with the flat until 30 June; from July a
		// tenant of the next house rents it alone, its one person counted here.
		input.leases = [
			...input.leases.map((entry) =>
				entry.id === 'l-og-a' ? { ...entry, unitIds: [...entry.unitIds, 'sp'] } : entry
			),
			lease(
				'l-sp',
				['sp'],
				{ start: '2025-07-01', end: null },
				1,
				{ operating: 1000, heating: 0, months: months(7, 12) },
				{ salutation: 'Herr', firstName: 'Paul', lastName: 'Park' }
			)
		];
		const result = computeStatement(input, options);
		const muell = (leaseId: string) =>
			result.leases
				.find((entry) => entry.leaseId === leaseId)!
				.lines.find((line) => line.keyKind === 'persons')!;
		// Person-days: EG 730, OG 546, DG 365, Stellplatz 184 (Park only; A's days are the OG's):
		// 1.825. Stellplatz 600 € × 184 / 1.825 = 60,49 €, all of it Park's.
		expect(muell('l-sp')).toMatchObject({
			keyTotal: '1.825 Personentage',
			share: '184 von 1.825 Personentagen · davon 184 Personentage',
			amount: 6049
		});
		// OG 600 € × 546 / 1.825 = 179,51 € (with the remainder cent); A 362 of 546 = 119,02 €.
		expect(muell('l-og-a')).toMatchObject({
			share: '546 von 1.825 Personentagen · davon 362 Personentage',
			amount: 11902
		});
	});

	it('counts no persons for a vacant parking space', () => {
		const input = scenario();
		input.units = [
			...input.units,
			{ id: 'sp', name: 'Stellplatz', kind: 'parking', floorArea: null, heatedArea: null }
		];
		// Let with the DG flat until 31 August, then empty like the flat: only the flat counts its
		// vacancy with one person, as "Personen bei Leerstand" says.
		input.leases = input.leases.map((entry) =>
			entry.id === 'l-dg' ? { ...entry, unitIds: [...entry.unitIds, 'sp'] } : entry
		);
		const result = computeStatement(input, options);
		const persons = (leaseId: string) =>
			result.leases
				.find((entry) => entry.leaseId === leaseId)!
				.lines.find((line) => line.keyKind === 'persons')!;
		expect(persons('l-eg').share).toBe('730 von 1.641 Personentagen');
		expect(persons('l-dg').share).toBe('365 von 1.641 Personentagen · davon 243 Personentage');
		// Müll 600 € × 122 / 1.641 = 44,61 € of the DG's vacancy, nothing for the parking space.
		const muell = result.property.items.find((entry) => entry.itemId === 'i-muell')!;
		expect(muell.vacancyShare).toBe(4461);
	});

	describe('a parking space next to the flats', () => {
		const withParking = (floorArea: number | null, leaseId?: string) => {
			const input = scenario();
			input.units = [
				...input.units,
				{ id: 'sp', name: 'Stellplatz', kind: 'parking', floorArea, heatedArea: null }
			];
			input.leases = input.leases.map((entry) =>
				entry.id === leaseId ? { ...entry, unitIds: [...entry.unitIds, 'sp'] } : entry
			);
			return input;
		};
		const line = (input: StatementInput, leaseId: string, itemId: string) =>
			computeStatement(input, options)
				.leases.find((entry) => entry.leaseId === leaseId)!
				.lines.find((entry) => entry.itemId === itemId)!;
		const propertyItem = (input: StatementInput, itemId: string) =>
			computeStatement(input, options).property.items.find((entry) => entry.itemId === itemId)!;

		it('counts a lease once under the units key when it rents the parking space with the flat', () => {
			// Hausmeister 900 € over the three flats: 300 € for the EG, as without the parking space,
			// not 450 € for "1 von 4 Einheiten" twice.
			expect(line(withParking(null, 'l-eg'), 'l-eg', 'i-hausmeister')).toMatchObject({
				keyTotal: '3 Einheiten',
				share: '1 von 3 Einheiten · 365 von 365 Tagen',
				amount: line(scenario(), 'l-eg', 'i-hausmeister').amount
			});
		});

		it('leaves the landlord no units share for a vacant parking space', () => {
			// Empty all year: no fourth Einheit whose 225 € the landlord would bear as vacancy.
			expect(propertyItem(withParking(null), 'i-hausmeister').vacancyShare).toBe(
				propertyItem(scenario(), 'i-hausmeister').vacancyShare
			);
		});

		it('leaves the area of a garage out of the Wohnfläche and the CO₂ tier', () => {
			// With its 18 m² the house would have 202,5 m²: the EG's Grundsteuer would fall below
			// 72,5 of 184,5 m², and 5.025 kg / 202,5 m² = 24,8 kg/m² would lower the landlord's CO₂
			// share from 40 % to 30 %.
			const input = withParking(18, 'l-eg');
			expect(line(input, 'l-eg', 'i-grundsteuer')).toMatchObject({
				keyTotal: '184,5 m²',
				share: '72,5 m² von 184,5 m² · 365 von 365 Tagen',
				amount: line(scenario(), 'l-eg', 'i-grundsteuer').amount
			});
			expect(propertyItem(input, 'i-heizung').co2).toMatchObject({
				area: 184.5,
				landlordPercent: 40,
				landlordAmount: 12000
			});
		});

		it('counts parking spaces in a circle of parking spaces alone', () => {
			const input = scenario();
			input.units = [
				...input.units,
				{ id: 'sp1', name: 'Stellplatz 1', kind: 'parking', floorArea: null, heatedArea: null },
				{ id: 'sp2', name: 'Stellplatz 2', kind: 'parking', floorArea: null, heatedArea: null }
			];
			input.circles = [{ id: 'c-sp', name: 'Tiefgarage', unitIds: ['sp1', 'sp2'] }];
			input.items = [
				...input.items,
				item('i-tor', 'Wartung Garagentor', 'c-hausmeister', 'k-units', 20000, {
					billingCircleId: 'c-sp'
				})
			];
			input.leases = input.leases.map((entry) =>
				entry.id === 'l-eg' ? { ...entry, unitIds: [...entry.unitIds, 'sp1'] } : entry
			);
			// 200 € over the two parking spaces: 100 € for the EG's, 100 € vacancy for the other.
			expect(line(input, 'l-eg', 'i-tor')).toMatchObject({
				keyTotal: '2 Einheiten',
				share: '1 von 2 Einheiten · 365 von 365 Tagen',
				amount: 10000
			});
			expect(propertyItem(input, 'i-tor').vacancyShare).toBe(10000);
		});
	});

	it('keeps the zero consumption of a flat that bears the area part of a mixed key', () => {
		const input = scenario();
		input.meters = input.meters.map((entry) =>
			entry.id === 'm-dg'
				? { ...entry, readings: [reading('2025-01-01', 0), reading('2025-12-31', 0)] }
				: entry
		);
		const result = computeStatement(input, options);
		const dg = result.leases.find((entry) => entry.leaseId === 'l-dg')!;
		const heating = dg.lines.find((line) => line.categoryName === 'Heizung')!;
		expect(heating.share).toMatch(/^70 % nach Verbrauch: 0 von /);
		expect(heating.share).toContain('30 % nach Fläche');
	});

	it('ignores leases whose units are not in the property and building meters', () => {
		const input = scenario();
		input.leases = [
			...input.leases,
			lease(
				'l-fremd',
				['nachbarhaus'],
				{ start: '2025-01-01', end: null },
				1,
				{ operating: 10000, heating: 5000, months: months(1, 12) },
				{ salutation: 'Herr', firstName: 'Fritz', lastName: 'Fremd' }
			)
		];
		input.meters = [
			...input.meters,
			meter('m-haus', null as unknown as string, [
				reading('2025-01-01', 0),
				reading('2025-12-31', 5000)
			])
		];
		const result = computeStatement(input, options);
		expect(result.leases.map((entry) => entry.leaseId)).not.toContain('l-fremd');
		expect(result.property.costsTotal).toBe(620000);
	});
});

describe('computeStatement: costs of a WEG', () => {
	/** Intl puts a no-break space before the euro sign. */
	const plain = (text: string | undefined) => text?.replace(/\u00a0/g, ' ');

	// An Eigentumswohnung with one unit, let all year: its costs come from the Hausgeldabrechnung.
	function condominium(): StatementInput {
		const input = scenario();
		input.property = { ...input.property, id: 'etw', name: 'ETW Lindenstraße' };
		input.units = [
			{ id: 'w', name: 'Wohnung 3', kind: 'apartment', floorArea: 72.3, heatedArea: null }
		];
		input.leases = [
			lease(
				'l-w',
				['w'],
				{ start: '2024-01-01', end: null },
				2,
				{ operating: 20000, heating: 0, months: months(1, 12) },
				{ salutation: 'Herr', firstName: 'Max', lastName: 'Müller' }
			)
		];
		input.items = [
			item('i-hausmeister', 'Hauswart laut Hausgeldabrechnung', 'c-hausmeister', 'k-area', 35700, {
				association: { total: 420000, key: 'MEA', keyTotal: 1000, keyShare: 85 }
			}),
			item('i-grundsteuer', 'Grundsteuer 2025', 'c-grundsteuer', 'k-area', 30000)
		];
		input.meters = [];
		return input;
	}

	it('prints the cost of the WEG, its key and the share instead of the property’s own key', () => {
		const [statement] = computeStatement(condominium(), options).leases;
		const line = statement.lines.find((entry) => entry.itemId === 'i-hausmeister')!;
		expect(line.keyName).toBe('MEA der WEG');
		expect(line.keyTotal).toBe('1.000');
		expect(plain(line.share)).toBe(
			'Gesamt 4.200,00 € · MEA 85 von 1.000 · Anteil 357,00 € · 365 von 365 Tagen'
		);
		expect(line.association).toEqual({ total: 420000, key: 'MEA', keyTotal: 1000, keyShare: 85 });
		expect(line.amount).toBe(35700);
		// A cost billed to the owner directly keeps the key of the property.
		const tax = statement.lines.find((entry) => entry.itemId === 'i-grundsteuer')!;
		expect(tax.association).toBeUndefined();
		expect(tax.share).toContain('72,3');
	});

	it('prorates the cost of the WEG with the item', () => {
		const input = condominium();
		input.items[0] = {
			...input.items[0],
			periodStart: '2025-07-01',
			periodEnd: '2026-06-30'
		};
		const [statement] = computeStatement(input, options).leases;
		const line = statement.lines.find((entry) => entry.itemId === 'i-hausmeister')!;
		// 184 of the item's 365 days fall into 2025.
		expect(line.itemTotal).toBe(17997);
		expect(line.association?.total).toBe(211726);
		expect(plain(line.share)).toMatch(/^Gesamt 2\.117,26 € · MEA 85 von 1\.000 · Anteil 179,97 €/);
	});

	it('keeps the key of the property after the WEG’s when the property has several units', () => {
		const input = condominium();
		input.leases[0].letterLanguage = 'en';
		input.units = [
			...input.units,
			{ id: 's', name: 'Stellplatz', kind: 'apartment', floorArea: 10, heatedArea: null }
		];
		const [statement] = computeStatement(input, options).leases;
		const line = statement.lines.find((entry) => entry.itemId === 'i-hausmeister')!;
		expect(line.keyName).toBe('MEA der WEG, dann Wohnfläche');
		expect(line.translatedKey?.name).toBe('Co-ownership shares (MEA) of the HOA, then Floor area');
		expect(line.translatedKey?.share).toContain('Share €357.00 · 72.3 m² of 82.3 m²');
		expect(plain(line.share)).toMatch(
			/^Gesamt 4\.200,00 € · MEA 85 von 1\.000 · Anteil 357,00 € · 72,3/
		);
	});

	it('points out a share that does not follow from the key of the WEG', () => {
		const input = condominium();
		input.items[0] = { ...input.items[0], amount: 40000 };
		const result = computeStatement(input, options);
		const warning = result.property.warnings.find((entry) => entry.code === 'association_mismatch');
		expect(warning).toMatchObject({ blocking: false, itemId: 'i-hausmeister' });
		expect(plain(warning?.message)).toContain('357,00 €');
		// A cent of rounding by the Verwalter is no finding.
		input.items[0] = { ...input.items[0], amount: 35701 };
		expect(
			computeStatement(input, options).property.warnings.some(
				(entry) => entry.code === 'association_mismatch'
			)
		).toBe(false);
	});

	it('uses a lease-agreed key instead of the WEG key and omits "der WEG" (§ 556a Abs. 3 BGB)', () => {
		const input = condominium();
		input.leases[0].letterLanguage = 'en';
		input.items[0] = {
			...input.items[0],
			// Verwalter charged 357,00 € (MEA 85/1.000 of 4.200,00 €); lease agrees Wohnfläche 72,3/900.
			amount: 35700,
			association: {
				total: 420000,
				key: 'MEA',
				keyTotal: 1000,
				keyShare: 85,
				agreed: { key: 'Wohnfläche', keyTotal: 900, keyShare: 72.3 }
			}
		};
		const result = computeStatement(input, options);
		const [statement] = result.leases;
		const line = statement.lines.find((entry) => entry.itemId === 'i-hausmeister')!;
		expect(line.keyName).toBe('Wohnfläche');
		expect(line.keyTotal).toBe('900');
		expect(line.translatedKey).toEqual({
			name: 'Floor area',
			total: '900',
			share: 'Total €4,200.00 · Floor area 72.3 of 900 · Share €337.40 · 365 of 365 days'
		});
		expect(plain(line.share)).toBe(
			'Gesamt 4.200,00 € · Wohnfläche 72,3 von 900 · Anteil 337,40 € · 365 von 365 Tagen'
		);
		expect(line.itemTotal).toBe(33740);
		expect(line.amount).toBe(33740);
		// association_mismatch still validates item.amount against the Verwalter's MEA share.
		expect(result.property.warnings.some((entry) => entry.code === 'association_mismatch')).toBe(
			false
		);
		input.items[0] = { ...input.items[0], amount: 40000 };
		expect(
			computeStatement(input, options).property.warnings.some(
				(entry) => entry.code === 'association_mismatch'
			)
		).toBe(true);
	});

	it('prorates the WEG total and agreed share and appends the property key for several units', () => {
		const input = condominium();
		input.units = [
			...input.units,
			{ id: 's', name: 'Stellplatz', kind: 'apartment', floorArea: 10, heatedArea: null }
		];
		input.items[0] = {
			...input.items[0],
			periodStart: '2025-07-01',
			periodEnd: '2026-06-30',
			association: {
				total: 420000,
				key: 'MEA',
				keyTotal: 1000,
				keyShare: 85,
				agreed: { key: 'Wohnfläche', keyTotal: 900, keyShare: 72.3 }
			}
		};
		const [statement] = computeStatement(input, options).leases;
		const line = statement.lines.find((entry) => entry.itemId === 'i-hausmeister')!;
		expect(line.keyName).toBe('Wohnfläche, dann Wohnfläche');
		// 184 of 365 days of 337,40 € = 170,09 €; WEG total = 2.117,26 €.
		expect(line.itemTotal).toBe(17009);
		expect(line.association?.total).toBe(211726);
		expect(plain(line.share)).toMatch(
			/^Gesamt 2\.117,26 € · Wohnfläche 72,3 von 900 · Anteil 170,09 € · 72,3/
		);
	});
});

describe('computeStatement: § 35a EStG', () => {
	const withRelief = () => {
		const input = scenario();
		// The Hausmeister bill of 900 € holds 720 € labor cost: 80 % of each share.
		input.items = input.items.map((entry) =>
			entry.id === 'i-hausmeister'
				? { ...entry, taxRelief: { kind: 'household_service' as const, laborCost: 72000 } }
				: entry
		);
		return input;
	};

	it('gives each residential lease the labor cost in its share', () => {
		const result = computeStatement(withRelief(), options);
		for (const lease of result.leases) {
			const line = lease.lines.find((entry) => entry.itemId === 'i-hausmeister')!;
			expect(line.taxRelief).toEqual({
				kind: 'household_service',
				amount: Math.round(line.amount * 0.8)
			});
			// Lines without labor cost carry none.
			expect(lease.lines.filter((entry) => entry.taxRelief)).toHaveLength(1);
		}
		const eg = result.leases.find((lease) => lease.leaseId === 'l-eg')!;
		expect(eg.lines.find((entry) => entry.itemId === 'i-hausmeister')?.taxRelief?.amount).toBe(
			24000
		);
	});

	it('distributes the cents, so the certified parts add up to the labor cost', () => {
		// 900 € by three units with 500 € labor cost: rounding each share alone could certify a
		// cent more or less than the labor cost in the shares.
		const input = withRelief();
		input.items = input.items.map((entry) =>
			entry.id === 'i-hausmeister'
				? { ...entry, taxRelief: { kind: 'household_service' as const, laborCost: 50000 } }
				: entry
		);
		const result = computeStatement(input, options);
		const lines = result.leases.flatMap((lease) =>
			lease.lines.filter((line) => line.itemId === 'i-hausmeister')
		);
		const borne = lines.reduce((sum, line) => sum + line.amount, 0);
		const certified = lines.reduce((sum, line) => sum + (line.taxRelief?.amount ?? 0), 0);
		expect(certified).toBe(Math.round((borne * 50000) / 90000));
	});

	it('certifies nothing to a commercial lease, which has no household', () => {
		const input = withRelief();
		input.leases = input.leases.map((lease) =>
			lease.id === 'l-eg' ? { ...lease, kind: 'commercial' } : lease
		);
		const eg = computeStatement(input, options).leases.find((lease) => lease.leaseId === 'l-eg')!;
		expect(eg.lines.some((entry) => entry.taxRelief)).toBe(false);
	});

	it('does not scale labor cost down by the landlord CO₂ share on a heating bill', () => {
		const input = scenario();
		// Heating bill with both a CO₂ cost (landlord bears part of it) and craftsman labor cost:
		// the CO₂ share comes off fuel, not off the labor cost borne by the tenants.
		input.items = input.items.map((entry) =>
			entry.id === 'i-heizung'
				? { ...entry, taxRelief: { kind: 'craftsman' as const, laborCost: 30000 } }
				: entry
		);
		const result = computeStatement(input, options);
		const heatingSummary = result.property.items.find((entry) => entry.itemId === 'i-heizung')!;
		expect(heatingSummary.landlordCo2Share).toBeGreaterThan(0);
		const lines = result.leases.flatMap((lease) =>
			lease.lines.filter((line) => line.itemId === 'i-heizung')
		);
		const borne = lines.reduce((sum, line) => sum + line.amount, 0);
		const certified = lines.reduce((sum, line) => sum + (line.taxRelief?.amount ?? 0), 0);
		expect(certified).toBe(Math.round((borne * 30000) / heatingSummary.allocated));
	});

	it('totals § 35a amounts per paragraph with Abs. 2 before Abs. 3', () => {
		expect(
			taxReliefTotals([
				{ taxRelief: { kind: 'craftsman', amount: 10000 } },
				{ taxRelief: undefined },
				{ taxRelief: { kind: 'household_service', amount: 15000 } },
				{ taxRelief: { kind: 'craftsman', amount: 5000 } }
			])
		).toEqual([
			{ kind: 'household_service', amount: 15000 },
			{ kind: 'craftsman', amount: 15000 }
		]);
		expect(taxReliefTotals([{ taxRelief: undefined }])).toEqual([]);
	});
});

function sharedApartment() {
	const input = scenario();
	const rooms = [15, 20, 25].map((floorArea, i) => ({
		id: String(i + 1),
		name: 'Zimmer ' + (i + 1),
		floorArea,
		startDate: period.start,
		endDate: null
	}));
	input.units = [
		{
			...input.units[0],
			id: 'eg',
			floorArea: 90,
			roomLayout: {
				rooms,
				plans: [
					{
						validFrom: period.start,
						sharedKey: 'equal',
						costKey: 'area',
						shares: {},
						vacancyPersons: 1
					}
				],
				agreements: []
			}
		}
	];
	const contract = (id: string, roomId: string, start = period.start, end: string | null = null) =>
		lease(
			id,
			['eg'],
			{ start, end },
			1,
			{ operating: 0, heating: 0, months: [] },
			{ salutation: 'Frau', firstName: 'Erika', lastName: id },
			{ roomId }
		);
	input.leases = [
		contract('A', '1'),
		contract('B', '2', period.start, '2025-05-31'),
		contract('C', '2', '2025-07-01'),
		contract('D', '3')
	];
	input.items = [item('i', 'Hauswart', 'c-hausmeister', 'k-units', 328500)];
	input.meters = [];
	return input;
}
describe('one apartment, several room leases', () => {
	const costs = (input: StatementInput) =>
		Object.fromEntries(
			computeStatement(input, options).leases.map((l) => [l.leaseId, l.costsTotal])
		);
	it('keeps the June vacancy and the assigned common area on the owner (#570)', () => {
		const input = sharedApartment();
		const result = computeStatement(input, options);
		expect(result.property.warnings.filter((w) => w.blocking)).toEqual([]);
		expect(costs(input)).toEqual({ A: 91250, B: 45300, C: 55200, D: 127750 });
		expect(result.property.vacancyShare).toBe(9000);
		expect(result.property.roomParts?.filter((r) => !r.leaseId)).toMatchObject([
			{
				roomId: '2',
				privateArea: 20,
				sharedArea: 10,
				allocationArea: 30,
				start: '2025-06-01',
				end: '2025-06-30',
				amount: 9000
			}
		]);
		expect(
			result.leases.find((l) => l.leaseId === 'A')?.lines[0].share.replaceAll('\u00a0', ' ')
		).toContain('25 m² von 90 m²');
		input.leases[2].startDate = '2025-06-01';
		expect(costs(input)).toEqual({ A: 91250, B: 45300, C: 64200, D: 127750 });
	});
	it('counts the unit once, including for credits', () => {
		const input = sharedApartment();
		input.units.push({ id: 'og', name: 'OG', kind: 'apartment', floorArea: 120, heatedArea: null });
		input.items[0].amount = -657000;
		expect(costs(input)).toEqual({ A: -91250, B: -45300, C: -55200, D: -127750 });
		expect(computeStatement(input, options).property.vacancyShare).toBe(-337500);
	});
	it('keeps flat shares out of the invoice even when a contract changes during a year', () => {
		const input = sharedApartment();
		input.units[0].roomLayout!.agreements.push({
			leaseId: 'A',
			categoryId: 'c-hausmeister',
			costKey: 'plan',
			share: null,
			billing: 'flat',
			validFrom: '2025-07-01'
		});
		const { property } = computeStatement(input, options);
		expect(costs(input).A).toBe(45250);
		expect(property.excludedTotal).toBe(46000);
		expect(
			property.leases.reduce((n, r) => n + r.costsTotal, 0) +
				property.excludedTotal +
				property.vacancyShare
		).toBe(328500);
	});
	it('blocks a missing agreement or conflicting percentages without silently scaling them', () => {
		const input = sharedApartment();
		const layout = input.units[0].roomLayout!;
		layout.plans[0].costKey = 'fixed';
		layout.plans[0].shares = { '1': 3000, '2': 3000, '3': 4000 };
		layout.agreements.push({
			leaseId: 'D',
			categoryId: 'c-hausmeister',
			costKey: 'fixed',
			share: 5000,
			billing: 'contract',
			validFrom: period.start
		});
		for (const missing of [false, true]) {
			if (missing) layout.plans = [];
			const { property } = computeStatement(input, options);
			expect(property.warnings).toContainEqual(
				expect.objectContaining({ code: 'room_allocation', blocking: true })
			);
			expect(property.unallocatedTotal).toBe(328500);
		}
	});
	it('uses the agreed weights for the shared area and accounts for vacant rooms by person-days', () => {
		const input = sharedApartment();
		input.leases[0].letterLanguage = 'en';
		const plan = input.units[0].roomLayout!.plans[0];
		plan.sharedKey = 'area';
		expect(costs(input).A).toBe(82125);
		plan.sharedKey = 'fixed';
		plan.shares = { '1': 5000, '2': 2000, '3': 3000 };
		expect(costs(input).A).toBe(109500);
		plan.sharedKey = 'persons';
		input.leases[0].persons[0].persons = 2;
		expect(costs(input).A).toBe(109500);
		input.items[0].allocationKeyId = input.keys.find((k) => k.kind === 'persons')!.id;
		expect(costs(input).A).toBe(164250);
		expect(computeStatement(input, options).leases[0].lines[0].translatedKey?.share).toContain(
			'person-days'
		);
		expect(computeStatement(input, options).property.vacancyShare).toBe(6750);
	});
	it('counts a vacant apartment once until its room plan takes effect', () => {
		const input = sharedApartment();
		input.items[0].allocationKeyId = input.keys.find((k) => k.kind === 'persons')!.id;
		input.leases = [{ ...input.leases[0], roomId: null, endDate: '2025-06-30' }];
		const layout = input.units[0].roomLayout!;
		const [plan] = layout.plans;
		layout.plans = [];
		const whole = computeStatement(input, options);
		expect(whole.property.warnings.filter((w) => w.blocking)).toEqual([]);
		expect(whole.leases[0].costsTotal).toBe(181 * 900);
		expect(whole.property.vacancyShare).toBe(184 * 900);

		// July is a whole-unit vacancy. The three rooms count separately from August.
		plan.validFrom = '2025-08-01';
		layout.plans.push(plan);
		input.items[0].amount = (181 + 31 + 3 * 153) * 100;
		const mixed = computeStatement(input, options);
		expect(mixed.property.warnings.filter((w) => w.blocking)).toEqual([]);
		expect(mixed.leases[0].costsTotal).toBe(18100);
		expect(mixed.property.roomParts?.filter((p) => !p.leaseId).map((p) => p.amount)).toEqual([
			3100, 15300, 15300, 15300
		]);
	});

	it('handles equal room shares, whole-apartment transitions, and blocks invalid layouts cleanly', () => {
		const input = sharedApartment();
		input.leases[0].letterLanguage = 'en';
		// Equal room split and breakdown text check.
		expect(computeStatement(input, options).leases[0].lines[0].translatedKey?.share).toContain(
			'15 m² room + 10 m² shared'
		);
		expect(
			computeStatement(input, options)
				.leases.find((l) => l.leaseId === 'A')
				?.lines[0].share.replaceAll('\u00a0', ' ')
		).toContain('15 m² Zimmer + 10 m² Gemeinschaft');
		input.units[0].roomLayout!.plans[0].costKey = 'equal';
		expect(costs(input).A).toBe(109500);

		// Whole-apartment lease in H1 + room leases in H2.
		const mixed = sharedApartment();
		mixed.units[0].roomLayout!.rooms.forEach((r) => (r.startDate = '2025-07-01'));
		mixed.units[0].roomLayout!.plans[0].validFrom = '2025-07-01';
		mixed.leases = [
			lease(
				'W',
				['eg'],
				{ start: period.start, end: '2025-06-30' },
				2,
				{ operating: 0, heating: 0, months: [] },
				{ salutation: 'Frau', firstName: 'Erika', lastName: 'W' }
			),
			...mixed.leases.filter((l) => l.id !== 'B').map((l) => ({ ...l, startDate: '2025-07-01' }))
		];
		const mixedRes = computeStatement(mixed, options);
		expect(mixedRes.property.warnings.filter((w) => w.blocking)).toEqual([]);
		expect(
			mixedRes.leases.reduce((n, l) => n + l.costsTotal, 0) + mixedRes.property.vacancyShare
		).toBe(328500);

		// Does not block a unit that has rooms defined but no room leases and no plan yet.
		const wholeVac = sharedApartment();
		wholeVac.units[0].roomLayout!.plans = [];
		wholeVac.leases = [
			lease(
				'W',
				['eg'],
				{ start: period.start, end: '2025-06-30' },
				1,
				{ operating: 0, heating: 0, months: [] },
				{ salutation: 'Frau', firstName: 'Erika', lastName: 'W' }
			)
		];
		const wholeVacRes = computeStatement(wholeVac, options);
		expect(wholeVacRes.property.warnings.filter((w) => w.blocking)).toEqual([]);
		expect(wholeVacRes.property.vacancyShare).toBeGreaterThan(0);

		// Missing floor area, rooms larger than apartment, invalid fixed plan shares, missing layout.
		const badArea = sharedApartment();
		badArea.units[0].floorArea = null;
		expect(
			computeStatement(badArea, options).property.warnings.some((w) => w.code === 'room_allocation')
		).toBe(true);

		const oversize = sharedApartment();
		oversize.units[0].floorArea = 50;
		expect(
			computeStatement(oversize, options).property.warnings.some(
				(w) => w.code === 'room_allocation'
			)
		).toBe(true);

		const badFixed = sharedApartment();
		badFixed.units[0].roomLayout!.plans[0].costKey = 'fixed';
		badFixed.units[0].roomLayout!.plans[0].shares = { '1': 5000, '2': 2000, '3': 2000 };
		expect(
			computeStatement(badFixed, options).property.warnings.some(
				(w) => w.code === 'room_allocation'
			)
		).toBe(true);

		const badOccupancy = sharedApartment();
		badOccupancy.leases[0].roomId = 'missing-room';
		expect(
			computeStatement(badOccupancy, options).property.warnings.some(
				(w) => w.code === 'room_allocation'
			)
		).toBe(true);

		const noLayout = sharedApartment();
		noLayout.units[0].roomLayout = undefined;
		expect(
			computeStatement(noLayout, options).property.warnings.some(
				(w) => w.code === 'room_allocation'
			)
		).toBe(true);
	});
});

describe('heat and hot water in shared apartments', () => {
	function heated() {
		const input = sharedApartment();
		input.items = [item('heat', 'Heizung', 'c-heizung', 'k-heat', 109500)];
		input.meters = [meter('apt', 'eg', [reading(period.start, 0), reading(period.end, 1000)])];
		return input;
	}
	function external() {
		const input = heated();
		input.keys = [key('direct', 'Messdienst', 'direct')];
		input.items = [
			item('heat', 'Messdienst', 'c-heizung', 'direct', 100000, {
				fuel: 'gas',
				co2Kg: 3600,
				co2Cost: 10000,
				unitAmounts: [{ unitId: 'eg', leaseId: null, amount: 100000 }],
				co2AlreadyDeducted: true
			})
		];
		return input;
	}
	it('needs room-level evidence in addition to the apartment meter, including for changes of user', () => {
		const input = heated();
		input.leases[0].letterLanguage = 'en';
		const draft = computeStatement(input, options).property;
		expect(draft.warnings.some((w) => w.code === 'room_allocation' && w.blocking)).toBe(true);
		expect(draft.unallocatedTotal).toBe(109500);
		expect(draft.roomReviews).toHaveLength(2);
		input.roomEvidence = draft.roomReviews!.map((r) => ({
			key: r.key,
			basis: r.basis,
			note: 'Zwischenablesungen 31.05. und 30.06., Blatt 2',
			method: r.methods.includes('readings') ? 'readings' : 'area_days',
			values: r.methods.includes('readings') ? [250, 150, 30, 220, 350] : []
		}));
		const result = computeStatement(input, options);
		expect(result.property.warnings.filter((w) => w.blocking)).toEqual([]);
		// Room 2 has 30,660 cents of usage. The tied extra cent goes
		// to the earlier contract, leaving 2,299 for vacancy plus 900 in base costs.
		expect(result.property.vacancyShare).toBe(3199);
		expect(result.leases.reduce((v, l) => v + l.costsTotal, 0) + result.property.vacancyShare).toBe(
			109500
		);
		expect(JSON.stringify(result.leases)).not.toContain('Blatt 2');
		const share = result.leases[0].lines[0].translatedKey?.share;
		expect(share).toContain('Measured consumption per period');
		expect(share).toContain('Base costs by area and days');
		input.leases[2].startDate = '2025-06-30';
		expect(computeStatement(input, options).property.warnings.some((w) => w.blocking)).toBe(true);
	});
	it('divides a documented room amount by degree days or calendar days, with an explicit reason', () => {
		const input = heated();
		input.leases[0].letterLanguage = 'en';
		const { roomReviews } = computeStatement(input, options).property;
		const roomTotals = (r: NonNullable<typeof roomReviews>[number]) => [0, r.amount, 0];
		input.roomEvidence = roomReviews!.map((r) => ({
			key: r.key,
			basis: r.basis,
			method: 'degree_days',
			values: roomTotals(r),
			note: ''
		}));
		expect(computeStatement(input, options).property.warnings.some((w) => w.blocking)).toBe(true);
		for (const proof of input.roomEvidence)
			proof.note = 'Ersatzaufteilung bei defektem Gerät laut Messprotokoll';
		const result = computeStatement(input, options);
		expect(result.property.warnings.filter((w) => w.blocking)).toEqual([]);
		expect(result.property.vacancyShare).toBeGreaterThan(0);
		expect(result.property.vacancyShare).not.toBe(9000);
		expect(result.leases[0].lines[0].translatedKey?.share).toContain('Room costs by degree days');
		for (const proof of input.roomEvidence) proof.method = 'days';
		expect(computeStatement(input, options).property.vacancyShare).toBe(9000);
	});
	it('requires exact external amounts, never deducts an already settled CO₂ share twice', () => {
		const input = external();
		input.leases[0].letterLanguage = 'en';
		const review = computeStatement(input, options).property.roomReviews![0];
		expect(review.amount).toBe(100000);
		input.roomEvidence = [
			{
				key: review.key,
				basis: review.basis,
				method: 'external',
				note: 'Einzelabrechnung § 9b nach Zwischenablesung',
				values: [20000, 10000, 5000, 30000, 35000]
			}
		];
		const result = computeStatement(input, options);
		expect(result.property.warnings.filter((w) => w.blocking)).toEqual([]);
		expect(result.property.landlordCo2Share).toBe(0);
		expect(result.property.vacancyShare).toBe(5000);
		expect(result.leases[0].lines[0].translatedKey?.share).toContain(
			'Amounts per individual statement'
		);
		expect(result.property.items[0].co2?.landlordAmount).toBeGreaterThan(0);
		expect(result.leases[0].lines[0].co2?.alreadyDeducted).toBe(true);
		expect(result.leases.reduce((v, l) => v + l.costsTotal, 0)).toBe(95000);
		input.roomEvidence[0].values[1]++;
		expect(computeStatement(input, options).property.warnings.some((w) => w.blocking)).toBe(true);
		input.items[0].co2AlreadyDeducted = false;
		const gross = computeStatement(input, options).property;
		expect(gross.landlordCo2Share).toBeGreaterThan(0);
		expect(gross.roomReviews![0].amount).toBe(100000 - gross.landlordCo2Share);
	});
	it('preserves direct amounts entered per contract even when all rooms have separate leases', () => {
		const input = external();
		input.items[0].unitAmounts = input.leases.map((l) => ({
			unitId: 'eg',
			leaseId: l.id,
			amount: 25000
		}));
		const review = computeStatement(input, options).property.roomReviews![0];
		expect(review.prescribed).toEqual([25000, 25000, 0, 25000, 25000]);
		input.roomEvidence = [
			{
				key: review.key,
				basis: review.basis,
				method: 'external',
				note: 'Abrechnung des Messdiensts',
				values: [25001, 24999, 0, 25000, 25000]
			}
		];
		expect(computeStatement(input, options).property.warnings.some((w) => w.blocking)).toBe(true);
		input.roomEvidence[0].values = review.prescribed!;
		expect(computeStatement(input, options).property.warnings.filter((w) => w.blocking)).toEqual(
			[]
		);
	});
	it('allows documented boiler maintenance when tenants buy the gas themselves', () => {
		const input = sharedApartment();
		for (const lease of input.leases) lease.heatingCostModel = 'tenant_contract';
		input.items = [item('service', 'Wartung Gastherme', 'c-heizung', 'k-units', 24000)];
		const review = computeStatement(input, options).property.roomReviews![0];
		input.roomEvidence = [
			{
				key: review.key,
				basis: review.basis,
				method: 'external',
				note: 'Aufteilung der Wartung laut Rechnung',
				values: [8000, 3300, 700, 4000, 8000]
			}
		];
		const result = computeStatement(input, options);
		expect(result.property.warnings.filter((w) => w.blocking)).toEqual([]);
		expect(result.leases[0].lines[0]).toMatchObject({ amount: 8000, heating: false });
		expect(result.property.vacancyShare).toBe(700);
	});

	it('applies DATEV input to room amounts and leaves meter readings unchanged', async () => {
		const { parseRoomEvidence, reviewedParts } = await import('./room-evidence');
		const review = computeStatement(external(), options).property.roomReviews![0];
		const form = new FormData();
		form.set('amountInput', 'datev');
		form.set('basis', review.basis);
		form.set('method', 'external');
		form.set('note', 'Messdienst');
		const amounts = [20000, 10000, 5000, 30000, 35000];
		amounts.forEach((v, i) => form.set('value-' + i, String(v)));
		const proof = parseRoomEvidence(review, form)!;
		expect(proof.values).toEqual(amounts);
		expect(reviewedParts(review, proof).parts?.[2].amount).toBe(5000);
		const usage = computeStatement(heated(), options).property.roomReviews!.find((r) =>
			r.methods.includes('readings')
		)!;
		form.set('basis', usage.basis);
		form.set('method', 'readings');
		form.set('value-0', '125');
		expect(parseRoomEvidence(usage, form)!.values[0]).toBe(125);
	});

	it('covers room evidence validation, exception method, CO₂ prerequisites and own heating contracts', async () => {
		const { parseRoomEvidence, reviewedParts } = await import('./room-evidence');
		// Non-consumption heating item allows exception method (§ 11 HeizkostenV).
		const excInput = sharedApartment();
		excInput.items = [item('heat', 'Heizung', 'c-heizung', 'k-area', 90000)];
		const excReview = computeStatement(excInput, options).property.roomReviews![0];
		expect(excReview.methods).toContain('exception');
		const excForm = new FormData();
		excForm.set('method', 'exception');
		excForm.set('basis', excReview.basis);
		excForm.set('note', '§ 11 Abs. 1 Nr. 1a HeizkostenV Ausnahmebegründung');
		const excProof = parseRoomEvidence(excReview, excForm)!;
		expect(reviewedParts(excReview, excProof).parts).toBeDefined();

		// parseRoomEvidence rejects invalid method/basis and handles readings parsing.
		const heatInput = heated();
		const consumptionReview = computeStatement(heatInput, options).property.roomReviews!.find((r) =>
			r.methods.includes('readings')
		)!;
		const badMethod = new FormData();
		badMethod.set('method', 'unknown');
		badMethod.set('basis', consumptionReview.basis);
		expect(parseRoomEvidence(consumptionReview, badMethod)).toBeUndefined();
		const readForm = new FormData();
		readForm.set('method', 'readings');
		readForm.set('basis', consumptionReview.basis);
		readForm.set('note', 'Ablesung');
		consumptionReview.rows.forEach((_, i) => readForm.set('value-' + i, i === 0 ? 'bad' : '0'));
		const badRead = parseRoomEvidence(consumptionReview, readForm)!;
		expect(reviewedParts(consumptionReview, badRead).error).toBeTruthy();
		// All-zero positive readings fail cleanly.
		readForm.set('value-0', '0');
		expect(
			reviewedParts(consumptionReview, parseRoomEvidence(consumptionReview, readForm)!).error
		).toContain('positiv');

		// Invalid co2AlreadyDeducted without CO₂ fields warns with heating_co2.
		const badCo2 = external();
		badCo2.items[0].co2Kg = null;
		expect(
			computeStatement(badCo2, options).property.warnings.some(
				(w) => w.code === 'heating_co2' && w.blocking
			)
		).toBe(true);

		// A room lease with own heating contract receiving a non-zero heating share triggers own_heating_share.
		const ownHeat = external();
		ownHeat.leases[0].heatingCostModel = 'tenant_contract';
		const ownReview = computeStatement(ownHeat, options).property.roomReviews![0];
		ownHeat.roomEvidence = [
			{
				key: ownReview.key,
				basis: ownReview.basis,
				method: 'external',
				note: 'Einzelabrechnung',
				values: [20000, 10000, 5000, 30000, 35000]
			}
		];
		expect(
			computeStatement(ownHeat, options).property.warnings.some(
				(w) => w.code === 'own_heating_share' && w.blocking
			)
		).toBe(true);
	});
});
