import { eq } from 'drizzle-orm';
import { afterEach, expect, it, vi } from 'vitest';
import {
	auditLog,
	costItems,
	operatingCostStatements,
	rentCharges,
	statementResults
} from './db/schema';
import { approveStatement, createStatement, getDraftLeasePreview } from './statements';
import { contextA, seedCostItem, seedLease, seedUnit, testDatabase } from './testing';

afterEach(() => {
	vi.useRealTimers();
});

it('checks full property and lease rows before committing any part of an approval on D1', async () => {
	vi.useFakeTimers({ toFake: ['Date'] });
	vi.setSystemTime(new Date('2026-03-15T10:00:00Z'));
	const db = await testDatabase();
	const { propertyId, unitId } = await seedUnit(db, 'a');
	const leaseId = await seedLease(db, 'a', unitId, { startDate: '2025-01-01' });
	const costId = await seedCostItem(db, 'a', propertyId);
	const draft = await createStatement(db, contextA, {
		propertyId,
		periodStart: '2025-01-01',
		periodEnd: '2025-12-31'
	});
	if (!draft.ok) throw new Error(draft.message);
	const approve = (note: string | null = null) =>
		approveStatement(db, contextA, draft.id, { lateApprovalJustified: false, note });
	const unchanged = async () => {
		const [row] = await db.select().from(operatingCostStatements);
		expect(row).toMatchObject({ status: 'draft', result: null, approvedAt: null, note: null });
		expect(await db.select().from(statementResults)).toHaveLength(0);
		expect(
			await db.select().from(rentCharges).where(eq(rentCharges.kind, 'statement_balance'))
		).toHaveLength(0);
		expect(await db.select().from(auditLog).where(eq(auditLog.action, 'approve'))).toHaveLength(0);
	};

	// Both values fit separately. The note plus the property result would not.
	expect(await approve('x'.repeat(1_999_950))).toMatchObject({
		ok: false,
		message: expect.stringMatching(/Objekt „Haus“.*2 MB.*Entwurf/)
	});
	await unchanged();

	// The supplier is part of the frozen lease only. Fill it with two-byte characters
	// so the JSON fits but leaves too little room for the other columns.
	const previewBytes = async () => {
		const preview = (await getDraftLeasePreview(db, 'a', draft.id, leaseId, false))!;
		return new TextEncoder().encode(JSON.stringify(preview.lease)).byteLength;
	};
	const setSupplier = (supplier: string) =>
		db.update(costItems).set({ supplier }).where(eq(costItems.id, costId));
	await setSupplier('ü'.repeat(Math.floor((1_999_950 - (await previewBytes())) / 2)));
	const bytes = await previewBytes();
	expect(bytes).toBeGreaterThan(1_999_940);
	expect(bytes).toBeLessThan(2_000_000);
	expect(await approve()).toMatchObject({
		ok: false,
		message: expect.stringMatching(/Mietvertrag „EG links.*2 MB.*Entwurf/)
	});
	await unchanged();

	await setSupplier('Beispiel GmbH');
	expect(await approve()).toEqual({ ok: true, id: draft.id });
	expect(await db.select().from(statementResults)).toHaveLength(1);
});
