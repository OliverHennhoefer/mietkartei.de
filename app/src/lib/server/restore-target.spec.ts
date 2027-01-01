import { eq } from 'drizzle-orm';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
	addAppointmentSlots,
	bookAppointment,
	createAppointment,
	getAppointment,
	listAppointmentSlots
} from './appointments';
import { createBankAccount } from './bank/accounts';
import { commitImport } from './bank/imports';
import type { Database } from './db';
import * as batch from './db/batch';
import {
	accounts,
	allocationKeys,
	appointmentBookings,
	appointmentSlots,
	appointments,
	auditLog,
	bankAccounts,
	bankImports,
	bankTransactions,
	costCategories,
	properties,
	tasks
} from './db/schema';
import { exportJson, type ExportData } from './export';
import { ensureDefaults } from './operating-costs/defaults';
import { canRestore, restoreExport } from './restore';
import { contextA, seedUnit, testDatabase } from './testing';

async function sampleExport() {
	const source = await testDatabase();
	await seedUnit(source, 'a');
	let json = '';
	for await (const part of exportJson(source, 'a')) json += part;
	return JSON.parse(json) as ExportData;
}

async function checkRestore(db: Database, rows: () => Promise<number[]>) {
	const before = await rows();
	expect(before.every((count) => count > 0)).toBe(true);
	const allowed = await canRestore(db, 'a');
	const result = await restoreExport(db, contextA, await sampleExport());
	expect({
		allowed,
		result: result.ok ? 'restored' : result.reason,
		before,
		after: await rows()
	}).toEqual({ allowed: false, result: 'not-empty', before, after: before });
}

afterEach(() => {
	vi.useRealTimers();
	vi.restoreAllMocks();
});

describe('restore target without properties or documents', () => {
	it('keeps appointments, time slots and guest bookings', async () => {
		vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-11-14T10:00:00Z') });
		const db = await testDatabase();
		const created = await createAppointment(db, contextA, {
			title: 'Wartung',
			propertyId: null,
			contact: null,
			note: null
		});
		if (!created.ok) throw new Error('Could not create fixture schedule');
		const schedule = await getAppointment(db, 'a', created.id);
		if (!schedule?.bookingCode) throw new Error('Missing booking code');
		await addAppointmentSlots(db, contextA, created.id, {
			date: '2026-11-17',
			from: '09:00',
			to: '09:45',
			minutes: 15,
			capacity: 1
		});
		const [slot] = await listAppointmentSlots(db, 'a', created.id);
		const booked = await bookAppointment(db, schedule.bookingCode, {
			slotId: slot.id,
			firstName: 'Test',
			lastName: 'Gast',
			email: 'guest@example.org',
			phone: null,
			note: null
		});
		expect(booked.ok).toBe(true);
		await checkRestore(db, async () => [
			(await db.select().from(appointments)).length,
			(await db.select().from(appointmentSlots)).length,
			(await db.select().from(appointmentBookings)).length
		]);
	});

	it('keeps a manual bank account, its import and an unmatched transaction', async () => {
		const db = await testDatabase();
		const bank = await createBankAccount(db, contextA, {
			name: 'Testkonto',
			iban: 'DE89370400440532013000',
			holder: 'Test',
			bic: null
		});
		if (!bank.ok) throw new Error('Could not create fixture bank account');
		const imported = await commitImport(db, contextA, bank.id, 'test.csv', [
			{
				ok: true,
				row: {
					bookingDate: '2026-11-02',
					valueDate: null,
					amount: 12500,
					counterpartName: 'Test',
					counterpartIban: null,
					purpose: 'Erstattung',
					externalId: null
				}
			}
		]);
		expect(imported?.imported).toBe(1);
		await checkRestore(db, async () => [
			(await db.select().from(bankAccounts)).length,
			(await db.select().from(bankImports)).length,
			(await db.select().from(bankTransactions)).length
		]);
	});

	it('admits untouched defaults, keeps the audit history and ignores data in another account', async () => {
		const db = await testDatabase();
		await seedUnit(db, 'b');
		await ensureDefaults(db, 'a');
		await db.insert(auditLog).values({
			accountId: 'a',
			userId: 'user-a',
			entity: 'account',
			entityId: 'a',
			action: 'update',
			summary: 'Bestehender Eintrag'
		});
		expect(await canRestore(db, 'a')).toBe(true);
		const legacy = await sampleExport();
		delete legacy.tables.accounts[0].operatingCostDefaultsSeeded;
		expect(await restoreExport(db, contextA, legacy)).toMatchObject({ ok: true });
		expect(await db.select().from(auditLog)).toContainEqual(
			expect.objectContaining({ summary: 'Bestehender Eintrag' })
		);
		expect(await db.select().from(properties).where(eq(properties.accountId, 'b'))).toHaveLength(1);
		expect(await ensureDefaults(db, 'a')).toBe(true);
	});

	it.each(['profile', 'key', 'category', 'category list'] as const)(
		'protects changes to the %s',
		async (part) => {
			const db = await testDatabase();
			await ensureDefaults(db, 'a');
			if (part === 'profile') {
				await db.update(accounts).set({ landlordName: 'Erika' }).where(eq(accounts.id, 'a'));
			} else if (part === 'key') {
				await db
					.update(allocationKeys)
					.set({ heatedArea: true })
					.where(eq(allocationKeys.name, 'Wohnfläche'));
			} else if (part === 'category list') {
				await db.delete(costCategories).where(eq(costCategories.name, 'Heizung'));
			} else {
				await db
					.update(costCategories)
					.set({ allocationKeyId: null })
					.where(eq(costCategories.name, 'Heizung'));
			}
			expect(await canRestore(db, 'a')).toBe(false);
			expect(await restoreExport(db, contextA, await sampleExport())).toEqual({
				ok: false,
				reason: 'not-empty'
			});
		}
	);

	it('aborts the entire batch if a task is added after the initial check', async () => {
		const db = await testDatabase();
		await ensureDefaults(db, 'a');
		const before = await db.select().from(costCategories);
		const data = await sampleExport();
		const run = batch.runBatch;
		vi.spyOn(batch, 'runBatch').mockImplementationOnce(async (database, statements) => {
			await database
				.insert(tasks)
				.values({ accountId: 'a', title: 'Zweiter Tab', dueDate: '2027-01-02' });
			await run(database, statements);
		});
		expect(await restoreExport(db, contextA, data)).toEqual({ ok: false, reason: 'not-empty' });
		expect(await db.select().from(tasks)).toMatchObject([{ title: 'Zweiter Tab' }]);
		expect(await db.select().from(costCategories)).toEqual(before);
		expect(await db.select().from(properties)).toEqual([]);
		expect(await db.select().from(auditLog)).toEqual([]);
	});
});
