import { beforeEach, describe, expect, it } from 'vitest';
import type { ApiCaller } from '../api-keys';
import type { Database } from '../db';
import { createSenderProfile } from '../sender-profiles';
import { contextB, managerA, ownerA, seedUnit, testDatabase } from '../testing';
import { listTools } from './mcp';
import { operationByName } from './operations';
import { runOperation } from './request';

let db: Database;
const owner: ApiCaller = { user: ownerA, keyId: 'owner', scope: 'manage' };
const call = (name: string, input: Record<string, unknown> = {}, caller = owner) =>
	runOperation(db, caller, operationByName.get(name)!, input);

beforeEach(async () => {
	db = await testDatabase();
});

describe('sender profile API/MCP operations', () => {
	it('requires owner role and manage scope', async () => {
		const names = [
			'list_sender_profiles',
			'create_sender_profile',
			'update_sender_profile',
			'set_default_sender_profile',
			'delete_sender_profile',
			'get_property_sender',
			'assign_property_sender'
		];
		for (const name of names) {
			expect(listTools(owner).map((tool) => tool.name)).toContain(name);
			for (const denied of [
				{ ...owner, scope: 'write' as const },
				{ ...owner, user: managerA }
			]) {
				expect(listTools(denied).map((tool) => tool.name)).not.toContain(name);
				await expect(call(name, {}, denied)).rejects.toMatchObject({ status: 403 });
			}
		}
	});

	it('supports full lifecycle, property assignment, validation and cross-account isolation', async () => {
		const { propertyId } = await seedUnit(db, 'a');
		const foreign = await createSenderProfile(db, contextB, {
			landlordName: 'Fremd',
			street: null,
			postalCode: null,
			city: null
		});

		await expect(call('create_sender_profile', { landlordName: '   ' })).rejects.toMatchObject({
			status: 400
		});
		await expect(
			call('create_sender_profile', { landlordName: 'Test', postalCode: '123' })
		).rejects.toMatchObject({ status: 400 });

		const first = (await call('create_sender_profile', {
			landlordName: 'Erika Vermieter',
			street: 'Hauptstraße 1',
			postalCode: '10115',
			city: 'Berlin',
			isDefault: true
		})) as { id: string; isDefault: boolean };
		const second = (await call('create_sender_profile', {
			landlordName: 'Nordhaus GbR',
			street: 'Alsterweg 10',
			postalCode: '20095',
			city: 'Hamburg'
		})) as { id: string };

		await expect(call('update_sender_profile', { id: second.id })).rejects.toMatchObject({
			status: 400
		});
		await expect(
			call('update_sender_profile', { id: second.id, street: 'X', clearStreet: true })
		).rejects.toMatchObject({ status: 400 });
		await expect(
			call('update_sender_profile', { id: foreign.id, city: 'Köln' })
		).rejects.toMatchObject({ status: 404 });

		expect(
			await call('update_sender_profile', {
				id: second.id,
				city: 'Bremen',
				clearStreet: true,
				clearPostalCode: true
			})
		).toMatchObject({
			id: second.id,
			landlordName: 'Nordhaus GbR',
			street: null,
			postalCode: null,
			city: 'Bremen'
		});
		expect(await call('update_sender_profile', { id: second.id, clearCity: true })).toMatchObject({
			id: second.id,
			city: null
		});
		await expect(
			call('update_sender_profile', { id: second.id, postalCode: '20095', clearPostalCode: true })
		).rejects.toMatchObject({ status: 400 });
		await expect(
			call('update_sender_profile', { id: second.id, city: 'Köln', clearCity: true })
		).rejects.toMatchObject({ status: 400 });
		await expect(
			call('update_sender_profile', { id: second.id, postalCode: '123' })
		).rejects.toMatchObject({ status: 400 });
		await expect(
			call('update_sender_profile', { id: second.id, city: 'Bremen' })
		).resolves.toMatchObject({ id: second.id, city: 'Bremen' });

		// Assign & read property sender
		await expect(call('get_property_sender', { id: 'missing' })).rejects.toMatchObject({
			status: 404
		});
		await expect(call('set_default_sender_profile', { id: foreign.id })).rejects.toMatchObject({
			status: 404
		});
		await expect(
			call('delete_sender_profile', { id: foreign.id, confirm: true })
		).rejects.toMatchObject({ status: 404 });
		await expect(call('assign_property_sender', { id: propertyId })).rejects.toMatchObject({
			status: 400
		});
		await expect(
			call('assign_property_sender', { id: propertyId, senderProfileId: second.id, clear: true })
		).rejects.toMatchObject({ status: 400 });
		await expect(
			call('assign_property_sender', { id: propertyId, senderProfileId: foreign.id })
		).rejects.toMatchObject({ status: 404 });
		await expect(
			call('assign_property_sender', { id: 'missing', clear: true })
		).rejects.toMatchObject({ status: 404 });

		expect(
			await call('assign_property_sender', { id: propertyId, senderProfileId: second.id })
		).toMatchObject({
			propertyId,
			senderProfileId: second.id,
			effective: { name: 'Nordhaus GbR', city: 'Bremen' }
		});
		expect(await call('get_property_sender', { id: propertyId })).toMatchObject({
			propertyId,
			senderProfileId: second.id,
			effective: { name: 'Nordhaus GbR' }
		});

		expect(await call('list_sender_profiles')).toMatchObject({
			profiles: [
				{ id: first.id, isDefault: true, propertyCount: 0 },
				{ id: second.id, isDefault: false, propertyCount: 1 }
			]
		});

		// Delete protection and confirmation
		await expect(
			call('delete_sender_profile', { id: second.id, confirm: false })
		).rejects.toMatchObject({
			code: 'confirmation_required'
		});
		await expect(
			call('delete_sender_profile', { id: first.id, confirm: true })
		).rejects.toMatchObject({
			status: 409
		});
		await expect(
			call('delete_sender_profile', { id: second.id, confirm: true })
		).rejects.toMatchObject({
			status: 409
		});

		// Switch default and clear property assignment so old default can be deleted
		expect(await call('set_default_sender_profile', { id: second.id })).toEqual({
			id: second.id,
			isDefault: true
		});
		expect(await call('assign_property_sender', { id: propertyId, clear: true })).toMatchObject({
			propertyId,
			senderProfileId: null,
			effective: { name: 'Nordhaus GbR' }
		});
		expect(await call('delete_sender_profile', { id: first.id, confirm: true })).toEqual({
			id: first.id,
			deleted: true
		});
	});
});
