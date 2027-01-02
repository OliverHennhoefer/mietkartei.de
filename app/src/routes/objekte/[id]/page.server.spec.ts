import { beforeEach, describe, expect, it } from 'vitest';
import type { Database } from '#lib/server/db/index.ts';
import { updateLandlord } from '#lib/server/accounts.ts';
import { createSenderProfile } from '#lib/server/sender-profiles.ts';
import {
	contextA,
	contextB,
	outcome,
	routeEvent,
	seedUnit,
	testDatabase
} from '#lib/server/testing.ts';
import { actions, load } from './+page.server';

let db: Database;

beforeEach(async () => {
	db = await testDatabase();
});

describe('objekte/[id] senderProfile', () => {
	it('loads sender profiles and effective sender, assigns and clears per property', async () => {
		const { propertyId } = await seedUnit(db, 'a');
		await updateLandlord(db, contextA, {
			landlordName: 'Standard Vermieter',
			street: 'Hauptstraße 1',
			postalCode: '10115',
			city: 'Berlin'
		});
		const alt = await createSenderProfile(db, contextA, {
			landlordName: 'Hausverwaltung Nord',
			street: 'Alsterweg 5',
			postalCode: '20095',
			city: 'Hamburg'
		});
		const foreign = await createSenderProfile(db, contextB, {
			landlordName: 'Fremd',
			street: null,
			postalCode: null,
			city: null
		});

		const initial = await outcome(() => load(routeEvent(db, { params: { id: propertyId } })));
		expect(initial).toMatchObject({
			data: {
				landlord: { landlordName: 'Standard Vermieter' },
				effectiveLandlord: { name: 'Standard Vermieter', complete: true },
				senderProfiles: [
					{ landlordName: 'Standard Vermieter', isDefault: true },
					{ id: alt.id, landlordName: 'Hausverwaltung Nord', isDefault: false }
				]
			}
		});

		expect(
			await outcome(() =>
				actions.senderProfile(
					routeEvent(db, { params: { id: propertyId }, form: { senderProfileId: alt.id } })
				)
			)
		).toEqual({ redirect: `/objekte/${propertyId}#absender` });

		expect(await outcome(() => load(routeEvent(db, { params: { id: propertyId } })))).toMatchObject(
			{
				data: {
					effectiveLandlord: { name: 'Hausverwaltung Nord', city: 'Hamburg', complete: true }
				}
			}
		);

		// Rejects cross-account sender profile.
		expect(
			await outcome(() =>
				actions.senderProfile(
					routeEvent(db, { params: { id: propertyId }, form: { senderProfileId: foreign.id } })
				)
			)
		).toMatchObject({ error: 404 });

		// Empty string resets property back to default sender.
		expect(
			await outcome(() =>
				actions.senderProfile(
					routeEvent(db, { params: { id: propertyId }, form: { senderProfileId: '' } })
				)
			)
		).toEqual({ redirect: `/objekte/${propertyId}#absender` });

		expect(await outcome(() => load(routeEvent(db, { params: { id: propertyId } })))).toMatchObject(
			{ data: { effectiveLandlord: { name: 'Standard Vermieter', city: 'Berlin' } } }
		);
	});
});
