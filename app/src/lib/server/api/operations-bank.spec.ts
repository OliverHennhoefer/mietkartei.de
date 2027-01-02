import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { toBase64 } from '../../encoding';
import { MAX_IMPORT_BYTES, MAX_IMPORT_ROWS } from '../../forms/bank';
import type { ApiCaller } from '../api-keys';
import { createBankAccount, deleteBankAccount, updateBankDetails } from '../bank/accounts';
import { createContraAccount } from '../bank/contra-accounts';
import type { PreviewRow } from '../bank/imports';
import { createRule } from '../bank/rules';
import type { Database } from '../db';
import {
	auditLog,
	bankAccounts,
	bankConnections,
	bankImports,
	bankTransactions,
	expenses,
	payments,
	properties
} from '../db/schema';
import {
	contextA,
	contextB,
	managerA,
	ownerA,
	seedLease,
	seedUnit,
	testDatabase
} from '../testing';
import { handleMessage, listTools } from './mcp';
import { operationByName } from './operations';
import { runOperation } from './request';

let db: Database;
const owner: ApiCaller = { user: ownerA, scope: 'manage', keyId: 'owner' };
const writer: ApiCaller = { ...owner, scope: 'write' };
const reader: ApiCaller = { ...owner, scope: 'read' };
const manager: ApiCaller = { ...owner, user: managerA, scope: 'write' };
const account = { name: 'Mietkonto', iban: 'DE02120300000000202051', holder: 'Erika' };
const bank = { ...account, bic: null };
const run = (
	name: string,
	input: Record<string, unknown> = {},
	caller = ['assign_bank_transaction', 'match_bank_transaction', 'undo_bank_transaction'].includes(
		name
	)
		? writer
		: owner
) => runOperation(db, caller, operationByName.get(name)!, input);

beforeEach(async () => {
	db = await testDatabase();
});

async function newBank(other = false) {
	const result = await createBankAccount(db, other ? contextB : contextA, bank);
	if (!result.ok) throw new Error(result.reason);
	return result.id;
}

async function newLease(other = false) {
	const id = other ? 'b' : 'a';
	const unit = await seedUnit(db, id);
	return seedLease(db, id, unit.unitId);
}

async function transaction(bankAccountId: string, amount: number, purpose = '') {
	const id = crypto.randomUUID();
	await db.insert(bankTransactions).values({
		id,
		accountId: 'a',
		bankAccountId,
		amount,
		purpose,
		bookingDate: '2026-10-01',
		fingerprint: id
	});
	return id;
}

describe('rent account assignments', () => {
	it('shows explicit and effective selections and restores the fallback when an override is cleared', async () => {
		const { propertyId, unitId } = await seedUnit(db, 'a');
		const leaseId = await seedLease(db, 'a', unitId);
		const read = () => run('get_lease_rent_account', { id: leaseId }, reader);
		expect(await read()).toMatchObject({
			paymentSource: { kind: 'none' },
			effectiveBankAccountId: null
		});
		const first = await newBank();
		expect(await read()).toMatchObject({
			selectedBankAccountId: null,
			paymentSource: { kind: 'single', bankId: first },
			recipient: { iban: bank.iban, paymentHolder: bank.holder }
		});
		const second = await createBankAccount(db, contextA, {
			...bank,
			name: 'Zweitkonto',
			iban: 'DE89370400440532013000'
		});
		if (!second.ok) throw new Error(second.reason);
		expect(await read()).toMatchObject({
			paymentSource: { kind: 'unassigned' },
			recipient: { iban: null }
		});
		const property = { id: propertyId, confirm: true };
		const lease = { id: leaseId, confirm: true };
		await run('set_property_rent_account', { ...property, bankAccountId: first });
		expect(await read()).toMatchObject({
			propertyId,
			selectedBankAccountId: null,
			effectiveBankAccountId: first,
			paymentSource: { kind: 'property' }
		});
		expect(
			await run('set_lease_rent_account', { ...lease, bankAccountId: second.id })
		).toMatchObject({
			selectedBankAccountId: second.id,
			propertyBankAccountId: first,
			effectiveBankAccountName: 'Zweitkonto',
			paymentSource: { kind: 'lease', bankId: second.id }
		});
		expect(await run('get_property_rent_account', { id: propertyId }, reader)).toMatchObject({
			selectedBankAccountId: first,
			effectiveBankAccountId: first
		});
		expect(await run('set_lease_rent_account', { ...lease, clear: true })).toMatchObject({
			selectedBankAccountId: null,
			effectiveBankAccountId: first
		});
		await run('set_property_rent_account', { ...property, clear: true });
		expect(await read()).toMatchObject({
			effectiveBankAccountId: null,
			propertyBankAccountId: null
		});
		const entries = await db.select().from(auditLog);
		expect(
			entries.filter((event) => event.summary.includes('Mietkonto') && event.action === 'update')
		).toHaveLength(4);
	});

	it('requires the owner management grant and a confirmed, unambiguous change in this account', async () => {
		const { propertyId, unitId } = await seedUnit(db, 'a');
		const leaseId = await seedLease(db, 'a', unitId);
		const foreign = await seedUnit(db, 'b');
		const foreignLease = await seedLease(db, 'b', foreign.unitId);
		const bankAccountId = await newBank();
		const foreignBank = await newBank(true);
		for (const [entity, id, other] of [
			['property', propertyId, foreign.propertyId],
			['lease', leaseId, foreignLease]
		]) {
			const get = 'get_' + entity + '_rent_account';
			const set = 'set_' + entity + '_rent_account';
			const input = { id, bankAccountId, confirm: true };
			expect(listTools(owner).find((tool) => tool.name === set)?.annotations.destructiveHint).toBe(
				true
			);
			expect(listTools(manager).map((tool) => tool.name)).not.toContain(get);
			await expect(run(get, { id }, manager)).rejects.toMatchObject({ status: 403 });
			for (const user of [reader, writer, manager])
				await expect(run(set, input, user)).rejects.toMatchObject({ status: 403 });
			await expect(run(set, { ...input, confirm: false })).rejects.toMatchObject({
				code: 'confirmation_required'
			});
			await expect(run(set, { id, confirm: true })).rejects.toMatchObject({ status: 400 });
			await expect(run(set, { ...input, clear: true })).rejects.toMatchObject({ status: 400 });
			await expect(run(set, { ...input, bankAccountId: foreignBank })).rejects.toMatchObject({
				status: 404
			});
			await expect(run(set, { ...input, id: other })).rejects.toMatchObject({ status: 404 });
			await expect(run(get, { id: other })).rejects.toMatchObject({ status: 404 });
			expect(await run(get, { id })).toMatchObject({ selectedBankAccountId: null });
		}
	});
});

describe('manual bank accounts', () => {
	it('lets only an owner create a valid account and change its holder or ledger number independently', async () => {
		expect(listTools(manager).map((t) => t.name)).not.toContain('list_bank_imports');
		expect(listTools(writer).map((t) => t.name)).not.toContain('import_bank_transactions');
		for (const user of [reader, writer, manager]) {
			await expect(run('create_bank_account', account, user)).rejects.toMatchObject({
				status: 403
			});
		}
		await expect(run('create_bank_account', { ...account, iban: 'invalid' })).rejects.toMatchObject(
			{ status: 400 }
		);
		const { id } = (await run('create_bank_account', { ...account, ledgerNumber: '1200' })) as {
			id: string;
		};
		await expect(run('create_bank_account', account)).rejects.toMatchObject({
			status: 409,
			code: 'duplicate'
		});
		await expect(run('update_bank_account', { id })).rejects.toMatchObject({ status: 400 });
		await expect(
			run('update_bank_account', { id, ledgerNumber: '1000', clearLedgerNumber: true })
		).rejects.toMatchObject({ status: 400 });
		await expect(
			run('update_bank_account', { id, iban: 'DE89370400440532013000' })
		).rejects.toMatchObject({ status: 400 });
		expect(
			listTools(owner).find((tool) => tool.name === 'update_bank_account')?.annotations
				.destructiveHint
		).toBe(true);
		expect(await run('update_bank_account', { id, holder: 'Anna' })).toEqual({ id, updated: true });
		expect(await run('list_bank_accounts')).toMatchObject([
			{ ...account, id, holder: 'Anna', ledgerNumber: '1200', bic: expect.any(String) }
		]);
		await run('update_bank_account', { id, clearLedgerNumber: true });
		expect(await run('list_bank_accounts')).toMatchObject([{ holder: 'Anna', ledgerNumber: null }]);
		await expect(run('delete_bank_account', { id, confirm: false })).rejects.toMatchObject({
			status: 400
		});
		expect(await run('delete_bank_account', { id, confirm: true })).toEqual({ id, deleted: true });
		expect(await run('list_bank_accounts')).toEqual([]);
		expect(await db.select().from(auditLog)).toMatchObject([
			{ action: 'create' },
			{ action: 'update' },
			{ action: 'update' },
			{ action: 'delete' }
		]);
	});

	it('leaves other accounts, assigned accounts and pending bank connections alone', async () => {
		const id = await newBank();
		const foreign = await newBank(true);
		const update = (id: string) => run('update_bank_account', { id, holder: 'Anna' });
		const remove = (id: string) => run('delete_bank_account', { id, confirm: true });
		await expect(update(foreign)).rejects.toMatchObject({ status: 404 });
		await expect(remove(foreign)).rejects.toMatchObject({ status: 404 });
		const { propertyId } = await seedUnit(db, 'a');
		await db.update(properties).set({ rentBankAccountId: id }).where(eq(properties.id, propertyId));
		await expect(remove(id)).rejects.toMatchObject({ code: 'assigned' });
		await db
			.update(properties)
			.set({ rentBankAccountId: null })
			.where(eq(properties.id, propertyId));
		await db.insert(bankConnections).values({
			accountId: 'a',
			bankAccountId: id,
			aspspName: 'Bank',
			aspspCountry: 'DE',
			state: 'pending'
		});
		await expect(update(id)).rejects.toMatchObject({ code: 'connected' });
		await expect(remove(id)).rejects.toMatchObject({ code: 'connected' });
		// If a connection starts after the API check the batch still rolls back.
		await expect(
			updateBankDetails(db, contextA, id, { holder: 'Anna' }, { manualOnly: true })
		).rejects.toThrow();
		await expect(deleteBankAccount(db, contextA, id, { manualOnly: true })).rejects.toThrow();
		expect(await db.select().from(bankAccounts)).toMatchObject([account, account]);
		expect(await db.select().from(bankConnections)).toMatchObject([{ state: 'pending' }]);
	});
});

describe('bank import', () => {
	const csv =
		'Datum;Name;Verwendungszweck;Betrag\n01.10.2026;Erika;Miete;850,00\n02.10.2026;Bank;Gebühren;-1,00';
	const file = (id: string, text = csv) => ({
		id,
		fileName: 'Oktober.csv',
		contentBase64: toBase64(new TextEncoder().encode(text))
	});

	it('reviews the whole file across MCP pages, then imports only the approved bookings', async () => {
		const id = await newBank();
		const input = file(id);
		const tools = listTools(owner).map((tool) => tool.name);
		expect(tools).toContain('import_bank_transactions');
		expect(tools).not.toContain('import_bank_transactions_file');
		const call = (name: string, args: Record<string, unknown>) =>
			handleMessage(db, owner, {
				jsonrpc: '2.0',
				id: 1,
				method: 'tools/call',
				params: { name, arguments: args }
			});
		const response = (await call('preview_bank_import', { ...input, limit: 1 })) as {
			result: { structuredContent: { previewVersion: string } };
		};
		const preview = response.result.structuredContent;
		expect(preview).toMatchObject({
			counts: { total: 2, new: 2 },
			more: true,
			rows: [{ row: { amount: 850_00 } }]
		});
		expect(JSON.stringify(preview)).not.toContain('fingerprint');
		const { previewVersion } = preview;
		expect(await run('preview_bank_import', { ...input, offset: 1, limit: 1 })).toMatchObject({
			previewVersion,
			more: false,
			rows: [{ row: { amount: -1_00 } }]
		});
		const approval = { ...input, previewVersion, confirm: true };
		const commit = (changes: Record<string, unknown>) =>
			run('import_bank_transactions', { ...approval, ...changes });
		await expect(commit({ previewVersion: undefined })).rejects.toMatchObject({ status: 400 });
		await expect(commit({ confirm: false })).rejects.toMatchObject({ status: 400 });
		await expect(commit({ fileName: 'other.csv' })).rejects.toMatchObject({
			code: 'stale_preview'
		});
		await expect(commit(file(id, csv.replace('-1,00', '-2,00')))).rejects.toMatchObject({
			code: 'stale_preview'
		});
		// A new automatic booking needs fresh approval even for an identical file.
		const leaseId = await newLease();
		await createRule(db, contextA, {
			name: 'Miete',
			leaseId,
			contraAccountId: null,
			direction: 'incoming',
			field: 'purpose',
			pattern: 'Miete',
			confirmed: true
		});
		await expect(commit({})).rejects.toMatchObject({ code: 'stale_preview' });
		expect(await run('list_bank_imports')).toEqual([]);
		expect(await db.select().from(bankTransactions)).toEqual([]);
		const updated = (await run('preview_bank_import', input)) as { previewVersion: string };
		expect(updated).toMatchObject({
			counts: { rules: 1 },
			rows: [
				{
					leaseId,
					status: 'rule',
					rentPeriod: null,
					parts: [{ amount: 850_00, contraAccountId: null }]
				},
				{ status: 'new' }
			]
		});
		const confirmed = { ...approval, previewVersion: updated.previewVersion };
		expect(await call('import_bank_transactions', confirmed)).toMatchObject({
			result: { structuredContent: { imported: 2, assigned: 1 } }
		});
		expect(await db.select().from(payments)).toMatchObject([{ leaseId, amount: 850_00 }]);
		await expect(commit(confirmed)).rejects.toMatchObject({ code: 'stale_preview' });
		const repeated = (await run('preview_bank_import', input)) as { previewVersion: string };
		expect(repeated).toMatchObject({ counts: { duplicates: 2 } });
		expect(await commit({ previewVersion: repeated.previewVersion })).toMatchObject({
			duplicates: 2,
			imported: 0,
			importId: null
		});
		expect(await db.select().from(auditLog).where(eq(auditLog.entity, 'bankImport'))).toHaveLength(
			1
		);
		expect(await run('list_bank_imports', { bankAccountId: id })).toMatchObject([
			{ bankAccountId: id, fileName: input.fileName, importedCount: 2, importedBy: ownerA.id }
		]);
	});

	it('shows the designated month and every rent posting before approving a changed split', async () => {
		const id = await newBank();
		const { propertyId, unitId } = await seedUnit(db, 'a');
		const leaseId = await seedLease(db, 'a', unitId);
		await createRule(db, contextA, {
			name: 'Miete',
			leaseId,
			contraAccountId: null,
			direction: 'incoming',
			field: 'purpose',
			pattern: 'Miete',
			confirmed: true
		});
		const text =
			'Datum;Name;Verwendungszweck;Betrag\n28.12.2025;Erika;Miete Januar 2026;800,00\n02.01.2025;Erika;Miete Dezember 2024;800,00';
		const input = file(id, text);
		const before = (await run('preview_bank_import', input)) as { previewVersion: string };
		expect(before).toMatchObject({
			rows: [
				{ leaseId, rentPeriod: '2026-01', parts: [{ amount: 800_00, contraAccountId: null }] },
				{ status: 'new', leaseId: null }
			]
		});
		const contra = await createContraAccount(db, contextA, {
			name: 'Nebenkosten',
			number: '4000',
			kind: 'operating_costs',
			propertyId,
			expenseCategory: null
		});
		if (!contra.ok) throw new Error(contra.reason);
		const commit = (previewVersion: string) =>
			run('import_bank_transactions', { ...input, previewVersion, confirm: true });
		await expect(commit(before.previewVersion)).rejects.toMatchObject({ code: 'stale_preview' });
		const after = (await run('preview_bank_import', input)) as {
			previewVersion: string;
			rows: PreviewRow[];
		};
		const parts = [
			{ amount: 600_00, contraAccountId: null },
			{ amount: 200_00, contraAccountId: contra.id }
		];
		expect(after.rows[0]).toMatchObject({ leaseId, rentPeriod: '2026-01', parts });
		// The second month predates the lease, so its rule was dropped during planning.
		expect(after.rows[1]).not.toHaveProperty('parts');
		expect(after.rows[1]).not.toHaveProperty('rentPeriod');
		expect(
			await runOperation(
				db,
				owner,
				operationByName.get('preview_bank_import_file')!,
				{ id },
				true,
				new File([text], input.fileName)
			)
		).toEqual(after);
		await commit(after.previewVersion);
		expect(await db.select().from(payments)).toMatchObject(
			parts.map((part) => ({ ...part, leaseId, rentPeriod: '2026-01' }))
		);
	});

	it('asks for unknown generic headers, validates mappings and keeps history scoped and paged', async () => {
		const id = await newBank();
		const input = file(id, 'Datum;Wert;Text\n01.10.2026;850,00;Miete');
		expect(await run('preview_bank_import', input)).toMatchObject({
			columns: ['Datum', 'Wert', 'Text'],
			mappingError: expect.any(String),
			previewVersion: null
		});
		await expect(
			run('import_bank_transactions', { ...input, previewVersion: 'invalid', confirm: true })
		).rejects.toMatchObject({ status: 400 });
		const mapped = { ...input, bookingDate: 'Datum', amount: 'Wert', purpose: 'Text' };
		await expect(
			run('preview_bank_import', { ...mapped, purpose: 'unknown' })
		).rejects.toMatchObject({ status: 400 });
		const preview = (await run('preview_bank_import', mapped)) as { previewVersion: string };
		expect(preview).toMatchObject({ rows: [{ row: { amount: 850_00, purpose: 'Miete' } }] });
		const approved = { ...mapped, previewVersion: preview.previewVersion, confirm: true };
		await expect(
			run('import_bank_transactions', { ...approved, purpose: undefined })
		).rejects.toMatchObject({ code: 'stale_preview' });
		const result = (await run('import_bank_transactions', approved)) as { importId: string };
		const other = await newBank(true);
		const earlier = {
			fileName: 'September.csv',
			rowCount: 2,
			importedCount: 1,
			duplicateCount: 1,
			createdAt: new Date(0)
		};
		await db.insert(bankImports).values([
			{ ...earlier, bankAccountId: id, accountId: 'a' },
			{ ...earlier, bankAccountId: other, accountId: 'b' }
		]);
		expect(await run('list_bank_imports', { limit: 1 })).toMatchObject([{ id: result.importId }]);
		expect(await run('list_bank_imports', { offset: 1 })).toMatchObject([
			{ fileName: earlier.fileName }
		]);
		expect(await run('list_bank_imports', { bankAccountId: other })).toEqual([]);
		await run('delete_bank_account', { id, confirm: true });
		expect(await run('list_bank_imports')).toEqual([]);
		expect(await db.select().from(bankTransactions)).toEqual([]);
	});

	it('checks owner, account, file size, row count and encoding before import', async () => {
		const id = await newBank();
		const input = file(id);
		await expect(run('list_bank_imports', {}, manager)).rejects.toMatchObject({ status: 403 });
		await expect(run('preview_bank_import', input, manager)).rejects.toMatchObject({ status: 403 });
		await expect(run('preview_bank_import', file(await newBank(true)))).rejects.toMatchObject({
			status: 404
		});
		await expect(
			run('import_bank_transactions', { ...input, confirm: true, previewVersion: 'x' }, reader)
		).rejects.toMatchObject({ status: 403 });
		await expect(
			run('preview_bank_import', { ...input, contentBase64: '%bad' })
		).rejects.toMatchObject({ status: 400 });
		await expect(run('preview_bank_import', file(id, 'not a CSV'))).rejects.toMatchObject({
			status: 400
		});
		await expect(
			run(
				'preview_bank_import',
				file(id, 'Datum;Betrag\n' + '01.10.2026;1,00\n'.repeat(MAX_IMPORT_ROWS + 1))
			)
		).rejects.toMatchObject({ status: 400 });
		const preview = (file: File) =>
			runOperation(db, owner, operationByName.get('preview_bank_import_file')!, { id }, true, file);
		await expect(preview(new File(['x'], ''))).rejects.toMatchObject({ status: 400 });
		await expect(preview(new File([], 'empty.csv'))).rejects.toMatchObject({ status: 400 });
		await expect(
			preview(new File([new Uint8Array(MAX_IMPORT_BYTES + 1)], 'big.csv'))
		).rejects.toMatchObject({ status: 413 });
	});
});

describe('bank transaction assignment', () => {
	it('splits the signed amount across two distinct leases with one explicit period or FIFO', async () => {
		const accountId = await newBank();
		const id = await transaction(accountId, 900_00, 'Miete Januar 2020');
		const leaseId = await newLease();
		const splitLeaseId = await newLease();
		const input = {
			id,
			leaseId,
			splitLeaseId,
			amount: 800_00,
			splitAmount: 100_00,
			rentPeriod: '2026-10'
		};
		const assign = (changes: Record<string, unknown>) =>
			run('assign_bank_transaction', { ...input, ...changes });
		for (const changes of [
			{ splitLeaseId: leaseId },
			{ splitLeaseId: undefined },
			{ amount: undefined },
			{ splitAmount: 99_99 },
			{ rentPeriod: '2026-13' },
			{ rentPeriod: '2020-01' },
			{ target: 'deposit', rentPeriod: undefined }
		]) {
			await expect(assign(changes)).rejects.toMatchObject({ status: 400 });
		}
		await expect(assign({ splitLeaseId: await newLease(true) })).rejects.toMatchObject({
			status: 404
		});
		expect(await db.select().from(payments)).toEqual([]);
		expect(await assign({})).toEqual({ id, status: 'matched' });
		const refund = await transaction(accountId, -900_00);
		await expect(assign({ id: refund })).rejects.toMatchObject({ status: 400 });
		await assign({ id: refund, rentPeriod: undefined });
		const fifo = await transaction(accountId, 100_00, 'Miete Januar 2020');
		await run('assign_bank_transaction', { id: fifo, leaseId, rentPeriod: 'fifo' });
		expect(await db.select().from(payments)).toMatchObject([
			{ bankTransactionId: id, leaseId, amount: 800_00, rentPeriod: '2026-10' },
			{ bankTransactionId: id, leaseId: splitLeaseId, amount: 100_00, rentPeriod: '2026-10' },
			{ bankTransactionId: refund, leaseId, amount: -800_00, rentPeriod: null },
			{ bankTransactionId: refund, leaseId: splitLeaseId, amount: -100_00, rentPeriod: null },
			{ bankTransactionId: fifo, leaseId, amount: 100_00, rentPeriod: null }
		]);
		await expect(
			run('delete_bank_account', { id: accountId, confirm: true })
		).rejects.toMatchObject({ code: 'in_use' });
	});

	it('never matches a manual expense twice, even when two open transactions compete for it', async () => {
		const accountId = await newBank();
		const first = await transaction(accountId, -210_00);
		const second = await transaction(accountId, -210_00);
		const entry = {
			accountId: 'a',
			date: '2026-09-29',
			amount: 210_00,
			category: 'operating_costs',
			description: 'Grundsteuer'
		} as const;
		await db.insert(expenses).values([
			{ ...entry, id: 'tax' },
			{ ...entry, id: 'wrong', amount: 1 },
			{ ...entry, id: 'foreign', accountId: 'b' }
		]);
		const match = (id: string, expenseId = 'tax') =>
			run('match_bank_transaction', { id, expenseId });
		await expect(match('absent')).rejects.toMatchObject({ status: 404 });
		await expect(match(first, 'foreign')).rejects.toMatchObject({ status: 404 });
		await expect(match(first, 'wrong')).rejects.toMatchObject({ status: 404 });
		const results = await Promise.allSettled([match(first), match(second)]);
		expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
		expect(results).toContainEqual(
			expect.objectContaining({
				status: 'rejected',
				reason: expect.objectContaining({ status: 404 })
			})
		);
		const [matched] = await db
			.select()
			.from(bankTransactions)
			.where(eq(bankTransactions.status, 'matched'));
		expect(
			await db.select().from(bankTransactions).where(eq(bankTransactions.status, 'unmatched'))
		).toHaveLength(1);
		expect(await db.select().from(expenses).where(eq(expenses.id, 'tax'))).toMatchObject([
			{ bankTransactionId: matched.id, date: matched.bookingDate, enteredByHand: true }
		]);
		await expect(match(matched.id)).rejects.toMatchObject({ status: 409 });
		await run('undo_bank_transaction', { id: matched.id });
		expect(await db.select().from(expenses).where(eq(expenses.id, 'tax'))).toMatchObject([
			{ bankTransactionId: null }
		]);
	});
});

describe('SEPA XML exports', () => {
	it('requires an owner export key and streams pain.001 / pain.008 XML', async () => {
		const exporter: ApiCaller = { ...owner, scope: 'export' };
		const managerExporter: ApiCaller = { ...owner, user: managerA, scope: 'export' };
		const created = await createBankAccount(db, contextA, bank);
		expect(created.ok).toBe(true);
		if (!created.ok) return;

		const ctInput = {
			bankAccountId: created.id,
			executionDate: '2027-01-05',
			batchBooking: false,
			transfers: [
				{
					creditorName: 'Max Müller',
					creditorIban: 'DE89370400440532013000',
					amountCents: 15000,
					purpose: 'BK-Guthaben 2026'
				}
			]
		};
		await expect(run('export_sepa_credit_transfers', ctInput, owner)).rejects.toMatchObject({
			status: 403
		});
		await expect(
			run('export_sepa_credit_transfers', ctInput, managerExporter)
		).rejects.toMatchObject({ status: 403 });
		await expect(
			run(
				'export_sepa_credit_transfers',
				{
					...ctInput,
					transfers: [{ ...ctInput.transfers[0], creditorIban: 'DE00' }]
				},
				exporter
			)
		).rejects.toMatchObject({ status: 400 });

		const ct = (await run('export_sepa_credit_transfers', ctInput, exporter)) as Response;
		expect(ct.headers.get('content-type')).toBe('application/xml; charset=utf-8');
		expect(await ct.text()).toContain('pain.001.001.09');

		const ddInput = {
			bankAccountId: created.id,
			collectionDate: '2027-01-05',
			creditorId: 'DE98ZZZ09999999999',
			sequenceType: 'RCUR',
			debits: [
				{
					debtorName: 'Max Müller',
					debtorIban: 'DE89370400440532013000',
					amountCents: 95000,
					mandateId: 'MK-001',
					mandateSignedDate: '2025-01-01',
					purpose: 'Miete Januar 2027'
				}
			]
		};
		await expect(run('export_sepa_direct_debits', ddInput, owner)).rejects.toMatchObject({
			status: 403
		});
		await expect(
			run('export_sepa_direct_debits', { ...ddInput, creditorId: 'INVALID' }, exporter)
		).rejects.toMatchObject({ status: 400 });

		const dd = (await run('export_sepa_direct_debits', ddInput, exporter)) as Response;
		expect(dd.headers.get('content-type')).toBe('application/xml; charset=utf-8');
		expect(await dd.text()).toContain('pain.008.001.08');
	});
});
