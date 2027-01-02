import { beforeEach, describe, expect, it } from 'vitest';
import { PAIN_001_NAMESPACE, PAIN_008_NAMESPACE } from '../../domain/sepa-xml';
import type { Database } from '../db';
import {
	bankAccounts,
	bankTransactions,
	depositSettlements,
	operatingCostStatements,
	payments,
	rentCharges
} from '../db/schema';
import { seedLease, seedTenant, seedUnit, testDatabase } from '../testing';
import {
	exportCreditTransferXml,
	exportDirectDebitXml,
	loadSepaContext,
	sepaXmlResponse
} from './sepa';

const LANDLORD_IBAN = 'DE89370400440532013000';
const TENANT_IBAN = 'DE02120300000000202051';

let db: Database;
let bankAccountId: string;
let propertyId: string;
let unitId: string;
let leaseId: string;
let statementId: string;

beforeEach(async () => {
	db = await testDatabase();
	bankAccountId = crypto.randomUUID();
	await db.insert(bankAccounts).values({
		id: bankAccountId,
		accountId: 'a',
		name: 'Mietkonto',
		holder: 'Anna Vermieter',
		iban: LANDLORD_IBAN,
		bic: 'COBADEFFXXX'
	});
	({ propertyId, unitId } = await seedUnit(db, 'a'));
	const tenantId = await seedTenant(db, 'a', { firstName: 'Max', lastName: 'Müller' });
	leaseId = await seedLease(db, 'a', unitId, {
		tenantIds: [tenantId],
		startDate: '2025-01-01',
		baseRent: 80000,
		operatingCostPrepayment: 15000,
		heatingCostPrepayment: 5000
	});
	const txId = crypto.randomUUID();
	await db.insert(bankTransactions).values({
		id: txId,
		accountId: 'a',
		bankAccountId,
		bookingDate: '2026-12-03',
		amount: 100000,
		counterpartName: 'Max Müller',
		counterpartIban: TENANT_IBAN,
		purpose: 'Miete Dezember',
		fingerprint: 'fp-1',
		status: 'matched'
	});
	await db.insert(payments).values({
		id: crypto.randomUUID(),
		accountId: 'a',
		leaseId,
		date: '2026-12-03',
		amount: 100000,
		source: 'bank',
		bankTransactionId: txId
	});
	statementId = crypto.randomUUID();
	await db.insert(operatingCostStatements).values({
		id: statementId,
		accountId: 'a',
		propertyId,
		periodStart: '2025-01-01',
		periodEnd: '2025-12-31',
		status: 'approved',
		version: 1
	});
	await db.insert(rentCharges).values({
		id: crypto.randomUUID(),
		accountId: 'a',
		leaseId,
		period: '2026-06',
		dueDate: '2026-07-01',
		kind: 'statement_balance',
		baseRent: 0,
		operatingCostPrepayment: 0,
		heatingCostPrepayment: 0,
		amount: -14500,
		referenceId: statementId
	});
	await db.insert(depositSettlements).values({
		id: crypto.randomUUID(),
		accountId: 'a',
		leaseId,
		date: '2026-12-20',
		payout: 90000,
		remaining: 0,
		items: [],
		letterText: 'Kaution'
	});
});

describe('loadSepaContext', () => {
	it('prefills landlord account, open statement credit, deposit refund, and direct debit IBAN from payment history', async () => {
		const ctx = await loadSepaContext(db, 'a', { today: '2027-01-02' });
		expect(ctx.accounts).toHaveLength(1);
		expect(ctx.accounts[0].iban).toBe(LANDLORD_IBAN);
		expect(ctx.payouts).toHaveLength(2);
		const credit = ctx.payouts.find((p) => p.kind === 'statement_credit')!;
		expect(credit.amountCents).toBe(14500);
		expect(credit.recipientIban.replace(/\s+/g, '')).toBe(TENANT_IBAN);
		const deposit = ctx.payouts.find((p) => p.kind === 'deposit_refund')!;
		expect(deposit.amountCents).toBe(90000);
		expect(ctx.debits).toHaveLength(1);
		expect(ctx.debits[0].amountCents).toBe(100000);
		expect(ctx.debits[0].debtorIban.replace(/\s+/g, '')).toBe(TENANT_IBAN);

		const filtered = await loadSepaContext(db, 'a', { statementId, today: '2027-01-02' });
		expect(filtered.payouts).toHaveLength(1);
		expect(filtered.payouts[0].kind).toBe('statement_credit');
	});

	it('isolates accounts strictly and excludes already refunded credits', async () => {
		const other = await loadSepaContext(db, 'b', { today: '2027-01-02' });
		expect(other.accounts).toEqual([]);
		expect(other.payouts).toEqual([]);
		expect(other.debits).toEqual([]);

		await db.insert(payments).values({
			id: crypto.randomUUID(),
			accountId: 'a',
			leaseId,
			date: '2026-07-05',
			amount: -14500,
			source: 'manual'
		});
		const afterRefund = await loadSepaContext(db, 'a', { today: '2027-01-02' });
		expect(afterRefund.payouts.filter((p) => p.kind === 'statement_credit')).toEqual([]);
	});

	it('handles tenantless leases without IBAN, reversals, missing statement references, and filtered statements', async () => {
		const secondUnit = await seedUnit(db, 'a');
		const bareLeaseId = await seedLease(db, 'a', secondUnit.unitId, {
			tenantIds: [],
			startDate: '2025-02-01',
			baseRent: 50000,
			operatingCostPrepayment: 0,
			heatingCostPrepayment: 0
		});
		const otherStatementId = crypto.randomUUID();
		await db.insert(operatingCostStatements).values({
			id: otherStatementId,
			accountId: 'a',
			propertyId,
			periodStart: '2024-01-01',
			periodEnd: '2024-12-31',
			status: 'approved',
			version: 1
		});
		const origChargeId = crypto.randomUUID();
		await db.insert(rentCharges).values([
			{
				id: origChargeId,
				accountId: 'a',
				leaseId: bareLeaseId,
				period: '2026-08',
				dueDate: '2026-08-01',
				kind: 'statement_balance',
				baseRent: 0,
				operatingCostPrepayment: 0,
				heatingCostPrepayment: 0,
				amount: -5000,
				referenceId: null
			},
			{
				id: crypto.randomUUID(),
				accountId: 'a',
				leaseId: bareLeaseId,
				period: '2026-09',
				dueDate: '2026-09-01',
				kind: 'statement_balance',
				baseRent: 0,
				operatingCostPrepayment: 0,
				heatingCostPrepayment: 0,
				amount: 5000,
				reversesChargeId: origChargeId,
				referenceId: null
			},
			{
				id: crypto.randomUUID(),
				accountId: 'a',
				leaseId: bareLeaseId,
				period: '2026-10',
				dueDate: '2026-10-01',
				kind: 'statement_balance',
				baseRent: 0,
				operatingCostPrepayment: 0,
				heatingCostPrepayment: 0,
				amount: -7500,
				referenceId: null
			},
			{
				id: crypto.randomUUID(),
				accountId: 'a',
				leaseId: bareLeaseId,
				period: '2026-11',
				dueDate: '2026-11-01',
				kind: 'statement_balance',
				baseRent: 0,
				operatingCostPrepayment: 0,
				heatingCostPrepayment: 0,
				amount: -2500,
				referenceId: otherStatementId
			}
		]);
		const unknownFilter = await loadSepaContext(db, 'a', {
			statementId: 'does-not-exist',
			today: '2027-01-02'
		});
		expect(unknownFilter.statementFilter).toBeNull();
		expect(
			unknownFilter.payouts.some(
				(p) => p.leaseId === bareLeaseId && p.recipientName === 'Mieter' && p.recipientIban === ''
			)
		).toBe(true);
		expect(
			unknownFilter.payouts.some((p) => p.purpose.includes('2026-10') && p.referenceId !== null)
		).toBe(true);

		const scoped = await loadSepaContext(db, 'a', { statementId, today: '2027-01-02' });
		expect(scoped.payouts).toHaveLength(1);
		expect(scoped.payouts[0].referenceId).toBe(statementId);

		// Landlord account without stored BIC and unknown-bank counterpart IBAN exercises null BIC fallbacks.
		const noBicAccountId = crypto.randomUUID();
		await db.insert(bankAccounts).values({
			id: noBicAccountId,
			accountId: 'a',
			name: 'Zweitkonto',
			holder: 'Anna Vermieter',
			iban: 'DE93999999990000000001',
			bic: null
		});
		const ctRes = await exportCreditTransferXml(db, 'a', {
			bankAccountId: noBicAccountId,
			executionDate: '2027-01-05',
			items: [
				{
					creditorName: 'Max',
					creditorIban: 'DE93999999990000000001',
					creditorBic: 'COBADEFFXXX',
					amountCents: 100,
					purpose: 'p'
				},
				{
					creditorName: 'Erika',
					creditorIban: 'DE93999999990000000001',
					amountCents: 200,
					purpose: 'p2'
				}
			]
		});
		expect(ctRes.ok).toBe(true);
		const ddRes = await exportDirectDebitXml(db, 'a', {
			bankAccountId: noBicAccountId,
			collectionDate: '2027-01-05',
			creditorId: 'DE98ZZZ09999999999',
			sequenceType: 'RCUR',
			items: [
				{
					debtorName: 'Max',
					debtorIban: 'DE93999999990000000001',
					debtorBic: 'COBADEFFXXX',
					amountCents: 100,
					mandateId: 'M1',
					mandateSignedDate: '2025-01-01',
					purpose: 'p'
				},
				{
					debtorName: 'Erika',
					debtorIban: 'DE93999999990000000001',
					amountCents: 200,
					mandateId: 'M2',
					mandateSignedDate: '2025-01-01',
					purpose: 'p2'
				}
			]
		});
		expect(ddRes.ok).toBe(true);
	});
});

describe('SEPA XML exports', () => {
	it('builds pain.001.001.09 credit transfer XML and handles validation errors', async () => {
		const ok = await exportCreditTransferXml(
			db,
			'a',
			{
				bankAccountId,
				executionDate: '2027-01-05',
				items: [
					{
						creditorName: 'Max Müller',
						creditorIban: TENANT_IBAN,
						amountCents: 14500,
						purpose: 'Guthaben 2025'
					}
				]
			},
			new Date('2027-01-02T10:00:00Z')
		);
		expect(ok.ok).toBe(true);
		if (ok.ok) {
			expect(ok.xml).toContain(PAIN_001_NAMESPACE);
			expect(ok.xml).toContain('<InstdAmt Ccy="EUR">145.00</InstdAmt>');
			const response = sepaXmlResponse(ok.xml, ok.filename);
			expect(response.headers.get('Content-Type')).toBe('application/xml; charset=utf-8');
			expect(response.headers.get('Cache-Control')).toBe('private, no-store');
		}

		expect(
			await exportCreditTransferXml(db, 'b', {
				bankAccountId,
				executionDate: '2027-01-05',
				items: [{ creditorName: 'X', creditorIban: TENANT_IBAN, amountCents: 100, purpose: 'p' }]
			})
		).toMatchObject({ ok: false });

		expect(
			await exportCreditTransferXml(db, 'a', {
				bankAccountId,
				executionDate: '2027-01-05',
				items: []
			})
		).toMatchObject({ ok: false });

		expect(
			await exportCreditTransferXml(db, 'a', {
				bankAccountId,
				executionDate: '2027-01-05',
				items: [{ creditorName: 'X', creditorIban: 'DE00', amountCents: 100, purpose: 'p' }]
			})
		).toMatchObject({ ok: false });
	});

	it('builds pain.008.001.08 direct debit XML and validates creditor ID / IBAN / mandate', async () => {
		const ok = await exportDirectDebitXml(
			db,
			'a',
			{
				bankAccountId,
				collectionDate: '2027-01-04',
				creditorId: 'DE98ZZZ09999999999',
				sequenceType: 'RCUR',
				items: [
					{
						debtorName: 'Max Müller',
						debtorIban: TENANT_IBAN,
						amountCents: 100000,
						mandateId: 'MK-001',
						mandateSignedDate: '2025-01-01',
						purpose: 'Miete 2027-01'
					}
				]
			},
			new Date('2027-01-02T10:00:00Z')
		);
		expect(ok.ok).toBe(true);
		if (ok.ok) {
			expect(ok.xml).toContain(PAIN_008_NAMESPACE);
			expect(ok.xml).toContain('<InstdAmt Ccy="EUR">1000.00</InstdAmt>');
		}

		expect(
			await exportDirectDebitXml(db, 'a', {
				bankAccountId,
				collectionDate: '2027-01-04',
				creditorId: 'BAD',
				sequenceType: 'RCUR',
				items: []
			})
		).toMatchObject({ ok: false });

		expect(
			await exportDirectDebitXml(db, 'a', {
				bankAccountId,
				collectionDate: '2027-01-04',
				creditorId: 'DE98ZZZ09999999999',
				sequenceType: 'RCUR',
				items: [
					{
						debtorName: 'Max',
						debtorIban: TENANT_IBAN,
						amountCents: 100,
						mandateId: '',
						mandateSignedDate: '2025-01-01',
						purpose: 'p'
					}
				]
			})
		).toMatchObject({ ok: false });

		expect(
			await exportCreditTransferXml(db, 'a', {
				bankAccountId,
				executionDate: '2027-01-05',
				items: [
					{
						creditorName: 'Max',
						creditorIban: TENANT_IBAN,
						creditorBic: 'BAD',
						amountCents: 100,
						purpose: 'p'
					}
				]
			})
		).toMatchObject({ ok: false });

		expect(
			await exportDirectDebitXml(db, 'b', {
				bankAccountId,
				collectionDate: '2027-01-04',
				creditorId: 'DE98ZZZ09999999999',
				sequenceType: 'RCUR',
				items: [
					{
						debtorName: 'Max',
						debtorIban: TENANT_IBAN,
						amountCents: 100,
						mandateId: 'M1',
						mandateSignedDate: '2025-01-01',
						purpose: 'p'
					}
				]
			})
		).toMatchObject({ ok: false });

		expect(
			await exportDirectDebitXml(db, 'a', {
				bankAccountId,
				collectionDate: '2027-01-04',
				creditorId: 'DE98ZZZ09999999999',
				sequenceType: 'BAD' as 'RCUR',
				items: [
					{
						debtorName: 'Max',
						debtorIban: TENANT_IBAN,
						amountCents: 100,
						mandateId: 'M1',
						mandateSignedDate: '2025-01-01',
						purpose: 'p'
					}
				]
			})
		).toMatchObject({ ok: false });

		expect(
			await exportDirectDebitXml(db, 'a', {
				bankAccountId,
				collectionDate: '2027-01-04',
				creditorId: 'DE98ZZZ09999999999',
				sequenceType: 'RCUR',
				items: [
					{
						debtorName: 'Max',
						debtorIban: 'DE00',
						amountCents: 100,
						mandateId: 'M1',
						mandateSignedDate: '2025-01-01',
						purpose: 'p'
					}
				]
			})
		).toMatchObject({ ok: false });

		expect(
			await exportDirectDebitXml(db, 'a', {
				bankAccountId,
				collectionDate: '2027-01-04',
				creditorId: 'DE98ZZZ09999999999',
				sequenceType: 'RCUR',
				items: [
					{
						debtorName: 'Max',
						debtorIban: TENANT_IBAN,
						debtorBic: 'BAD',
						amountCents: 100,
						mandateId: 'M1',
						mandateSignedDate: '2025-01-01',
						purpose: 'p'
					}
				]
			})
		).toMatchObject({ ok: false });

		expect(
			await exportDirectDebitXml(db, 'a', {
				bankAccountId,
				collectionDate: '2027-01-04',
				creditorId: 'DE98ZZZ09999999999',
				sequenceType: 'RCUR',
				items: []
			})
		).toMatchObject({ ok: false });

		expect(
			await exportCreditTransferXml(db, 'a', {
				bankAccountId,
				executionDate: 'invalid',
				items: [
					{
						creditorName: 'Max',
						creditorIban: TENANT_IBAN,
						amountCents: 100,
						purpose: 'p'
					}
				]
			})
		).toMatchObject({ ok: false });

		expect(
			await exportDirectDebitXml(db, 'a', {
				bankAccountId,
				collectionDate: '2027-01-04',
				creditorId: 'DE98ZZZ09999999999',
				sequenceType: 'RCUR',
				items: [
					{
						debtorName: 'Max',
						debtorIban: TENANT_IBAN,
						amountCents: 100,
						mandateId: 'M1',
						mandateSignedDate: 'invalid',
						purpose: 'p'
					}
				]
			})
		).toMatchObject({ ok: false });
	});
});
