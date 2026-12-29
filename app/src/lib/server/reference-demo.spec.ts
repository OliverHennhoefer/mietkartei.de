import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { referenceCases } from '../domain/reference-cases';
import { computeStatement } from '../domain/statement';
import { statementLetter } from '../domain/statement-letter';
import type { Database } from './db';
import { auditLog, rentCharges, statementResults, tenants } from './db/schema';
import { createReferenceData, referenceCase } from './reference-demo';
import {
	approveStatement,
	createCorrection,
	getLeaseResult,
	getStatement,
	loadStatementInput
} from './statements';
import { contextA, seedUnit, testDatabase } from './testing';

let db: Database;

afterEach(() => {
	vi.useRealTimers();
});

beforeEach(async () => {
	vi.useFakeTimers({ toFake: ['Date'] });
	vi.setSystemTime(new Date('2026-06-15T10:00:00Z'));
	db = await testDatabase();
});

describe('referenceCase', () => {
	it('finds a case by its slug only', () => {
		expect(referenceCase('mieterwechsel')?.title).toBe('Mieterwechsel mitten im Monat');
		expect(referenceCase('unbekannt')).toBeUndefined();
		expect(referenceCase(null)).toBeUndefined();
	});
});

describe('createReferenceData', () => {
	it('reviews the outgoing tenant’s actual letter before booking and freezes the exception only for this version', async () => {
		const id = (await createReferenceData(db, contextA, referenceCase('mieterwechsel')!))!;
		const view = (await getStatement(db, 'a', id))!;
		const pending = Object.values(view.recipients).filter((entry) => entry.reviewReason);
		expect(pending).toMatchObject([
			{
				tenantName: 'Petra Schulz',
				lines: ['Frau Petra Schulz', 'Gartenstraße 12', '04107 Leipzig'],
				endedOn: '2025-07-15',
				reviewReason: 'property'
			}
		]);
		const [{ leaseId, tenantId }] = pending;
		const approval = { lateApprovalJustified: false, note: null };
		const approved = {
			...approval,
			recipientVersion: view.recipientVersion!,
			confirmedRecipientIds: [leaseId]
		};
		for (const fields of [
			approval,
			{ ...approval, confirmedRecipientIds: [leaseId] },
			{ ...approved, confirmedRecipientIds: [] },
			{ ...approved, confirmedRecipientIds: [leaseId, leaseId] },
			{ ...approved, confirmedRecipientIds: [tenantId!] }
		]) {
			expect(await approveStatement(db, contextA, id, fields)).toMatchObject({
				ok: false,
				message: expect.stringContaining('Anschrift')
			});
		}
		expect(await db.select().from(statementResults)).toEqual([]);
		expect(
			await db.select().from(rentCharges).where(eq(rentCharges.kind, 'statement_balance'))
		).toEqual([]);
		expect(await approveStatement(db, contextA, id, approved)).toEqual({ ok: true, id });
		const [audit] = await db.select().from(auditLog).where(eq(auditLog.action, 'approve'));
		expect(audit.summary).toContain('Anschrift nach Vertragsende bestätigt');
		expect(audit.summary).not.toContain('Petra');
		expect(audit.summary).not.toContain('04107');
		const frozen = (await getStatement(db, 'a', id))!;
		expect(frozen.recipients[leaseId].reviewReason).toBeNull();
		expect(
			frozen.result.leases.filter((lease) => lease.recipientConfirmed).map((lease) => lease.leaseId)
		).toEqual([leaseId]);
		const correction = await createCorrection(db, contextA, id);
		if (!correction.ok) throw new Error(correction.message);
		const fresh = (await getStatement(db, 'a', correction.id))!;
		expect(fresh.recipients[leaseId].reviewReason).toBe('property');
		expect(await approveStatement(db, contextA, correction.id, approved)).toMatchObject({
			ok: false
		});
		await db
			.update(tenants)
			.set({ street: 'Am See 2', postalCode: '01067', city: 'Dresden' })
			.where(eq(tenants.id, tenantId!));
		expect(
			await approveStatement(db, contextA, correction.id, {
				...approved,
				recipientVersion: fresh.recipientVersion!
			})
		).toMatchObject({ ok: false, message: expect.stringContaining('geändert') });
		expect(await approveStatement(db, contextA, correction.id, approval)).toMatchObject({
			ok: true
		});
		const original = (await getLeaseResult(db, 'a', id, leaseId))!;
		const corrected = (await getLeaseResult(db, 'a', correction.id, leaseId))!;
		expect(original.tenants[0].id).toBeUndefined();
		expect(statementLetter(original).recipient).toEqual(pending[0].lines);
		expect(statementLetter(corrected).recipient).toEqual([
			'Frau Petra Schulz',
			'Am See 2',
			'01067 Dresden'
		]);
		expect(corrected.recipientConfirmed).toBeUndefined();
	});

	for (const c of referenceCases) {
		it(`${c.slug}: the draft in the demo gives every tenant the share of the page`, async () => {
			const id = await createReferenceData(db, contextA, c);
			const statement = await getStatement(db, 'a', id!);
			expect(statement?.statement.status).toBe('draft');
			const input = await loadStatementInput(db, 'a', statement!.statement.propertyId, {
				start: `${c.year}-01-01`,
				end: `${c.year}-12-31`
			});
			const result = computeStatement(input!);
			// The Mieterbund hints judge the amounts, not the computation.
			expect(
				result.property.warnings.filter((warning) => warning.code !== 'above_benchmark')
			).toEqual([]);
			expect(result.property.landlordCo2Share).toBe(c.expected.landlordCo2Share);
			expect(result.property.vacancyShare).toBe(c.expected.vacancyShare);
			// The rows have ids of their own: leases are told apart by tenant, items by description.
			const leaseOf = new Map(input!.leases.map((lease) => [lease.id, lease.tenants[0].lastName]));
			const itemOf = new Map(input!.items.map((item) => [item.id, item.description]));
			const actual = Object.fromEntries(
				result.leases.map((lease) => [
					leaseOf.get(lease.leaseId),
					{
						shares: Object.fromEntries(
							lease.lines.map((line) => [itemOf.get(line.itemId), line.amount])
						),
						prepayments: lease.prepaymentsTotal
					}
				])
			);
			const expected = Object.fromEntries(
				c.leases.map((lease) => [
					lease.tenant.lastName,
					{
						shares: Object.fromEntries(
							c.items.map((item) => [item.description, c.expected.leases[lease.id].shares[item.id]])
						),
						prepayments: c.expected.leases[lease.id].prepayments
					}
				])
			);
			expect(actual).toEqual(expected);
		});
	}

	it('leaves an account with data alone', async () => {
		await seedUnit(db, 'a');
		expect(await createReferenceData(db, contextA, referenceCases[0])).toBeNull();
	});
});
