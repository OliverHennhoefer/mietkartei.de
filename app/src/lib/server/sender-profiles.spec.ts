import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { landlordAddress, updateLandlord } from './accounts';
import { buildLeaseCertificate } from './certificates';
import { letterAudience } from './correspondence';
import type { Database } from './db';
import { accounts, auditLog, senderProfiles } from './db/schema';
import { getProperty } from './properties';
import { createReminder, reminderLetter } from './reminders';
import {
	assignPropertySenderProfile,
	createSenderProfile,
	deleteSenderProfile,
	getSenderProfile,
	listSenderProfiles,
	setDefaultSenderProfile,
	updateSenderProfile
} from './sender-profiles';
import { loadStatementInput } from './statements';
import { loadTaxOverview, taxReport } from './tax';
import * as taxModule from './tax';
import { taxPackageZip } from './tax-package/archive';
import {
	contextA,
	contextB,
	integrityProblems,
	memoryStorage,
	seedLease,
	seedTenant,
	seedUnit,
	testDatabase
} from './testing';

const env = vi.hoisted(() => ({ ACCOUNT_LIMITS: true, HOSTED: false }));
vi.mock('$app/env/private', async (importOriginal) => ({
	...(await importOriginal<Record<string, unknown>>()),
	get ACCOUNT_LIMITS() {
		return env.ACCOUNT_LIMITS;
	},
	get HOSTED() {
		return env.HOSTED;
	}
}));

let db: Database;

const senderOne = {
	landlordName: 'Erika Vermieter',
	street: 'Hauptstraße 1',
	postalCode: '10115',
	city: 'Berlin'
};

const senderTwo = {
	landlordName: 'Nordhaus GbR',
	street: 'Alsterweg 10',
	postalCode: '20095',
	city: 'Hamburg'
};

beforeEach(async () => {
	env.ACCOUNT_LIMITS = true;
	vi.useFakeTimers({ toFake: ['Date'] });
	vi.setSystemTime(new Date('2026-12-27T12:00:00Z'));
	db = await testDatabase();
});

afterEach(() => {
	vi.useRealTimers();
	vi.restoreAllMocks();
});

describe('sender profiles CRUD, default switching, quotas and isolation', () => {
	it('creates, lists with propertyCount, updates, switches default and mirrors to accounts', async () => {
		const { propertyId: prop1 } = await seedUnit(db, 'a');
		const { propertyId: prop2 } = await seedUnit(db, 'a');
		const first = await createSenderProfile(db, contextA, { ...senderOne, isDefault: true });
		const second = await createSenderProfile(db, contextA, senderTwo);

		expect(first.isDefault).toBe(true);
		expect(second.isDefault).toBe(false);
		expect(await db.select().from(accounts).where(eq(accounts.id, 'a'))).toMatchObject([senderOne]);

		expect(await assignPropertySenderProfile(db, contextA, prop1, second.id)).toBe(true);
		expect(await listSenderProfiles(db, 'a')).toMatchObject([
			{ id: first.id, isDefault: true, propertyCount: 0 },
			{ id: second.id, isDefault: false, propertyCount: 1 }
		]);

		// Updating the default profile mirrors to accounts.
		const updatedFirst = await updateSenderProfile(db, contextA, first.id, {
			...senderOne,
			street: 'Hauptstraße 2'
		});
		expect(updatedFirst).toMatchObject({ id: first.id, street: 'Hauptstraße 2' });
		expect(await db.select().from(accounts).where(eq(accounts.id, 'a'))).toMatchObject([
			{ ...senderOne, street: 'Hauptstraße 2' }
		]);

		// Updating a non-default profile leaves accounts unchanged.
		const updatedSecond = await updateSenderProfile(db, contextA, second.id, {
			...senderTwo,
			city: 'Bremen'
		});
		expect(updatedSecond).toMatchObject({ id: second.id, city: 'Bremen' });
		expect(await db.select().from(accounts).where(eq(accounts.id, 'a'))).toMatchObject([
			{ city: 'Berlin' }
		]);

		// Switching default clears previous default and mirrors new default to accounts.
		expect(await setDefaultSenderProfile(db, contextA, second.id)).toBe(true);
		expect(await getSenderProfile(db, 'a', first.id)).toMatchObject({ isDefault: false });
		expect(await getSenderProfile(db, 'a', second.id)).toMatchObject({ isDefault: true });
		expect(await db.select().from(accounts).where(eq(accounts.id, 'a'))).toMatchObject([
			{ ...senderTwo, city: 'Bremen' }
		]);

		// Creating a new default profile clears the previous default and mirrors to accounts.
		const third = await createSenderProfile(db, contextA, {
			landlordName: 'Südhaus GmbH',
			street: 'Maximilianstraße 5',
			postalCode: '80539',
			city: 'München',
			isDefault: true
		});
		expect(third.isDefault).toBe(true);
		expect(await getSenderProfile(db, 'a', second.id)).toMatchObject({ isDefault: false });
		expect(await db.select().from(accounts).where(eq(accounts.id, 'a'))).toMatchObject([
			{ landlordName: 'Südhaus GmbH', city: 'München' }
		]);

		// Unassigned prop2 resolves to the current default (third); assigned prop1 keeps second.
		expect(await landlordAddress(db, 'a', prop2)).toMatchObject({ name: 'Südhaus GmbH' });
		expect(await landlordAddress(db, 'a', prop1)).toMatchObject({ name: 'Nordhaus GbR' });

		// Clearing assignment resets prop1 to default and writes property audit entry.
		expect(await assignPropertySenderProfile(db, contextA, prop1, null)).toBe(true);
		expect(await landlordAddress(db, 'a', prop1)).toMatchObject({ name: 'Südhaus GmbH' });

		const logs = await db.select().from(auditLog).where(eq(auditLog.accountId, 'a'));
		expect(logs.filter((l) => l.entity === 'senderProfile').map((l) => l.action)).toEqual([
			'create',
			'create',
			'update',
			'update',
			'update',
			'create'
		]);
		expect(
			logs.filter((l) => l.entity === 'property' && l.entityId === prop1).map((l) => l.summary)
		).toEqual(['Absender „Nordhaus GbR“ zugeordnet', 'Absender auf Standard zurückgesetzt']);
		expect(await integrityProblems(db)).toEqual([]);
	});

	it('refuses deleting missing, default or in-use profiles, and deletes unused non-default profiles', async () => {
		const { propertyId } = await seedUnit(db, 'a');
		const def = await createSenderProfile(db, contextA, { ...senderOne, isDefault: true });
		const alt = await createSenderProfile(db, contextA, senderTwo);
		await assignPropertySenderProfile(db, contextA, propertyId, alt.id);

		expect(await deleteSenderProfile(db, contextA, 'missing')).toEqual({
			ok: false,
			reason: 'missing'
		});
		expect(await deleteSenderProfile(db, contextA, def.id)).toEqual({
			ok: false,
			reason: 'default'
		});
		expect(await deleteSenderProfile(db, contextA, alt.id)).toEqual({
			ok: false,
			reason: 'in_use'
		});

		await assignPropertySenderProfile(db, contextA, propertyId, null);
		expect(await deleteSenderProfile(db, contextA, alt.id)).toEqual({ ok: true });
		expect(await getSenderProfile(db, 'a', alt.id)).toBeUndefined();
		const logs = await db.select().from(auditLog).where(eq(auditLog.entity, 'senderProfile'));
		expect(logs.at(-1)).toMatchObject({ action: 'delete', entityId: alt.id });
	});

	it('enforces strict cross-account isolation', async () => {
		const { propertyId: propA } = await seedUnit(db, 'a');
		const senderB = await createSenderProfile(db, contextB, { ...senderTwo, isDefault: true });

		expect(await listSenderProfiles(db, 'a')).toEqual([]);
		expect(await getSenderProfile(db, 'a', senderB.id)).toBeUndefined();
		expect(await updateSenderProfile(db, contextA, senderB.id, senderOne)).toBe('missing');
		expect(await setDefaultSenderProfile(db, contextA, senderB.id)).toBe(false);
		expect(await deleteSenderProfile(db, contextA, senderB.id)).toEqual({
			ok: false,
			reason: 'missing'
		});
		expect(await assignPropertySenderProfile(db, contextA, propA, senderB.id)).toBe(false);
		expect(await assignPropertySenderProfile(db, contextB, propA, senderB.id)).toBe(false);
		// Passing another account's propertyId resolves to account b's default sender, never account a's.
		await updateLandlord(db, contextA, senderOne);
		expect(await landlordAddress(db, 'b', propA)).toMatchObject({ name: 'Nordhaus GbR' });
	});

	it('enforces the per-account quota of 50 sender profiles', async () => {
		await db.insert(senderProfiles).values(
			Array.from({ length: 50 }, (_, index) => ({
				accountId: 'a',
				landlordName: `Absender ${index + 1}`,
				isDefault: index === 0
			}))
		);
		await expect(createSenderProfile(db, contextA, senderTwo)).rejects.toMatchObject({
			status: 409
		});
	});
});

describe('landlordAddress fallback chain', () => {
	it('falls back from property sender to default profile, legacy accounts, and account name', async () => {
		const { propertyId } = await seedUnit(db, 'a');
		// Nothing set anywhere -> account name fallback, incomplete.
		expect(await landlordAddress(db, 'a', propertyId)).toEqual({
			name: 'Konto A',
			street: null,
			postalCode: null,
			city: null,
			complete: false
		});

		// Legacy accounts row without sender_profiles row -> used as fallback.
		await db.update(accounts).set(senderOne).where(eq(accounts.id, 'a'));
		expect(await landlordAddress(db, 'a', propertyId)).toMatchObject({
			name: 'Erika Vermieter',
			city: 'Berlin',
			complete: true
		});

		// Default sender profile takes precedence over legacy accounts row.
		const def = await createSenderProfile(db, contextA, {
			landlordName: null,
			street: 'Weg 5',
			postalCode: '10117',
			city: 'Berlin',
			isDefault: true
		});
		expect(await landlordAddress(db, 'a', propertyId)).toMatchObject({
			name: 'Konto A',
			street: 'Weg 5',
			complete: true
		});
		await updateSenderProfile(db, contextA, def.id, senderOne);
		expect(await landlordAddress(db, 'a', propertyId)).toMatchObject({
			name: 'Erika Vermieter',
			street: 'Hauptstraße 1',
			complete: true
		});

		// Assigned profile overrides default for that property only.
		const alt = await createSenderProfile(db, contextA, senderTwo);
		await assignPropertySenderProfile(db, contextA, propertyId, alt.id);
		expect(await landlordAddress(db, 'a', propertyId)).toMatchObject({
			name: 'Nordhaus GbR',
			city: 'Hamburg',
			complete: true
		});
		expect(await landlordAddress(db, 'a')).toMatchObject({
			name: 'Erika Vermieter',
			city: 'Berlin',
			complete: true
		});
	});
});

describe('per-property sender in documents and reports', () => {
	it('uses each property’s sender in statements, correspondence, certificates, reminders, tax report and tax package archive', async () => {
		const { propertyId: propA, unitId: unitA } = await seedUnit(db, 'a');
		const { propertyId: propB, unitId: unitB } = await seedUnit(db, 'a');
		const tenantId = await seedTenant(db, 'a');
		const leaseA = await seedLease(db, 'a', unitA, { tenantIds: [tenantId] });
		const leaseB = await seedLease(db, 'a', unitB, { tenantIds: [tenantId] });

		await updateLandlord(db, contextA, senderOne);
		const alt = await createSenderProfile(db, contextA, senderTwo);
		await assignPropertySenderProfile(db, contextA, propB, alt.id);

		// Operating cost statement input
		const stmtA = await loadStatementInput(db, 'a', propA, {
			start: '2025-01-01',
			end: '2025-12-31'
		});
		const stmtB = await loadStatementInput(db, 'a', propB, {
			start: '2025-01-01',
			end: '2025-12-31'
		});
		expect(stmtA?.landlord.name).toBe('Erika Vermieter');
		expect(stmtB?.landlord.name).toBe('Nordhaus GbR');

		// Correspondence (letterAudience)
		const audA = await letterAudience(db, 'a', propA);
		const audB = await letterAudience(db, 'a', propB);
		expect(audA.sender).toEqual(['Erika Vermieter', 'Hauptstraße 1', '10115 Berlin']);
		expect(audB.sender).toEqual(['Nordhaus GbR', 'Alsterweg 10', '20095 Hamburg']);

		// Lease certificate
		const certA = await buildLeaseCertificate(db, 'a', leaseA, 'mietschuldenfreiheit');
		const certB = await buildLeaseCertificate(db, 'a', leaseB, 'mietschuldenfreiheit');
		expect(certA?.letter.sender).toEqual(['Erika Vermieter', 'Hauptstraße 1', '10115 Berlin']);
		expect(certB?.letter.sender).toEqual(['Nordhaus GbR', 'Alsterweg 10', '20095 Hamburg']);

		// Reminder letter
		const rem = await createReminder(db, contextA, leaseB, {
			level: 1,
			date: '2025-03-10',
			paymentDeadline: '2025-03-24'
		});
		if (!rem?.ok) throw new Error('expected reminder');
		const remPdf = await reminderLetter(db, 'a', leaseB, rem.id);
		expect(remPdf?.letter.sender).toEqual(['Nordhaus GbR', 'Alsterweg 10', '20095 Hamburg']);

		// Tax report
		const propertyA = (await getProperty(db, 'a', propA))!;
		const propertyB = (await getProperty(db, 'a', propB))!;
		const pageA = await loadTaxOverview(db, 'a', propertyA, 2025);
		const pageB = await loadTaxOverview(db, 'a', propertyB, 2025);
		expect((await taxReport(db, 'a', propertyA, pageA)).subtitle).toContain(
			'Vermieter: Erika Vermieter, Hauptstraße 1, 10115 Berlin'
		);
		expect((await taxReport(db, 'a', propertyB, pageB)).subtitle).toContain(
			'Vermieter: Nordhaus GbR, Alsterweg 10, 20095 Hamburg'
		);

		// Tax package archive resolves distinct senders per property inside the loop
		const seen = new Map<string, string>();
		const original = taxModule.taxReportFor;
		vi.spyOn(taxModule, 'taxReportFor').mockImplementation((property, page, landlord) => {
			seen.set(property.id, landlord);
			return original(property, page, landlord);
		});
		const stream = await taxPackageZip(db, contextA, 2025, memoryStorage());
		const reader = stream.getReader();
		while (!(await reader.read()).done) {
			// Drain archive stream to execute entries generator.
		}
		expect(seen.get(propA)).toBe('Erika Vermieter, Hauptstraße 1, 10115 Berlin');
		expect(seen.get(propB)).toBe('Nordhaus GbR, Alsterweg 10, 20095 Hamburg');
	});
});
