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
import type { Meter } from './consumption';

const start = '2025-01-01',
	end = '2025-12-31';
const change = '2025-07-01';
const bill = (
	itemId: string,
	role: HeatingSystem['bills'][number]['role'] = 'fuel',
	quantity = '',
	date = start
) => ({ itemId, role, quantity, date });
function system(extra: Partial<HeatingSystem> = {}): HeatingSystem {
	return {
		name: 'Heizkessel',
		start,
		end,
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
	value: number,
	interim?: number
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
			...(interim === undefined ? [] : [{ readAt: change, value: interim, estimated: false }]),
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
			{ end: '2026-01-31' },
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
	it('prevents a delivery from being billed again alongside the carried balance', () => {
		const period = { start, end: '2025-06-30' };
		const plant = system({
			...period,
			source: 'pellets',
			method: 'none',
			heatingValue: '5',
			bills: [bill('pellets', 'fuel', '4000', '2025-02-13')],
			closing: '1200'
		});
		const data = input([plant]);
		data.period = period;
		const delivery = item('pellets', 120000, { categoryId: 'heat' });
		data.items = [delivery];
		expect(() => prepareHeating(data, [plant])).toThrow('Belegzeitraum');
		delivery.periodStart = delivery.periodEnd = '2025-02-13';
		const plan = prepareHeating(data, [plant]);
		expect(plan.items[0].amount).toBe(84000);
		expect(plan.reports[0].closing[0].cost).toBe('360,00');
	});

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
	it('supports heating alone, rejects missing values, impossible stock and amounts', () => {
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
	it('uses interim consumption and occupancy on the correct side of the change and blocks missing readings', () => {
		const old = system({ method: 'none', end: '2025-06-30' });
		const next = system({ method: 'none', name: 'Neu', start: change, bills: [bill('new')] });
		const data = input([old, next]);
		data.items = [
			item('fuel', 10000, { categoryId: 'heat', periodEnd: old.end }),
			item('new', 20000, { categoryId: 'heat', periodStart: change })
		];
		data.meters = [meter('ha', 'a', 'heat', 100, 90), meter('hb', 'b', 'heat', 100, 10)];
		data.leases[0].endDate = old.end;
		data.leases.push({ ...lease('a'), id: 'c', startDate: change });
		const result = computeStatement(data);
		// A consumes 90% in the first half, C 10% in the second, both get half the area.
		expect(result.leases.map((l) => [l.leaseId, l.costsTotal])).toEqual([
			['a', 7800],
			['b', 17800],
			['c', 4400]
		]);
		expect(result.property.warnings.filter((w) => w.blocking)).toEqual([]);
		data.meters[0].readings.splice(1, 1);
		expect(computeStatement(data).property.warnings).toContainEqual(
			expect.objectContaining({ code: 'heating_reading', blocking: true })
		);
		data.items[1].periodStart = '2025-07-02';
		expect(() => prepareHeating(data, [old, { ...next, start: '2025-07-02' }])).toThrow('Lücke');
		data.items[0].periodEnd = end;
		expect(() => prepareHeating(data, [old, next])).toThrow('Anlagenzeitraum');
	});
});

describe('one supply invoice across boiler periods', () => {
	function changeover() {
		const split = {
			meterId: 'gas',
			unit: 'm³' as const,
			fixed: '',
			energyKwh: '',
			readings: { [start]: '1.000', [change]: '1.600', [end]: '2.000' }
		};
		const old = system({
			name: 'Alt',
			end: '2025-06-30',
			method: 'none',
			bills: [{ ...bill('fuel'), split }]
		});
		const next = system({ name: 'Neu', start: change, method: 'none', bills: [] });
		const data = input([old, next]);
		data.items[0] = {
			...data.items[0],
			categoryId: 'heat',
			amount: 100001,
			co2Cost: 10001,
			co2Kg: 3200
		};
		const gas: Meter = {
			...meter('gas', null, 'heat', 1000, 600),
			kind: 'gas',
			unit: 'm³',
			serialNumber: 'G-07'
		};
		data.meters = [meter('ha', 'a', 'heat', 100, 90), meter('hb', 'b', 'heat', 100, 10), gas];
		return { data, old, next, split, gas };
	}
	it('reads the building meter once, allocates fuel, emissions and cents, keeps one receipt and uses both sets of unit readings', () => {
		const { data } = changeover();
		const before = structuredClone(data);
		const plan = prepareHeating(data, readHeating(data.heating!));
		expect(plan.items.map((x) => [x.amount, x.co2Kg, x.fuelKwh, x.co2Cost])).toEqual([
			[60001, 1920, 6000, 6001],
			[40000, 1280, 4000, 4000]
		]);
		const { property, leases } = computeStatement(data);
		expect(property.warnings.filter((w) => w.blocking)).toEqual([]);
		expect(property.costsTotal).toBe(100001);
		expect(property.landlordCo2Share).toBe(5001);
		expect(property.items[1].receiptId).toBe('fuel');
		expect(property.heating?.map((r) => r.heat)).toEqual([57000, 38000]);
		expect(leases.map((l) => l.costsTotal)).toEqual([52820, 42180]);
		expect(leases[0].heatingNotes?.join(' ')).toContain('600 von 1.000 m³');
		expect(JSON.stringify(statementLetter(leases[0]))).toContain('für diesen Rechnungsanteil');
		expect(data).toEqual(before);
	});
	it('uses the same final reading on the last day and allocates an explicit base charge by days', () => {
		const { data, old, next, gas, split } = changeover();
		gas.readings[1].readAt = old.end;
		split.fixed = '365,00';
		const { items, reports } = prepareHeating(data, [next, old]);
		expect(items.map((i) => i.amount)).toEqual([56201, 43800]);
		expect(reports[1].explanation.join(' ')).toMatch(/Grundpreis 181,00\s€ für 181 von 365 Tagen/);
		split.meterId = '';
		expect(prepareHeating(data, [old, next]).items).toEqual(items);
		split.fixed = '36500';
		const datev = readHeating(JSON.stringify([next, old]), 'datev');
		expect(prepareHeating(data, datev).items).toEqual(items);
		split.fixed = '1001';
		expect(() => prepareHeating(data, [old, next])).toThrow('Grundpreis');
	});
	it('splits several invoices across three consecutive periods and reconciles every cent including tax relief and credits', () => {
		const { data, old, next, gas, split } = changeover();
		const third = system({ ...next, name: 'Dritter', start: '2025-10-01' });
		next.end = '2025-09-30';
		split.meterId = '';
		Object.assign(split.readings, { [third.start]: '1800' });
		data.items.push(
			item('service', 101, { categoryId: 'heat', taxRelief: { kind: 'craftsman', laborCost: 51 } }),
			item('credit', -101, { categoryId: 'heat' })
		);
		old.bills.push({ ...bill('service', 'common'), split }, { ...bill('credit', 'common'), split });
		const { items } = prepareHeating(data, [next, third, old]);
		expect(items).toHaveLength(9);
		expect(items.reduce((s, i) => s + i.amount, 0)).toBe(100001);
		expect(items.reduce((s, i) => s + (i.taxRelief?.laborCost ?? 0), 0)).toBe(51);
		expect(items.filter((i) => i.amount < 0).reduce((s, i) => s + i.amount, 0)).toBe(-101);
		split.meterId = gas.id;
		expect(() => prepareHeating(data, [old, next, third])).toThrow('Zwischenablesung');
	});
	it('uses the same CO₂ tier for gas energy entered at the boiler change as on the invoice', () => {
		const { data, old, next, split } = changeover();
		data.items[0].fuelKwh = data.items[0].co2Kg = null;
		split.energyKwh = '20.000';
		data.heating = JSON.stringify([old, next]);
		const { property } = computeStatement(data);
		expect(property.items[0].co2?.buildingCo2Kg).toBe(4020);
		expect(property.landlordCo2Share).toBe(6001);
		data.items[0].co2Kg = 3200;
		expect(computeStatement(data).property.landlordCo2Share).toBe(5001);
	});

	it('can weight maintenance by the same meter without duplicating energy or losing labor costs', () => {
		const { data, old, next, split } = changeover();
		const service = item('service', 36500, {
			categoryId: 'heat',
			taxRelief: { kind: 'craftsman', laborCost: 36500 }
		});
		data.items.push(service);
		old.bills.push({ ...bill('service', 'common'), split: { ...split, fixed: '365,00' } });
		const plan = prepareHeating(data, [old, next]);
		expect(
			plan.items.filter((i) => i.taxRelief).map((i) => [i.amount, i.taxRelief?.laborCost])
		).toEqual([
			[18100, 18100],
			[18400, 18400]
		]);
		expect(plan.items.reduce((sum, i) => sum + (i.fuelKwh ?? 0), 0)).toBe(10000);
		old.bills[1].role = 'fuel';
		expect(() => prepareHeating(data, [old, next])).toThrow('bereits verwendet');
	});

	it('converts cubic metres with the invoice energy before applying the hot water fraction', () => {
		const { data, old, next, split } = changeover();
		data.items[0].fuelKwh = null;
		split.energyKwh = '10.500';
		old.method = next.method = 'meter';
		old.waterKwh = '630';
		next.waterKwh = '840';
		const { reports } = prepareHeating(data, [old, next]);
		expect(reports.map((r) => [r.totalKwh, r.waterKwh])).toEqual([
			[6300, 630],
			[4200, 840]
		]);
		old.totalKwh = '10500';
		expect(() => prepareHeating(data, [old, next])).toThrow('Gesamtverbrauch leer');
	});
	it('takes kWh directly from an energy meter and rejects incompatible units', () => {
		const { data, old, next, gas, split } = changeover();
		data.items[0].fuelKwh = null;
		gas.unit = 'kWh';
		expect(prepareHeating(data, [old, next]).items.map((i) => i.fuelKwh)).toEqual([600, 400]);
		split.meterId = '';
		old.source = 'district';
		expect(() => prepareHeating(data, [old, next])).toThrow('Kubikmeter');
	});
	it('does not round up the landlord CO₂ amount on both portions', () => {
		const { data } = changeover();
		data.items[0].co2Cost = 2;
		const { property } = computeStatement(data);
		expect(property.items.map((i) => i.co2?.co2Cost)).toEqual([1, 1]);
		expect(property.landlordCo2Share).toBe(1);
	});
	it('uses the shared electric submeter and leaves the lighting amount on the original bill', () => {
		const { data, old, next } = changeover();
		data.categories.push({
			id: 'light',
			name: 'Beleuchtung',
			betrkvItem: 11,
			allocable: true,
			consumptionBased: false
		});
		data.items.push(item('power', 30000, { categoryId: 'light' }));
		data.meters.push({ ...meter('strom', null, 'heat', 200, 150), kind: 'electricity' });
		old.bills.push({ ...bill('power', 'power'), powerMeterId: 'strom', electricityKwh: '1000' });
		const { items, shares } = prepareHeating(data, [old, next]);
		expect(
			items.filter((i) => shares.get(i.id)?.receiptId === 'power').map((i) => i.amount)
		).toEqual([4500, 1500]);
		expect(items[1].amount).toBe(24000);
		expect(items.reduce((s, i) => s + i.amount, 0)).toBe(130001);
	});
	it('handles a receipt spanning the settlement boundary without charging the outside share twice', () => {
		const { data, old, next, split } = changeover();
		const part1 = prepareHeating({ ...data, period: { start, end: old.end } }, [old]);
		next.bills = old.bills;
		const part2 = prepareHeating({ ...data, period: { start: change, end } }, [next]);
		expect([part1.items[0].amount, part2.items[0].amount]).toEqual([60001, 40000]);
		split.meterId = 'ha';
		expect(() => prepareHeating({ ...data, period: { start: change, end } }, [next])).toThrow(
			'Hauszähler'
		);
	});
	it('rejects missing, estimated, inconsistent and foreign readings and a second assignment', () => {
		const { data, old, next, gas, split } = changeover();
		gas.readings[1].estimated = true;
		expect(computeStatement(data).property.warnings).toContainEqual(
			expect.objectContaining({
				code: 'heating_setup',
				blocking: true,
				message: expect.stringContaining('Zwischenablesung')
			})
		);
		gas.readings[1].estimated = false;
		gas.readings[1].value = 1100;
		expect(() => prepareHeating(data, [old, next])).toThrow('sinkt');
		gas.readings.splice(1, 1);
		expect(() => prepareHeating(data, [old, next])).toThrow('Zwischenablesung');
		for (const id of ['other', 'ha', 'unknown']) {
			split.meterId = id;
			expect(() => prepareHeating(data, [old, next])).toThrow('Hauszähler');
		}
		split.meterId = '';
		split.readings[change] = '900';
		expect(() => prepareHeating(data, [old, next])).toThrow('aufeinander');
		split.readings[change] = '1.000';
		split.readings[end] = '1.000';
		expect(() => prepareHeating(data, [old, next])).toThrow('kein Verbrauch');
		split.readings[end] = '2.000';
		next.bills = [bill('fuel')];
		expect(() => prepareHeating(data, [old, next])).toThrow('mehrfach');
		expect(() =>
			readHeating(
				JSON.stringify([
					{ ...old, bills: [{ ...bill('fuel'), split: { ...split, readings: { bad: 123 } } }] }
				])
			)
		).toThrow(HeatingError);
	});
	it('apportions the annual area fallback over the actual days of the reference year', () => {
		const { data, old, next } = changeover();
		for (const s of [old, next]) {
			s.method = 'area';
			s.source = 'gas';
		}
		const { reports } = prepareHeating(data, [old, next]);
		expect(reports[0].waterKwh).toBeCloseTo(((32 * 100 * 181) / 365) * 1.11);
		expect(reports[0].explanation.join(' ')).toContain('181/365 Tage');
		expect(reports[0].waterKwh + reports[1].waterKwh).toBeCloseTo(3552);
		const period = { start: '2024-01-01', end: '2024-02-29' };
		const leap = system({ ...period, method: 'area' });
		data.items[0].periodStart = period.start;
		data.items[0].periodEnd = period.end;
		expect(prepareHeating({ ...data, period }, [leap]).reports[0].waterKwh).toBeCloseTo(
			(3200 * 60) / 366
		);
	});
});

describe('hybrid heat generation for the same flats', () => {
	function setup() {
		const hybrid = system({
			source: 'hybrid',
			hybridBasis: 'Zwei Wärmezähler am gemeinsamen Pufferspeicher.',
			generators: [
				{ id: 'g', name: 'Spitzenlast', source: 'gas', meterId: 'g-out', kwh: '' },
				{ id: 'p', name: 'Grundlast', source: 'pump', meterId: '', kwh: '6000' }
			],
			bills: [
				{ ...bill('fuel'), generatorId: 'g' },
				{ ...bill('electric'), generatorId: 'p' }
			]
		});
		const data = input([hybrid]);
		data.items.push(item('electric', 50000, { fuelKwh: 1800 }));
		data.meters.push(meter('g-out', null, 'heat', 4000));
		return { data, hybrid };
	}
	it('pools useful heat, not electricity and fuel inputs, and applies the shared hot water meter once', () => {
		const { data } = setup();
		const { leases, property } = computeStatement(data);
		expect(property.warnings.filter((w) => w.blocking)).toEqual([]);
		expect(property.heating).toMatchObject([
			{ totalKwh: 10000, waterKwh: 2500, water: 37500, heat: 112500 }
		]);
		expect(leases[0].heatingNotes?.join(' ')).toContain('Pufferspeicher');
		expect(leases[0].heatingNotes?.join(' ')).toContain('6.000 kWh abgegebene Wärme');
		expect(leases[0].costsTotal + leases[1].costsTotal).toBe(150000);
	});
	it('supports a tank as one generator without valuing the other input as a delivery', () => {
		const { data, hybrid } = setup();
		hybrid.generators![0].source = 'oil';
		hybrid.bills[0].quantity = '1000';
		hybrid.closing = '300';
		data.items[0].fuel = 'oil';
		const result = prepareHeating(data, [hybrid]);
		expect(result.items.map((i) => i.amount)).toEqual([70000, 50000]);
		expect(result.reports[0]).toMatchObject({
			stock: 'oil',
			totalKwh: 10000,
			closing: [{ quantity: '300', cost: '300,00' }]
		});
	});
	it('requires the technical basis, compatible assignments and independent output meters', () => {
		const { data, hybrid } = setup();
		const [first, second] = hybrid.generators!;
		for (const extra of [
			{ hybridBasis: '' },
			{ generators: [first] },
			{ generators: [first, first] },
			{ generators: [first, { ...second, meterId: first.meterId }] },
			{ generators: [first, { ...second, kwh: '' }] },
			{ bills: [bill('fuel')] },
			{ meterId: 'g-out' }
		]) {
			expect(() => prepareHeating(data, [{ ...hybrid, ...extra }])).toThrow(HeatingError);
		}
		expect(() =>
			readHeating(JSON.stringify([{ ...hybrid, generators: [{ ...first, source: 'hybrid' }] }]))
		).toThrow(HeatingError);
	});
});
