import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { pdfText } from '../../../../e2e/pdf-text';
import type { ApiCaller } from '../api-keys';
import type { Database } from '../db';
import { auditLog, bankAccounts, paymentReminders, tenants } from '../db/schema';
import { createSettlement, getSettlement, updateSettlementText } from '../deposit-settlements';
import { addDepositMovement } from '../deposits';
import { saveLeaseLetterText, staleLetter } from '../lease-letter-text';
import { createReminder } from '../reminders';
import { demandComparativeIncrease } from '../rent-adjustments';
import { listRentChanges } from '../rents';
import { contextA, ownerA, seedLease, seedTenant, seedUnit, testDatabase } from '../testing';
import { runChatTool } from '../assistant/tools';
import { letterTextEndpoints } from '../letter-endpoints';
import { handleMessage, listTools } from './mcp';
import { operationByName } from './operations';
import { runOperation } from './request';

let db: Database;
let id: string;
let tenantId: string;
const reader: ApiCaller = { user: ownerA, scope: 'read', keyId: 'read' };
const writer: ApiCaller = { ...reader, scope: 'write' };
const call = (name: string, input: Record<string, unknown>, caller = reader) =>
	runOperation(db, caller, operationByName.get(name)!, input);
const tool = (name: string, args: Record<string, unknown>, caller = reader) =>
	handleMessage(db, caller, {
		jsonrpc: '2.0',
		id: 1,
		method: 'tools/call',
		params: { name, arguments: args }
	});
const read = (input: Record<string, unknown>) =>
	call('get_lease_letter', input) as Promise<{
		text: string;
		version: string;
		table: unknown;
		subject: string;
	}>;
const text = 'Sehr geehrte Frau Mustermann,\n\nbitte prüfen Sie die Übersicht.\n\nHerzlichen Dank!';

beforeEach(async () => {
	vi.useFakeTimers({ toFake: ['Date'] });
	vi.setSystemTime(new Date('2026-10-25T10:00:00Z'));
	db = await testDatabase();
	tenantId = await seedTenant(db, 'a');
	id = await seedLease(db, 'a', (await seedUnit(db, 'a')).unitId, { tenantIds: [tenantId] });
});

afterEach(() => {
	vi.useRealTimers();
});

async function reminder() {
	await db.insert(bankAccounts).values({
		id: 'bank',
		accountId: 'a',
		iban: 'DE02120300000000202051',
		name: 'Bank',
		holder: 'Erika Muster'
	});
	const created = await createReminder(db, contextA, id, {
		level: 1,
		date: '2025-03-10',
		paymentDeadline: '2025-03-24'
	});
	if (!created?.ok) throw new Error('test setup');
	return { id, kind: 'reminder', letterId: created.id };
}

async function rent() {
	const created = await demandComparativeIncrease(db, contextA, id, {
		deliveredOn: '2026-03-10',
		baseRent: 72000,
		comparativeRent: 1150,
		cappingPercent: 20,
		comparisonSource: 'rent_index',
		comparisonDetails: 'Mietspiegel 2026, Feld C2'
	});
	if (!created?.ok) throw new Error('test setup');
	return { id, kind: 'rent_change', letterId: created.id };
}

async function settlement() {
	const leaseId = await seedLease(db, 'a', (await seedUnit(db, 'a')).unitId, {
		tenantIds: [tenantId],
		endDate: '2025-12-31'
	});
	await addDepositMovement(db, contextA, {
		leaseId,
		date: '2025-01-02',
		kind: 'received',
		amount: 180000
	});
	const created = await createSettlement(db, contextA, leaseId, {
		date: '2026-02-15',
		interest: 1200,
		deductions: [],
		offsetArrears: false
	});
	if (!created?.ok) throw new Error('test setup');
	return { id: leaseId, kind: 'deposit_settlement', letterId: created.id };
}

describe('stored lease letters', () => {
	it('lists only existing letters of the requested lease, without bodies or internal payment fields', async () => {
		expect(await call('list_lease_letters', { id })).toEqual([]);
		const first = await reminder();
		vi.advanceTimersByTime(60000);
		const second = await rent();
		const elsewhere = await settlement();
		const history = await call('list_lease_letters', { id });
		expect(history).toMatchObject([
			{ ...second, reason: 'comparative', validFrom: '2026-06-01' },
			{ ...first, date: '2025-03-10', level: 1 }
		]);
		expect(JSON.stringify(history)).not.toMatch(
			/letterText|letterTable|accountId|paymentIban|DE02|Mustermann/
		);
		expect(await call('list_lease_letters', { id: elsewhere.id })).toMatchObject([
			{ ...elsewhere, date: '2026-02-15' }
		]);
		expect(await tool('list_lease_letters', { id })).toMatchObject({
			result: { structuredContent: { items: history } }
		});
	});

	it('offers an explicit write and keeps the PDF out of the MCP tools', async () => {
		expect(listTools(reader).map((t) => t.name)).toEqual(
			expect.arrayContaining(['get_lease_letter', 'list_lease_letters'])
		);
		expect(listTools(reader).some((t) => t.name === 'update_lease_letter')).toBe(false);
		expect(listTools(writer).find((t) => t.name === 'update_lease_letter')).toMatchObject({
			annotations: { readOnlyHint: false, destructiveHint: true }
		});
		expect(listTools(writer).some((t) => t.name === 'download_lease_letter_pdf')).toBe(false);
		await expect(call('update_lease_letter', {})).rejects.toMatchObject({ status: 403 });
	});

	const letters = [
		['reminder', reminder],
		['rent change', rent],
		['settlement', settlement]
	] as const;

	it('rejects a change between the last service read and the write batch without auditing it', async () => {
		const key = await reminder();
		const [row] = await db.select().from(paymentReminders);
		await db
			.update(paymentReminders)
			.set({ letterText: text })
			.where(eq(paymentReminders.id, row.id));
		const result = await saveLeaseLetterText(
			db,
			contextA,
			paymentReminders,
			row,
			['Guten Tag', 'Bitte prüfen Sie die Tabelle.'],
			'Conflicting edit',
			row.letterText
		);
		expect(result).toBe(staleLetter);
		expect((await read(key)).text).toBe(text);
		expect(
			await db.select().from(auditLog).where(eq(auditLog.summary, 'Conflicting edit'))
		).toHaveLength(0);
	});

	it.each(letters)(
		'accepts just one concurrent edit of the same %s version',
		async (_name, create) => {
			const key = await create();
			const { version } = await read(key);
			const edits = [text + ' A', text + ' B'];
			const results = await Promise.allSettled(
				edits.map((text) => call('update_lease_letter', { ...key, version, text }, writer))
			);
			expect(results).toEqual(
				expect.arrayContaining([
					{ status: 'fulfilled', value: { ok: true, ...key } },
					{
						status: 'rejected',
						reason: expect.objectContaining({ status: 409, code: 'letter_changed' })
					}
				])
			);
			expect((await read(key)).text).toBe(
				edits[results.findIndex((r) => r.status === 'fulfilled')]
			);
			const audits = await db.select().from(auditLog).where(eq(auditLog.action, 'update'));
			expect(
				audits.filter((row) => row.entityId === key.id && row.summary.includes('Text'))
			).toHaveLength(1);
		}
	);

	it.each(letters)(
		'shows and edits the %s, keeps the fixed table and can restore saved wording',
		async (_name, create) => {
			const key = await create();
			const before = await read(key);
			expect(before).toMatchObject({
				...key,
				recipient: expect.arrayContaining([expect.stringContaining('Mustermann')]),
				table: { rows: expect.any(Array) },
				tableAfterParagraph: key.kind === 'rent_change' ? 5 : 2,
				version: expect.any(String),
				pdfPath: `/api/v1/leases/${key.id}/letters/${key.kind}/${key.letterId}/pdf`
			});
			expect(JSON.stringify(before)).not.toMatch(
				/paymentIban|paymentHolder|giroCode|payload|landlord|accountId/
			);
			expect(await tool('get_lease_letter', key)).toMatchObject({
				result: { structuredContent: before }
			});
			const edit = { ...key, version: before.version, text: text.replaceAll('\n', '\r\n') };
			expect(await tool('update_lease_letter', edit, writer)).toMatchObject({
				result: { structuredContent: { ok: true, ...key } }
			});
			const after = await read(key);
			expect(after).toMatchObject({ text, table: before.table, subject: before.subject });
			expect(after.version).not.toBe(before.version);
			await expect(call('update_lease_letter', edit, writer)).rejects.toMatchObject({
				status: 409,
				code: 'letter_changed'
			});
			const pdf = (await call('download_lease_letter_pdf', key)) as Response;
			expect(pdf.headers.get('content-type')).toBe('application/pdf');
			expect(pdf.headers.get('cache-control')).toBe('private, no-store');
			expect(pdf.headers.get('content-disposition')).toContain('.pdf');
			const printed = await pdfText(await pdf.arrayBuffer());
			expect(printed).toContain('Herzlichen Dank!');
			expect(printed).toContain('Mustermann');
			expect(
				await call(
					'update_lease_letter',
					{ ...key, version: after.version, text: before.text },
					writer
				)
			).toMatchObject({ ok: true });
			expect(await read(key)).toEqual(before);
			const audits = await db.select().from(auditLog).where(eq(auditLog.action, 'update'));
			expect(
				audits.filter((row) => row.entityId === key.id && row.summary.includes('Text'))
			).toHaveLength(2);
			expect(JSON.stringify(audits)).not.toContain('Herzlichen Dank!');
		}
	);

	it('refuses another account, the wrong lease, a non-letter, a replaced settlement and unknown kinds', async () => {
		const key = await reminder();
		const other = await seedLease(db, 'b', (await seedUnit(db, 'b')).unitId);
		await expect(call('list_lease_letters', { id: other })).rejects.toMatchObject({ status: 404 });
		const initial = (await listRentChanges(db, 'a', id))[0];
		const deposit = await settlement();
		for (const invalid of [
			{ ...key, id: other },
			{ ...key, id: deposit.id },
			{ id, kind: 'rent_change', letterId: initial.id },
			{ ...deposit, letterId: 'old' }
		]) {
			for (const name of ['get_lease_letter', 'download_lease_letter_pdf'])
				await expect(call(name, invalid)).rejects.toMatchObject({ status: 404 });
			await expect(
				call('update_lease_letter', { ...invalid, version: 'old', text }, writer)
			).rejects.toMatchObject({ status: 404 });
		}
		expect(await updateSettlementText(db, contextA, deposit.id, ['a', 'b'], 'old')).toBeUndefined();
		expect((await getSettlement(db, 'a', deposit.id))?.letterText).not.toBe('a\n\nb');
		await expect(read({ ...key, kind: 'unsupported' })).rejects.toMatchObject({ status: 400 });
	});

	it('requires the current preview and the same paragraph limits as the web sheet', async () => {
		const key = await reminder();
		const before = await read(key);
		for (const bad of [
			{},
			{ version: before.version, text: 'Ein Absatz' },
			{ version: before.version, text: 'A\n\n' + 'x'.repeat(4001) },
			{ version: before.version, text: Array(31).fill('X').join('\n\n') },
			{ text },
			{ version: before.version, text, table: [] }
		]) {
			await expect(call('update_lease_letter', { ...key, ...bad }, writer)).rejects.toMatchObject({
				status: 400
			});
		}
		expect(await read(key)).toEqual(before);
		await db.update(tenants).set({ lastName: 'Schmidt' }).where(eq(tenants.id, tenantId));
		await expect(
			call('update_lease_letter', { ...key, version: before.version, text }, writer)
		).rejects.toMatchObject({ status: 409 });
		expect((await read(key)).text).toBe(before.text);
	});

	it('pages long letters safely in chat without leaking version on a truncated preview', async () => {
		const key = await reminder();
		const before = await read(key);
		const paragraphs = Array.from({ length: 20 }, (_, i) => `Absatz ${i + 1}: ` + 'x'.repeat(3500));
		const longText = paragraphs.join('\n\n');
		await call('update_lease_letter', { ...key, version: before.version, text: longText }, writer);

		// Without paging, the 40k chat limit truncates inside text before version is serialized.
		const chatTruncated = await runChatTool(
			db,
			reader,
			{ name: 'get_lease_letter', input: key },
			{ origin: 'http://localhost', mayPropose: false }
		);
		expect(chatTruncated.output).toContain('Ergebnis gekürzt');
		expect(chatTruncated.output).not.toContain('"version"');

		// Paging in slices fits within the chat limit and returns version on the final page.
		const slices: string[] = [];
		let finalVersion: string | undefined;
		for (const fromParagraph of [1, 9, 17]) {
			const page = await runChatTool(
				db,
				reader,
				{ name: 'get_lease_letter', input: { ...key, fromParagraph, maxParagraphs: 8 } },
				{ origin: 'http://localhost', mayPropose: false }
			);
			const parsed = JSON.parse(page.output) as {
				text: string;
				hasMore: boolean;
				totalParagraphs: number;
				version?: string;
			};
			expect(parsed.totalParagraphs).toBe(20);
			slices.push(parsed.text);
			if (fromParagraph < 17) {
				expect(parsed.hasMore).toBe(true);
				expect(parsed.version).toBeUndefined();
			} else {
				expect(parsed.hasMore).toBe(false);
				expect(parsed.version).toBeTypeOf('string');
				finalVersion = parsed.version;
			}
		}
		expect(slices.join('\n\n')).toBe(longText);
		await expect(call('get_lease_letter', { ...key, fromParagraph: 21 })).rejects.toMatchObject({
			status: 400
		});
		expect(
			await call('update_lease_letter', { ...key, version: finalVersion, text }, writer)
		).toMatchObject({ ok: true });
	});

	it('returns undefined (404) when a letter is deleted mid-flight and 409 from web PUT on conflict', async () => {
		await reminder();
		const [row] = await db.select().from(paymentReminders);
		await db.delete(paymentReminders).where(eq(paymentReminders.id, row.id));
		const deleted = await saveLeaseLetterText(
			db,
			contextA,
			paymentReminders,
			row,
			['Guten Tag', 'Bitte prüfen Sie die Tabelle.'],
			'Deleted edit',
			row.letterText
		);
		expect(deleted).toBeUndefined();
		expect(
			await db.select().from(auditLog).where(eq(auditLog.summary, 'Deleted edit'))
		).toHaveLength(0);

		const { PUT } = letterTextEndpoints(
			'Nicht gefunden',
			async () => undefined,
			async () => staleLetter
		);
		const url = new URL('http://localhost/text');
		await expect(
			PUT({
				locals: { db, user: ownerA },
				params: {},
				url,
				request: new Request(url, {
					method: 'PUT',
					headers: { origin: url.origin, 'content-type': 'application/json' },
					body: JSON.stringify({ paragraphs: ['A', 'B'] })
				})
			} as never)
		).rejects.toMatchObject({ status: 409 });
	});
});
