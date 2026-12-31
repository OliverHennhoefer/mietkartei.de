import { beforeEach, describe, expect, it } from 'vitest';
import type { Database } from '../db';
import { recordActions } from '../commands/web';
import { ownerA, outcome, routeEvent, seedUnit, testDatabase } from '../testing';
import { actions as accountActions } from '../../../routes/bank/gegenkonten/+page.server';
import { actions as ruleActions } from '../../../routes/bank/regeln/+page.server';
import { handleMessage, listTools } from './mcp';
import { operationByName } from './operations';
import { commandOperation } from './page-operation';
import { runOperation } from './request';

let db: Database;
const writer = { user: ownerA, scope: 'write' as const, keyId: 'key' };
const call = (name: string, input: Record<string, unknown>) =>
	runOperation(db, writer, operationByName.get(name)!, input) as Promise<{ id: string }>;
const account = { name: 'Privat', kind: 'private', number: '1040' };
const rule = { name: 'Transfer', field: 'purpose', pattern: 'Privat' };

beforeEach(async () => {
	db = await testDatabase();
});

describe('shared record commands', () => {
	it('supports chained MCP writes using returned ids without looking up names', async () => {
		const execute = async (name: string, args: Record<string, unknown>) => {
			const operation = operationByName.get(name)!;
			expect(operation.pageAction).toBeUndefined();
			expect(listTools(writer).find((tool) => tool.name === name)?.outputSchema?.required).toEqual([
				'ok',
				'id'
			]);
			const reply = await handleMessage(db, writer, {
				jsonrpc: '2.0',
				id: 1,
				method: 'tools/call',
				params: { name, arguments: args }
			});
			expect(reply).toMatchObject({
				result: { structuredContent: { ok: true, id: args.id ?? expect.any(String) } }
			});
			return (reply as { result: { structuredContent: { id: string } } }).result.structuredContent
				.id;
		};
		const providerId = await execute('create_service_provider', { name: 'Firma' });
		await execute('update_service_provider', { id: providerId, service: 'Sanitär' });
		await execute('delete_service_provider', { id: providerId });
		const contraAccountId = await execute('create_contra_account', account);
		await execute('update_contra_account', { id: contraAccountId, number: '1050' });
		const id = await execute('create_bank_rule', { ...rule, contraAccountId });
		await execute('update_bank_rule', { ...rule, contraAccountId, id, name: 'Umbuchung' });
		await execute('confirm_bank_rule', { id });
		await execute('delete_bank_rule', { id });
		await execute('delete_contra_account', { id: contraAccountId });
	});
	it('returns only validation messages to the caller, including for foreign references', async () => {
		const { propertyId } = await seedUnit(db, 'b');
		await expect(call('create_contra_account', { ...account, propertyId })).rejects.toMatchObject({
			status: 400,
			message: 'propertyId: Dieses Objekt gibt es nicht.'
		});
		const { id } = await call('create_contra_account', account);
		await expect(call('update_contra_account', { id, propertyId })).rejects.toMatchObject({
			status: 400
		});
		await expect(call('create_bank_rule', { ...rule, leaseId: 'other' })).rejects.toMatchObject({
			status: 400,
			message: 'target: Diesen Mietvertrag gibt es nicht.'
		});
		const created = await call('create_bank_rule', { ...rule, contraAccountId: id });
		await expect(
			call('update_bank_rule', { ...rule, id: created.id, leaseId: 'unknown' })
		).rejects.toMatchObject({ status: 400 });
		await expect(call('delete_bank_rule', { id: 'missing' })).rejects.toMatchObject({
			status: 404,
			code: 'not_found'
		});
		await expect(call('confirm_bank_rule', { id: 'missing' })).rejects.toMatchObject({
			status: 404
		});
		await expect(
			call('update_service_provider', { id: 'missing', name: 'other' })
		).rejects.toMatchObject({ status: 404 });
	});
	it('keeps form failures, redirects and confirmations on the web', async () => {
		const run = (action: (e: never) => unknown, form: Record<string, string>, url?: string) =>
			outcome(() => action(routeEvent(db, { form, url })));
		expect(
			await run(accountActions.create, account, '/bank/gegenkonten?return=%2Fbank%3Fumsatz%3D123')
		).toMatchObject({ redirect: expect.stringMatching(/^\/bank\?umsatz=123&gegenkonto=/) });
		expect(await run(accountActions.create, account)).toMatchObject({
			fail: 400,
			data: { errors: { number: expect.any(String) } }
		});
		const { id } = await call('create_contra_account', { ...account, number: '1050' });
		expect(await run(accountActions.update, { ...account, id })).toMatchObject({
			fail: 400,
			data: { edit: true }
		});
		const fields = { ...rule, target: 'contra:' + id };
		expect(await run(ruleActions.create, fields)).toEqual({ data: { created: true } });
		expect(await run(ruleActions.create, { ...fields, pattern: 'a' })).toMatchObject({ fail: 400 });
		const created = await call('create_bank_rule', { ...rule, contraAccountId: id });
		expect(await run(ruleActions.confirm, { id: created.id })).toEqual({
			data: { confirmed: true }
		});
		expect(await run(ruleActions.confirm, { id: 'missing' })).toMatchObject({ error: 404 });
		expect(
			await run(ruleActions.update, { ...fields, id: created.id, field: 'invalid' })
		).toMatchObject({ fail: 400 });
		expect(await run(ruleActions.update, { ...fields, id: 'missing' })).toMatchObject({
			error: 404
		});
		expect(await run(accountActions.update, { ...account, id: 'missing' })).toMatchObject({
			error: 404
		});
		expect(await run(accountActions.update, { ...account, id, kind: 'missing' })).toMatchObject({
			fail: 400
		});
		expect(await run(accountActions.create, { ...account, kind: 'invalid' })).toMatchObject({
			fail: 400
		});
	});
	it('omits undefined error entries and empty created payloads in command adapters', async () => {
		const op = (errors: Record<string, string | undefined>) =>
			commandOperation({
				name: 'test_cmd',
				description: 'test',
				path: '/test',
				fields: {},
				command: async () => ({ ok: false, errors, values: {} })
			});
		await expect(
			runOperation(db, writer, op({ name: undefined, amount: 'Ungültig.' }), {})
		).rejects.toMatchObject({ status: 400, message: 'amount: Ungültig.' });
		await expect(runOperation(db, writer, op({}), {})).rejects.toMatchObject({
			status: 400,
			message: 'The input was refused.'
		});
		const silent = async () => ({ ok: true as const, id: 'id-1' });
		const actions = recordActions({ create: silent, update: silent, delete: silent }, '/test');
		expect(await outcome(() => actions.create(routeEvent(db, { form: {} })))).toEqual({ data: {} });
	});
});
