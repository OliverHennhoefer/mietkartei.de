import { eq, inArray } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { auditEntry, listAuditEntities, listAuditLog } from './audit';
import type { Database } from './db';
import { runBatch } from './db/batch';
import { deleteWithDependents } from './db/dependents';
import { users } from './db/schema';
import { contextA, contextB, seedMember, testDatabase } from './testing';

let db: Database;

beforeEach(async () => {
	db = await testDatabase();
	await db.update(users).set({ name: 'Vera Vermieterin' }).where(eq(users.id, 'user-a'));
	// Written in one batch, so most share the millisecond; the insert order decides.
	await runBatch(db, [
		auditEntry(db, contextA, 'property', 'p1', 'create', 'Objekt Lindenstraße 4 angelegt'),
		auditEntry(db, contextB, 'property', 'p2', 'create', 'Objekt im fremden Konto angelegt'),
		auditEntry(db, contextA, 'unit', 'u1', 'create', 'Einheit EG links angelegt'),
		auditEntry(
			db,
			{ accountId: 'a', userId: null },
			'user',
			'user-a',
			'reset',
			'Passwort über einen Link zurückgesetzt'
		)
	]);
});

describe('listAuditLog', () => {
	it('lists the entries of the account only, newest first, with who wrote them', async () => {
		const entries = await listAuditLog(db, 'a');
		expect(entries.map((entry) => [entry.summary, entry.userName, entry.userEmail])).toEqual([
			['Passwort über einen Link zurückgesetzt', null, null],
			['Einheit EG links angelegt', 'Vera Vermieterin', 'a@example.org'],
			['Objekt Lindenstraße 4 angelegt', 'Vera Vermieterin', 'a@example.org']
		]);
		expect(await listAuditLog(db, 'a', { limit: 1 })).toHaveLength(1);
	});
});

describe('the name of who made a change', () => {
	it('stays in the log when the user is removed, as it was then', async () => {
		await seedMember(db, {
			id: 'manager',
			accountId: 'a',
			email: 'm@example.org',
			name: 'Mia Mitverwalterin',
			role: 'manager'
		});
		await seedMember(db, {
			id: 'nameless',
			accountId: 'a',
			email: 'n@example.org',
			name: '  ',
			role: 'viewer'
		});
		await runBatch(db, [
			auditEntry(
				db,
				{ accountId: 'a', userId: 'manager' },
				'tenant',
				't1',
				'update',
				'Mieter geändert'
			),
			auditEntry(
				db,
				{ accountId: 'a', userId: 'nameless' },
				'tenant',
				't2',
				'update',
				'Mieter angelegt'
			)
		]);
		await db.update(users).set({ name: 'Mia Neuname' }).where(eq(users.id, 'manager'));
		const named = async () =>
			Object.fromEntries(
				(await listAuditLog(db, 'a', { entity: 'tenant' })).map((entry) => [
					entry.entityId,
					[entry.userName, entry.userEmail]
				])
			);
		// While the user exists, the log names them as they are named now.
		expect(await named()).toEqual({
			t1: ['Mia Neuname', 'm@example.org'],
			t2: ['n@example.org', 'n@example.org']
		});
		await runBatch(db, deleteWithDependents(db, users, inArray(users.id, ['manager', 'nameless'])));
		expect(await named()).toEqual({
			t1: ['Mia Mitverwalterin', null],
			t2: ['n@example.org', null]
		});
	});
});

describe('listAuditLog by entity and listAuditEntities', () => {
	it('narrow the log to one entity and list the entities of the account', async () => {
		const properties = await listAuditLog(db, 'a', { entity: 'property' });
		expect(properties.map((entry) => entry.entityId)).toEqual(['p1']);
		expect(await listAuditLog(db, 'a', { entity: 'nope' })).toEqual([]);
		expect(await listAuditEntities(db, 'a')).toEqual(['property', 'unit', 'user']);
		expect(await listAuditEntities(db, 'b')).toEqual(['property']);
	});

	it('hides owner-only entities from both listAuditLog and listAuditEntities when requested', async () => {
		const sensitive = [
			['bankAccount', 'ba1', 'Bankverbindung DE89 angelegt'],
			['bankImport', 'bi1', 'Kontoauszug.csv importiert'],
			['api_key', 'k1', 'API-Schlüssel „Agent“ angelegt'],
			['invitation', 'i1', 'Einladung an m@example.org gesendet'],
			['co_owner', 'co1', 'Eigentümerprofil geändert']
		] as const;
		await runBatch(
			db,
			sensitive.map(([entity, entityId, summary]) =>
				auditEntry(db, contextA, entity, entityId, 'create', summary)
			)
		);

		const ownerEntities = await listAuditEntities(db, 'a');
		for (const [entity] of sensitive) expect(ownerEntities).toContain(entity);

		const visibleEntities = await listAuditEntities(db, 'a', { hideOwnerEntries: true });
		expect(visibleEntities).toEqual(['property', 'unit', 'user']);

		const visibleLog = await listAuditLog(db, 'a', { hideOwnerEntries: true });
		expect(visibleLog.map((entry) => entry.entity)).toEqual(['user', 'unit', 'property']);
		for (const [entity] of sensitive) {
			expect(await listAuditLog(db, 'a', { entity, hideOwnerEntries: true })).toEqual([]);
		}
		expect(await listAuditLog(db, 'a', { hideBankAccounts: true })).toEqual(visibleLog);
	});
});
