import { eq } from 'drizzle-orm';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
	addressLines,
	DEFAULT_ACCOUNT_ID,
	DELETED_ACCOUNT_DAYS,
	deleteAccount,
	ensureDefaultAccount,
	getLandlord,
	landlordAddress,
	redeleteAccounts,
	resetAccount,
	updateLandlord
} from './accounts';
import { registerUser } from './auth';
import type { Database } from './db';
import {
	accounts,
	assistantActions,
	auditLog,
	costCategories,
	deletedAccounts,
	discardedFiles,
	documentBackups,
	documents,
	emailChanges,
	invitations,
	leaseTenants,
	leases,
	loginAttempts,
	passwordResets,
	payments,
	properties,
	rentCharges,
	sessions,
	tenants,
	units,
	users
} from './db/schema';
import { createSqliteDatabase } from './db/sqlite';
import { purgeDiscarded } from './document-safety';
import { storeDocument } from './documents';
import { createPayment, ensureCharges } from './ledger';
import { createLease } from './leases';
import { openFileStorage } from './storage/fs';
import { TRASH_DAYS, type Storage } from './storage';
import { contextA, contextB, leaseInput, seedTenant, seedUnit, testDatabase } from './testing';

let db: Database;
let root: string;
let storage: Storage;

beforeEach(async () => {
	db = await testDatabase();
	root = await mkdtemp(join(tmpdir(), 'mietkartei-accounts-'));
	storage = openFileStorage(root);
});

afterEach(async () => {
	await rm(root, { recursive: true, force: true });
});

describe('landlordAddress', () => {
	it('falls back to the account name and reports an incomplete address', async () => {
		const address = await landlordAddress(db, 'a');
		expect(address).toMatchObject({ name: 'Konto A', street: null, complete: false });
		expect(addressLines(address)).toEqual(['Konto A']);
	});

	it('uses the landlord fields when they are set', async () => {
		await db
			.update(accounts)
			.set({
				landlordName: 'Erika Vermieter',
				street: 'Hauptstraße 1',
				postalCode: '10115',
				city: 'Berlin'
			})
			.where(eq(accounts.id, 'a'));
		const address = await landlordAddress(db, 'a');
		expect(address.complete).toBe(true);
		expect(addressLines(address)).toEqual(['Erika Vermieter', 'Hauptstraße 1', '10115 Berlin']);
	});
});

describe('updateLandlord and getLandlord', () => {
	const empty = {
		landlordName: null,
		street: null,
		postalCode: null,
		city: null
	};
	const block = {
		landlordName: 'Erika Vermieter',
		street: 'Hauptstraße 1',
		postalCode: '10115',
		city: 'Berlin'
	};

	it('stores the sender block of the own account with an audit entry', async () => {
		expect(await getLandlord(db, 'a')).toEqual(empty);
		await updateLandlord(db, contextA, block);
		expect(await getLandlord(db, 'a')).toEqual(block);
		expect(await landlordAddress(db, 'a')).toMatchObject({
			complete: true
		});
		const entries = await db.select().from(auditLog).where(eq(auditLog.accountId, 'a'));
		expect(entries).toHaveLength(1);
		expect(entries[0]).toMatchObject({
			userId: 'user-a',
			entity: 'account',
			entityId: 'a',
			action: 'update',
			summary: 'Absender (Vermieter) für Briefe und Abrechnungen geändert'
		});
	});

	it('empties fields set to null and does not leak into another account', async () => {
		await updateLandlord(db, contextB, block);
		await updateLandlord(db, contextA, { ...block, street: 'Nebenweg 2' });
		await updateLandlord(db, contextA, { ...block, landlordName: null });
		expect(await getLandlord(db, 'a')).toEqual({ ...block, landlordName: null });
		// Without a landlord name the letters fall back to the account name.
		expect((await landlordAddress(db, 'a')).name).toBe('Konto A');
		// Account b keeps its own block, and its log only its own line.
		expect(await getLandlord(db, 'b')).toEqual(block);
		expect(await db.select().from(auditLog).where(eq(auditLog.accountId, 'b'))).toHaveLength(1);
		expect(await getLandlord(db, 'missing')).toEqual(empty);
	});
});

async function seedAccount(context: { accountId: string; userId: string }) {
	const { unitId } = await seedUnit(db, context.accountId);
	const tenantId = await seedTenant(db, context.accountId);
	const created = await createLease(db, context, leaseInput(unitId, { tenantIds: [tenantId] }));
	if (!created.ok) throw new Error(created.reason);
	const lease = { id: created.id };
	await ensureCharges(db, context.accountId, [lease.id], '2025-03');
	await createPayment(db, context, {
		leaseId: lease.id,
		amount: 80000,
		date: '2025-01-03',
		source: 'manual',
		note: null
	});
	await db.insert(costCategories).values({ accountId: context.accountId, name: 'Grundsteuer' });
	const expiresAt = new Date('2030-01-01');
	const [{ email }] = await db
		.select({ email: users.email })
		.from(users)
		.where(eq(users.id, context.userId));
	await db.insert(sessions).values({
		id: `session-${context.accountId}`,
		accountId: context.accountId,
		userId: context.userId,
		expiresAt
	});
	await db.insert(passwordResets).values({
		id: `reset-${context.accountId}`,
		userId: context.userId,
		expiresAt
	});
	await db.insert(emailChanges).values({
		id: `change-${context.accountId}`,
		accountId: context.accountId,
		userId: context.userId,
		email: `neu-${email}`,
		expiresAt
	});
	await db.insert(invitations).values({
		accountId: context.accountId,
		email: `eingeladen-${email}`,
		tokenHash: `invitation-${context.accountId}`,
		expiresAt
	});
	await db.insert(loginAttempts).values({ email, failures: 1, firstFailureAt: new Date() });
	const stored = await storeDocument(
		db,
		context,
		{
			name: 'Mietvertrag.pdf',
			mimeType: 'application/pdf',
			bytes: new TextEncoder().encode('%PDF-1.4 test'),
			links: { leaseId: lease.id }
		},
		{ storage }
	);
	expect(stored.ok).toBe(true);
	return lease.id;
}

describe('deleteAccount', () => {
	it('removes every row and file of the account and nothing of another account', async () => {
		await seedAccount(contextA);
		const leaseB = await seedAccount(contextB);
		// A file without a row, as a manager's upload that lands while the account is deleted.
		await storage.put('a/hochgeladen-waehrenddessen', new TextEncoder().encode('x'), 'text/plain');

		expect(await deleteAccount(db, 'a', { storage })).toBe(true);

		expect(await db.select().from(accounts)).toEqual([expect.objectContaining({ id: 'b' })]);
		expect(await db.select().from(users)).toEqual([expect.objectContaining({ id: 'user-b' })]);
		for (const table of [sessions, passwordResets]) {
			expect(await db.select({ userId: table.userId }).from(table)).toEqual([{ userId: 'user-b' }]);
		}
		expect(await db.select({ email: loginAttempts.email }).from(loginAttempts)).toEqual([
			{ email: 'b@example.org' }
		]);
		for (const table of [
			properties,
			units,
			tenants,
			leases,
			rentCharges,
			payments,
			auditLog,
			invitations,
			emailChanges,
			documents
		]) {
			const rows = await db.select({ accountId: table.accountId }).from(table);
			expect(rows.length).toBeGreaterThan(0);
			expect(rows.every((row) => row.accountId === 'b')).toBe(true);
		}
		expect(await db.select().from(leaseTenants)).toEqual([
			expect.objectContaining({ leaseId: leaseB })
		]);
		expect(await readdir(root)).toEqual(['b']);
	});

	it('deletes an account again that a restore brought back, until no backup can hold it', async () => {
		await seedAccount(contextA);
		await seedAccount(contextB);
		expect(await deleteAccount(db, 'a', { storage })).toBe(true);
		expect(await db.select({ id: deletedAccounts.id }).from(deletedAccounts)).toEqual([
			{ id: 'a' }
		]);
		expect(await redeleteAccounts(db, { storage })).toBe(0);

		// A restore from a backup taken before the deletion.
		await db.insert(accounts).values({ id: 'a', name: 'Konto A' });
		await seedUnit(db, 'a');
		expect(await redeleteAccounts(db, { storage })).toBe(1);
		expect(await db.select({ id: accounts.id }).from(accounts)).toEqual([{ id: 'b' }]);
		expect(await readdir(root)).toEqual(['b']);

		const later = new Date(Date.now() + (DELETED_ACCOUNT_DAYS + 1) * 86_400_000);
		expect(await redeleteAccounts(db, { storage, now: later })).toBe(0);
		expect(await db.select().from(deletedAccounts)).toEqual([]);
		// The demo has no backups and remembers nothing.
		expect(await deleteAccount(db, 'b', { storage, remember: false })).toBe(true);
		expect(await db.select().from(deletedAccounts)).toEqual([]);
	});

	it('keeps a default account that was registered after the previous one was deleted', async () => {
		const fresh = createSqliteDatabase(':memory:');
		expect(await registerUser(fresh, 'owner@example.org', 'a-long-password-1')).toMatchObject({
			ok: true
		});
		expect(await deleteAccount(fresh, DEFAULT_ACCOUNT_ID, { storage })).toBe(true);
		expect(await fresh.select({ id: deletedAccounts.id }).from(deletedAccounts)).toEqual([
			{ id: DEFAULT_ACCOUNT_ID }
		]);

		// The next first user gets the default account again, under the remembered id.
		expect(await registerUser(fresh, 'next@example.org', 'a-long-password-2')).toMatchObject({
			ok: true
		});
		expect(await redeleteAccounts(fresh, { storage })).toBe(0);
		expect(await fresh.select({ id: accounts.id }).from(accounts)).toEqual([
			{ id: DEFAULT_ACCOUNT_ID }
		]);
		expect(await fresh.select({ email: users.email }).from(users)).toEqual([
			{ email: 'next@example.org' }
		]);

		// A default account a restore brought back is still deleted again: it is there before
		// anyone registers, so its id stays remembered.
		expect(await deleteAccount(fresh, DEFAULT_ACCOUNT_ID, { storage })).toBe(true);
		await fresh.insert(accounts).values({ id: DEFAULT_ACCOUNT_ID, name: 'Standardkonto' });
		await ensureDefaultAccount(fresh);
		expect(await redeleteAccounts(fresh, { storage })).toBe(1);
		expect(await fresh.select().from(accounts)).toEqual([]);
	});

	it('keeps every row and file when the storage fails, so the deletion can be retried', async () => {
		await seedAccount(contextA);
		await seedAccount(contextB);
		const rowsBefore = await db.select().from(documents);
		const failing: Storage = {
			...storage,
			deletePrefix: () => Promise.reject(new Error('R2 nicht erreichbar'))
		};

		await expect(deleteAccount(db, 'a', { storage: failing })).rejects.toThrow(
			'R2 nicht erreichbar'
		);
		expect(await db.select().from(accounts)).toHaveLength(2);
		expect(await db.select().from(users)).toHaveLength(2);
		expect(await db.select().from(documents)).toEqual(rowsBefore);
		expect((await readdir(root)).sort()).toEqual(['a', 'b']);

		expect(await deleteAccount(db, 'a', { storage })).toBe(true);
		expect(await db.select().from(accounts)).toEqual([expect.objectContaining({ id: 'b' })]);
		expect(await readdir(root)).toEqual(['b']);
	});

	it('keeps every row when the batch fails, so a retry finishes the deletion', async () => {
		await seedAccount(contextA);
		const leaseB = await seedAccount(contextB);
		// A lease of account b on a unit of a: the restrict key stops the batch at a's units.
		const [unitA] = await db.select({ id: units.id }).from(units).where(eq(units.accountId, 'a'));
		await db.update(leases).set({ unitId: unitA.id }).where(eq(leases.id, leaseB));
		const rowsBefore = await db.select().from(documents);

		await expect(deleteAccount(db, 'a', { storage })).rejects.toThrow();
		expect(await db.select().from(accounts)).toHaveLength(2);
		expect(await db.select().from(documents)).toEqual(rowsBefore);
		// The files went first; the user wanted them gone, and b's stay.
		expect(await readdir(root)).toEqual(['b']);
	});

	it('removes a file uploaded between the file sweep and the batch', async () => {
		await seedAccount(contextA);
		await seedAccount(contextB);
		let sweeps = 0;
		const racing: Storage = {
			...storage,
			deletePrefix: async (prefix) => {
				await storage.deletePrefix(prefix);
				if (prefix !== 'a/') return; // the account's trash
				sweeps += 1;
				if (sweeps === 1) {
					await storage.put(
						'a/hochgeladen-dazwischen',
						new TextEncoder().encode('x'),
						'text/plain'
					);
				}
			}
		};

		expect(await deleteAccount(db, 'a', { storage: racing })).toBe(true);
		expect(sweeps).toBe(2);
		expect(await readdir(root)).toEqual(['b']);
	});

	it('reports the deletion as done when only the second sweep fails', async () => {
		await seedAccount(contextA);
		let sweeps = 0;
		const flaky: Storage = {
			...storage,
			deletePrefix: async (prefix) => {
				if (prefix === 'a/') sweeps += 1;
				if (prefix === 'a/' && sweeps === 2) throw new Error('R2 nicht erreichbar');
				await storage.deletePrefix(prefix);
			}
		};
		const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);

		expect(await deleteAccount(db, 'a', { storage: flaky })).toBe(true);
		expect(await db.select().from(accounts)).toEqual([expect.objectContaining({ id: 'b' })]);
		expect(logged).toHaveBeenCalledOnce();
		logged.mockRestore();
	});

	it('forgets the discarded files and backup copies of the account', async () => {
		await seedAccount(contextA);
		await seedAccount(contextB);
		await db.insert(discardedFiles).values([{ storageKey: 'a/x' }, { storageKey: 'b/x' }]);
		await db.insert(documentBackups).values([
			{ storageKey: 'a/y', size: 1, copiedAt: new Date() },
			{ storageKey: 'b/y', size: 1, copiedAt: new Date() }
		]);
		expect(await deleteAccount(db, 'a', { storage })).toBe(true);
		expect((await db.select().from(discardedFiles)).map((row) => row.storageKey)).toEqual(['b/x']);
		expect((await db.select().from(documentBackups)).map((row) => row.storageKey)).toEqual(['b/y']);
	});

	it('reports a missing account', async () => {
		expect(await deleteAccount(db, 'nobody', { storage })).toBe(false);
		expect((await db.select().from(accounts)).length).toBe(2);
	});
});

/** The stored files of an account, without the content type kept next to each. */
async function storedFiles(accountId: string): Promise<string[]> {
	const names = await readdir(join(root, accountId)).catch(() => []);
	return names.filter((name) => !name.endsWith('.type'));
}

describe('resetAccount', () => {
	it('drops changes the assistant proposed before the reset', async () => {
		await seedAccount(contextA);
		await db.insert(assistantActions).values({
			id: 'proposal',
			accountId: 'a',
			userId: 'user-a',
			tool: 'create_task',
			input: '{}',
			createdAt: new Date()
		});
		await resetAccount(db, contextA);
		expect(await db.select().from(assistantActions)).toEqual([]);
	});

	it('deletes the data and files of the account and keeps the account, users and subscription', async () => {
		await seedAccount(contextA);
		const leaseB = await seedAccount(contextB);
		await db
			.update(accounts)
			.set({
				landlordName: 'Erika Vermieter',
				subscriptionStatus: 'active',
				stripeCustomerId: 'cus_a',
				operatingCostDefaultsSeeded: true
			})
			.where(eq(accounts.id, 'a'));
		// A file without a row stays: the reset goes by the documents, not by the prefix.
		await storage.put('a/ohne-zeile', new TextEncoder().encode('x'), 'text/plain');

		await resetAccount(db, contextA);

		const [account] = await db.select().from(accounts).where(eq(accounts.id, 'a'));
		expect(account).toMatchObject({
			landlordName: 'Erika Vermieter',
			subscriptionStatus: 'active',
			stripeCustomerId: 'cus_a',
			operatingCostDefaultsSeeded: false
		});
		expect((await db.select().from(users)).map((user) => user.id).sort()).toEqual([
			'user-a',
			'user-b'
		]);
		for (const table of [sessions, passwordResets]) {
			expect(await db.select().from(table)).toHaveLength(2);
		}
		for (const table of [invitations, emailChanges]) {
			expect(await db.select().from(table).where(eq(table.accountId, 'a'))).toHaveLength(1);
		}
		for (const table of [
			properties,
			units,
			tenants,
			leases,
			rentCharges,
			payments,
			costCategories,
			documents
		]) {
			const rows = await db.select({ accountId: table.accountId }).from(table);
			expect(rows.length).toBeGreaterThan(0);
			expect(rows.every((row) => row.accountId === 'b')).toBe(true);
		}
		expect(await db.select().from(leaseTenants)).toEqual([
			expect.objectContaining({ leaseId: leaseB })
		]);
		// The log of a holds only the reset, the one of b is untouched.
		expect(await db.select().from(auditLog).where(eq(auditLog.accountId, 'a'))).toEqual([
			expect.objectContaining({
				userId: 'user-a',
				entity: 'account',
				summary: 'Konto auf Werkseinstellungen zurückgesetzt, alle Daten gelöscht'
			})
		]);
		expect(
			(await db.select().from(auditLog).where(eq(auditLog.accountId, 'b'))).length
		).toBeGreaterThan(0);
		// The file stays TRASH_DAYS, then the hourly job deletes it.
		expect(await storedFiles('a')).toHaveLength(2);
		expect(await db.select().from(discardedFiles)).toHaveLength(1);
		const later = new Date(Date.now() + (TRASH_DAYS + 1) * 86_400_000);
		expect(await purgeDiscarded(db, { storage, now: later })).toBe(1);
		expect(await storedFiles('a')).toEqual(['ohne-zeile']);
		expect(await storedFiles('b')).toHaveLength(1);
		expect(await db.select().from(discardedFiles)).toEqual([]);
	});

	it('keeps the file of a document a database restore brings back', async () => {
		await seedAccount(contextA);
		const [document] = await db.select().from(documents);
		await resetAccount(db, contextA);
		// A Time Travel restore brings the row back, with the same key.
		await db.insert(documents).values({
			...document,
			propertyId: null,
			unitId: null,
			leaseId: null,
			tenantId: null,
			costItemId: null,
			taskId: null
		});
		const later = new Date(Date.now() + (TRASH_DAYS + 1) * 86_400_000);
		expect(await purgeDiscarded(db, { storage, now: later })).toBe(0);
		expect(await storedFiles('a')).toHaveLength(1);
		expect(await db.select().from(discardedFiles)).toEqual([]);
	});

	it('leaves a document uploaded after the reset with its file', async () => {
		await seedAccount(contextA);
		await resetAccount(db, contextA);
		const later = new Date(Date.now() + (TRASH_DAYS + 1) * 86_400_000);
		await purgeDiscarded(db, { storage, now: later });
		const stored = await storeDocument(
			db,
			contextA,
			{ name: 'Neu.pdf', mimeType: 'application/pdf', bytes: new Uint8Array([1]) },
			{ storage }
		);
		expect(stored.ok).toBe(true);
		expect(await db.select().from(documents)).toHaveLength(1);
		expect(await storedFiles('a')).toHaveLength(1);
	});

	it('keeps the default sender profile on reset and drops additional sender profiles', async () => {
		const { createSenderProfile, listSenderProfiles } = await import('./sender-profiles');
		await seedAccount(contextA);
		await updateLandlord(db, contextA, {
			landlordName: 'Erika Vermieter',
			street: 'Hauptstraße 1',
			postalCode: '10115',
			city: 'Berlin'
		});
		await createSenderProfile(db, contextA, {
			landlordName: 'Erbengemeinschaft Muster',
			street: 'Nebenweg 5',
			postalCode: '80331',
			city: 'München'
		});
		expect(await listSenderProfiles(db, 'a')).toHaveLength(2);

		await resetAccount(db, contextA);
		expect(await listSenderProfiles(db, 'a')).toMatchObject([
			{ landlordName: 'Erika Vermieter', isDefault: true }
		]);
		expect(await getLandlord(db, 'a')).toMatchObject({ landlordName: 'Erika Vermieter' });

		// Deleting the whole account removes all sender profiles cleanly too.
		expect(await deleteAccount(db, 'a', { storage })).toBe(true);
		expect(await listSenderProfiles(db, 'a')).toEqual([]);
	});
});
