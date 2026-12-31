import { eq } from 'drizzle-orm';
import { unzipSync } from 'fflate';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { pdfText } from '../../../../e2e/pdf-text';
import type { ApiCaller } from '../api-keys';
import type { Database } from '../db';
import { accounts, auditLog, documents, tenants, units } from '../db/schema';
import {
	address,
	integrityProblems,
	memoryStorage,
	ownerA,
	seedLease,
	seedTenant,
	seedUnit,
	testDatabase
} from '../testing';
import { handleMessage, listTools } from './mcp';
import { operationByName } from './operations';
import { runOperation } from './request';

let db: Database;
let id: string;
let leaseId: string;
let tenantId: string;
let foreign: string;
let storage: ReturnType<typeof memoryStorage>;
vi.mock('#lib/server/storage/index.ts', async (original) => ({
	...(await original<typeof import('#lib/server/storage/index.ts')>()),
	getStorage: async () => storage
}));

const writer: ApiCaller = { user: ownerA, scope: 'write', keyId: 'w' };
const reader: ApiCaller = { ...writer, scope: 'read' };
const call = (name: string, args: Record<string, unknown> = {}, caller = writer) =>
	runOperation(db, caller, operationByName.get(name)!, { id, ...args }) as Promise<
		Record<string, unknown>
	>;
const tool = (name: string, args: Record<string, unknown>) =>
	handleMessage(db, writer, {
		jsonrpc: '2.0',
		id: 1,
		method: 'tools/call',
		params: { name, arguments: { id, ...args } }
	});
const file = (name: string, args: Record<string, unknown>) =>
	runOperation(db, reader, operationByName.get(name)!, { id, ...args }) as Promise<Response>;
const plan = {
	bank: 'Bank A',
	principal: 12000000,
	payment: 60001,
	annualRate: 3.25,
	disbursementDate: '2024-01-01',
	fixedUntilDate: '2034-01-01',
	leadMonths: 12
};
const draft = {
	subject: 'Ablesung {{Einheit}}',
	body: '{{Anrede}}\n\nBitte melden Sie die Zählerstände für {{Objekt}}.'
};

beforeEach(async () => {
	vi.useFakeTimers({ toFake: ['Date'] });
	vi.setSystemTime(new Date('2026-09-10T12:00:00Z'));
	db = await testDatabase();
	storage = memoryStorage();
	await db
		.update(accounts)
		.set({ ...address, landlordName: 'Vera Vermieterin' })
		.where(eq(accounts.id, 'a'));
	const unit = await seedUnit(db, 'a');
	id = unit.propertyId;
	tenantId = await seedTenant(db, 'a', { street: 'Weg 7', postalCode: '04109', city: 'Leipzig' });
	leaseId = await seedLease(db, 'a', unit.unitId, { tenantIds: [tenantId] });
	foreign = (await seedUnit(db, 'b')).propertyId;
});
afterEach(() => {
	vi.useRealTimers();
});

describe('financing', () => {
	it('keeps cent amounts and percentages and returns the same refinancing chain and balances as the page', async () => {
		expect(await call('list_loans', {}, reader)).toEqual({
			today: '2026-09-10',
			totals: null,
			loans: []
		});
		const first = (await call('create_loan', plan)).id;
		const next = {
			...plan,
			bank: 'Bank B',
			replacesLoanId: first,
			principal: 10000000,
			disbursementDate: '2026-01-01',
			fixedUntilDate: '2036-01-01'
		};
		const second = (await call('create_loan', next)).id;
		expect(await call('list_loans', {}, reader)).toMatchObject({
			totals: {
				principal: 12000000,
				currentPrincipal: 10000000,
				refinancingPrincipal: 10000000,
				remaining: expect.any(Number)
			},
			loans: [
				{ ...plan, id: first, status: 'refinanced', successorId: second, balance: null },
				{ ...next, id: second, status: 'active', atEnd: expect.any(Number) }
			]
		});
		expect(await tool('update_loan', { loanId: second, bank: 'Neue Bank' })).toMatchObject({
			result: { structuredContent: { ok: true, id: second } }
		});
		expect(await call('get_loan', { loanId: second }, reader)).toMatchObject({
			...next,
			bank: 'Neue Bank'
		});
		await call('update_loan', { loanId: second, settledDate: '2026-08-01' });
		expect(await call('get_loan', { loanId: second })).toMatchObject({
			status: 'settled',
			balance: 0
		});
		await call('update_loan', { loanId: second, clearSettlement: true, clearPredecessor: true });
		expect(await call('get_loan', { loanId: second })).toMatchObject({
			settledDate: null,
			replacesLoanId: null,
			status: 'active'
		});
		await call('update_loan', { loanId: second, replacesLoanId: first });
		expect(await call('delete_loan', { loanId: first })).toEqual({ ok: true, id: first });
		expect(await call('get_loan', { loanId: second })).toMatchObject({ replacesLoanId: null });
		await expect(call('get_loan', { loanId: first })).rejects.toMatchObject({ status: 404 });
		expect(await integrityProblems(db)).toEqual([]);
	});

	it('rejects invalid terms, stale ids, conflicting clear flags and cross-property changes', async () => {
		const loanId = (await call('create_loan', plan)).id;
		for (const invalid of [
			{ payment: 1 },
			{ principal: 2.5 },
			{ annualRate: 101 },
			{ fixedUntilDate: '2023-01-01' },
			{ leadMonths: 0 },
			{ replacesLoanId: loanId },
			{ replacesLoanId: 'unknown' },
			{ replacesLoanId: 'x', clearPredecessor: true },
			{ settledDate: '2026-01-01', clearSettlement: true }
		]) {
			await expect(call('update_loan', { loanId, ...invalid })).rejects.toMatchObject({
				status: 400
			});
		}
		const other = (await seedUnit(db, 'a')).propertyId;
		for (const name of ['get_loan', 'update_loan', 'delete_loan']) {
			await expect(call(name, { loanId, id: other })).rejects.toMatchObject({ status: 404 });
		}
		await expect(call('create_loan', { ...plan, id: foreign })).rejects.toMatchObject({
			status: 404
		});
		expect(await call('get_loan', { loanId })).toMatchObject(plan);
	});
});

describe('property correspondence', () => {
	it('creates, replaces and removes a reusable template only inside the account', async () => {
		const create = { ...draft, name: 'Ablesung' };
		const templateId = (await call('save_letter_template', create)).id;
		expect(await call('list_letter_templates', {}, reader)).toMatchObject({
			templates: [{ id: templateId, ...create }],
			placeholders: expect.arrayContaining(['Anrede', 'Datum'])
		});
		expect(
			await call('save_letter_template', { ...create, templateId, subject: 'Betreff' })
		).toEqual({ ok: true, id: templateId });
		await expect(
			call('save_letter_template', { ...create, templateId, body: '{{Passwort}}' })
		).rejects.toMatchObject({ status: 400 });
		await expect(call('delete_letter_template', { id: foreign, templateId })).rejects.toMatchObject(
			{ status: 404 }
		);
		expect(await call('list_letter_templates')).toMatchObject({
			templates: [{ subject: 'Betreff' }]
		});
		expect(await call('delete_letter_template', { templateId })).toEqual({ ok: true });
		await expect(call('delete_letter_template', { templateId })).rejects.toMatchObject({
			status: 404
		});
	});

	it('previews and files two personalized PDFs, then downloads the stored batch without storage keys', async () => {
		const [unit] = await db
			.insert(units)
			.values({ propertyId: id, accountId: 'a', name: 'OG', kind: 'apartment' })
			.returning();
		const second = await seedLease(db, 'a', unit.id, {
			tenantIds: [await seedTenant(db, 'a', { lastName: 'Maier' })]
		});
		const audience = await call('get_letter_audience', {}, reader);
		expect(audience).toMatchObject({
			complete: true,
			sender: ['Vera Vermieterin', 'Lindenstraße 4', '10115 Berlin']
		});
		const recipients = [];
		for (const current of [leaseId, second]) {
			const preview = await call('preview_property_letter', { leaseId: current, ...draft }, reader);
			expect(preview).toMatchObject({
				leaseId: current,
				version: expect.any(String),
				letter: { subject: expect.stringContaining('Ablesung') }
			});
			recipients.push({ leaseId: current, version: preview.version });
		}
		const pdf = await file('render_property_letter_pdf', { leaseId, ...draft });
		expect(pdf.headers.get('content-type')).toBe('application/pdf');
		const printed = await pdfText(await pdf.arrayBuffer());
		expect(printed).toContain('Mustermann');
		expect(printed).not.toContain('Maier');
		expect(storage.files.size).toBe(0);
		expect(await tool('file_property_letters', { ...draft, recipients })).toMatchObject({
			result: { structuredContent: { ok: true, id: expect.any(String) } }
		});
		const history = await call('list_letter_batches', {}, reader);
		expect(JSON.stringify(history)).not.toMatch(/storageKey|accountId/);
		expect(history).toMatchObject([
			{
				letters: expect.arrayContaining([
					expect.objectContaining({ leaseId }),
					expect.objectContaining({ leaseId: second })
				])
			}
		]);
		const rows = await db.select().from(documents);
		expect(rows).toHaveLength(2);
		const batchId = rows[0].letterBatchId;
		const zip = await file('download_letter_batch', { batchId });
		expect(zip.headers.get('content-type')).toBe('application/zip');
		expect(zip.headers.get('cache-control')).toBe('private, no-store');
		const letters = Object.values(unzipSync(new Uint8Array(await zip.arrayBuffer())));
		expect(letters).toHaveLength(2);
		expect(await Promise.all(letters.map(pdfText))).toContain(printed);
		await expect(file('download_letter_batch', { batchId: 'missing' })).rejects.toMatchObject({
			status: 404
		});
		await expect(file('download_letter_batch', { id: foreign, batchId })).rejects.toMatchObject({
			status: 404
		});
		expect(await db.select().from(auditLog).where(eq(auditLog.entity, 'document'))).toHaveLength(2);
		expect(await integrityProblems(db)).toEqual([]);
	});

	it('refuses mismatched, duplicate, stale and invalid recipients as a whole', async () => {
		const { version } = await call('preview_property_letter', { leaseId, ...draft });
		const recipient = { leaseId, version };
		for (const recipients of [
			[],
			[{}],
			[recipient, recipient],
			[{ leaseId: 'other', version }],
			[recipient, { leaseId: 'x', version: 'x' }]
		]) {
			await expect(call('file_property_letters', { ...draft, recipients })).rejects.toMatchObject({
				status: 400
			});
		}
		await expect(call('get_letter_audience', { id: foreign })).rejects.toMatchObject({
			status: 404
		});
		await expect(
			call('preview_property_letter', { leaseId: 'other', ...draft })
		).rejects.toMatchObject({ status: 404 });
		await expect(
			call('preview_property_letter', { leaseId, ...draft, body: '{{unknown}}' })
		).rejects.toMatchObject({ status: 400 });
		await db.update(tenants).set({ street: 'Neu 10' }).where(eq(tenants.id, tenantId));
		await expect(
			call('file_property_letters', { ...draft, recipients: [recipient] })
		).rejects.toMatchObject({ status: 400 });
		expect(storage.files.size).toBe(0);
		expect(await call('list_letter_batches')).toEqual([]);
	});
	it('requires normal write access and excludes binary operations from MCP', async () => {
		for (const name of [
			'create_loan',
			'update_loan',
			'delete_loan',
			'save_letter_template',
			'delete_letter_template',
			'file_property_letters'
		]) {
			for (const caller of [
				reader,
				{ ...writer, scope: 'finance' as const },
				{ ...writer, scope: 'capture' as const },
				{ ...writer, user: { ...ownerA, role: 'viewer' as const } }
			]) {
				await expect(call(name, {}, caller)).rejects.toMatchObject({ status: 403 });
			}
			if (name.startsWith('delete') || name === 'save_letter_template' || name === 'update_loan')
				expect(listTools(writer).find((t) => t.name === name)?.annotations.destructiveHint).toBe(
					true
				);
		}
		expect(
			listTools(reader).some((t) =>
				['render_property_letter_pdf', 'download_letter_batch'].includes(t.name)
			)
		).toBe(false);
	});
});
