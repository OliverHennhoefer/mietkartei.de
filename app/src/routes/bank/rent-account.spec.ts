import { expect, it } from 'vitest';
import { arrearsEntries } from '#lib/server/arrears-notices.ts';
import { bankDataDates, deleteBankAccount } from '#lib/server/bank/accounts.ts';
import { leaseRecipient } from '#lib/server/bank/rent-account.ts';
import { bankAccounts } from '#lib/server/db/schema.ts';
import { getLease } from '#lib/server/leases.ts';
import {
	contextA,
	managerA,
	outcome,
	routeEvent,
	seedLease,
	seedUnit,
	testDatabase
} from '#lib/server/testing.ts';
import { actions as propertyActions, load as propertyPage } from '../objekte/[id]/+page.server';
import { actions as leaseActions } from '../vertraege/[id]/+page.server';
import { actions as bankActions } from './konten/+page.server';

it('lets only the owner assign an own account and refuses to delete active assignments', async () => {
	const db = await testDatabase();
	const { propertyId, unitId } = await seedUnit(db, 'a');
	const leaseId = await seedLease(db, 'a', unitId);
	const other = await seedUnit(db, 'b');
	const recipient = async () => leaseRecipient(db, 'a', (await getLease(db, 'a', leaseId))!);
	const post = (
		entity: 'lease' | 'property',
		bankAccountId: string,
		manager = false,
		id = entity === 'lease' ? leaseId : propertyId
	) =>
		outcome(() =>
			(entity === 'lease' ? leaseActions : propertyActions).rentAccount(
				routeEvent(db, {
					params: { id },
					form: { bankAccountId },
					user: manager ? managerA : undefined
				})
			)
		);
	expect((await recipient()).iban).toBeNull();
	await db.insert(bankAccounts).values([
		{
			accountId: 'a',
			id: 'primary',
			name: 'Miete',
			holder: 'Haus',
			iban: 'DE89370400440532013000',
			fromProfile: true
		},
		{ accountId: 'b', id: 'foreign', name: 'Fremd', holder: 'B', iban: 'DE89370400440532013000' }
	]);
	expect(await recipient()).toMatchObject({ paymentHolder: 'Haus', bankName: 'Commerzbank' });
	expect(await bankDataDates(db, 'a', '2026-01-01')).toEqual([]);
	await db.insert(bankAccounts).values({
		accountId: 'a',
		id: 'secondary',
		name: 'Zweitkonto',
		holder: 'Erika',
		iban: 'DE02120300000000202051'
	});
	expect((await recipient()).iban).toBeNull();
	expect(
		await propertyPage(routeEvent(db, { user: managerA, params: { id: propertyId } }))
	).toMatchObject({ banks: null });
	for (const entity of ['property', 'lease'] as const) {
		expect(await post(entity, 'primary', true)).toMatchObject({ error: 403 });
		expect(await post(entity, 'foreign')).toMatchObject({ error: 404 });
	}
	expect(await post('property', 'primary', false, other.propertyId)).toMatchObject({ error: 404 });
	expect(await post('property', 'primary')).toEqual({
		redirect: `/objekte/${propertyId}#mietkonto`
	});
	expect((await recipient()).paymentHolder).toBe('Haus');
	expect(await post('lease', 'secondary')).toEqual({ redirect: `/vertraege/${leaseId}#mietkonto` });
	expect((await recipient()).paymentHolder).toBe('Erika');
	expect(await deleteBankAccount(db, contextA, 'primary')).toBe('assigned');
	expect(
		await outcome(() => bankActions.delete(routeEvent(db, { form: { id: 'secondary' } })))
	).toMatchObject({ fail: 400, data: { message: expect.stringContaining('Mietkonto') } });
	await post('lease', '');
	expect((await recipient()).paymentHolder).toBe('Haus');
	await post('property', '');
	expect((await recipient()).iban).toBeNull();
	expect(await deleteBankAccount(db, contextA, 'secondary')).toBe('deleted');
});

it('keeps rent alerts for a recipient created from the property without a bank import', async () => {
	const db = await testDatabase();
	const { unitId } = await seedUnit(db, 'a');
	await seedLease(db, 'a', unitId, { startDate: '2026-01-01' });
	const alerts = () => arrearsEntries(db, 'a', 'https://example.org', '2026-01-15');
	expect(await alerts()).toHaveLength(1);
	const form = { name: 'Briefe', iban: 'DE02120300000000202051', holder: 'Erika Muster' };
	expect(
		await outcome(() =>
			bankActions.create(routeEvent(db, { url: '/bank/konten?neu=mietkonto&/create', form }))
		)
	).toHaveProperty('data');
	expect(await alerts()).toHaveLength(1);
	expect(await bankDataDates(db, 'a', '2026-01-15')).toEqual([]);
});

it('requires a real holder for a migrated recipient and lets the owner supply it', async () => {
	const db = await testDatabase();
	const { unitId } = await seedUnit(db, 'a');
	const leaseId = await seedLease(db, 'a', unitId);
	const iban = 'DE02120300000000202051';
	await db.insert(bankAccounts).values({
		id: 'migrated',
		accountId: 'a',
		holder: '',
		iban,
		name: 'Hausbank',
		fromProfile: true,
		ledgerNumber: '1200'
	});
	const recipient = async () => leaseRecipient(db, 'a', (await getLease(db, 'a', leaseId))!);
	expect((await recipient()).iban).toBeNull();
	const form = { id: 'migrated', holder: 'Vera Vermieterin', ledgerNumber: '1200' };
	expect(
		await outcome(() => bankActions.ledger(routeEvent(db, { form, user: managerA })))
	).toMatchObject({ error: 403 });
	expect(
		await outcome(() => bankActions.ledger(routeEvent(db, { form: { ...form, holder: ' ' } })))
	).toMatchObject({ fail: 400 });
	expect(await outcome(() => bankActions.ledger(routeEvent(db, { form })))).toMatchObject({
		redirect: '/bank/konten'
	});
	expect(await recipient()).toMatchObject({ iban, paymentHolder: form.holder });
	expect(await db.select().from(bankAccounts)).toMatchObject([{ iban, ledgerNumber: '1200' }]);
});
