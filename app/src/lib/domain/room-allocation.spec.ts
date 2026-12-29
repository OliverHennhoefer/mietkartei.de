import { describe, expect, it } from 'vitest';
import { splitRooms, type RoomLayout } from './room-allocation';
import {
	computeStatement,
	type StatementInput,
	type StatementItem,
	type StatementLease
} from './statement';

const period = { start: '2024-01-01', end: '2024-12-31' };
const leapDay = '2024-02-29';
const march = '2024-03-01';
const range = { start: '2024-02-28', end: '2024-03-02' };
const charge = {
	unitId: 'wg',
	area: 50,
	categoryId: 'waste',
	range,
	persons: false,
	vacancyPersons: 1
};

function makeLayout(): RoomLayout {
	return {
		rooms: [
			{ id: 'a', name: 'A', floorArea: 10, startDate: period.start, endDate: null },
			{ id: 'b', name: 'B', floorArea: 20, startDate: period.start, endDate: null }
		],
		plans: [
			{
				validFrom: period.start,
				sharedKey: 'equal',
				costKey: 'area',
				shares: {},
				vacancyPersons: 2
			}
		],
		agreements: []
	};
}

function lease(
	id: string,
	roomId: string | null,
	changes: Partial<StatementLease> = {}
): StatementLease {
	return {
		id,
		roomId,
		unitIds: ['wg'],
		kind: 'residential',
		startDate: period.start,
		endDate: null,
		operatingCostModel: 'prepayment',
		heatingCostModel: 'prepayment',
		ledgerStart: null,
		persons: [{ validFrom: changes.startDate ?? period.start, persons: 1 }],
		tenants: [],
		rentHistory: [],
		charges: [],
		payments: [],
		...changes
	};
}

describe('splitting a cost within a shared apartment', () => {
	it.each([103, -103])('keeps the odd cent in A when B changes tenants (%i cents)', (amount) => {
		const layout = makeLayout();
		layout.plans[0].costKey = 'equal';
		const a = lease('stays', 'a');
		const input = { ...charge, amount, layout };
		const sign = Math.sign(amount);
		expect(splitRooms({ ...input, leases: [a, lease('also-stays', 'b')] }).parts).toMatchObject([
			{ roomId: 'a', amount: sign * 52 },
			{ roomId: 'b', amount: sign * 51 }
		]);

		// 51½ cents per room. Splitting all three leases at once would give both
		// halves of B 26 cents, taking the odd cent away from A.
		const leases = [
			a,
			lease('old', 'b', { endDate: leapDay }),
			lease('new', 'b', { startDate: march })
		];
		const { parts } = splitRooms({ ...input, leases });
		expect(parts).toMatchObject([
			{ leaseId: 'stays', ...range, amount: sign * 52 },
			{ leaseId: 'old', start: range.start, end: leapDay, amount: sign * 26 },
			{ leaseId: 'new', start: march, end: range.end, amount: sign * 25 }
		]);
		layout.rooms.reverse();
		expect(splitRooms({ ...input, leases: leases.reverse() }).parts).toEqual(parts);
	});

	it('counts the last vacant day of a retired room and uses the new shared area from March', () => {
		const layout = makeLayout();
		layout.rooms[1].endDate = leapDay;
		layout.rooms.push({ id: 'c', name: 'C', floorArea: 24, startDate: march, endDate: null });
		layout.plans.unshift({
			...layout.plans[0],
			validFrom: march,
			sharedKey: 'fixed',
			shares: { a: 2500, c: 7500 }
		});
		const leases = [
			lease('stays', 'a'),
			lease('old', 'b', { endDate: range.start }),
			lease('new', 'c', { startDate: march })
		];
		// One cent per m² per day. The 20 m² shared equally in February become
		// 16 m² shared 1:3 once C replaces B.
		const { parts } = splitRooms({ ...charge, layout, leases, amount: 200 });
		expect(parts).toMatchObject([
			{
				roomId: 'a',
				start: range.start,
				end: leapDay,
				sharedArea: 10,
				allocationArea: 20,
				amount: 40
			},
			{ roomId: 'a', start: march, end: range.end, sharedArea: 4, allocationArea: 14, amount: 28 },
			{
				roomId: 'b',
				leaseId: 'old',
				start: range.start,
				end: range.start,
				sharedArea: 10,
				amount: 30
			},
			{ roomId: 'b', leaseId: null, start: leapDay, end: leapDay, sharedArea: 10, amount: 30 },
			{ roomId: 'c', start: march, end: range.end, sharedArea: 12, allocationArea: 36, amount: 72 }
		]);
	});
});

function personDays(): StatementInput {
	const roomLayout = makeLayout();
	roomLayout.agreements.push({
		leaseId: 'old',
		categoryId: 'waste',
		validFrom: period.start,
		billing: 'flat',
		costKey: 'plan',
		share: null
	});
	const bill: StatementItem = {
		id: 'bill',
		description: 'Müllabfuhr',
		supplier: null,
		billingCircleId: null,
		allocationKeyId: 'persons',
		categoryId: 'waste',
		allocable: true,
		periodStart: range.start,
		periodEnd: range.end,
		amount: 1900,
		fuel: null,
		fuelKwh: null,
		co2Kg: null,
		co2Cost: null,
		unitAmounts: [],
		association: null
	};
	return {
		period,
		property: {
			id: 'p',
			name: 'Haus',
			street: 'Beispielweg 1',
			postalCode: '10115',
			city: 'Berlin',
			vacancyPersons: 1,
			buildingUse: 'residential'
		},
		landlord: {
			name: 'Beispiel',
			street: null,
			postalCode: null,
			city: null,
			iban: null,
			bankName: null
		},
		units: [
			{ id: 'wg', name: 'WG', kind: 'apartment', floorArea: 50, heatedArea: null, roomLayout },
			{ id: 'og', name: 'OG', kind: 'apartment', floorArea: 50, heatedArea: null }
		],
		leases: [
			lease('old', 'a', {
				endDate: range.start,
				persons: [{ validFrom: period.start, persons: 2 }]
			}),
			lease('new', 'b', {
				startDate: march,
				persons: [
					{ validFrom: march, persons: 1 },
					{ validFrom: range.end, persons: 2 }
				]
			}),
			lease('upstairs', null, { unitIds: ['og'] })
		],
		items: [
			bill,
			{
				...bill,
				id: 'credit',
				description: 'Gutschrift',
				periodStart: leapDay,
				periodEnd: leapDay,
				amount: -251
			}
		],
		categories: [
			{ id: 'waste', name: 'Müll', betrkvItem: 8, allocable: true, consumptionBased: false }
		],
		keys: [
			{
				id: 'persons',
				name: 'Personen',
				kind: 'persons',
				meterKind: null,
				consumptionPercent: null,
				heatedArea: false,
				shares: []
			}
		],
		circles: [],
		meters: []
	};
}

describe('room vacancy in the annual statement', () => {
	const options = { today: '2025-01-01' };

	it('keeps the leap-day room credit with the owner and separates vacancy from flat fees', () => {
		const { property, leases } = computeStatement(personDays(), options);
		expect(property.warnings.filter((w) => w.blocking)).toEqual([]);
		// 100 cents per person-day. A and B have 2 + 3 occupied person-days and
		// (3 + 2) × 2 vacancy person-days. Upstairs has 4 person-days.
		expect(property.items).toMatchObject([
			{ itemId: 'bill', allocated: 1900, vacancyShare: 1000, excludedShare: 200 },
			{ itemId: 'credit', allocated: -251, vacancyShare: -201, excludedShare: 0 }
		]);
		// On 29 February both rooms stand empty. Their 4 of 5 person-days
		// give the owner 200.8 cents of the credit, rounded to 201.
		expect(property.roomParts?.filter((p) => p.itemId === 'credit')).toMatchObject([
			{ roomId: 'a', leaseId: null, start: leapDay, end: leapDay, amount: -101, excluded: false },
			{ roomId: 'b', leaseId: null, start: leapDay, end: leapDay, amount: -100, excluded: false }
		]);
		expect(Object.fromEntries(leases.map((l) => [l.leaseId, l.costsTotal]))).toEqual({
			old: 0,
			new: 300,
			upstairs: 350
		});
		expect(property).toMatchObject({
			costsTotal: 1649,
			vacancyShare: 799,
			excludedTotal: 200,
			unallocatedTotal: 0
		});
		const billed = leases.reduce((total, lease) => total + lease.costsTotal, 0);
		expect(billed + property.vacancyShare + property.excludedTotal).toBe(property.costsTotal);
	});

	it('keeps a shortfall of one basis point from affecting the other unit or receipt', () => {
		const input = personDays();
		// On 2 March, two people in B and two counted for vacant A would split
		// the cost evenly. The override instead gives B 49.99% and leaves A at 50%.
		input.units[0].roomLayout!.agreements.push({
			leaseId: 'new',
			categoryId: 'waste',
			validFrom: range.end,
			billing: 'contract',
			costKey: 'fixed',
			share: 4999
		});
		const { property } = computeStatement(input, options);
		expect(property.warnings.filter((w) => w.blocking)).toMatchObject([
			{ code: 'room_allocation', itemId: 'bill', unitId: 'wg' }
		]);
		expect(property.items).toMatchObject([
			{ itemId: 'bill', allocated: 400, unallocated: 1500, vacancyShare: 0, excludedShare: 0 },
			{ itemId: 'credit', allocated: -251, unallocated: 0, vacancyShare: -201 }
		]);
		expect(property.unallocatedTotal).toBe(1500);
		expect(property.roomParts?.map((p) => p.itemId)).toEqual(['credit', 'credit']);
	});
});
