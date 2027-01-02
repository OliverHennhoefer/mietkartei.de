import type Sqlite from 'better-sqlite3';
import { eq } from 'drizzle-orm';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { accountRestoreSql, replacedTables } from './account-restore';
import type { Database } from './db';
import { memberships, payments, rentChanges, users } from './db/schema';
import { createDemoData } from './demo';
import { purgeDiscarded } from './document-safety';
import { TRASH_DAYS } from './storage';
import {
	contextA,
	contextB,
	integrityProblems,
	memoryStorage,
	seedMember,
	seedUnit,
	snapshotAndClose,
	testDatabase
} from './testing';

const client = (db: Database) => (db as unknown as { $client: Sqlite.Database }).$client;

/** The rows of one account in every table, keyed by table, for comparing two databases. */
function accountRows(db: Sqlite.Database, accountId: string) {
	const rows: Record<string, unknown[]> = {};
	for (const { name } of replacedTables()) {
		const where =
			name === 'lease_tenants'
				? `lease_id in (select id from leases where account_id = ?)`
				: 'account_id = ?';
		rows[name] = db.prepare(`select * from "${name}" where ${where} order by 1, 2`).all(accountId);
	}
	return rows;
}

function apply(db: Sqlite.Database, statements: string[]) {
	db.transaction(() => {
		for (const statement of statements) db.exec(statement);
	})();
}

let live: Database;
let copy: Sqlite.Database;
let openSnapshot: () => Database;

beforeAll(async () => {
	const original = await testDatabase();
	for (const context of [contextA, contextB]) {
		const created = await createDemoData(original, context, { storage: memoryStorage() });
		if (!created.ok) throw new Error(created.reason);
	}
	// A Mitverwalter who approved a rent change, removed after the copy was taken.
	await seedMember(original, {
		id: 'manager',
		accountId: 'a',
		email: 'm@example.org',
		role: 'manager'
	});
	await original
		.update(rentChanges)
		.set({ createdBy: 'manager' })
		.where(eq(rentChanges.accountId, 'a'));
	openSnapshot = snapshotAndClose(original);
});

beforeEach(() => {
	live = openSnapshot();
	copy = client(openSnapshot());
});

describe('accountRestoreSql', () => {
	it('puts back the account as the copy has it and leaves other accounts and logins alone', async () => {
		const before = accountRows(copy, 'a');
		// After the copy: meters deleted with their readings, a new property, payments changed.
		client(live)
			.exec(`delete from meter_readings where meter_id in (select id from meters where account_id = 'a');
		delete from tenant_meter_reports where meter_id in (select id from meters where account_id = 'a');
		delete from meters where account_id = 'a'`);
		await seedUnit(live, 'a');
		await live.update(payments).set({ amount: 1 }).where(eq(payments.accountId, 'a'));
		// Removing a user clears what points at them, as removing a Mitverwalter does.
		await live
			.update(rentChanges)
			.set({ createdBy: null })
			.where(eq(rentChanges.createdBy, 'manager'));
		await live.delete(memberships).where(eq(memberships.userId, 'manager'));
		await live.delete(users).where(eq(users.id, 'manager'));
		await live.update(users).set({ name: 'Neu' }).where(eq(users.id, 'user-a'));

		apply(client(live), accountRestoreSql(copy, 'a'));

		const after = accountRows(client(live), 'a');
		for (const [name, rows] of Object.entries(before)) {
			if (name === 'rent_changes') continue;
			expect(after[name], name).toEqual(rows);
		}
		// The removed Mitverwalter's rent changes come back without him.
		expect(after.rent_changes).toEqual(
			before.rent_changes.map((row) => ({ ...(row as object), created_by: null }))
		);
		// The login changed after the copy stays as it is now.
		const [owner] = await live.select().from(users).where(eq(users.id, 'user-a'));
		expect(owner.name).toBe('Neu');
		// Account b is as it was.
		expect(accountRows(client(live), 'b')).toEqual(accountRows(copy, 'b'));
		expect(await integrityProblems(live)).toEqual([]);
	});

	it('runs again after a failure and gives the same result', async () => {
		const statements = accountRestoreSql(copy, 'a');
		apply(client(live), statements);
		apply(client(live), statements);
		expect(accountRows(client(live), 'a')).toEqual(accountRows(copy, 'a'));
	});

	it('keeps the current Mietinteressenten when the copy is a weekly one without them', async () => {
		const count = (db: Sqlite.Database, sql: string) => db.prepare(sql).pluck().get();
		const applicants = count(
			client(live),
			`select count(*) from applicants where account_id = 'a'`
		);
		const lines = count(
			client(live),
			`select count(*) from audit_log where account_id = 'a' and entity = 'applicant'`
		);
		expect(applicants).toBeGreaterThan(0);
		expect(lines).toBeGreaterThan(0);
		copy.exec(
			`delete from applicants; delete from viewing_slots; delete from lettings; delete from audit_log where entity = 'applicant'`
		);
		apply(client(live), accountRestoreSql(copy, 'a', { weekly: true }));
		expect(count(client(live), `select count(*) from applicants where account_id = 'a'`)).toBe(
			applicants
		);
		expect(
			count(
				client(live),
				`select count(*) from audit_log where account_id = 'a' and entity = 'applicant'`
			)
		).toBe(lines);
		expect(await integrityProblems(live)).toEqual([]);
	});

	it('drops what the live Mietinteressenten point at when a weekly copy lacks it', async () => {
		const db = client(live);
		const one = (sql: string) => db.prepare(sql).pluck().get() as string;
		copy.exec(
			`delete from applicants; delete from viewing_slots; delete from lettings; delete from audit_log where entity = 'applicant'`
		);
		// After the copy: a letting for a new unit with one applicant, and an applicant of the
		// existing letting linked to a new tenant.
		const letting = 'letting-after-copy';
		const applicant = one(`select id from applicants where account_id = 'a' limit 1`);
		db.exec(`
			create temp table new_unit as select * from units where account_id = 'a' limit 1;
			update new_unit set id = 'unit-after-copy', name = 'Nach der Kopie';
			insert into units select * from new_unit;
			create temp table new_tenant as select * from tenants where account_id = 'a' limit 1;
			update new_tenant set id = 'tenant-after-copy';
			insert into tenants select * from new_tenant;
			create temp table new_letting as select * from lettings where account_id = 'a' limit 1;
			update new_letting set id = '${letting}', unit_id = 'unit-after-copy';
			insert into lettings select * from new_letting;
			create temp table new_applicant as select * from applicants where id <> '${applicant}' limit 1;
			insert into viewing_slots (id, account_id, letting_id, starts_at, minutes)
				values ('slot-after-copy', 'a', '${letting}', '2026-11-17T17:00', 20);
			update new_applicant set id = 'applicant-after-copy', letting_id = '${letting}', tenant_id = null, viewing_slot_id = 'slot-after-copy';
			insert into applicants select * from new_applicant;
			update applicants set tenant_id = 'tenant-after-copy' where id = '${applicant}';
		`);
		apply(db, accountRestoreSql(copy, 'a', { weekly: true }));
		expect(one(`select count(*) from lettings where id = '${letting}'`)).toBe(0);
		expect(one(`select count(*) from applicants where letting_id = '${letting}'`)).toBe(0);
		expect(one(`select count(*) from viewing_slots where letting_id = '${letting}'`)).toBe(0);
		expect(one(`select count(*) from applicants where id = '${applicant}'`)).toBe(1);
		expect(one(`select tenant_id from applicants where id = '${applicant}'`)).toBeNull();
		expect(await integrityProblems(live)).toEqual([]);
	});

	it('discards the files of documents the copy does not have, and only those', async () => {
		const db = client(live);
		db.exec(`
			create temp table new_document as select * from documents where account_id = 'a' limit 1;
			update new_document set id = 'nach-der-kopie', storage_key = 'a/nach-der-kopie';
			insert into documents select * from new_document;
		`);
		const storage = memoryStorage();
		const keys = db
			.prepare(`select storage_key from documents where account_id = 'a'`)
			.pluck()
			.all() as string[];
		for (const key of keys) await storage.put(key, new Uint8Array([1]), 'application/pdf');
		apply(db, accountRestoreSql(copy, 'a'));
		const later = new Date(Date.now() + (TRASH_DAYS + 1) * 86_400_000);
		expect(await purgeDiscarded(live, { storage, now: later })).toBe(1);
		expect(storage.files.has('a/nach-der-kopie')).toBe(false);
		expect(storage.files.size).toBe(keys.length - 1);
	});

	it('refuses an account the copy does not have and ids that are not ids', () => {
		expect(() => accountRestoreSql(copy, 'nope')).toThrow('The copy has no account nope');
		expect(() => accountRestoreSql(copy, "a' or 1=1 --")).toThrow('Not an account id');
	});

	it('keeps the live inbound email inbox and clears its default property when absent from the copy', async () => {
		const db = client(live);
		const { propertyId } = await seedUnit(live, 'a');
		db.prepare(
			`insert into inbound_email_inboxes (id, account_id, token_hash, default_property_id, received_count, created_at)
			 values ('inbox-live', 'a', 'hash-live', ?, 5, 1000)`
		).run(propertyId);
		copy.exec(
			`insert into inbound_email_inboxes (id, account_id, token_hash, default_property_id, received_count, created_at)
			 values ('inbox-revoked', 'a', 'hash-old', null, 1, 500)`
		);
		apply(db, accountRestoreSql(copy, 'a'));
		const rows = db
			.prepare(
				`select id, token_hash, default_property_id, received_count from inbound_email_inboxes where account_id = 'a'`
			)
			.all();
		expect(rows).toEqual([
			{
				id: 'inbox-live',
				token_hash: 'hash-live',
				default_property_id: null,
				received_count: 5
			}
		]);
		expect(await integrityProblems(live)).toEqual([]);
	});

	it('replaces every table of the landlord’s data and none of the logins', () => {
		const names = replacedTables().map((table) => table.name);
		expect(names).toContain('lease_tenants');
		expect(names).toContain('documents');
		expect(names).not.toContain('users');
		expect(names).not.toContain('api_keys');
		expect(names).not.toContain('inbound_email_inboxes');
		for (const login of ['memberships', 'sessions', 'oauth_codes']) {
			expect(names).not.toContain(login);
		}
		expect(names.indexOf('properties')).toBeLessThan(names.indexOf('units'));
		expect(names.indexOf('leases')).toBeLessThan(names.indexOf('lease_tenants'));
	});
});
