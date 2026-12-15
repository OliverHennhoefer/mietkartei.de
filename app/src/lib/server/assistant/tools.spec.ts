import { beforeEach, describe, expect, it } from 'vitest';
import { operations } from '../api/operations';
import type { Database } from '../db';
import { assistantActions, tasks } from '../db/schema';
import { managerA, ownerA, testDatabase } from '../testing';
import {
	ACTION_LIFETIME_MS,
	actionLabelFor,
	chatCaller,
	chatTools,
	decideAction,
	RESULT_MAX,
	runChatTool,
	searchTools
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
		expect(actionLabelFor('delete_lease')).toBe('Löschen (delete_lease)');
	});

	it('tells a reader that it may only read', () => {
		expect(chatTools('read').at(-1)!.description).toContain('only read');
		expect(chatTools('write').at(-1)!.description).toContain('confirms or discards');
	});

	it('finds the operations for a task, the writing ones only for a writer', () => {
		const write = searchTools(chatCaller(ownerA, 'write'), 'create task');
		expect(write[0]).toMatchObject({ name: 'create_task', changesData: true });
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

	it('offers every reading tool on its own, with an input schema every provider takes', async () => {
		const tools = chatTools('read');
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
		expect(tools.map((tool) => tool.name)).not.toContain('create_task');
		expect(tools.map((tool) => tool.name)).toContain('search_tools');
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
		expect(refused.output).toMatch(/^Fehler: /);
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

	it('cuts long results', async () => {
		await db.insert(tasks).values(
			Array.from({ length: 80 }, (_, index) => ({
				accountId: 'a',
				title: `Aufgabe ${index} ${'x'.repeat(190)}`
			}))
		);
		const read = await runChatTool(
			db,
			chatCaller(ownerA, 'read'),
			{ name: 'call_tool', input: { name: 'list_tasks', arguments: '{}' } },
			{ origin, mayPropose: false }
		);
		expect(read.output.length).toBeLessThan(RESULT_MAX + 100);
		expect(read.output).toContain('gekürzt');
	});

	it('refuses a change to a reader and only proposes it to a writer', async () => {
		const refused = await runChatTool(
			db,
			chatCaller(ownerA, 'read'),
			{ name: 'call_tool', input: { name: 'create_task', arguments: '{"title":"x"}' } },
			{ origin, mayPropose: true }
		);
		expect(refused.output).toContain('nur lesen');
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
		expect(second.output).toContain('nur eine Änderung');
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

	it('reports a change that fails, e.g. on wrong input', async () => {
		const { pending } = await propose(ownerA, '');
		expect(
			await decideAction(db, chatCaller(ownerA, 'write'), pending!.id, true, origin)
		).toMatchObject({ ok: false, status: 400 });
	});
});
