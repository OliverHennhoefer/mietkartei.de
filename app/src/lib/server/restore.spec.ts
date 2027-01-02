import { eq, getTableName } from 'drizzle-orm';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { emptyFacts } from '../domain/invoice';
import { initialFields, invoiceKey } from '../domain/receipt-draft';
import { resolveAppointmentCode } from './appointment-links';
import { appointmentBookingByToken, appointmentByCode } from './appointments';
import { hashToken } from './auth';
import type { Database } from './db';
import {
	accounts,
	appointmentBookings,
	appointmentSlots,
	appointments,
	associationStatements,
	auditLog,
	bankAccounts,
	documents,
	expenses,
	leases,
	loans,
	properties,
	taxSelfUse,
	taxYears,
	tasks
} from './db/schema';
import { createDemoData } from './demo';
import { getDocument, storeDocument } from './documents';
import { exportJson, type ExportData } from './export';
import { currentSchema } from './export-upgrades';
import { ensureCharges } from './ledger';
import { getLease, leaseInputOf } from './leases';
import { leaseTenantName } from '../domain/addressee';
import { QUOTAS } from './quotas';
import { canRestore, gunzipText, restoreDocument, restoredTables, restoreExport } from './restore';
import { storageKey } from './storage';
import {
	contextA,
	contextB,
	integrityProblems,
	memoryStorage,
	seedCostItem,
	seedLease,
	seedTenant,
	seedUnit,
	snapshotAndClose,
	testDatabase
} from './testing';

let target: Database;

beforeEach(async () => {
	target = await testDatabase();
});

async function collect(db: Database, accountId: string): Promise<ExportData> {
	let text = '';
	for await (const piece of exportJson(db, accountId)) text += piece;
	return JSON.parse(text) as ExportData;
}

/** The demo account with one more document, in account a of the source database. */
let demo: { open: () => Database; documentId: string };

beforeAll(async () => {
	const source = await testDatabase();
	const created = await createDemoData(source, contextA, { storage: memoryStorage() });
	if (!created.ok) throw new Error(created.reason);
	await source
		.update(accounts)
		.set({ landlordName: 'Erika Muster', iban: 'DE02120300000000202051' })
		.where(eq(accounts.id, 'a'));
	const [property] = await source.select({ id: properties.id }).from(properties).limit(1);
	const stored = await storeDocument(
		source,
		contextA,
		{
			name: 'Mietvertrag.pdf',
			mimeType: 'application/pdf',
			bytes: new Uint8Array([1, 2, 3]),
			links: { propertyId: property.id }
		},
		{ storage: memoryStorage() }
	);
	if (!stored.ok) throw new Error(stored.reason);
	demo = { open: snapshotAndClose(source), documentId: stored.id };
});

describe('restoreExport', () => {
	it('round trips the threshold, rejects malformed percentages and accepts older indexed leases', async () => {
		const source = await testDatabase();
		const { unitId } = await seedUnit(source, 'a');
		const id = await seedLease(source, 'a', unitId, {
			rentModel: 'indexed',
			indexBaseMonth: '2025-01',
			indexBaseValue: 120,
			indexThresholdPercent: 2.75
		});
		const data = await collect(source, 'a');
		expect(data.tables.leases[0].indexThresholdPercent).toBe(2.75);
		expect(await restoreExport(target, contextB, data)).toMatchObject({ ok: true });
		expect((await getLease(target, 'b', id))?.indexThresholdPercent).toBe(2.75);

		const older = await testDatabase();
		const old = await collect(source, 'a');
		old.tables.leases[0].indexThresholdPercent = 2.555;
		expect(await restoreExport(older, contextB, old)).toMatchObject({
			ok: false,
			reason: 'malformed',
			fields: ['leases.indexThresholdPercent']
		});
		old.schema = '0111_lease_letter_language';
		delete old.tables.leases[0].indexThresholdPercent;
		expect(await restoreExport(older, contextB, old)).toMatchObject({ ok: true });
		expect((await getLease(older, 'b', id))?.indexThresholdPercent).toBeNull();
	});

	it('preserves pre-income WEG statements and refuses invalid income amounts and receipt links', async () => {
		const source = await testDatabase();
		const { propertyId } = await seedUnit(source, 'a');
		await source.insert(associationStatements).values({
			accountId: 'a',
			propertyId,
			periodStart: '2025-01-01',
			periodEnd: '2025-12-31',
			allocableCosts: 15000,
			nonAllocableCosts: 2500,
			reserveContribution: 0,
			feesDue: 17500
		});
		const data = await collect(source, 'a');
		const statement = data.tables.association_statements[0];
		statement.associationIncome = -100;
		data.tables.association_statement_lines = [
			{ kind: 'associationIncome', costItemId: crypto.randomUUID(), amount: -100 }
		];
		expect(await restoreExport(target, contextB, data)).toMatchObject({
			ok: false,
			reason: 'malformed',
			fields: expect.arrayContaining([
				'association_statements.associationIncome',
				'association_statement_lines.costItemId',
				'association_statement_lines.amount'
			])
		});
		data.schema = '0115_document_cost_items';
		delete statement.associationIncome;
		data.tables.association_statement_lines = [];
		expect(await restoreExport(target, contextB, data)).toMatchObject({ ok: true });
		expect(await target.select().from(associationStatements)).toMatchObject([
			{ associationIncome: 0, allocableCosts: 15000, nonAllocableCosts: 2500 }
		]);
	});

	it('round trips the roles of a shared lease and reads exports from before party roles', async () => {
		const source = await testDatabase();
		const { unitId } = await seedUnit(source, 'a');
		const anna = await seedTenant(source, 'a', { firstName: 'Anna', lastName: 'Blau' });
		const ben = await seedTenant(source, 'a', { firstName: 'Ben', lastName: 'Blau' });
		const leaseId = await seedLease(source, 'a', unitId, {
			tenantIds: [ben, anna],
			mainTenantIds: [anna, ben],
			contactTenantId: ben
		});
		const data = await collect(source, 'a');
		expect(await restoreExport(target, contextB, data)).toMatchObject({ ok: true });
		const restored = (await getLease(target, 'b', leaseId))!;
		expect(leaseTenantName(restored.tenants)).toBe('Anna Blau, Ben Blau');
		expect(leaseInputOf(restored).contactTenantId).toBe(ben);

		const old = await collect(source, 'a');
		old.schema = '0102_paperless_imports';
		old.tables.leases[0].mainTenantId = ben;
		for (const row of old.tables.lease_tenants) {
			delete row.isMainTenant;
			delete row.isContact;
		}
		const olderTarget = await testDatabase();
		expect(await restoreExport(olderTarget, contextB, old)).toMatchObject({ ok: true });
		const legacy = (await getLease(olderTarget, 'b', leaseId))!;
		expect(leaseTenantName(legacy.tenants)).toBe('Familie Blau');
		expect(legacy.tenants[0].id).toBe(ben);
		expect(leaseInputOf(legacy).contactTenantId).toBeUndefined();
	});

	it('carries a legacy recipient from an older export exactly once', async () => {
		const source = await testDatabase();
		const iban = 'DE89370400440532013000';
		await source
			.update(accounts)
			.set({ landlordName: 'Erika Muster', iban, bankName: 'Mietbank' })
			.where(eq(accounts.id, 'a'));
		const older = { ...(await collect(source, 'a')), schema: '0099_property_loans' };
		expect(await restoreExport(target, contextB, older)).toMatchObject({ ok: true });
		expect(await target.select().from(bankAccounts)).toMatchObject([
			{ accountId: 'b', holder: 'Erika Muster', name: 'Mietbank', iban, fromProfile: true }
		]);
		await source
			.insert(bankAccounts)
			.values({ accountId: 'a', holder: 'GmbH', name: 'Bestehend', iban });
		const existing = { ...(await collect(source, 'a')), schema: '0099_property_loans' };
		// The first import already created a bank account. Try the second variant in a fresh account.
		const secondTarget = await testDatabase();
		expect(await restoreExport(secondTarget, contextB, existing)).toMatchObject({ ok: true });
		expect(await secondTarget.select().from(bankAccounts)).toMatchObject([
			{ accountId: 'b', holder: 'GmbH', name: 'Bestehend', iban, fromProfile: false }
		]);
	});

	it('does not use a login address as the holder when a profile only had an IBAN', async () => {
		const source = await testDatabase();
		const iban = 'DE89370400440532013000';
		await source
			.update(accounts)
			.set({ landlordName: null, iban, name: 'owner@example.org' })
			.where(eq(accounts.id, 'a'));
		const older = { ...(await collect(source, 'a')), schema: '0099_property_loans' };
		expect(await restoreExport(target, contextB, older)).toMatchObject({ ok: true });
		expect(await target.select().from(bankAccounts)).toMatchObject([
			{ accountId: 'b', holder: '', iban, fromProfile: true }
		]);
	});

	it('restores rent accounts before the property and its overriding lease', async () => {
		const source = await testDatabase();
		const { propertyId, unitId } = await seedUnit(source, 'a');
		const leaseId = await seedLease(source, 'a', unitId);
		await source
			.insert(bankAccounts)
			.values(
				['p', 'l'].map((id) => ({ accountId: 'a', id, iban: id, holder: 'Erika', name: id }))
			);
		await source
			.update(properties)
			.set({ rentBankAccountId: 'p' })
			.where(eq(properties.id, propertyId));
		await source.update(leases).set({ rentBankAccountId: 'l' }).where(eq(leases.id, leaseId));
		expect(await restoreExport(target, contextB, await collect(source, 'a'))).toMatchObject({
			ok: true
		});
		expect(await target.select().from(properties)).toMatchObject([
			{ accountId: 'b', rentBankAccountId: 'p' }
		]);
		expect(await target.select().from(leases)).toMatchObject([
			{ accountId: 'b', rentBankAccountId: 'l' }
		]);
	});

	it('round trips the loan terms and refuses unusable plans before replacing rows', async () => {
		const source = await testDatabase();
		const { propertyId } = await seedUnit(source, 'a');
		const plan = {
			propertyId,
			bank: 'Bank A',
			principal: 10000000,
			disbursementDate: '2024-01-31',
			annualRate: 3,
			payment: 60000,
			fixedUntilDate: '2034-01-31',
			leadMonths: 6
		};
		const [inserted] = await source
			.insert(loans)
			.values({ ...plan, accountId: 'a' })
			.returning();
		const followup = {
			...plan,
			bank: 'Folgebank',
			principal: 6500000,
			disbursementDate: '2034-01-31',
			fixedUntilDate: '2039-01-31',
			replacesLoanId: inserted.id
		};
		await source.insert(loans).values({ ...followup, accountId: 'a' });
		const invalid = await collect(source, 'a');
		Object.assign(invalid.tables.loans[0], {
			principal: 0,
			annualRate: -1,
			payment: -1,
			fixedUntilDate: '2023-01-01',
			leadMonths: 40,
			settledDate: '2023-01-01'
		});
		Object.assign(invalid.tables.loans[1], {
			disbursementDate: '2024-01-31'
		});
		expect(await restoreExport(target, contextB, invalid)).toMatchObject({
			ok: false,
			reason: 'malformed',
			fields: expect.arrayContaining([
				'loans.principal',
				'loans.annualRate',
				'loans.payment',
				'loans.fixedUntilDate',
				'loans.leadMonths',
				'loans.settledDate',
				'loans.replacesLoanId'
			])
		});
		expect(await restoreExport(target, contextB, await collect(source, 'a'))).toMatchObject({
			ok: true
		});
		expect(await target.select().from(loans)).toEqual(
			expect.arrayContaining([
				expect.objectContaining({
					...plan,
					accountId: 'b',
					replacesLoanId: null,
					settledDate: null
				}),
				expect.objectContaining({ ...followup, accountId: 'b', settledDate: null })
			])
		);
	});

	it('restores all item links of one original and refuses duplicate or cross-property links', async () => {
		const source = await testDatabase();
		const { propertyId } = await seedUnit(source, 'a');
		const first = await seedCostItem(source, 'a', propertyId);
		const second = await seedCostItem(source, 'a', propertyId);
		const other = await seedCostItem(source, 'a', (await seedUnit(source, 'a')).propertyId);
		const saved = await storeDocument(
			source,
			contextA,
			{
				name: 'Heizung.pdf',
				mimeType: 'application/pdf',
				bytes: new Uint8Array([1]),
				links: { costItemIds: [first, second] }
			},
			{ storage: memoryStorage() }
		);
		if (!saved.ok) throw new Error(saved.reason);
		const data = await collect(source, 'a');
		expect(data.tables.documents).toHaveLength(1);
		const [link] = data.tables.document_cost_items;
		expect(link).toMatchObject({ documentId: saved.id, costItemId: second });
		for (const bad of [first, other]) {
			link.costItemId = bad;
			expect(await restoreExport(target, contextB, data)).toMatchObject({
				ok: false,
				reason: 'malformed',
				fields: ['document_cost_items.costItemId']
			});
		}
		link.costItemId = second;
		expect(await restoreExport(target, contextB, data)).toMatchObject({ ok: true, documents: 1 });
		expect(await getDocument(target, 'b', saved.id)).toMatchObject({
			costItemIds: [first, second]
		});
		expect(await integrityProblems(target)).toEqual([]);
	});

	it('preserves receipt drafts and booked invoice keys and refuses malformed receipt metadata', async () => {
		const source = await testDatabase();
		const { propertyId } = await seedUnit(source, 'a');
		const supplier = 'Hof GmbH';
		const costItemId = await seedCostItem(source, 'a', propertyId, { supplier });
		const facts = emptyFacts('PDF');
		const receiptDraft = JSON.stringify({
			revision: '1',
			fields: initialFields(facts),
			facts,
			hints: []
		});
		const key = invoiceKey({ supplier, number: 'H-1' });
		const file = { accountId: 'a', mimeType: 'application/pdf', size: 10 };
		await source.insert(documents).values([
			{
				...file,
				name: 'draft.pdf',
				storageKey: 'a/draft',
				receiptDraft,
				contentHash: 'a'.repeat(64)
			},
			{
				...file,
				name: 'booked.pdf',
				storageKey: 'a/booked',
				propertyId,
				costItemId,
				invoiceKey: key,
				invoiceNumber: 'H-1'
			}
		]);
		const data = await collect(source, 'a');
		const booked = data.tables.documents.find((row) => row.costItemId === costItemId)!;
		for (const invalid of ['{', '[]', '["hof",""]', 'x'.repeat(651)]) {
			booked.invoiceKey = invalid;
			expect(await restoreExport(target, contextB, data)).toMatchObject({
				ok: false,
				reason: 'malformed',
				fields: expect.arrayContaining(['documents.invoiceKey'])
			});
		}
		booked.invoiceKey = key;
		expect(await restoreExport(target, contextB, data)).toMatchObject({ ok: true });
		expect(await target.select().from(documents)).toEqual(
			expect.arrayContaining([
				expect.objectContaining({ receiptDraft, contentHash: 'a'.repeat(64) }),
				expect.objectContaining({ invoiceKey: key, costItemId })
			])
		);
		expect(await integrityProblems(target)).toEqual([]);
	});

	it('carries tax settings with the original payments and rejects impossible shares and terms', async () => {
		const source = await testDatabase();
		const { propertyId, unitId } = await seedUnit(source, 'a');
		await source.insert(taxSelfUse).values({ accountId: 'a', unitId, startDate: '2024-12-01' });
		await source
			.insert(taxYears)
			.values({ accountId: 'a', propertyId, year: 2024, rentalShare: 80 });
		await source.insert(expenses).values({
			accountId: 'a',
			propertyId,
			date: '2024-05-01',
			amount: 12_000_00,
			category: 'maintenance',
			description: 'Dach',
			taxRentalShare: 75,
			maintenanceYears: 4,
			maintenanceEndYear: 2026
		});
		const data = await collect(source, 'a');
		const row = data.tables.expenses[0];
		row.maintenanceYears = 6;
		row.taxRentalShare = 101;
		expect(await restoreExport(target, contextB, data)).toMatchObject({
			ok: false,
			reason: 'malformed',
			fields: expect.arrayContaining(['expenses.maintenanceYears', 'expenses.taxRentalShare'])
		});
		expect(await restoreExport(target, contextB, await collect(source, 'a'))).toMatchObject({
			ok: true
		});
		expect(await target.select().from(taxSelfUse)).toMatchObject([
			{ accountId: 'b', unitId, startDate: '2024-12-01' }
		]);
		expect(await target.select().from(taxYears)).toMatchObject([
			{ accountId: 'b', year: 2024, rentalShare: 80 }
		]);
		expect(await target.select().from(expenses)).toMatchObject([
			{ accountId: 'b', taxRentalShare: 75, maintenanceYears: 4, maintenanceEndYear: 2026 }
		]);
	});

	it('restores legacy appointment links, custom notices and personal bookings without rewriting them on expiry', async () => {
		const source = await testDatabase();
		const code = 'e5q52PcWNVRzkrHQ7w4tTGuKqcjnBiVEY4KhwN_-HTw';
		const personal = 'p'.repeat(43);
		const startsAt = '2026-07-14T11:00';
		await source.insert(appointments).values({
			id: 'offer',
			accountId: 'a',
			title: 'Wartung',
			bookingCode: code,
			noticeText: 'Bitte im Hof warten.'
		});
		await source.insert(appointmentSlots).values({
			id: 'slot',
			accountId: 'a',
			appointmentId: 'offer',
			startsAt,
			minutes: 30
		});
		await source.insert(appointmentBookings).values({
			id: 'guest',
			accountId: 'a',
			appointmentId: 'offer',
			slotId: 'slot',
			startsAt,
			firstName: 'Lena',
			lastName: 'Berg',
			phone: '01234',
			tokenHash: await hashToken(personal)
		});
		const exported = await collect(source, 'a');
		exported.schema = '0086_appointments';
		expect(await restoreExport(target, contextA, exported)).toMatchObject({ ok: true });

		// 11:30 in Berlin is 09:30 UTC in July. Even a fully booked slot runs to its end.
		const before = new Date('2026-07-14T09:29:59Z');
		const end = new Date('2026-07-14T09:30:00Z');
		for (const short of ['hgfdmq-9r4sup-awwkq9', 'hgfd-mq9r-4sup']) {
			expect(await resolveAppointmentCode(target, short, before)).toBe(code);
			expect(await resolveAppointmentCode(target, short, end)).toBeUndefined();
		}
		expect((await appointmentByCode(target, code, before))?.appointment.id).toBe('offer');
		expect(await appointmentByCode(target, code, end)).toBeUndefined();
		expect((await appointmentBookingByToken(target, personal, end))?.booking.id).toBe('guest');

		const again = await collect(target, 'a');
		for (const table of ['appointments', 'appointment_slots', 'appointment_bookings']) {
			expect(again.tables[table], table).toEqual(exported.tables[table]);
		}
		expect(await integrityProblems(target)).toEqual([]);
	});

	it('restores every row of the export, so exporting again gives the same rows', async () => {
		const source = demo.open();
		const exported = await collect(source, 'a');

		const result = await restoreExport(target, contextA, exported);
		expect(result).toMatchObject({ ok: true, documents: exported.tables.documents.length });

		const again = await collect(target, 'a');
		for (const table of restoredTables) {
			const name = getTableName(table);
			const rows = again.tables[name];
			const expected = exported.tables[name];
			if (table === auditLog) {
				// The restore's own entry is dated now, and the demo dates some entries later today.
				const own = rows.filter((row) => row.summary === 'Export eingespielt');
				expect(own).toMatchObject([{ action: 'import', userId: 'user-a' }]);
				expect(
					rows.filter((row) => row !== own[0]),
					name
				).toEqual(expected);
			} else {
				expect(rows, name).toEqual(expected);
			}
		}
		expect(await integrityProblems(target)).toEqual([]);
		expect(again.tables.accounts[0]).toMatchObject({
			name: 'Konto A',
			landlordName: 'Erika Muster',
			iban: 'DE02120300000000202051'
		});
	});

	it('moves the rows into another account and gives the owner’s rows to the restoring owner', async () => {
		const source = demo.open();
		const exported = await collect(source, 'a');
		const ownerRows = exported.tables.audit_log.filter((row) => row.userId === 'user-a');
		expect(ownerRows.length).toBeGreaterThan(0);

		expect(await restoreExport(target, contextB, exported)).toMatchObject({ ok: true });

		const again = await collect(target, 'b');
		expect(again.tables.properties.map((row) => row.id)).toEqual(
			exported.tables.properties.map((row) => row.id)
		);
		for (const [name, rows] of Object.entries(again.tables)) {
			for (const row of rows) if ('accountId' in row) expect(row.accountId, name).toBe('b');
		}
		expect(again.tables.audit_log.filter((row) => row.userId === 'user-b')).toHaveLength(
			ownerRows.length + 1
		);
		const [document] = again.tables.documents;
		expect(document.storageKey).toBe(storageKey('b', String(document.id)));
		expect(document.uploadedBy).toBe('user-b');
		// Users of the old account do not come along.
		expect(again.tables.users.map((row) => row.id)).toEqual(['user-b']);
	});

	it('refuses to replace a task in an account without properties or documents', async () => {
		const source = await testDatabase();
		await seedUnit(source, 'a');
		await target
			.insert(tasks)
			.values({ accountId: 'a', title: 'Alte Aufgabe', dueDate: '2025-01-01' });

		expect(await canRestore(target, 'a')).toBe(false);
		expect(await restoreExport(target, contextA, await collect(source, 'a'))).toEqual({
			ok: false,
			reason: 'not-empty'
		});
		expect(await target.select().from(tasks)).toMatchObject([{ title: 'Alte Aufgabe' }]);
		expect(await target.select().from(properties)).toEqual([]);
	});

	it('inserts a row a table refers to before the rows that refer to it', async () => {
		const source = demo.open();
		const leaseIds = (await source.select({ id: leases.id }).from(leases)).map((row) => row.id);
		await ensureCharges(source, 'a', leaseIds, '2025-03');
		const exported = await collect(source, 'a');
		const [first, second] = exported.tables.rent_charges;
		// The reversal comes first in the file, before the charge it reverses.
		const reversal = { ...second, reversesChargeId: first.id };
		exported.tables.rent_charges = [
			reversal,
			...exported.tables.rent_charges.filter((row) => row !== second)
		];
		expect(await restoreExport(target, contextB, exported)).toMatchObject({ ok: true });
		const again = await collect(target, 'b');
		expect(again.tables.rent_charges).toContainEqual(
			expect.objectContaining({ id: second.id, reversesChargeId: first.id })
		);
	});

	it('restores an export that lacks tables or columns, as an older one may', async () => {
		const source = demo.open();
		const exported = await collect(source, 'a');
		delete (exported.tables as Record<string, unknown>).tasks;
		// An export from before the Reparaturen has no links from expenses to tasks either.
		for (const row of exported.tables.expenses) delete row.taskId;
		delete (exported.tables as Record<string, unknown>).users;
		delete (exported.tables as Record<string, unknown>).memberships;
		for (const row of exported.tables.properties) {
			delete row.notes;
			delete row.cappingPercent;
		}
		delete exported.tables.accounts[0].landlordName;
		expect(await restoreExport(target, contextA, exported)).toMatchObject({ ok: true });
		const again = await collect(target, 'a');
		expect(again.tables.properties).toHaveLength(exported.tables.properties.length);
		expect(again.tables.properties.every((row) => row.cappingPercent === 20)).toBe(true);
		expect(again.tables.tasks).toEqual([]);
		// Without the old users, nothing is the owner's.
		expect(again.tables.audit_log.filter((row) => row.userId === 'user-a')).toHaveLength(1);

		const minimal = { format: 'mietkartei', version: 1, tables: { accounts: [{}] } };
		expect(await restoreExport(target, contextB, minimal)).toEqual({
			ok: true,
			rows: 0,
			documents: 0
		});
	});

	it('records its schema and upgrades an older export like the migrations did', async () => {
		const source = demo.open();
		const exported = await collect(source, 'a');
		expect(exported.schema).toBe(currentSchema);
		const rules = exported.tables.matching_rules.filter((rule) => rule.leaseId);
		expect(rules.length).toBeGreaterThan(0);
		const names = rules.map((rule) => rule.name);
		// Before 0064 a rule had no name; the migration named the rules of a lease after its unit.
		exported.schema = '0063_deleted_accounts';
		for (const rule of exported.tables.matching_rules) delete rule.name;
		expect(await restoreExport(target, contextA, exported)).toMatchObject({ ok: true });
		const again = await collect(target, 'a');
		const units = new Map(again.tables.units.map((unit) => [unit.id, unit.name]));
		const leases = new Map(again.tables.leases.map((lease) => [lease.id, lease.unitId]));
		for (const rule of again.tables.matching_rules.filter((row) => row.leaseId)) {
			expect(rule.name).toBe(`Miete ${String(units.get(leases.get(rule.leaseId)))}`);
		}
		expect(names).toHaveLength(rules.length);
	});

	it('keeps the names in the log of an export from before 0068, also of removed managers', async () => {
		const source = demo.open();
		const exported = await collect(source, 'a');
		exported.schema = '0067_tenant_portal';
		exported.tables.users.push({ id: 'old-manager', name: 'Mia Mitverwalterin', email: 'm@x.de' });
		const [first, second] = exported.tables.audit_log;
		first.userId = 'old-manager';
		second.userId = null;
		for (const entry of exported.tables.audit_log) delete entry.actorName;
		expect(await restoreExport(target, contextA, exported)).toMatchObject({ ok: true });
		const entries = new Map(
			(await collect(target, 'a')).tables.audit_log.map((entry) => [entry.id, entry])
		);
		// The manager does not exist here: the entry has no user any more, but keeps the name.
		expect(entries.get(first.id)).toMatchObject({ userId: null, actorName: 'Mia Mitverwalterin' });
		expect(entries.get(second.id)).toMatchObject({ userId: null, actorName: null });
		const owner = exported.tables.memberships.find((member) => member.role === 'owner')!;
		const own = exported.tables.audit_log.find((entry) => entry.userId === owner.userId)!;
		expect(entries.get(own.id)).toMatchObject({ userId: 'user-a', actorName: 'a@example.org' });
	});

	it('restores an export from before memberships, whose users carry account and role', async () => {
		const source = demo.open();
		const exported = await collect(source, 'a');
		exported.schema = '0069_foreign_keys_without_actions';
		for (const member of exported.tables.memberships) {
			const user = exported.tables.users.find((row) => row.id === member.userId)!;
			Object.assign(user, { accountId: member.accountId, role: member.role });
		}
		const ownerId = exported.tables.memberships.find((member) => member.role === 'owner')!.userId;
		delete (exported.tables as Record<string, unknown>).memberships;
		expect(await restoreExport(target, contextA, exported)).toMatchObject({ ok: true });
		const again = await collect(target, 'a');
		// The old owner became a membership again, so their log entries are the restoring owner's.
		const own = exported.tables.audit_log.filter((entry) => entry.userId === ownerId);
		expect(own.length).toBeGreaterThan(0);
		for (const entry of own) {
			expect(again.tables.audit_log.find((row) => row.id === entry.id)).toMatchObject({
				userId: 'user-a'
			});
		}
	});

	it('takes an export without a schema as one of November 2026', async () => {
		const source = demo.open();
		const exported = await collect(source, 'a');
		delete (exported as Partial<ExportData>).schema;
		expect(await restoreExport(target, contextA, exported)).toMatchObject({ ok: true });
		const again = await collect(target, 'a');
		// The rules kept their names: an upgrade only changes rows of the old shape.
		expect(again.tables.matching_rules).toEqual(exported.tables.matching_rules);
	});

	it('refuses an export of a newer version instead of dropping what it does not know', async () => {
		const source = demo.open();
		const exported = await collect(source, 'a');
		expect(await restoreExport(target, contextA, { ...exported, schema: '0999_future' })).toEqual({
			ok: false,
			reason: 'newer'
		});
		expect(await restoreExport(target, contextA, { ...exported, schema: 66 })).toEqual({
			ok: false,
			reason: 'newer'
		});

		exported.tables.properties[0].heatingSystem = 'Wärmepumpe';
		(exported.tables as Record<string, unknown[]>).solar_panels = [{ id: 'p1' }];
		(exported.tables as Record<string, unknown[]>).empty_future_table = [];
		expect(await restoreExport(target, contextA, exported)).toEqual({
			ok: false,
			reason: 'unknown',
			fields: ['properties.heatingSystem', 'solar_panels']
		});
		expect(await canRestore(target, 'a')).toBe(true);
	});

	it('refuses an account with properties or documents', async () => {
		const source = demo.open();
		const exported = await collect(source, 'a');
		await seedUnit(target, 'a');
		expect(await canRestore(target, 'a')).toBe(false);
		expect(await restoreExport(target, contextA, exported)).toEqual({
			ok: false,
			reason: 'not-empty'
		});
	});

	it('refuses what is not an export of this version', async () => {
		for (const data of [
			null,
			[],
			{ format: 'other', version: 1, tables: {} },
			{ format: 'mietkartei', version: 2, tables: { accounts: [{}] } },
			{ format: 'mietkartei', version: 1, tables: { accounts: [] } },
			{ format: 'mietkartei', version: 1, tables: 'keine' },
			{ format: 'mietkartei', version: 1, tables: { accounts: [{}], units: 'keine' } },
			{ format: 'mietkartei', version: 1, tables: { accounts: [{}], units: [1] } }
		]) {
			expect(await restoreExport(target, contextA, data)).toEqual({ ok: false, reason: 'invalid' });
		}
	});

	it('refuses references to rows outside the export, such as those of another account', async () => {
		const source = demo.open();
		const exported = await collect(source, 'a');
		const foreign = await seedUnit(target, 'b');
		const lease = exported.tables.leases[0];
		const cases: ((data: ExportData) => void)[] = [
			(data) =>
				data.tables.units.push({
					...data.tables.units[0],
					id: crypto.randomUUID(),
					propertyId: foreign.propertyId
				}),
			(data) => data.tables.lease_tenants.push({ leaseId: lease.id, tenantId: 'fremder-mieter' }),
			(data) => (data.tables.documents[0].id = '../b/fremdes-dokument')
		];
		for (const change of cases) {
			const data = structuredClone(exported);
			change(data);
			expect(await restoreExport(target, contextA, data)).toEqual({ ok: false, reason: 'invalid' });
		}
		expect(await target.select().from(properties).where(eq(properties.accountId, 'a'))).toEqual([]);
	});

	it('refuses more documents than an account may hold', async () => {
		const source = demo.open();
		const exported = await collect(source, 'a');
		exported.tables.documents[0].size = 2 * 1024 * 1024 * 1024;
		expect(await restoreExport(target, contextA, exported)).toEqual({
			ok: false,
			reason: 'quota',
			limits: ['Dokumente']
		});
	});

	it('refuses more rows than an account may hold, as the forms and the API would', async () => {
		const source = demo.open();
		const exported = await collect(source, 'a');
		const [property] = exported.tables.properties;
		exported.tables.properties = Array.from({ length: QUOTAS.properties.max + 1 }, () => ({
			...property,
			id: crypto.randomUUID()
		}));
		expect(await restoreExport(target, contextA, exported)).toEqual({
			ok: false,
			reason: 'quota',
			limits: ['Objekte']
		});
		expect(await canRestore(target, 'a')).toBe(true);
	});

	it('counts only the tables it restores against the quotas', async () => {
		const source = demo.open();
		const exported = await collect(source, 'a');
		exported.tables.invitations = Array.from({ length: QUOTAS.invitations.max + 1 }, () => ({
			id: crypto.randomUUID()
		}));
		expect(await restoreExport(target, contextA, exported)).toMatchObject({ ok: true });
	});

	it('refuses values the app would never write and names their fields', async () => {
		const source = demo.open();
		const exported = await collect(source, 'a');
		const { payments, leases, units } = exported.tables;
		exported.tables.properties[0].cappingPercent = 25;
		exported.tables.rent_changes[0].cappingPercent = 25;
		payments[0].amount = '12,50';
		payments[1].date = '31.12.2025';
		leases[0].startDate = '2025-02-30';
		units[0].kind = 'castle';
		units[0].name = 7;
		units[1].name = null;
		expect(await restoreExport(target, contextA, exported)).toEqual({
			ok: false,
			reason: 'malformed',
			fields: expect.arrayContaining([
				'payments.amount',
				'payments.date',
				'properties.cappingPercent',
				'rent_changes.cappingPercent',
				'leases.startDate',
				'units.kind',
				'units.name'
			])
		});
		expect(await canRestore(target, 'a')).toBe(true);
	});

	it('refuses inverted private-use dates and invalid § 82b spread combinations', async () => {
		const source = demo.open();
		const exported = await collect(source, 'a');
		const propertyId = exported.tables.properties[0].id;
		const unitId = exported.tables.units[0].id;
		exported.tables.tax_self_use = [
			{
				id: crypto.randomUUID(),
				accountId: 'a',
				unitId,
				startDate: '2025-06-01',
				endDate: '2025-05-01',
				createdAt: new Date().toISOString()
			}
		];
		exported.tables.expenses = [
			{
				id: crypto.randomUUID(),
				accountId: 'a',
				propertyId,
				unitId: null,
				date: '2025-03-01',
				amount: 5000,
				category: 'operating_costs',
				description: 'Ungültig verteilt',
				taxRentalShare: 0,
				maintenanceYears: 3,
				maintenanceEndYear: 2027,
				createdAt: new Date().toISOString()
			}
		];
		exported.tables.association_statements = [
			{
				id: crypto.randomUUID(),
				accountId: 'a',
				propertyId,
				periodStart: '2025-01-01',
				periodEnd: '2025-12-31',
				allocableCosts: 0,
				nonAllocableCosts: 0,
				reserveContribution: 0,
				reserveWithdrawal: 0,
				feesDue: 0,
				taxRentalShare: 100,
				maintenanceYears: 2,
				maintenanceEndYear: 2024,
				createdAt: new Date().toISOString()
			}
		];
		expect(await restoreExport(target, contextA, exported)).toEqual({
			ok: false,
			reason: 'malformed',
			fields: expect.arrayContaining([
				'tax_self_use.endDate',
				'expenses.maintenanceYears',
				'expenses.maintenanceEndYear',
				'association_statements.maintenanceYears',
				'association_statements.maintenanceEndYear'
			])
		});
	});

	it('leaves the account as it was when a row is refused', async () => {
		const source = demo.open();
		const exported = await collect(source, 'a');
		// Restoring into the same database: the ids exist already.
		expect(await restoreExport(source, contextB, exported)).toEqual({
			ok: false,
			reason: 'rejected'
		});
		expect(await source.select().from(properties).where(eq(properties.accountId, 'b'))).toEqual([]);
	});
});

describe('restoreDocument', () => {
	it('stores the file of a restored document once, with the recorded size', async () => {
		const source = demo.open();
		const { documentId } = demo;
		await restoreExport(target, contextB, await collect(source, 'a'));
		const storage = memoryStorage();
		const bytes = new Uint8Array([1, 2, 3]);

		expect(
			await restoreDocument(target, 'b', documentId, new Uint8Array([1]), { storage })
		).toEqual({ ok: false, reason: 'size' });
		expect(await restoreDocument(target, 'a', documentId, bytes, { storage })).toEqual({
			ok: false,
			reason: 'unknown'
		});
		expect(await restoreDocument(target, 'b', documentId, bytes, { storage })).toEqual({
			ok: true
		});
		expect(storage.files.get(storageKey('b', documentId))).toEqual(bytes);
		expect(await restoreDocument(target, 'b', documentId, bytes, { storage })).toEqual({
			ok: false,
			reason: 'exists'
		});
		const [row] = await target.select().from(documents).where(eq(documents.id, documentId));
		expect(row.storageKey).toBe(storageKey('b', documentId));
		// Non-PDF bytes are downgraded to application/octet-stream instead of trusting export.json.
		expect(row.mimeType).toBe('application/octet-stream');

		// Real PDF bytes keep application/pdf without modifying the document row.
		const [property] = await source.select({ id: properties.id }).from(properties).limit(1);
		const pdfBytes = new TextEncoder().encode('%PDF-1.4\nrestored');
		const valid = await storeDocument(
			source,
			contextA,
			{
				name: 'echt.pdf',
				mimeType: 'application/pdf',
				bytes: pdfBytes,
				links: { propertyId: property.id }
			},
			{ storage: memoryStorage() }
		);
		if (!valid.ok) throw new Error(valid.reason);
		const freshTarget = await testDatabase();
		const freshStorage = memoryStorage();
		expect(await restoreExport(freshTarget, contextB, await collect(source, 'a'))).toMatchObject({
			ok: true
		});
		expect(
			await restoreDocument(freshTarget, 'b', valid.id, pdfBytes, { storage: freshStorage })
		).toEqual({ ok: true });
		const [validRow] = await freshTarget.select().from(documents).where(eq(documents.id, valid.id));
		expect(validRow.mimeType).toBe('application/pdf');
	});

	it('rejects non-positive document sizes and malformed account fields in export.json', async () => {
		const source = demo.open();
		const exported = await collect(source, 'a');
		const negDocs = structuredClone(exported);
		negDocs.tables.documents[0].size = -500;
		expect(await restoreExport(target, contextB, negDocs)).toEqual({
			ok: false,
			reason: 'malformed',
			fields: ['documents.size']
		});
		const badAccount = structuredClone(exported);
		badAccount.tables.accounts[0].name = null;
		expect(await restoreExport(target, contextB, badAccount)).toEqual({
			ok: false,
			reason: 'malformed',
			fields: ['accounts.name']
		});
	});

	it('round-trips multiple sender profiles and upgrades older exports without sender_profiles', async () => {
		const source = await testDatabase();
		const { propertyId } = await seedUnit(source, 'a');
		const { createSenderProfile, assignPropertySenderProfile } = await import('./sender-profiles');
		const { landlordAddress } = await import('./accounts');
		const { senderProfiles } = await import('./db/schema');
		const def = await createSenderProfile(source, contextA, {
			landlordName: 'Erika Vermieter',
			street: 'Hauptstraße 1',
			postalCode: '10115',
			city: 'Berlin',
			isDefault: true
		});
		const alt = await createSenderProfile(source, contextA, {
			landlordName: 'Nordhaus GbR',
			street: 'Alsterweg 10',
			postalCode: '20095',
			city: 'Hamburg'
		});
		await assignPropertySenderProfile(source, contextA, propertyId, alt.id);

		const exported = await collect(source, 'a');
		expect(exported.tables.sender_profiles).toHaveLength(2);
		expect(await restoreExport(target, contextB, exported)).toMatchObject({ ok: true });
		expect(await integrityProblems(target)).toEqual([]);
		expect((await target.select().from(senderProfiles)).map((s) => s.id).sort()).toEqual(
			[def.id, alt.id].sort()
		);
		expect(await landlordAddress(target, 'b', propertyId)).toMatchObject({
			name: 'Nordhaus GbR',
			city: 'Hamburg',
			complete: true
		});

		// Restore an older 0119 export with legacy account sender fields only.
		const legacyTarget = await testDatabase();
		const legacy = structuredClone(exported);
		legacy.schema = '0119_inbound_email_inboxes';
		delete legacy.tables.sender_profiles;
		delete legacy.tables.properties[0].senderProfileId;
		expect(await restoreExport(legacyTarget, contextB, legacy)).toMatchObject({ ok: true });
		expect(await integrityProblems(legacyTarget)).toEqual([]);
		expect(await landlordAddress(legacyTarget, 'b', propertyId)).toMatchObject({
			name: 'Erika Vermieter',
			street: 'Hauptstraße 1',
			postalCode: '10115',
			city: 'Berlin',
			complete: true
		});
	});
});

describe('gunzipText', () => {
	const gzipped = (text: string) =>
		new Blob([new TextEncoder().encode(text)]).stream().pipeThrough(new CompressionStream('gzip'));

	it('unpacks the text, and refuses more than the limit', async () => {
		expect(await gunzipText(gzipped('{"a":1}'), 100)).toBe('{"a":1}');
		await expect(gunzipText(gzipped('x'.repeat(1000)), 100)).rejects.toThrow('too large');
	});
});
