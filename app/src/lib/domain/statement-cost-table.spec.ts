import { PDFDocument } from 'pdf-lib';
import { describe, expect, it } from 'vitest';
import { pageText } from '../../../e2e/pdf-text';
import { formatCents } from '../money';
import { renderLetter } from '../server/pdf';
import { appendicesOf, type LetterBlock } from './letters';
import { referenceCases, referenceInput } from './reference-cases';
import { approveLease, computeStatement, type StatementInput } from './statement';
import { statementLetter } from './statement-letter';

const today = '2026-03-15';
const tables = (blocks: LetterBlock[]) =>
	blocks.flatMap((block) => ('table' in block ? [block.table] : []));

function house() {
	const input = referenceInput(referenceCases.find((c) => c.slug === 'mieterwechsel')!);
	input.leases = input.units.map((unit) => ({
		...input.leases[0],
		id: unit.id,
		unitIds: [unit.id],
		letterLanguage: 'en'
	}));
	return input;
}

function tenant(input: StatementInput, unit = 'dg') {
	const lease = computeStatement(input, { today }).leases.find((entry) => entry.leaseId === unit)!;
	return approveLease(lease, today);
}

describe('statement cost breakdown', () => {
	it('keeps 3,000 ordinary invoices below the D1 row limit in both languages', () => {
		const input = house();
		input.leases[0].letterLanguage = 'de';
		const item = input.items.find((row) => row.categoryId === 'hausmeister')!;
		const categoryId = '491d8da5-fc56-4fbb-b68d-d006ffe053e1';
		const allocationKeyId = 'b921406f-e07d-40c0-960b-df273464cee7';
		input.categories = [
			{ ...input.categories.find((row) => row.id === item.categoryId)!, id: categoryId }
		];
		input.keys = [
			{ ...input.keys.find((row) => row.id === item.allocationKeyId)!, id: allocationKeyId }
		];
		input.items = Array.from({ length: 3000 }, (_, index) => ({
			...item,
			id: '5d60d3bb-440b-4ce0-981c-' + String(index).padStart(12, '0'),
			amount: 1250 + (index % 80),
			categoryId,
			allocationKeyId,
			description: `Hauswart Kleinreparatur und Wartungsdienst Nr. ${index + 1}`,
			supplier: 'Beispiel GmbH'
		}));
		const { property, leases } = computeStatement(input, { today });
		expect(property.warnings.filter((row) => row.blocking)).toEqual([]);
		expect(property.items).toHaveLength(3000);
		expect(leases.map((lease) => lease.letterLanguage ?? 'de')).toEqual(
			expect.arrayContaining(['de', 'en'])
		);
		const bytes = (row: unknown) => new TextEncoder().encode(JSON.stringify(row)).byteLength;
		expect(bytes({ ...property, approvedOn: today })).toBeLessThan(2_000_000);
		expect(property.items[0].receipt).not.toHaveProperty('description');
		for (const lease of leases) {
			const approved = approveLease(lease, today);
			expect(approved.lines).toHaveLength(3000);
			expect(approved.lines[0].receipt).not.toHaveProperty('description');
			expect(approved.lines[0].costGroup).toMatchObject({ id: 0 });
			expect(bytes(approved)).toBeLessThan(2_000_000);
		}
	});

	it('adds the allocated cents of each lease without redistributing the combined amount', () => {
		const input = house();
		const item = input.items.find((row) => row.categoryId === 'hausmeister')!;
		input.categories.push({
			id: 'garden',
			name: 'Gartenpflege',
			betrkvItem: 10,
			allocable: true,
			consumptionBased: false
		});
		input.items = [4000, 2500, 6000].map((amount, index) => ({
			...item,
			id: String(index),
			description: ['Blumenerde', 'Pflanzen', 'Heckenschnitt'][index],
			categoryId: 'garden',
			amount,
			taxRelief: index ? { kind: 'household_service', laborCost: 1500 } : null
		}));
		// Dividing 125 euros by three again would yield 4167, 4167 and 4166.
		const frozen = input.units.map((unit) => tenant(input, unit.id));
		expect(frozen.map((lease) => lease.costsTotal)).toEqual([4168, 4166, 4166]);
		for (const lease of frozen) {
			const before = structuredClone(lease);
			const letter = statementLetter(lease);
			const [costs, , relief] = tables(letter.blocks!);
			expect(costs.rows).toEqual([
				[
					'Gartenpflege (3 Belege)\n§ 2 Nr. 10 BetrKV',
					formatCents(12500),
					expect.stringContaining('1 von 3 Einheiten'),
					formatCents(lease.costsTotal)
				]
			]);
			expect(costs.footer?.[3]).toBe(formatCents(lease.costsTotal));
			expect(relief.rows.map(([name]) => name)).toEqual([
				'Gartenpflege\nPflanzen',
				'Gartenpflege\nHeckenschnitt'
			]);
			const [, overview, translation, translatedOverview] = appendicesOf(letter);
			expect(tables(overview.blocks)[0].rows).toHaveLength(3);
			const [english, , certificate] = tables(translation.blocks);
			expect(english.rows[0][0]).toContain('Garden maintenance (Gartenpflege) (3 receipts)');
			expect(english.rows[0][2]).toContain('1 of 3 units');
			expect(english.rows[0][3]).toBe(lease.leaseId === 'eg' ? '€41.68' : '€41.66');
			expect(certificate.rows).toHaveLength(2);
			expect(tables(translatedOverview.blocks)[0].rows).toHaveLength(3);
			expect(lease).toEqual(before);
		}
	});

	it('orders both languages by § 2 and shows overlapping invoices and period amounts on the rendered draft', async () => {
		const input = house();
		const [tax, , , old, current] = input.items;
		input.items = [
			{
				...old,
				amount: 90000,
				periodStart: '2024-04-01',
				periodEnd: '2025-03-31',
				description: 'Police A'
			},
			tax,
			{
				...current,
				amount: 96000,
				periodStart: '2025-04-01',
				periodEnd: '2026-03-31',
				description: 'Police B'
			}
		];
		const lease = tenant(input);
		const letter = statementLetter(JSON.parse(JSON.stringify(lease)), { draft: true });
		const [, receipts, translation, englishReceipts] = appendicesOf(letter);
		const costs = tables(letter.blocks!)[0];
		expect(costs.rows).toHaveLength(2);
		expect(costs.rows[0][0]).toContain('Grundsteuer');
		expect(costs.rows[1][1]).toBe(formatCents(94521));
		expect(costs.rows[1][2]).toBe('Wohnfläche: 200\u00a0m²\n60\u00a0m² von 200\u00a0m²');
		expect(tables(translation.blocks)[0].rows[1][2]).toBe('Floor area: 200 m²\n60 m² of 200 m²');
		expect(tables(translation.blocks)[0].rows.map((row) => row[1])).toEqual(['€720.00', '€945.21']);
		const rows = tables(receipts.blocks)[0].rows;
		expect(rows.slice(1).map((row) => row.slice(1, 5))).toEqual([
			['01.04.2024 – 31.03.2025', formatCents(90000), '90 von 365', formatCents(22192)],
			['01.04.2025 – 31.03.2026', formatCents(96000), '275 von 365', formatCents(72329)]
		]);
		expect(tables(englishReceipts.blocks)[0].rows[2].slice(1, 5)).toEqual([
			'01/04/2025 – 31/03/2026',
			'€960.00',
			'275 of 365',
			'€723.29'
		]);
		const pages = (await PDFDocument.load(await renderLetter(letter))).getPages().map(pageText);
		expect(pages.every((text) => text.includes('ENTWURF / DRAFT'))).toBe(true);
		const overview = pages.find((text) => text.includes('Anlage: Belegübersicht'))!;
		expect(overview).toContain('Police A');
		expect(overview).toContain('90 von 365');
		expect(overview).toContain(formatCents(22192));
		expect(pages.at(-1)).toContain('Appendix: Receipt overview');
		expect(pages.at(-1)).toContain('€723.29');
	});

	it('shows the full and partial day factors separately for a tenant change', () => {
		const input = referenceInput(referenceCases.find((c) => c.slug === 'mieterwechsel')!);
		input.items = input.items.filter((row) => row.categoryId === 'versicherung');
		const outgoing = input.leases.find((lease) => lease.endDate === '2025-07-15')!;
		outgoing.letterLanguage = 'en';
		const letter = statementLetter(tenant(input, outgoing.id));
		const [, receipts, , english] = appendicesOf(letter);
		const [first, second] = tables(receipts.blocks)[0].rows;
		expect(first[0]).toContain('181 von 181 Tagen');
		expect(second[0]).toContain('15 von 184 Tagen');
		expect(second[3]).toBe('184 von 365');
		expect(second[5]).toBe(formatCents(1350));
		expect(tables(english.blocks)[0].rows[1][0]).toContain('15 of 184 days');
		expect(tables(letter.blocks!)[0].rows[0][3]).toBe(formatCents(16554));
	});

	it('keeps individual person-days, periods and credits visible without overflowing the summary', async () => {
		const input = house();
		input.leases[2].persons = [
			{ validFrom: '2025-01-01', persons: 1 },
			{ validFrom: '2025-02-01', persons: 3 }
		];
		const item = input.items.find((row) => row.allocationKeyId === 'Personen')!;
		input.items = Array.from({ length: 28 }, (_, index) => ({
			...item,
			id: String(index),
			description: `Abfuhr Nr. ${index + 1}`,
			periodStart: index === 0 ? '2025-01-01' : '2025-02-01',
			periodEnd: index === 0 ? '2025-01-31' : '2025-02-28',
			amount: index === 0 ? -1550 : 1960
		}));
		const lease = tenant(input);
		const letter = statementLetter(lease);
		const main = tables(letter.blocks!)[0];
		expect(main.rows).toHaveLength(1);
		expect(main.rows[0].slice(1)).toEqual([
			formatCents(51370),
			expect.stringContaining('siehe Anlage'),
			formatCents(22370)
		]);
		const [, receipts, , english] = appendicesOf(letter);
		const rows = tables(receipts.blocks)[0].rows;
		expect(rows[0][0]).toContain('31 von 155 Personentagen');
		expect(rows[0][5]).toBe(formatCents(-310));
		expect(rows[1][0]).toContain('84 von 196 Personentagen');
		expect(rows[1][1]).toBe('01.02.2025 – 28.02.2025');
		expect(rows[1][5]).toBe(formatCents(840));
		expect(tables(english.blocks)[0].rows[1][0]).toContain('84 of 196 person-days');
		const pages = (await PDFDocument.load(await renderLetter(letter))).getPages().map(pageText);
		expect(pages.filter((text) => text.includes('Kostenart und Beleg')).length).toBeGreaterThan(1);
		expect(pages.join('').match(/Abfuhr Nr\. 28/g)).toHaveLength(2);
	});

	it('keeps different keys, circles and categories separate even if their labels match', () => {
		const input = house();
		const item = input.items[0];
		input.keys.push({ ...input.keys[0], id: 'alternate' });
		input.categories.push({ ...input.categories[0], id: 'other', betrkvItem: null });
		input.circles.push({ id: 'circle', name: 'Nebenhaus', unitIds: ['dg'] });
		input.items = [
			{ ...item, id: 'other', categoryId: 'other', description: 'Eigene Kostenart' },
			item,
			{ ...item, id: 'key', allocationKeyId: 'alternate' },
			{ ...item, id: 'circle', billingCircleId: 'circle' }
		];
		const letter = statementLetter(tenant(input));
		const { rows } = tables(letter.blocks!)[0];
		expect(rows).toHaveLength(4);
		expect(rows.at(-1)?.[0]).toContain('Eigene Kostenart');
		expect(appendicesOf(letter)).toHaveLength(2);
	});

	it('shows the billed days for a single cross-period item even if proration rounds to its full amount', () => {
		const input = house();
		input.items = [{ ...input.items[0], amount: 1, periodStart: '2024-12-31' }];
		const letter = statementLetter({ ...tenant(input), letterLanguage: 'de' });
		const [, receipts] = appendicesOf(letter);
		expect(tables(receipts.blocks)[0].rows[0].slice(1, 5)).toEqual([
			'31.12.2024 – 31.12.2025',
			formatCents(1),
			'365 von 366',
			formatCents(1)
		]);
	});

	it('never combines direct allocations, WEG amounts or CO2 disclosures', () => {
		const input = house();
		const item = input.items[0];
		input.keys.push({ ...input.keys[0], id: 'direct', kind: 'direct', name: 'Beträge je Einheit' });
		const association = {
			total: 720000,
			key: 'MEA',
			keyShare: 100,
			keyTotal: 1000,
			agreed: { key: 'Wohnfläche', keyTotal: 1000, keyShare: 50 }
		};
		const unitAmounts = input.units.map(({ id }) => ({ unitId: id, leaseId: null, amount: 24000 }));
		input.items = [1, 2].flatMap((number) => [
			{ ...item, id: 'direct' + number, allocationKeyId: 'direct', unitAmounts },
			{ ...item, id: 'association' + number, association },
			{ ...item, id: 'fuel' + number, fuel: 'gas' as const, co2Kg: 3000, co2Cost: 5000 }
		]);
		const letter = statementLetter(tenant(input));
		const rows = tables(letter.blocks!)[0].rows;
		expect(rows).toHaveLength(6);
		expect(rows.filter((row) => row[2].includes('Beträge je Einheit'))).toHaveLength(2);
		expect(rows.filter((row) => row[1].includes('WEG'))).toHaveLength(2);
		expect(rows.filter((row) => row[1].includes('CO2'))).toHaveLength(2);
		expect(appendicesOf(letter)).toHaveLength(2);
		expect(tables(appendicesOf(letter)[1].blocks)[0].rows).toHaveLength(6);
	});

	it('labels receipt rows whose period cost differs from the day-prorated invoice amount', () => {
		const input = house();
		const [tax] = input.items;
		input.categories.push({
			id: 'heizung',
			name: 'Heizung',
			betrkvItem: 4,
			allocable: true,
			consumptionBased: true
		});
		input.keys.push({
			id: 'heat',
			name: 'Heizung 70/30',
			kind: 'mixed',
			meterKind: 'heat',
			heatedArea: false,
			consumptionPercent: 70,
			shares: []
		});
		input.items = [
			{ ...tax, id: 'tax-1', description: 'Grundsteuer Q1' },
			{ ...tax, id: 'tax-2', description: 'Grundsteuer Q2' },
			{
				...tax,
				id: 'weg-agreed',
				categoryId: 'hausmeister',
				description: 'Hauswart WEG',
				amount: 72000,
				association: {
					total: 720000,
					key: 'MEA',
					keyShare: 100,
					keyTotal: 1000,
					agreed: { key: 'Wohnfläche', keyTotal: 1000, keyShare: 50 }
				}
			},
			{
				...tax,
				id: 'oil-delivery',
				categoryId: 'heizung',
				allocationKeyId: 'heat',
				description: 'Heizöl Lieferung',
				amount: 100001,
				fuel: 'oil',
				co2Kg: 2660,
				co2Cost: 12000
			}
		];
		input.heating = JSON.stringify([
			{
				name: 'Ölheizung',
				circleId: '',
				source: 'oil',
				heatKey: 'heat',
				waterKey: '',
				totalKwh: '',
				method: 'none',
				meterId: '',
				waterKwh: '',
				volume: '',
				temperature: '',
				reason: '',
				heatingValue: '10',
				opening: [],
				closing: '500',
				bills: [{ itemId: 'oil-delivery', role: 'fuel', quantity: '1000', date: '2025-02-13' }]
			}
		]);
		input.meters.push(
			...input.units.map((unit) => ({
				id: `heat-${unit.id}`,
				unitId: unit.id,
				kind: 'heat' as const,
				unit: 'kWh',
				installedAt: null,
				removedAt: null,
				readings: [
					{ readAt: '2025-01-01', value: 0, estimated: false },
					{ readAt: '2025-12-31', value: 1000, estimated: false }
				]
			}))
		);
		const computed = computeStatement(input, { today });
		expect(computed.property.warnings.filter((w) => w.blocking)).toEqual([]);
		const letter = statementLetter(
			approveLease(
				computed.leases.find((entry) => entry.leaseId === 'dg')!,
				today
			)
		);
		const [, receipts, , englishReceipts] = appendicesOf(letter);
		const deRows = tables(receipts.blocks)[0].rows;
		const enRows = tables(englishReceipts.blocks)[0].rows;
		const deWeg = deRows.find((row) => row[0].includes('Hauswart WEG'))!;
		const enWeg = enRows.find((row) => row[0].includes('Hauswart WEG'))!;
		const deOil = deRows.find((row) => row[0].includes('Heizöl Lieferung'))!;
		const enOil = enRows.find((row) => row[0].includes('Heizöl Lieferung'))!;
		expect(deWeg[4]).toBe(`${formatCents(36000)}\nvereinbarter Anteil`);
		expect(enWeg[4]).toBe('€360.00\nagreed share');
		expect(deOil[2]).toBe(formatCents(100001));
		expect(deOil[4]).toBe(`${formatCents(50001)}\ndavon verbraucht`);
		expect(enOil[4]).toBe('€500.01\nconsumed part');
	});

	it('reprints both languages identically for earlier version 2 approvals with full grouping keys', () => {
		const input = house();
		const current = tenant(input);
		const previous = structuredClone(current);
		for (const line of previous.lines) {
			const item = input.items.find((row) => row.id === line.itemId)!;
			line.receipt!.description = item.description;
			if (line.costGroup) {
				line.costGroup = {
					categoryId: item.categoryId,
					keyId: item.allocationKeyId,
					circleId: item.billingCircleId,
					fullShare: line.costGroup.fullShare,
					translatedFullShare: line.costGroup.translatedFullShare
				};
			}
		}
		const letter = statementLetter(JSON.parse(JSON.stringify(previous)));
		expect(appendicesOf(letter)).toHaveLength(4);
		expect(letter).toEqual(statementLetter(current));
	});

	it('keeps the original order, descriptions, keys and appendices on older approvals', () => {
		const input = house();
		const [tax, , , first, second] = input.items;
		input.items = [first, tax, second];
		const old = tenant(input);
		delete old.costTableVersion;
		for (const line of old.lines) {
			delete line.receipt;
			delete line.costGroup;
		}
		const letter = statementLetter(old);
		const appendices = appendicesOf(letter);
		expect(appendices).toHaveLength(2);
		const [de, en] = [tables(letter.blocks!)[0], tables(appendices[1].blocks)[0]];
		for (const table of [de, en]) {
			expect(table.rows.map(([name]) => name.split('\n').at(-1))).toEqual(
				input.items.map((row) => row.description)
			);
		}
		expect(de.rows[0][2]).toContain('181 von 181 Tagen');
		expect(en.rows[0][2]).toContain('181 of 181 days');
		expect(statementLetter({ ...old, letterLanguage: 'de' }).appendix?.title).toBe(
			'Anlage: Prüfprotokoll'
		);
	});
});
