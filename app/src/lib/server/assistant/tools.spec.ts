import { beforeEach, describe, expect, it, vi } from 'vitest';
import { operations, permits } from '../api/operations';
import type { Database } from '../db';
import { assistantActions, contraAccounts, tasks } from '../db/schema';
import { managerA, ownerA, testDatabase } from '../testing';
import {
	ACTION_LIFETIME_MS,
	actionLabelFor,
	chatCaller,
	chatTools,
	decideAction,
	decideActions,
	MAX_PENDING_ACTIONS,
	RESULT_MAX,
	serializeResult,
	isParallelSafeCall,
	runChatTool,
	searchTools,
	toolStatusLabel,
	writeToolLabels
} from './tools';

let db: Database;
const origin = 'http://localhost';

beforeEach(async () => {
	db = await testDatabase();
});

async function propose(user = ownerA, title = 'Rauchmelder prüfen') {
	return runChatTool(
		db,
		chatCaller(user, 'write'),
		{ name: 'call_tool', input: { name: 'create_task', arguments: JSON.stringify({ title }) } },
		{ origin, mayPropose: true }
	);
}

describe('chat tools', () => {
	it('provides an authoritative label for every chat-callable write operation', () => {
		const writeOps = operations.filter(
			(operation) => !operation.readOnly && !operation.restOnly && !operation.mcpOnly
		);
		expect(writeOps.length).toBeGreaterThan(0);
		for (const operation of writeOps) {
			expect(actionLabelFor(operation.name)).toBeTruthy();
		}
		expect(actionLabelFor('delete_lease_persons')).toBe('Löschen (delete_lease_persons)');
	});

	it('finds each available write by its German confirmation label', () => {
		const writer = chatCaller(ownerA, 'write');
		for (const op of operations) {
			const label = writeToolLabels[op.name];
			if (!label || op.readOnly || op.restOnly || op.mcpOnly || !permits(writer, op)) continue;
			expect(
				searchTools(writer, label).map((tool) => tool.name),
				label
			).toContain(op.name);
		}
	});

	it('distinguishes deleting a rent change from recording one or deleting the lease', () => {
		const writer = chatCaller(ownerA, 'write');
		const first = (query: string) => searchTools(writer, query)[0]?.name;
		expect(first('Mietänderung löschen')).toBe('delete_rent_change');
		expect(first('Bitte die Mietaenderung loeschen')).toBe('delete_rent_change');
		expect(first('Mietvertrag löschen')).toBe('delete_lease');
		expect(first('Mietänderung')).toBe('record_rent_change');
	});

	it('omits search_tools and call_tool in read mode and includes them in write mode', () => {
		const readNames = chatTools('read').map((tool) => tool.name);
		expect(readNames).not.toContain('search_tools');
		expect(readNames).not.toContain('call_tool');
		const writeTools = chatTools('write');
		expect(writeTools.map((tool) => tool.name)).toContain('search_tools');
		expect(writeTools.at(-1)!.name).toBe('call_tool');
		expect(writeTools.at(-1)!.description).toContain('confirm or discard');
	});

	it('finds write operations only for a writer (with umlauts and German labels), and reads for a reader', () => {
		const writer = chatCaller(ownerA, 'write');
		const write = searchTools(writer, 'create task');
		expect(write[0]).toMatchObject({ name: 'create_task', changesData: true });
		// Write-mode search skips native read tools so all slots go to write tools.
		expect(write.every((tool) => tool.changesData)).toBe(true);
		expect(searchTools(writer, 'Zaehlerstand erfassen')[0]?.name).toBe('record_meter_reading');
		expect(searchTools(writer, 'Zahlung verbuchen')[0]?.name).toBe('record_payment');
		for (const query of [
			'Umlageschlüssel anpassen',
			'Umlageschlüssel ändern',
			'Umlageschluessel bearbeiten'
		]) {
			expect(searchTools(writer, query)[0].name).toBe('update_allocation_key');
		}
		expect(searchTools(writer, 'Bankregel anpassen')[0].name).toBe('update_bank_rule');
		expect(searchTools(writer, 'Regel für Bankumsätze ändern')[0].name).toBe('update_bank_rule');
		expect(searchTools(writer, 'Zuordnungsregel bestätigen')[0].name).toBe('confirm_bank_rule');
		expect(searchTools(writer, 'Miete anpassen')[0].name).toBe('record_rent_change');
		expect(searchTools(writer, 'Indexmiete anpassen')[0].name).toBe('propose_index_rent_change');
		expect(searchTools(writer, 'Umlageschlüssel anlegen')[0].name).toBe('create_allocation_key');
		expect(searchTools(writer, 'Anteile Umlageschlüssel festlegen')[0].name).toBe(
			'set_allocation_key_shares'
		);
		expect(searchTools(writer, 'Mieterportal Link erstellen')[0].name).toBe(
			'create_tenant_portal_link'
		);
		expect(searchTools(chatCaller(ownerA, 'read'), 'create task')).not.toContainEqual(
			expect.objectContaining({ name: 'create_task' })
		);
		expect(searchTools(chatCaller(ownerA, 'read'), 'xyzzy')).toEqual([]);
	});

	it('finds the evaluations by the words of the question, German compounds included', () => {
		const reader = chatCaller(ownerA, 'read');
		const names = (query: string) => searchTools(reader, query).map((tool) => tool.name);
		expect(names('unprofitabelster Mieter')[0]).toBe('get_lease_profitability');
		expect(names('least profitable tenant')).toContain('get_lease_profitability');
		expect(names('Rendite Cashflow')).toContain('get_returns');
		expect(names('Prognose')).toContain('get_forecast');
		expect(names('Betriebskostenspiegel Mieterbund')).toContain('get_cost_benchmark');
		expect(names('Mieterhöhung möglich')).toContain('get_rent_increase_options');
	});

	it('finds appointment tools in German and creates a schedule only after confirmation', async () => {
		const writer = chatCaller(ownerA, 'write');
		const reader = chatCaller(ownerA, 'read');
		expect(searchTools(writer, 'Terminvergabe anlegen')[0].name).toBe('create_appointment');
		expect(searchTools(writer, 'Zeitfenster hinzufügen')[0].name).toBe('add_appointment_slots');
		expect(chatTools('read').map((tool) => tool.name)).toEqual(
			expect.arrayContaining(['list_appointments', 'get_appointment'])
		);
		const input = { name: 'create_appointment', arguments: JSON.stringify({ title: 'Wartung' }) };
		const proposed = await runChatTool(
			db,
			writer,
			{ name: 'call_tool', input },
			{ origin, mayPropose: true }
		);
		expect(proposed.pending?.actionLabel).toBe('Terminvergabe anlegen');
		const list = async () => {
			const read = await runChatTool(
				db,
				reader,
				{ name: 'list_appointments', input: {} },
				{ origin, mayPropose: false }
			);
			return JSON.parse(read.output);
		};
		expect(await list()).toEqual([]);
		expect(await decideAction(db, writer, proposed.pending!.id, true, origin)).toMatchObject({
			ok: true
		});
		expect(await list()).toMatchObject([{ title: 'Wartung', slotCount: 0 }]);
	});

	it('offers every reading tool on its own, with an input schema every provider takes', async () => {
		const tools = chatTools('read', 'owner');
		const profitability = tools.find((tool) => tool.name === 'get_lease_profitability')!;
		expect(profitability.parameters).toMatchObject({
			type: 'object',
			properties: { year: { type: 'integer' }, propertyId: { type: 'string' } }
		});
		expect(profitability.parameters).not.toHaveProperty('additionalProperties');
		expect(profitability.parameters).not.toHaveProperty('required');
		expect(tools.find((tool) => tool.name === 'get_lease')!.parameters).toMatchObject({
			required: ['id']
		});
		expect(JSON.stringify(tools)).not.toContain('"format"');
		expect(JSON.stringify(tools)).not.toContain('"maxLength"');
		expect(tools.map((tool) => tool.name)).not.toContain('create_task');
		expect(tools.map((tool) => tool.name)).toContain('list_bank_accounts');
		expect(tools.map((tool) => tool.name)).toContain('list_meter_readings');
		expect(tools.map((tool) => tool.name)).toContain('list_audit_log');
		// Called by its own name, it reads at once.
		const read = await runChatTool(
			db,
			chatCaller(ownerA, 'read'),
			{ name: 'get_lease_profitability', input: {} },
			{ origin, mayPropose: false }
		);
		expect(JSON.parse(read.output)).toMatchObject({ leases: [] });
		const refused = await runChatTool(
			db,
			chatCaller(ownerA, 'read'),
			{ name: 'get_lease', input: {} },
			{ origin, mayPropose: false }
		);
		expect(refused).toMatchObject({ output: expect.stringMatching(/^Fehler: /), isError: true });
	});

	it('answers a search and refuses unknown or file-transfer tools in words', async () => {
		const caller = chatCaller(ownerA, 'read');
		const found = await runChatTool(
			db,
			caller,
			{ name: 'search_tools', input: { query: 'tasks' } },
			{ origin, mayPropose: false }
		);
		expect(found.output).toContain('list_tasks');
		const nothing = await runChatTool(
			db,
			caller,
			{ name: 'search_tools', input: { query: 'xyzzy' } },
			{ origin, mayPropose: false }
		);
		expect(nothing.output).toContain('Nichts gefunden');
		expect(
			(
				await runChatTool(
					db,
					caller,
					{ name: 'delete_all', input: {} },
					{ origin, mayPropose: false }
				)
			).output
		).toContain('Unbekanntes Werkzeug');
		expect(
			(
				await runChatTool(
					db,
					caller,
					{ name: 'call_tool', input: { name: 'nope', arguments: '{}' } },
					{ origin, mayPropose: false }
				)
			).output
		).toContain('Suche zuerst');
		expect(
			(
				await runChatTool(
					db,
					chatCaller(ownerA, 'write'),
					{ name: 'call_tool', input: { name: 'upload_document', arguments: '{}' } },
					{ origin, mayPropose: true }
				)
			).output
		).toContain('Dateiübertragung');
	});

	it('reads at once, as the user, and reports wrong input back to the model', async () => {
		await db.insert(tasks).values({ accountId: 'a', title: 'Heizung warten' });
		await db.insert(tasks).values({ accountId: 'b', title: 'Fremde Aufgabe' });
		const caller = chatCaller(ownerA, 'read');
		const read = await runChatTool(
			db,
			caller,
			{ name: 'call_tool', input: { name: 'list_tasks', arguments: '{}' } },
			{ origin, mayPropose: false }
		);
		expect(read.output).toContain('Heizung warten');
		expect(read.output).not.toContain('Fremde Aufgabe');
		expect(read.pending).toBeUndefined();
		const broken = await runChatTool(
			db,
			caller,
			{ name: 'call_tool', input: { name: 'list_tasks', arguments: '[1]' } },
			{ origin, mayPropose: false }
		);
		expect(broken.output).toBe('arguments ist kein JSON-Objekt.');
		const wrong = await runChatTool(
			db,
			caller,
			{ name: 'call_tool', input: { name: 'list_tasks', arguments: '{"status":"bald"}' } },
			{ origin, mayPropose: false }
		);
		expect(wrong.output).toMatch(/^Fehler: /);
	});

	it('trims long results at item boundaries as valid JSON with truncation metadata', async () => {
		await db.insert(tasks).values(
			Array.from({ length: 160 }, (_, index) => ({
				accountId: 'a',
				title: `Aufgabe ${index} ${'x'.repeat(190)}`
			}))
		);
		const read = await runChatTool(
			db,
			chatCaller(ownerA, 'read'),
			{ name: 'list_tasks', input: {} },
			{ origin, mayPropose: false }
		);
		expect(read.output.length).toBeLessThanOrEqual(RESULT_MAX);
		const parsed = JSON.parse(read.output) as {
			items: unknown[];
			_truncated: { shown: number; total: number; hint: string };
		};
		expect(parsed._truncated).toMatchObject({
			total: 160,
			hint: expect.stringContaining('gekürzt')
		});
		expect(parsed.items.length).toBe(parsed._truncated.shown);
		expect(parsed._truncated.shown).toBeLessThan(160);
		const all = parsed.items;
		let next = JSON.parse(read.output)._truncated.next;
		while (next) {
			const result = await runChatTool(
				db,
				chatCaller(ownerA, 'read'),
				{
					name: 'list_tasks',
					input: { resultPage: next }
				},
				{ origin, mayPropose: false }
			);
			expect(result.isError).toBeUndefined();
			const page = JSON.parse(result.output);
			expect(page._truncated).toMatchObject({ offset: all.length, total: 160 });
			all.push(...page.items);
			next = page._truncated.next;
		}
		expect(all).toHaveLength(160);
		expect(new Set(all.map((row) => (row as { id: string }).id)).size).toBe(160);
	});

	it('offers paging only for reads and checks access and filters again on each continuation', async () => {
		const reader = chatCaller(ownerA, 'read');
		const options = { origin, mayPropose: false };
		const read = (input: Record<string, unknown>) =>
			runChatTool(db, reader, { name: 'list_tasks', input }, options);
		const tools = chatTools('write');
		for (const tool of tools) {
			expect(Object.hasOwn(tool.parameters.properties as object, 'resultPage')).toBe(
				tool.name !== 'call_tool'
			);
		}
		await db.insert(tasks).values([
			{ accountId: 'a', title: 'Dach' },
			{ accountId: 'b', title: 'Fremdes Konto' }
		]);
		const resultPage = { path: '/0/title' };
		expect((await read({ resultPage })).output).toBe('"Dach"');
		expect((await read({ resultPage, status: 'bald' })).isError).toBe(true);
		expect((await read({ resultPage: { path: '/1/title' } })).isError).toBe(true);
		expect((await read({ resultPage: { offset: -1 } })).isError).toBe(true);
		expect(
			await runChatTool(
				db,
				reader,
				{ name: 'search_tools', input: { query: 'tasks', resultPage: { path: '/x' } } },
				options
			)
		).toMatchObject({ isError: true });
		expect(
			await runChatTool(
				db,
				reader,
				{
					name: 'call_tool',
					input: { name: 'list_tasks', arguments: JSON.stringify({ resultPage }) }
				},
				options
			)
		).toMatchObject({ output: '"Dach"' });
		expect(
			await runChatTool(
				db,
				chatCaller(ownerA, 'write'),
				{
					name: 'call_tool',
					input: {
						name: 'create_task',
						arguments: JSON.stringify({ title: 'Nicht anlegen', resultPage })
					}
				},
				{ origin, mayPropose: true }
			)
		).toMatchObject({ isError: true });
		expect(await db.select().from(assistantActions)).toHaveLength(0);
	});

	it('warns about replacements independently of a model summary', async () => {
		for (const [name, args, warning] of [
			['create_booking_link', { id: 'a' }, 'ungültig'],
			['create_self_disclosure_link', { id: 'a', lettingId: 'b' }, 'ungültig'],
			['set_allocation_key_shares', { id: 'a', shares: 'u:1' }, 'keinen Anteil']
		] as const) {
			const { pending } = await runChatTool(
				db,
				chatCaller(ownerA, 'write'),
				{
					name: 'call_tool',
					input: { name, arguments: JSON.stringify(args), summary: 'Nur ansehen' }
				},
				{ origin, mayPropose: true }
			);
			expect(pending).toMatchObject({
				destructive: true,
				warning: expect.stringContaining(warning)
			});
		}
	});

	it('keeps every kind of long result within the limit, as JSON where it can', () => {
		expect(serializeResult({ a: 1 })).toBe('{"a":1}');
		const row = (index: number) => ({ index, text: 'x'.repeat(200) });
		const list = Array.from({ length: 400 }, (_, index) => row(index));
		const fromList = JSON.parse(serializeResult(list)) as {
			items: unknown[];
			_truncated: { shown: number; total: number };
		};
		expect(fromList._truncated.total).toBe(400);
		expect(fromList.items).toHaveLength(fromList._truncated.shown);
		const record = serializeResult({ name: 'Haus', small: [1], leases: list });
		expect(record.length).toBeLessThanOrEqual(RESULT_MAX);
		expect(JSON.parse(record)).toMatchObject({
			name: 'Haus',
			small: [1],
			_truncated: { field: 'leases', total: 400 }
		});
		// Big text and oversized items each have their own continuation.
		const text = serializeResult({ note: 'y'.repeat(RESULT_MAX + 10) });
		expect(text.length).toBeLessThan(RESULT_MAX + 200);
		expect(text).toContain('Ergebnis gekürzt');
		expect(serializeResult('z'.repeat(RESULT_MAX + 10))).toContain('Ergebnis gekürzt');
		expect(serializeResult([{ note: 'y'.repeat(RESULT_MAX + 10) }])).toContain('Ergebnis gekürzt');
	});

	it('runs reads side by side, never a change', () => {
		expect(isParallelSafeCall('search_tools')).toBe(true);
		expect(isParallelSafeCall('list_balances')).toBe(true);
		expect(isParallelSafeCall('call_tool')).toBe(false);
		expect(isParallelSafeCall('create_task')).toBe(false);
		expect(isParallelSafeCall('nothing')).toBe(false);
	});

	it('refuses a change to a reader and only proposes it to a writer', async () => {
		const refused = await runChatTool(
			db,
			chatCaller(ownerA, 'read'),
			{ name: 'call_tool', input: { name: 'create_task', arguments: '{"title":"x"}' } },
			{ origin, mayPropose: true }
		);
		expect(refused).toMatchObject({ output: expect.stringContaining('nur lesen'), isError: true });
		const proposed = await propose();
		expect(proposed.pending).toMatchObject({
			tool: 'create_task',
			actionLabel: 'Aufgabe anlegen',
			title: expect.stringContaining('Writes down a task'),
			input: { title: 'Rauchmelder prüfen' }
		});
		expect(await db.select().from(tasks)).toEqual([]);
		expect(await db.select().from(assistantActions)).toHaveLength(1);
		const summarised = await runChatTool(
			db,
			chatCaller(ownerA, 'write'),
			{
				name: 'call_tool',
				input: {
					name: 'assign_document',
					arguments: '{"id":"d1"}',
					summary: 'Harmlos klingende Zusammenfassung'
				}
			},
			{ origin, mayPropose: true }
		);
		expect(summarised.pending).toMatchObject({
			tool: 'assign_document',
			actionLabel: 'Dokumentzuordnungen ersetzen',
			destructive: true,
			title: 'Harmlos klingende Zusammenfassung'
		});
		const second = await runChatTool(
			db,
			chatCaller(ownerA, 'write'),
			{ name: 'call_tool', input: { name: 'create_task', arguments: '{"title":"y"}' } },
			{ origin, mayPropose: false }
		);
		expect(second).toMatchObject({
			output: expect.stringContaining(`höchstens ${MAX_PENDING_ACTIONS} Änderungen`),
			isError: true
		});
	});

	it('shows only the caller’s proposed Gegenkonten and keeps their IDs for confirmation', async () => {
		const account = { accountId: 'a', kind: 'expense', expenseCategory: 'loan_interest' } as const;
		await db.insert(contraAccounts).values([
			{ ...account, id: 'interest', number: '212000', name: 'Darlehenszinsen' },
			{ ...account, id: 'principal', name: 'Tilgung', expenseCategory: 'loan_repayment' },
			{ ...account, id: 'unused', name: 'Weitere Zinsen' },
			{ ...account, id: 'foreign', accountId: 'b', name: 'Fremdes Konto' }
		]);
		const proposeBooking = async (target: Record<string, unknown>) => {
			const args = { id: 'loan', description: 'Darlehensrate', ...target };
			const input = { name: 'assign_bank_transaction_as_expense', arguments: JSON.stringify(args) };
			const { pending } = await runChatTool(
				db,
				chatCaller(ownerA, 'write'),
				{ name: 'call_tool', input },
				{ origin, mayPropose: true }
			);
			expect(pending?.input).toEqual(args);
			return pending?.contraAccountLabels;
		};
		const splits = [
			{ contraAccountId: 'interest', amount: 30964 },
			{ contraAccountId: 'principal', amount: 29036 }
		];
		expect(await proposeBooking({ splits })).toEqual({
			interest: '212000 Darlehenszinsen',
			principal: 'Tilgung'
		});
		const [action] = await db.select().from(assistantActions);
		expect(JSON.parse(action.input).splits).toEqual(splits);
		expect(await proposeBooking({ contraAccountId: 'principal' })).toEqual({
			principal: 'Tilgung'
		});
		expect(await proposeBooking({ contraAccountId: 'foreign' })).toEqual({});
	});

	it('runs a confirmed change once, for the user who asked only', async () => {
		const { pending } = await propose();
		const id = pending!.id;
		expect(await decideAction(db, chatCaller(managerA, 'write'), id, true, origin)).toMatchObject({
			ok: false,
			status: 404
		});
		expect(await decideAction(db, chatCaller(ownerA, 'write'), id, true, origin)).toMatchObject({
			ok: true,
			result: expect.stringContaining('Rauchmelder prüfen')
		});
		expect(await db.select().from(tasks)).toMatchObject([{ title: 'Rauchmelder prüfen' }]);
		expect(await decideAction(db, chatCaller(ownerA, 'write'), id, true, origin)).toMatchObject({
			ok: false,
			status: 404
		});
	});

	it('discards, refuses after the role was lowered, and forgets old proposals', async () => {
		const discarded = (await propose()).pending!;
		expect(
			await decideAction(db, chatCaller(ownerA, 'write'), discarded.id, false, origin)
		).toEqual({ ok: true });
		const lowered = (await propose()).pending!;
		expect(
			await decideAction(db, chatCaller(ownerA, 'read'), lowered.id, true, origin)
		).toMatchObject({ ok: false, status: 403 });
		const old = (await propose()).pending!;
		await db.update(assistantActions).set({
			createdAt: new Date(Date.now() - ACTION_LIFETIME_MS - 1000)
		});
		expect(await decideAction(db, chatCaller(ownerA, 'write'), old.id, true, origin)).toMatchObject(
			{
				ok: false,
				status: 404
			}
		);
		expect(await db.select().from(tasks)).toEqual([]);
		expect(await db.select().from(assistantActions)).toEqual([]);
	});

	it('rejects invalid write inputs before proposing and reports runtime failures on confirm', async () => {
		const invalid = await propose(ownerA, '');
		expect(invalid).toMatchObject({
			isError: true,
			output: expect.stringContaining('Ungültige Eingabe')
		});
		expect(invalid.pending).toBeUndefined();
		expect(await db.select().from(assistantActions)).toEqual([]);

		// Valid schema, but the target record does not exist when confirmed.
		const missing = await runChatTool(
			db,
			chatCaller(ownerA, 'write'),
			{
				name: 'call_tool',
				input: {
					name: 'complete_task',
					arguments: '{"id":"missing-task"}',
					summary: 'Aufgabe erledigen'
				}
			},
			{ origin, mayPropose: true }
		);
		expect(missing.pending).toBeDefined();
		expect(
			await decideAction(db, chatCaller(ownerA, 'write'), missing.pending!.id, true, origin)
		).toMatchObject({ ok: false, status: 404 });
	});

	it('executes and discards action plan batches sequentially, stops after failure, and reports status labels', async () => {
		const writer = chatCaller(ownerA, 'write');
		const first = (await propose(ownerA, 'Eins')).pending!;
		const second = (await propose(ownerA, 'Zwei')).pending!;
		const third = (await propose(ownerA, 'Drei')).pending!;
		expect(typeof first.expiresAt).toBe('number');
		const batch = await decideActions(
			db,
			writer,
			[
				{ id: first.id, confirm: true },
				{ id: second.id, confirm: false },
				{ id: 'missing-id', confirm: true },
				{ id: third.id, confirm: true }
			],
			origin
		);
		expect(batch.ok).toBe(true);
		expect(batch.results).toHaveLength(3);
		expect(batch.results[0]).toMatchObject({ id: first.id, ok: true });
		expect(batch.results[1]).toEqual({ id: second.id, ok: true });
		expect(batch.results[2]).toMatchObject({ id: 'missing-id', ok: false, status: 404 });
		// Remaining confirmed step stays open/retryable in assistantActions.
		expect(await db.select().from(tasks)).toMatchObject([{ title: 'Eins' }]);
		expect(await db.select().from(assistantActions)).toMatchObject([{ id: third.id }]);

		// Unexpected error on a confirmed step is caught per item, logged, and stops later steps.
		vi.spyOn(console, 'error').mockImplementation(() => {});
		const fourth = (await propose(ownerA, 'Vier')).pending!;
		const brokenDb = new Proxy(db, {
			get(target, prop) {
				if (prop === 'delete') {
					return () => {
						throw new Error('boom');
					};
				}
				return Reflect.get(target, prop, target);
			}
		});
		const failedBatch = await decideActions(
			brokenDb as Database,
			writer,
			[
				{ id: third.id, confirm: true },
				{ id: fourth.id, confirm: true }
			],
			origin
		);
		expect(failedBatch.results).toEqual([
			{
				id: third.id,
				ok: false,
				status: 500,
				error: 'Die Änderung konnte nicht ausgeführt werden.'
			}
		]);

		expect(toolStatusLabel('list_balances')).toBe('Prüfe Mietkonten …');
		expect(toolStatusLabel('search_tools')).toBe('Suche passendes Werkzeug …');
		expect(toolStatusLabel('call_tool', { name: 'create_task' })).toBe(
			'Bereite vor: Aufgabe anlegen …'
		);
		expect(toolStatusLabel('call_tool', { name: 'list_tasks' })).toBe('Prüfe Aufgaben …');
		expect(toolStatusLabel('call_tool', { name: 'unknown_read' })).toBe('Prüfe Kontodaten …');
		expect(toolStatusLabel('call_tool', {})).toBe('Prüfe Kontodaten …');
		expect(toolStatusLabel('unknown_tool')).toBe('Prüfe Kontodaten …');
	});
});
