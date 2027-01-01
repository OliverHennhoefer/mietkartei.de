import { describe, expect, it } from 'vitest';
import {
	type HeatingSystem,
	HeatingError,
	prepareHeating,
	readHeating,
	heatingKeys
} from './heating';
import {
	computeStatement,
	type StatementInput,
	type StatementItem,
	type StatementLease
} from './statement';
import { statementLetter } from './statement-letter';
import { statementCostTables } from './statement-cost-table';
import { formatCents } from '../money';
import type { Meter } from './consumption';

const start = '2025-01-01',
	end = '2025-12-31';
const bill = (
	itemId: string,
	role: HeatingSystem['bills'][number]['role'] = 'fuel',
	quantity = '',
	date = start
) => ({ itemId, role, quantity, date });
function system(extra: Partial<HeatingSystem> = {}): HeatingSystem {
	return {
		name: 'Heizkessel',
		source: 'boiler',
		circleId: '',
		method: 'meter',
		waterKwh: '2500',
		meterId: '',
		totalKwh: '',
		heatKey: 'heat',
		waterKey: 'hot_water',
		volume: '20',
		temperature: '60',
		reason: 'Wärmemessung nur mit unverhältnismäßigem Umbau möglich.',
		heatingValue: '10',
		opening: [],
		closing: '0',
		bills: [bill('fuel')],
		...extra
	};
}
function item(id: string, amount: number, extra: Partial<StatementItem> = {}): StatementItem {
	return {
		id,
		description: id,
		amount,
		supplier: null,
		categoryId: 'combined',
		allocationKeyId: 'heat',
		billingCircleId: null,
		periodStart: start,
		periodEnd: end,
		allocable: true,
		fuel: null,
		fuelKwh: null,
		co2Cost: null,
		co2Kg: null,
		association: null,
		unitAmounts: [],
		...extra
	};
}
function meter(
	id: string,
	unitId: string | null,
	kind: 'heat' | 'hot_water',
	value: number
): Meter {
	return {
		id,
		unitId,
		kind,
		unit: kind === 'heat' ? 'kWh' : 'm³',
		installedAt: null,
		removedAt: null,
		readings: [
			{ readAt: start, value: 0, estimated: false },
			{ readAt: end, value, estimated: false }
		]
	};
}
function lease(id: string): StatementLease {
	return {
		id,
		unitIds: [id],
		kind: 'residential',
		startDate: start,
		endDate: null,
		ledgerStart: null,
		tenants: [],
		operatingCostModel: 'prepayment',
		heatingCostModel: 'prepayment',
		persons: [{ validFrom: start, persons: 1 }],
		rentHistory: [],
		charges: [],
		payments: []
	};
}
function input(systems: HeatingSystem[] = [system()]): StatementInput {
	return {
		period: { start, end },
		heating: JSON.stringify(systems),
		property: {
			id: 'p',
			name: 'Haus',
			street: 'Weg 1',
			postalCode: '10115',
			city: 'Berlin',
			vacancyPersons: 1,
			buildingUse: 'residential'
		},
		units: ['a', 'b'].map((id) => ({
			id,
			name: id,
			kind: 'apartment',
			floorArea: 50,
			heatedArea: null
		})),
		leases: ['a', 'b'].map(lease),
		keys: (['heat', 'hot_water'] as const).map((kind) => ({
			id: kind,
			name: kind,
			kind: 'mixed',
			meterKind: kind,
			heatedArea: false,
			consumptionPercent: kind === 'heat' ? 70 : 50,
			shares: []
		})),
		items: [item('fuel', 100000, { fuel: 'gas', fuelKwh: 10000 })],
		categories: [
			{
				id: 'combined',
				betrkvItem: 6,
				name: 'Verbundene Anlage',
				allocable: true,
				consumptionBased: true
			},
			{ id: 'heat', betrkvItem: 4, name: 'Heizung', allocable: true, consumptionBased: true }
		],
		circles: [],
		meters: [
			meter('ha', 'a', 'heat', 80),
			meter('hb', 'b', 'heat', 20),
			meter('wa', 'a', 'hot_water', 20),
			meter('wb', 'b', 'hot_water', 80)
		],
		landlord: {
			name: 'Beispiel',
			street: null,
			postalCode: null,
			city: null,
			iban: null,
			bankName: null
		}
	};
}

describe('connected systems', () => {
	it('freezes the same heating calculation and allocation details for the English appendix', () => {
		const data = input();
		data.leases[0].letterLanguage = 'en';
		const [bilingual, german] = computeStatement(data).leases;
		// The forecast uses the actual 80% of 525 € and 20% of 125 € plus 62,50 € for water.
		expect(bilingual.lines[0].heatingSplit).toEqual({ consumption: 42000, hotWater: 8750 });
		expect(german.lines[0].heatingSplit).toEqual({ consumption: 10500, hotWater: 16250 });
		const letter = statementLetter(JSON.parse(JSON.stringify(bilingual)));
		const original = JSON.stringify(letter.blocks);
		const translated = JSON.stringify(letter.appendices![1].blocks);
		expect(original).toContain('Warmwasser 2.500 von 10.000 kWh');
		expect(translated).toContain('Hot water 2,500 of 10,000 kWh (25%)');
		expect(translated).toContain('space heating 7,500 kWh');
		expect(translated).toContain('Heat meter for hot water');
		expect(translated).toContain('Heating 70% by consumption');
		expect(translated).toContain('Hot water 50% by floor area');
		expect(translated).not.toContain('nach Verbrauch');
		expect(translated).not.toContain(' von ');
		expect(statementLetter(german).appendices).toBeUndefined();
	});

	it('splits a lighting receipt by a metered power fraction and retains the original total', () => {
		const power = {
			...bill('shared', 'power'),
			electricityKwh: '1.000,00',
			powerMeterId: 'power',
			powerKwh: '100'
		};
		const conf = system({ bills: [bill('fuel'), power] });
		const data = input([conf]);
		data.categories.push({
			id: 'lighting',
			betrkvItem: 11,
			allocable: true,
			consumptionBased: false,
			name: 'Beleuchtung'
		});
		data.keys.push({
			...data.keys[0],
			id: 'area',
			kind: 'area',
			meterKind: null,
			consumptionPercent: null
		});
		data.items.push(item('shared', 25003, { categoryId: 'lighting', allocationKeyId: 'area' }));
		data.meters.push({ ...meter('power', null, 'heat', 200), kind: 'electricity' });
		const { property, leases } = computeStatement(data);
		expect(property.items[1]).toMatchObject({
			total: 20002,
			categoryName: 'Beleuchtung',
			keyKind: 'area'
		});
		expect(property.items[2]).toMatchObject({ total: 5001, receiptId: 'shared', keyKind: 'mixed' });
		expect(leases[0].costsTotal + leases[1].costsTotal).toBe(125003);
		expect(property.heating![0].explanation.join(' ')).toContain('200 von 1.000 kWh');
		// A second, cross-period bill triggers the appendix. The heating component uses
		// the system's period, but both parts must still point to the one real invoice.
		const withOtherBill = structuredClone(data);
		withOtherBill.items[1].periodStart = '2025-03-15';
		withOtherBill.meters.find((meter) => meter.id === 'power')!.readings[0].readAt = '2025-03-15';
		withOtherBill.items.push(
			item('other', 1000, {
				periodStart: '2024-12-01',
				categoryId: 'lighting',
				allocationKeyId: 'area'
			})
		);
		const lease = computeStatement(withOtherBill).leases[0];
		const { table, appendix } = statementCostTables(lease);
		expect(table.rows).toHaveLength(4);
		const rows = appendix!.blocks.flatMap((block) => ('table' in block ? block.table.rows : []));
		expect(rows).toHaveLength(3);
		const shared = rows.filter(([name]) => name.includes('shared'));
		expect(shared).toHaveLength(1);
		expect(shared[0][0]).not.toContain('Betriebsstrom · shared');
		expect(lease.lines.find((line) => line.receiptId === 'shared')?.receipt?.description).toBe(
			'shared'
		);
		expect(shared[0].slice(1, 5)).toEqual([
			'15.03.2025 – 31.12.2025',
			formatCents(25003),
			'292 von 292',
			formatCents(25003)
		]);
		expect(shared[0][5]).toBe(
			formatCents(
				lease.lines
					.filter((line) => (line.receiptId ?? line.itemId) === 'shared')
					.reduce((sum, line) => sum + line.amount, 0)
			)
		);
		power.powerMeterId = '';
		expect(prepareHeating(data, [conf]).items[2].amount).toBe(2500);
		power.powerKwh = '1001';
		expect(() => prepareHeating(data, [conf])).toThrow('Gesamtverbrauch');
	});
	it('deducts CO₂ once and distributes the two parts by different keys with separate costs and § 35a', () => {
		const data = input([
			system({
				bills: [
					bill('fuel'),
					bill('Strom', 'power'),
					bill('Wartung', 'heat'),
					bill('Wasser', 'water')
				]
			})
		]);
		Object.assign(data.items[0], { co2Kg: 3000, co2Cost: 10000 });
		data.items.push(
			item('Strom', 4000),
			item('Wartung', 1000, { taxRelief: { kind: 'craftsman', laborCost: 500 } }),
			item('Wasser', 2000)
		);
		const { property, leases } = computeStatement(data);
		// 1,000 + 40 power − 40 landlord = 1,000 shared. Add 10 to heat and 20 to water.
		expect(property).toMatchObject({
			costsTotal: 107000,
			landlordCo2Share: 4000,
			unallocatedTotal: 0,
			heating: [{ heat: 76000, water: 27000, waterKwh: 2500, totalKwh: 10000 }]
		});
		// Equal areas. A: 70% × 80% + 15% for heat, 50% × 20% + 25% for water.
		expect(leases[0].costsTotal).toBe(76000 * 0.71 + 27000 * 0.35);
		expect(leases[0].costsTotal + leases[1].costsTotal).toBe(103000);
		expect(leases[0].lines.map((l) => l.taxRelief?.amount)).toEqual([
			undefined,
			undefined,
			355,
			undefined
		]);
		expect(leases[0].lines[0].share).toContain('Warmwasser 50 %');
		expect(leases[0].lines[0].share).toContain('Heizung 70 %');
		expect(leases[0].lines[0].share).toContain('Heizung 511,20\u00a0€, Warmwasser 84,00\u00a0€');
		expect(leases[0].lines.filter((line) => line.co2)).toHaveLength(1);
		const letter = JSON.stringify(statementLetter(leases[0]));
		expect(letter).toContain('Betriebsstrom');
		expect(letter.match(/2.500 von 10.000 kWh/g)).toHaveLength(1);
		expect(property.warnings.filter((w) => w.blocking)).toEqual([]);
	});
	it('rounds the water fraction over all shared bills and stops billing tenants with their own contract', () => {
		const data = input([
			system({ bills: [bill('fuel'), bill('a', 'common'), bill('b', 'common')] })
		]);
		data.items.push(item('a', 2), item('b', 2));
		data.leases[0].heatingCostModel = 'tenant_contract';
		const result = computeStatement(data);
		expect(result.property.heating![0]).toMatchObject({ heat: 75003, water: 25001 });
		expect(result.property.warnings).toContainEqual(
			expect.objectContaining({ code: 'own_heating_share', blocking: true })
		);
	});
	it('uses the actual building meter and never adjusts a reading by the substitute factor', () => {
		const data = input();
		data.meters.push(meter('house', null, 'heat', 1932.5));
		const config = system({ meterId: 'house', source: 'gas' });
		expect(prepareHeating(data, [config]).reports[0].waterKwh).toBe(1932.5);
		data.meters.at(-1)!.readings[0].estimated = true;
		expect(() => prepareHeating(data, [config])).toThrow('Ablesungen');
		expect(() => prepareHeating(data, [system({ meterId: 'ha' })])).toThrow('Wärmezähler');
	});
	it('checks the energy source, the CO₂ deduction and unassigned fuel bills after edits', () => {
		const data = input();
		expect(() => prepareHeating(data, [system({ source: 'district' })])).toThrow('Brennstoff');
		data.items[0].fuel = 'district_heating';
		expect(prepareHeating(data, [system({ source: 'district' })]).reports[0].totalKwh).toBe(10000);
		data.items[0].fuel = 'other';
		expect(() => prepareHeating(data, [system({ source: 'pump' })])).toThrow('Wärmepumpe');
		data.items[0].co2Cost = 100001;
		expect(() => prepareHeating(data, [system()])).toThrow('CO₂-Kosten');
		data.items[0].co2Cost = null;
		data.items.push(item('Nachlieferung', 1000, { categoryId: 'heat', fuel: 'oil' }));
		expect(computeStatement(data).property.warnings).toContainEqual(
			expect.objectContaining({ code: 'heating_setup', itemId: 'Nachlieferung', blocking: true })
		);
	});
	it('adds a separate hot water charge only to hot water', () => {
		const data = input();
		data.categories.push({
			id: 'water',
			name: 'Warmwasser',
			allocable: true,
			consumptionBased: true,
			betrkvItem: 5
		});
		data.items.push(item('water', 10000, { categoryId: 'water' }));
		const bills = [bill('fuel'), bill('water', 'common')];
		expect(() => prepareHeating(data, [system({ bills })])).toThrow('Nur Warmwasser');
		bills[1].role = 'water';
		data.heating = JSON.stringify([system({ bills })]);
		expect(computeStatement(data).property.heating![0]).toMatchObject({
			heat: 75000,
			water: 35000
		});
	});
	it.each([
		['boiler', 1],
		['gas', 1.11],
		['district', 1 / 1.15],
		['pump', 0.3]
	] as const)('applies both substitute formulas to %s', (source, factor) => {
		const config = system({ method: 'volume', source, totalKwh: '10000' });
		const data = input();
		data.items[0].fuel = null;
		expect(prepareHeating(data, [config]).reports[0].waterKwh).toBeCloseTo(2500 * factor);
		config.method = 'area';
		expect(prepareHeating(data, [config]).reports[0].waterKwh).toBeCloseTo(3200 * factor);
	});
	it('requires the exception, climate inputs, served area and thermal output', () => {
		for (const extra of [
			{ method: 'volume', reason: '' },
			{ method: 'volume', temperature: '10' },
			{ method: 'volume', volume: '-1' },
			{ source: 'pump' },
			{ waterKwh: '10000' },
			{ waterKwh: '0' },
			{ waterKwh: '1e2' },
			{ heatKey: 'hot_water' },
			{ circleId: 'foreign' },
			{ bills: [] },
			{ bills: [bill('unknown')] },
			{ bills: [bill('fuel'), bill('fuel')] },
			{ name: '' },
			{ bills: [bill('fuel', 'common')] }
		] as Partial<HeatingSystem>[]) {
			expect(() => prepareHeating(input(), [system(extra)]), JSON.stringify(extra)).toThrow(
				HeatingError
			);
		}
		const data = input();
		data.units[0].floorArea = null;
		expect(() => prepareHeating(data, [system({ method: 'area' })])).toThrow('Nutzfläche');
		data.keys[0].consumptionPercent = 75;
		data.keys[1].heatedArea = true;
		expect(heatingKeys(data.keys, 'heat')).toEqual([]);
		expect(heatingKeys(data.keys, 'hot_water')).toEqual([]);
	});
	it('handles heat pump § 9 Abs. 2 replacement formulas on electrical input and requires thermal output for heat meters', () => {
		// (a) pump + volume (20 m³, 60°C) + electricity bill (fuelKwh: 3000, totalKwh: '')
		const volData = input([
			system({ source: 'pump', method: 'volume', volume: '20', temperature: '60', totalKwh: '' })
		]);
		volData.items = [item('fuel', 100000, { fuel: 'other', fuelKwh: 3000 })];
		const volRes = computeStatement(volData);
		expect(volRes.property.heating![0]).toMatchObject({
			totalKwh: 3000,
			waterKwh: 750,
			water: 25000,
			heat: 75000
		});
		expect(volRes.property.heating![0].explanation.join(' ')).toContain('750 kWh Strom');

		// (b) pump + area (100 m²) + electricity bill (fuelKwh: 3000, totalKwh: '')
		const areaData = input([system({ source: 'pump', method: 'area', totalKwh: '' })]);
		areaData.items = [item('fuel', 100000, { fuel: 'other', fuelKwh: 3000 })];
		const areaRes = computeStatement(areaData);
		expect(areaRes.property.heating![0]).toMatchObject({
			totalKwh: 3000,
			waterKwh: 960,
			water: 32000,
			heat: 68000
		});
		expect(areaRes.property.heating![0].explanation.join(' ')).toContain('960 kWh Strom');

		// (c) pump + volume + electricity bill without fuelKwh: manual totalKwh works, empty throws
		const manualSys = system({
			source: 'pump',
			method: 'volume',
			volume: '20',
			temperature: '60',
			totalKwh: '3000'
		});
		const manualData = input([manualSys]);
		manualData.items = [item('fuel', 100000, { fuel: 'other', fuelKwh: null })];
		expect(computeStatement(manualData).property.heating![0]).toMatchObject({
			totalKwh: 3000,
			waterKwh: 750,
			water: 25000,
			heat: 75000
		});
		expect(() => prepareHeating(manualData, [{ ...manualSys, totalKwh: '' }])).toThrow(
			HeatingError
		);

		// (d) pump + meter (waterKwh: '2500') + electricity bill (fuelKwh: 3000): empty totalKwh MUST throw
		const meterSys = system({ source: 'pump', method: 'meter', waterKwh: '2500', totalKwh: '' });
		const meterData = input([meterSys]);
		meterData.items = [item('fuel', 100000, { fuel: 'other', fuelKwh: 3000 })];
		expect(() => prepareHeating(meterData, [meterSys])).toThrow(HeatingError);
		meterData.heating = JSON.stringify([{ ...meterSys, totalKwh: '10000' }]);
		expect(computeStatement(meterData).property.heating![0]).toMatchObject({
			totalKwh: 10000,
			waterKwh: 2500,
			water: 25000,
			heat: 75000
		});
	});
	it('prorates the § 9 area formula for short settlement periods', () => {
		const data = input([system({ method: 'area', totalKwh: '10000' })]);
		data.period = { start: '2025-01-01', end: '2025-06-30' };
		data.items[0].periodEnd = '2025-06-30';
		const report = prepareHeating(data, [system({ method: 'area', totalKwh: '10000' })]).reports[0];
		expect(report.waterKwh).toBeCloseTo((32 * 100 * 181) / 365);
		expect(report.explanation.join(' ')).toContain('181/365 Tage');
	});
	it('allows non-consumption BetrKV #6 bills with a non-blocking warning and preserves hard blocks', () => {
		// (1) Two-family house BetrKV #6 with area key: allocates normally, single non-blocking warning, heizkv = false
		const areaData = input([]);
		areaData.keys.push({
			id: 'area',
			name: 'Wohnfläche',
			kind: 'area',
			meterKind: null,
			heatedArea: false,
			consumptionPercent: null,
			shares: []
		});
		areaData.items[0].allocationKeyId = 'area';
		areaData.items[0].fuel = null;
		const areaRes = computeStatement(areaData, { today: '2026-06-15' });
		expect(areaRes.property.unallocatedTotal).toBe(0);
		expect(areaRes.leases[0].costsTotal + areaRes.leases[1].costsTotal).toBe(100000);
		expect(areaRes.leases[0].lines[0].heizkv).toBe(false);
		expect(areaRes.property.warnings).toHaveLength(1);
		expect(areaRes.property.warnings[0]).toMatchObject({
			code: 'heating_setup',
			blocking: false,
			itemId: 'fuel'
		});
		expect(areaRes.property.warnings[0].message).toContain('Zweifamilienhaus');
		expect(areaRes.property.warnings[0].message).toContain('15 %');

		// (2) BetrKV #6 with mixed or consumption key still hard-blocks
		expect(computeStatement(input([])).property.warnings).toContainEqual(
			expect.objectContaining({ code: 'heating_setup', blocking: true, itemId: 'fuel' })
		);
		const consData = input([]);
		consData.keys[0].kind = 'consumption';
		consData.keys[0].consumptionPercent = null;
		expect(computeStatement(consData).property.warnings).toContainEqual(
			expect.objectContaining({ code: 'heating_setup', blocking: true, itemId: 'fuel' })
		);

		// (3) ownHeatingOnly BetrKV #6 maintenance bill is NOT blocked
		const ownData = input([]);
		ownData.items[0].fuel = null;
		ownData.leases.forEach((l) => (l.heatingCostModel = 'tenant_contract'));
		const ownRes = computeStatement(ownData, { today: '2026-06-15' });
		expect(ownRes.property.unallocatedTotal).toBe(0);
		expect(ownRes.property.warnings.filter((w) => w.code === 'heating_setup')).toEqual([]);
		expect(ownRes.property.warnings.filter((w) => w.code === 'heizkv_key')).toEqual([]);
	});
	it('rejects invalid restored data and blocks unsplit bills without changing a meter service allocation', () => {
		for (const raw of [
			'null',
			'{',
			'[{}]',
			JSON.stringify([system(), null]),
			' '.repeat(100001),
			JSON.stringify([{ ...system(), source: 'constructor' }])
		]) {
			expect(() => readHeating(raw)).toThrow(HeatingError);
			expect(computeStatement({ ...input(), heating: raw }).property.warnings).toContainEqual(
				expect.objectContaining({ code: 'heating_setup', blocking: true })
			);
		}
		const data = input([]);
		expect(computeStatement(data).property.unallocatedTotal).toBe(100000);
		data.keys[0].kind = 'direct';
		data.items[0].unitAmounts = [
			{ unitId: 'a', leaseId: null, amount: 40000 },
			{ unitId: 'b', leaseId: null, amount: 60000 }
		];
		expect(computeStatement(data).leases.map((l) => l.costsTotal)).toEqual([40000, 60000]);
		expect(() => prepareHeating(data, [system()])).toThrow(HeatingError);
	});
});

describe('stock', () => {
	it('values the oldest stock first and carries each remaining lot, cost and emissions without mutating receipts', () => {
		const conf = system({
			source: 'oil',
			opening: [{ quantity: '200', cost: '180,00', co2Kg: '500', co2Cost: '20' }],
			closing: '1100',
			bills: [bill('new', 'fuel', '600', '2025-10-12'), bill('old', 'fuel', '1000', '2025-02-13')]
		});
		const data = input([conf]);
		data.items = [
			item('new', 80000, { fuel: 'oil' }),
			item('old', 100001, { fuel: 'oil', co2Kg: 2600, co2Cost: 10001 })
		];
		const before = structuredClone(data);
		const result = prepareHeating(data, [conf]);
		expect(result.items.map((row) => row.amount)).toEqual([0, 50001, 18000]);
		expect(result.items[1]).toMatchObject({ co2Kg: 1300, co2Cost: 5001, fuelKwh: 5000 });
		expect(result.reports[0]).toMatchObject({
			totalKwh: 7000,
			closing: [
				{ quantity: '500', cost: '500,00', co2Kg: '1300', co2Cost: '50,00' },
				{ quantity: '600', cost: '800,00', co2Kg: '', co2Cost: '' }
			]
		});
		const { property, leases } = computeStatement(data);
		expect(property.costsTotal).toBe(68001);
		expect(property.items[1].co2?.buildingCo2Kg).toBe(1800);
		expect(property.items[2].opening).toBe(true);
		expect(property.items[2].receipt).toBeUndefined();
		expect(leases[0].lines[0]).toMatchObject({ receipt: { amount: 100001 }, itemTotal: 50001 });
		expect(leases[0].lines[1].receipt).toBeUndefined();
		expect(leases[0].heatingNotes?.join(' ')).toContain('2.500 kWh ÷ 10 kWh/l = 250 l');
		expect(leases[0].costsTotal + leases[1].costsTotal + property.landlordCo2Share).toBe(68001);
		expect(data).toEqual(before);
		const next = system({
			source: 'oil',
			opening: result.reports[0].closing,
			bills: [],
			closing: '100'
		});
		expect(prepareHeating({ ...data, items: [] }, [next]).items.map((row) => row.amount)).toEqual([
			50000, 66667
		]);
	});
	it('supports heating alone, rejects missing values, impossible stock, amounts and cross-period deliveries', () => {
		const data = input();
		data.items = [item('fuel', 100000, { categoryId: 'heat' })];
		const conf = system({
			source: 'pellets',
			heatingValue: '5',
			bills: [bill('fuel', 'fuel', '1000')],
			method: 'none'
		});
		expect(prepareHeating(data, [conf]).reports[0].totalKwh).toBe(5000);
		for (const extra of [
			{ closing: '1001' },
			{ closing: '-1' },
			{ heatingValue: '0' },
			{ bills: [bill('fuel', 'fuel', '300', '2026-01-15')] },
			{ opening: [{ quantity: '100', cost: '-1', co2Kg: '', co2Cost: '' }] },
			{ opening: [{ quantity: '100', cost: '10', co2Kg: '20', co2Cost: '' }] }
		]) {
			expect(() => prepareHeating(data, [{ ...conf, ...extra }])).toThrow(HeatingError);
		}
		data.items[0].periodEnd = '2026-01-15';
		expect(() => prepareHeating(data, [conf])).toThrow('Liefertag');
	});
});

describe('plant boundaries', () => {
	it('isolates two separate circles including the tenant disclosures', () => {
		const west = system({ circleId: 'w', name: 'West' });
		const east = system({ circleId: 'e', name: 'Ost', bills: [bill('other')], totalKwh: '9000' });
		const data = input([west, east]);
		data.circles = [
			{ id: 'w', name: 'West', unitIds: ['a'] },
			{ id: 'e', name: 'Ost', unitIds: ['b'] }
		];
		data.items[0].billingCircleId = 'w';
		data.items.push(item('other', 30001, { billingCircleId: 'e' }));
		const { leases } = computeStatement(data);
		expect(leases.map((l) => l.costsTotal)).toEqual([100000, 30001]);
		expect(leases[0].heatingNotes?.join(' ')).not.toContain('Ost');
		expect(() => prepareHeating(data, [{ ...west, circleId: 'e' }])).toThrow('Abrechnungskreis');
		data.meters.push(meter('house', null, 'heat', 1000));
		expect(() =>
			prepareHeating(
				data,
				[west, east].map((s) => ({ ...s, meterId: 'house' }))
			)
		).toThrow('bereits verwendet');
		data.circles[1].unitIds.push('a');
		expect(() => prepareHeating(data, [west, east])).toThrow('gleichen Zeit');
	});
});
