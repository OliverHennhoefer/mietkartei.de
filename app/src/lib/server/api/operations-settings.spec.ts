import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { allowedScopes, effectiveScope } from '../../api-scopes';
import { createApiKey, authenticateApiKey, type ApiCaller } from '../api-keys';
import { chatCaller, chatTools, runChatTool } from '../assistant/tools';
import { accountOfToken } from '../calendar';
import type { Database } from '../db';
import {
	auditLog,
	invitations,
	memberships,
	notificationChannels,
	type ApiKeyScope
} from '../db/schema';
import { contextA, managerA, ownerA, seedMember, testDatabase } from '../testing';
import { listTools } from './mcp';
import { operationByName, operations, permits } from './operations';
import { runOperation } from './request';

let db: Database;
const owner: ApiCaller = { user: ownerA, keyId: 'owner', scope: 'manage' };
const call = (name: string, input: Record<string, unknown> = {}, caller = owner) =>
	runOperation(db, caller, operationByName.get(name)!, input);
beforeEach(async () => {
	db = await testDatabase();
});

describe('agent access profiles', () => {
	it('exposes an explicit, closed set of permitted writes for each limited grant', () => {
		const writable = (scope: ApiKeyScope) =>
			operations
				.filter((op) => !op.readOnly && permits({ ...owner, scope }, op))
				.map((op) => op.name)
				.sort();
		expect(writable('read')).toEqual([]);
		expect(writable('capture')).toEqual([
			'complete_task',
			'create_cost_item',
			'create_expense',
			'create_task',
			'record_meter_reading',
			'upload_document',
			'upload_document_content'
		]);
		expect(writable('finance')).toEqual([
			'assign_bank_transaction',
			'assign_bank_transaction_as_expense',
			'assign_bank_transaction_as_other',
			'record_deposit_movement',
			'record_payment'
		]);
		expect(writable('write')).toContain('delete_expense');
		expect(writable('write')).not.toContain('update_landlord');
		expect(writable('manage')).not.toContain('record_payment');
		expect(writable('export')).toEqual([]);
		expect(allowedScopes('manager')).toEqual(['read', 'capture', 'finance', 'write']);
		expect(effectiveScope('viewer', 'manage')).toBe('read');
		expect(effectiveScope('manager', 'export')).toBe('read');
		expect(effectiveScope('owner', 'write')).toBe('write');
	});
	it('hides administrative and file tools across interfaces, and denies direct calls too', async () => {
		expect(chatTools('read', 'manager').map((t) => t.name)).not.toContain('list_bank_accounts');
		expect(chatTools('read', 'owner').map((t) => t.name)).toContain('list_bank_accounts');
		const ownerNames = listTools(owner).map((t) => t.name);
		expect(ownerNames).toContain('get_account_settings');
		expect(ownerNames).not.toContain('download_account_export');
		expect(chatTools('write').map((t) => t.name)).not.toContain('list_account_access');
		const manageDenied = await runChatTool(
			db,
			chatCaller(ownerA, 'write'),
			{ name: 'call_tool', input: { name: 'update_landlord', arguments: '{}', summary: 'x' } },
			{ origin: 'http://localhost', mayPropose: true }
		);
		expect(manageDenied).toMatchObject({ isError: true });
		expect(manageDenied.output).toContain('Einstellungen → KI-Assistenten');
		const ownerDenied = await runChatTool(
			db,
			chatCaller(managerA, 'write'),
			{ name: 'call_tool', input: { name: 'list_bank_accounts', arguments: '{}', summary: 'x' } },
			{ origin: 'http://localhost', mayPropose: true }
		);
		expect(ownerDenied).toMatchObject({ isError: true });
		expect(ownerDenied.output).toContain('Inhaber');
		for (const caller of [
			{ ...owner, user: managerA },
			{ ...owner, scope: 'write' as const }
		]) {
			expect(listTools(caller).map((t) => t.name)).not.toContain('get_account_settings');
			await expect(call('get_account_settings', {}, caller)).rejects.toMatchObject({ status: 403 });
			await expect(call('download_account_export', {}, caller)).rejects.toMatchObject({
				status: 403
			});
		}
		expect(listTools({ ...owner, user: managerA }).map((t) => t.name)).not.toContain(
			'list_bank_accounts'
		);
		const tools = listTools({ ...owner, scope: 'write' });
		for (const name of [
			'create_booking_link',
			'create_self_disclosure_link',
			'create_tenant_portal_link',
			'accept_applicant',
			'set_allocation_key_shares'
		]) {
			expect(tools.find((t) => t.name === name)?.annotations.destructiveHint).toBe(true);
		}
	});
	it('caps an existing management grant as soon as the owner role is lost', async () => {
		const result = await createApiKey(db, contextA, {
			name: 'Verwaltung',
			scope: 'manage',
			lifetimeDays: 30
		});
		if (!result.ok) throw new Error(result.reason);
		expect(await authenticateApiKey(db, result.key)).toMatchObject({ scope: 'manage' });
		await db.update(memberships).set({ role: 'manager' }).where(eq(memberships.userId, ownerA.id));
		expect(await authenticateApiKey(db, result.key)).toMatchObject({ scope: 'read' });
	});
	it('keeps unspecified sender fields, validates timing and returns no channel credentials', async () => {
		await db.insert(notificationChannels).values({
			accountId: 'a',
			userId: ownerA.id,
			kind: 'webhook',
			url: 'https://example.org/path-secret',
			secret: 'private-key',
			origin: 'https://example.org'
		});
		await expect(call('update_landlord')).rejects.toMatchObject({ status: 400 });
		await expect(call('update_landlord', { postalCode: 'x' })).rejects.toMatchObject({
			status: 400
		});
		await call('update_landlord', { landlordName: 'Frau Meier', postalCode: '13589' });
		await call('update_landlord', { city: 'Berlin' });
		await call('set_notification_timing', { hour: 11, weekends: true });
		const timingAudit = await db.select().from(auditLog).where(eq(auditLog.entity, 'user'));
		expect(timingAudit.map((row) => row.summary)).toContain(
			'Hinweis-Zeit auf 11 Uhr (auch am Wochenende) gestellt'
		);
		await expect(
			call('set_notification_timing', { hour: 24, weekends: false })
		).rejects.toMatchObject({ status: 400 });
		const settings = await call('get_account_settings');
		expect(settings).toMatchObject({
			landlord: { landlordName: 'Frau Meier', postalCode: '13589', city: 'Berlin' },
			notifications: { hour: 11, weekends: true, channels: [{ kind: 'webhook' }] },
			calendar: null
		});
		expect(JSON.stringify(settings)).not.toMatch(/path-secret|private-key|example.org/);
	});
	it('requires confirmation to replace or revoke a link and never replays it in settings', async () => {
		await expect(call('create_calendar_link', { confirm: false })).rejects.toMatchObject({
			code: 'confirmation_required'
		});
		const create = async () =>
			((await call('create_calendar_link', { confirm: true })) as { linkUrl: string }).linkUrl;
		const first = await create();
		const token = first.split('/').at(-1)!.replace('.ics', '');
		expect(await accountOfToken(db, token)).toBe('a');
		expect(JSON.stringify(await call('get_account_settings'))).not.toContain(token);
		expect(await create()).not.toBe(first);
		expect(await accountOfToken(db, token)).toBeUndefined();
		expect(await call('revoke_calendar_link', { confirm: true })).toEqual({ ok: true });
		await expect(call('revoke_calendar_link', { confirm: true })).rejects.toMatchObject({
			status: 404
		});
	});
	it('administers only existing memberships and invitations of this account', async () => {
		const id = await seedMember(db, { email: 'manager@example.org', accountId: 'a' });
		await db.insert(invitations).values({
			id: 'i',
			accountId: 'a',
			email: 'person@example.org',
			tokenHash: 'secret',
			expiresAt: new Date(Date.now() + 60000)
		});
		const access = await call('list_account_access');
		expect(access).toMatchObject({ invitations: [{ id: 'i' }] });
		expect(JSON.stringify(access)).not.toMatch(/secret|passwordHash|user-b/);
		const change = (id: string) =>
			call('change_member_role', { id, role: 'viewer', confirm: true });
		await expect(change('user-b')).rejects.toMatchObject({ status: 404 });
		await expect(change(ownerA.id)).rejects.toMatchObject({ status: 400 });
		expect(await change(id)).toMatchObject({ changed: true });
		expect(await change(id)).toMatchObject({ changed: false });
		expect(await call('revoke_invitation', { id: 'i', confirm: true })).toEqual({
			ok: true,
			id: 'i'
		});
		await expect(call('revoke_invitation', { id: 'i', confirm: true })).rejects.toMatchObject({
			status: 404
		});
	});
});
