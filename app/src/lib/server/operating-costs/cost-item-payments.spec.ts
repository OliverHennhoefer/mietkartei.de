import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import type { Database } from '../db';
import { auditLog, costItems, documents, expenses } from '../db/schema';
import { expenseJournal } from '../tax-package/receipts';
import { storeDocument } from '../documents';
import { createExpense, deleteExpense, updateExpense } from '../expenses';
import {
	contextA,
	contextB,
	integrityProblems,
	memoryStorage,
	seedCostItem,
	seedUnit,
	testDatabase
} from '../testing';
import {
	costItemPayments,
	costItemsOfExpenses,
	linkPayments,
	paymentCandidates,
	recordPayment,
	unlinkPayment
} from './cost-item-payments';
import { deleteCostItem, getCostItem, updateCostItem } from './cost-items';

// The gas bill of 2025: 3.400 € for the year, paid as twelve Abschläge of 250 € and a
// Nachzahlung of 400 € in March 2026.

let db: Database;
let propertyId: string;
let unitId: string;
let otherPropertyId: string;
let itemId: string;

beforeEach(async () => {
	db = await testDatabase();
	({ propertyId, unitId } = await seedUnit(db, 'a'));
	({ propertyId: otherPropertyId } = await seedUnit(db, 'a', { propertyName: 'Zweites' }));
	itemId = await seedCostItem(db, 'a', propertyId, {
		description: 'Gas 2025',
		amount: 3_400_00,
		periodStart: '2025-01-01',
		periodEnd: '2025-12-31'
	});
});

it('shows the same file on each payment and includes it once in the tax package', async () => {
	const storage = memoryStorage();
	const second = await seedCostItem(db, 'a', propertyId);
	const a = await expense('2025-08-01', 5000);
	const b = await expense('2025-10-01', 8000);
	await linkPayments(db, contextA, itemId, [a]);
	await linkPayments(db, contextA, second, [b]);
	const saved = await storeDocument(
		db,
		contextA,
		{
			name: 'Gas.pdf',
			mimeType: 'application/pdf',
			bytes: new TextEncoder().encode('%PDF-1.7'),
			links: { costItemIds: [itemId, second] }
		},
		{ storage }
	);
	if (!saved.ok) throw new Error(saved.reason);
	const { receipts } = await costItemsOfExpenses(db, 'a', [a, b]);
	for (const id of [a, b]) expect(receipts.get(id)).toMatchObject([{ id: saved.id }]);
	const full = await expenseJournal(db, 'a', { from: '2025-01-01', to: '2025-12-31' }, [], storage);
	expect(full.receipts).toHaveLength(1);
	for (const row of full.journal) expect(row.files).toEqual(full.receipts);
	const part = await expenseJournal(db, 'a', { from: '2025-10-01', to: '2025-12-31' }, [], storage);
	expect(part.journal).toMatchObject([{ files: [{ name: 'Gas.pdf' }] }]);
});

async function expense(
	date: string,
	amount: number,
	scope: { kind: 'property' | 'unit'; id: string } = { kind: 'property', id: propertyId }
) {
	const created = await createExpense(db, contextA, {
		date,
		amount,
		category: 'operating_costs',
		description: `Abschlag ${date}`,
		scope,
		serviceProviderId: null
	});
	if (!created.ok) throw new Error(created.reason);
	return created.id;
}

const item = () => ({ id: itemId, amount: 3_400_00 });

describe('payments of a Beleg', () => {
	it('offers the unlinked expenses of the property around the period and sums the linked ones', async () => {
		const abschlaege: string[] = [];
		for (let month = 1; month <= 12; month++) {
			abschlaege.push(await expense(`2025-${String(month).padStart(2, '0')}-05`, 250_00));
		}
		const onUnit = await expense('2026-03-10', 400_00, { kind: 'unit', id: unitId });
		await expense('2024-05-01', 250_00); // more than six months before the period
		await expense('2027-07-01', 250_00); // more than 18 months after it
		await expense('2025-05-01', 250_00, { kind: 'property', id: otherPropertyId });
		await expense('2025-06-01', -20_00); // a refund

		const candidates = await paymentCandidates(db, 'a', {
			id: itemId,
			propertyId,
			periodStart: '2025-01-01',
			periodEnd: '2025-12-31',
			description: 'Gas 2025'
		});
		expect(candidates.map((candidate) => candidate.id)).toEqual([...abschlaege, onUnit]);

		expect(await linkPayments(db, contextA, itemId, abschlaege)).toBe('linked');
		expect(await costItemPayments(db, 'a', item())).toMatchObject({
			paid: 3_000_00,
			open: 400_00
		});
		expect(await linkPayments(db, contextA, itemId, [onUnit])).toBe('linked');
		const paid = await costItemPayments(db, 'a', item());
		expect(paid).toMatchObject({ paid: 3_400_00, open: 0 });
		expect(paid.payments.at(-1)).toMatchObject({ id: onUnit, fromBank: false });
		expect(
			await paymentCandidates(db, 'a', {
				id: itemId,
				propertyId,
				periodStart: '2025-01-01',
				periodEnd: '2025-12-31',
				description: 'Gas 2025'
			})
		).toEqual([]);
		expect(await integrityProblems(db)).toEqual([]);
		const logged = await db.select().from(auditLog).where(eq(auditLog.entityId, onUnit));
		expect(logged.at(-1)?.summary).toContain('dem Beleg Gas 2025 zugeordnet');
	});

	it('offers Betriebskosten only, those naming the Beleg first', async () => {
		const other = await expense('2025-02-01', 80_00);
		const gas = await expense('2025-03-05', 250_00);
		await db
			.update(expenses)
			.set({ description: 'Abschlag Erdgas März' })
			.where(eq(expenses.id, gas));
		// The Abschlag of the next year names the Beleg too, but is not likely its payment.
		const nextYear = await expense('2026-05-05', 250_00);
		await db
			.update(expenses)
			.set({ description: 'Abschlag Erdgas Mai' })
			.where(eq(expenses.id, nextYear));
		const loan = await expense('2025-04-01', 900_00);
		await db.update(expenses).set({ category: 'loan_payment' }).where(eq(expenses.id, loan));
		const candidates = await paymentCandidates(db, 'a', {
			id: itemId,
			propertyId,
			periodStart: '2025-01-01',
			periodEnd: '2025-12-31',
			description: 'Erdgas 2025',
			supplier: null
		});
		expect(candidates.map((candidate) => [candidate.id, candidate.likely])).toEqual([
			[gas, true],
			[other, false],
			[nextYear, false]
		]);
	});

	it('refuses an expense of another property or account, or one already linked', async () => {
		const own = await expense('2025-02-05', 250_00);
		const elsewhere = await expense('2025-02-05', 250_00, {
			kind: 'property',
			id: otherPropertyId
		});
		expect(await linkPayments(db, contextA, itemId, [own, elsewhere])).toBe('unknown-expense');
		expect(await linkPayments(db, contextB, itemId, [own])).toBe('missing');
		expect(await linkPayments(db, contextA, itemId, [])).toBe('unknown-expense');
		expect(await linkPayments(db, contextA, itemId, [own])).toBe('linked');
		const second = await seedCostItem(db, 'a', propertyId);
		expect(await linkPayments(db, contextA, second, [own])).toBe('unknown-expense');
		expect(await unlinkPayment(db, contextA, second, own)).toBe('missing');
		expect(await unlinkPayment(db, contextA, itemId, own)).toBe('unlinked');
		expect((await costItemPayments(db, 'a', item())).payments).toEqual([]);
		expect(await db.select().from(expenses).where(eq(expenses.id, own))).toHaveLength(1);
	});

	it('links more expenses than one query may bind', async () => {
		const ids: string[] = [];
		for (let day = 0; day < 150; day++) {
			ids.push(await expense(`2025-0${1 + (day % 9)}-0${1 + (day % 9)}`, 10_00));
		}
		expect(await linkPayments(db, contextA, itemId, ids)).toBe('linked');
		expect(await costItemPayments(db, 'a', item())).toMatchObject({ paid: 1_500_00 });
	});

	it('records a payment as an expense of the property, named like the Beleg', async () => {
		const recorded = await recordPayment(db, contextA, itemId, {
			date: '2026-03-10',
			amount: 400_00
		});
		if (!recorded.ok) throw new Error('not recorded');
		const [row] = await db.select().from(expenses).where(eq(expenses.id, recorded.id));
		expect(row).toMatchObject({
			propertyId,
			unitId: null,
			category: 'operating_costs',
			description: 'Gas 2025',
			amount: 400_00,
			date: '2026-03-10',
			costItemId: itemId,
			bankTransactionId: null
		});
		expect(await recordPayment(db, contextB, itemId, { date: '2026-03-10', amount: 1 })).toEqual({
			ok: false,
			reason: 'missing'
		});
	});

	it('shows the Beleg and its files with the expenses that pay it', async () => {
		const paid = await expense('2025-02-05', 250_00);
		const unpaid = await expense('2025-03-05', 250_00);
		await linkPayments(db, contextA, itemId, [paid]);
		await db.insert(documents).values({
			accountId: 'a',
			name: 'gas-2025.pdf',
			mimeType: 'application/pdf',
			size: 10,
			storageKey: 'a/gas',
			propertyId,
			costItemId: itemId
		});
		const linked = await costItemsOfExpenses(db, 'a', [paid, unpaid]);
		expect(linked.items.get(paid)).toEqual({ id: itemId, description: 'Gas 2025' });
		expect(linked.items.has(unpaid)).toBe(false);
		expect(linked.receipts.get(paid)?.map((file) => file.name)).toEqual(['gas-2025.pdf']);
		expect((await costItemsOfExpenses(db, 'b', [paid])).items.size).toBe(0);
	});

	it('keeps the expenses but drops the link when the Beleg is deleted or moves property', async () => {
		const own = await expense('2025-02-05', 250_00);
		await linkPayments(db, contextA, itemId, [own]);
		const input = (await getCostItem(db, 'a', itemId))!;
		const moved = await updateCostItem(db, contextA, itemId, {
			propertyId: otherPropertyId,
			categoryId: input.categoryId,
			allocationKeyId: input.allocationKeyId,
			billingCircleId: null,
			description: input.description,
			supplier: input.supplier,
			invoiceDate: input.invoiceDate,
			periodStart: input.periodStart,
			periodEnd: input.periodEnd,
			amount: input.amount,
			allocable: input.allocable,
			fuel: null,
			fuelKwh: null,
			co2Kg: null,
			co2Cost: null,
			associationTotal: null,
			associationKey: null,
			associationKeyTotal: null,
			associationKeyShare: null,
			taxRelief: null,
			laborCost: null
		});
		expect(moved).toEqual({ ok: true });
		expect((await db.select().from(expenses).where(eq(expenses.id, own)))[0].costItemId).toBeNull();
		expect(await integrityProblems(db)).toEqual([]);

		const again = await expense('2025-03-05', 250_00, { kind: 'property', id: otherPropertyId });
		await linkPayments(db, contextA, itemId, [again]);
		expect(await deleteCostItem(db, contextA, itemId)).toBe('deleted');
		expect(
			(await db.select().from(expenses).where(eq(expenses.id, again)))[0].costItemId
		).toBeNull();
		expect(await integrityProblems(db)).toEqual([]);
	});

	it('drops the link when the expense moves to another property, and deletes a linked one', async () => {
		const own = await expense('2025-02-05', 250_00);
		await linkPayments(db, contextA, itemId, [own]);
		const input = {
			date: '2025-02-05',
			amount: 250_00,
			category: 'operating_costs' as const,
			description: 'Abschlag',
			serviceProviderId: null
		};
		await updateExpense(db, contextA, own, { ...input, scope: { kind: 'unit', id: unitId } });
		expect((await db.select().from(expenses).where(eq(expenses.id, own)))[0].costItemId).toBe(
			itemId
		);
		await updateExpense(db, contextA, own, {
			...input,
			scope: { kind: 'property', id: otherPropertyId }
		});
		expect((await db.select().from(expenses).where(eq(expenses.id, own)))[0].costItemId).toBeNull();

		const second = await expense('2025-03-05', 250_00);
		await linkPayments(db, contextA, itemId, [second]);
		expect(await deleteExpense(db, contextA, second)).toBe('deleted');
		expect((await costItemPayments(db, 'a', item())).payments).toEqual([]);
		expect(await integrityProblems(db)).toEqual([]);
	});

	it('aborts recordPayment when the Beleg moves to another property mid-flight and prevents double unlink audits', async () => {
		const moved = await Promise.allSettled([
			recordPayment(db, contextA, itemId, { date: '2026-03-10', amount: 400_00 }),
			db.update(costItems).set({ propertyId: otherPropertyId }).where(eq(costItems.id, itemId))
		]);
		expect(moved[0].status).toBe('rejected');
		expect(await db.select().from(expenses)).toHaveLength(0);
		expect(await integrityProblems(db)).toEqual([]);

		const paid = await expense('2025-02-05', 250_00, { kind: 'property', id: otherPropertyId });
		expect(await linkPayments(db, contextA, itemId, [paid])).toBe('linked');
		const unlinks = await Promise.all([
			unlinkPayment(db, contextA, itemId, paid),
			unlinkPayment(db, contextA, itemId, paid)
		]);
		expect(unlinks.sort()).toEqual(['missing', 'unlinked']);
		const unlinkAudits = (
			await db.select().from(auditLog).where(eq(auditLog.entityId, paid))
		).filter((entry) => entry.summary.includes('vom Beleg gelöst'));
		expect(unlinkAudits).toHaveLength(1);
	});
});
