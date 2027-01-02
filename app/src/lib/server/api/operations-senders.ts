import { parseSenderProfile } from '../../forms/auth';
import { landlordAddress } from '../accounts';
import type { AuditContext } from '../audit';
import { getProperty } from '../properties';
import {
	assignPropertySenderProfile,
	createSenderProfile,
	deleteSenderProfile,
	getSenderProfile,
	listSenderProfiles,
	setDefaultSenderProfile,
	updateSenderProfile
} from '../sender-profiles';
import { ApiError } from './errors';
import { flag, id, text } from './fields';
import { schema, type InputObject } from './input';
import type { ApiContext, Operation } from './operations';

const senderFields = {
	landlordName: text('Name on correspondence.', 200),
	street: text('Street and number.', 200),
	postalCode: text('Five digit postal code.', 10),
	city: text('City.', 200)
};

const confirm = flag('Set true only after the account owner has confirmed this change.');

function actor({ caller }: ApiContext): AuditContext {
	return { accountId: caller.user.accountId, userId: caller.user.id };
}

function confirmed(input: InputObject) {
	if (input.confirm !== true)
		throw new ApiError(400, 'confirmation_required', 'Ask the account owner to confirm first.');
}

function invalid(message: string): never {
	throw new ApiError(400, 'invalid_input', message);
}

function serialize(
	profile: Awaited<ReturnType<typeof getSenderProfile>> & { propertyCount?: number }
) {
	if (!profile) return null;
	return {
		id: profile.id,
		landlordName: profile.landlordName,
		street: profile.street,
		postalCode: profile.postalCode,
		city: profile.city,
		isDefault: profile.isDefault,
		...(profile.propertyCount !== undefined ? { propertyCount: profile.propertyCount } : {}),
		createdAt: profile.createdAt.toISOString()
	};
}

// REST in this app uses GET and POST only (matching operations-ownership.ts).
export const senderOperations: Operation[] = [
	{
		name: 'list_sender_profiles',
		description:
			'Lists all reusable landlord sender profiles (Absender) for this account, default first, with assigned property counts.',
		method: 'GET',
		path: '/settings/senders',
		ownerOnly: true,
		scope: 'manage',
		readOnly: true,
		input: schema(),
		async run({ db, caller }) {
			const profiles = await listSenderProfiles(db, caller.user.accountId);
			return { profiles: profiles.map((profile) => serialize(profile)) };
		}
	},
	{
		name: 'create_sender_profile',
		description:
			'Creates a reusable landlord sender profile. Setting isDefault to true replaces the previous default and mirrors its fields to the legacy account sender.',
		method: 'POST',
		path: '/settings/senders',
		ownerOnly: true,
		scope: 'manage',
		readOnly: false,
		input: schema({ ...senderFields, isDefault: flag('Make this profile the account default.') }, [
			'landlordName'
		]),
		async run(context, input) {
			const form = new FormData();
			for (const [key, value] of Object.entries(input)) {
				if (key in senderFields && value !== undefined && value !== null) {
					form.set(key, String(value));
				}
			}
			const parsed = parseSenderProfile(form);
			if (!parsed.ok) invalid(Object.values(parsed.errors).join(' '));
			const created = await createSenderProfile(context.db, actor(context), {
				...parsed.data,
				isDefault: input.isDefault === true
			});
			return serialize(created);
		}
	},
	{
		name: 'update_sender_profile',
		description:
			'Updates a sender profile. Omitted fields keep their values; pass clear flags to remove optional address fields. A non-empty landlordName is required when completing a nameless legacy default.',
		method: 'POST',
		path: '/settings/senders/{id}',
		ownerOnly: true,
		scope: 'manage',
		readOnly: false,
		input: schema(
			{
				id: id('sender profile'),
				...senderFields,
				clearStreet: flag('Remove the saved street.'),
				clearPostalCode: flag('Remove the saved postal code.'),
				clearCity: flag('Remove the saved city.')
			},
			['id']
		),
		async run(context, input) {
			const profileId = String(input.id);
			const current = await getSenderProfile(context.db, context.caller.user.accountId, profileId);
			if (!current) throw new ApiError(404, 'not_found', 'Sender profile not found.');
			if (
				!Object.keys(senderFields).some((key) => input[key] !== undefined) &&
				!input.clearStreet &&
				!input.clearPostalCode &&
				!input.clearCity
			) {
				invalid('Provide at least one sender field to update.');
			}
			if (
				(input.clearStreet && input.street !== undefined) ||
				(input.clearPostalCode && input.postalCode !== undefined) ||
				(input.clearCity && input.city !== undefined)
			) {
				invalid('Choose between setting and clearing each field.');
			}
			const merged = {
				landlordName: input.landlordName ?? current.landlordName,
				street: input.clearStreet ? null : (input.street ?? current.street),
				postalCode: input.clearPostalCode ? null : (input.postalCode ?? current.postalCode),
				city: input.clearCity ? null : (input.city ?? current.city)
			};
			const form = new FormData();
			for (const [key, value] of Object.entries(merged)) {
				if (value !== null && value !== undefined) form.set(key, String(value));
			}
			const parsed = parseSenderProfile(form);
			if (!parsed.ok) invalid(Object.values(parsed.errors).join(' '));
			const updated = await updateSenderProfile(context.db, actor(context), profileId, parsed.data);
			if (updated === 'missing') throw new ApiError(404, 'not_found', 'Sender profile not found.');
			return serialize(updated);
		}
	},
	{
		name: 'set_default_sender_profile',
		description:
			'Marks an existing sender profile as the account default for properties without an explicit sender.',
		method: 'POST',
		path: '/settings/senders/{id}/default',
		ownerOnly: true,
		scope: 'manage',
		readOnly: false,
		input: schema({ id: id('sender profile') }, ['id']),
		async run(context, input) {
			const profileId = String(input.id);
			if (!(await setDefaultSenderProfile(context.db, actor(context), profileId))) {
				throw new ApiError(404, 'not_found', 'Sender profile not found.');
			}
			return { id: profileId, isDefault: true };
		}
	},
	{
		name: 'delete_sender_profile',
		description:
			'Deletes a non-default sender profile that is not assigned to any property. Ask the owner to confirm first.',
		method: 'POST',
		path: '/settings/senders/{id}/delete',
		ownerOnly: true,
		scope: 'manage',
		readOnly: false,
		destructive: true,
		input: schema({ id: id('sender profile'), confirm }, ['id', 'confirm']),
		async run(context, input) {
			confirmed(input);
			const profileId = String(input.id);
			const outcome = await deleteSenderProfile(context.db, actor(context), profileId);
			if (!outcome.ok) {
				if (outcome.reason === 'missing') {
					throw new ApiError(404, 'not_found', 'Sender profile not found.');
				}
				throw new ApiError(
					409,
					'refused',
					outcome.reason === 'default'
						? 'The default sender profile cannot be deleted.'
						: 'Unassign all properties from this sender profile before deleting it.'
				);
			}
			return { id: profileId, deleted: true };
		}
	},
	{
		name: 'get_property_sender',
		description:
			'Returns the sender profile assigned to a property (or null when using the default) and the resolved sender address.',
		method: 'GET',
		path: '/properties/{id}/sender',
		ownerOnly: true,
		scope: 'manage',
		readOnly: true,
		input: schema({ id: id('property') }, ['id']),
		async run({ db, caller }, input) {
			const propertyId = String(input.id);
			const property = await getProperty(db, caller.user.accountId, propertyId);
			if (!property) throw new ApiError(404, 'not_found', 'Property not found.');
			const effective = await landlordAddress(db, caller.user.accountId, propertyId);
			return {
				propertyId,
				senderProfileId: property.senderProfileId,
				effective
			};
		}
	},
	{
		name: 'assign_property_sender',
		description:
			'Assigns a sender profile to a property, or resets the property to the account default with clear: true.',
		method: 'POST',
		path: '/properties/{id}/sender',
		ownerOnly: true,
		scope: 'manage',
		readOnly: false,
		input: schema(
			{
				id: id('property'),
				senderProfileId: id('sender profile from list_sender_profiles'),
				clear: flag('Set true to reset this property to the account default sender.')
			},
			['id']
		),
		async run(context, input) {
			const propertyId = String(input.id);
			const clear = input.clear === true;
			const senderProfileId =
				typeof input.senderProfileId === 'string' && input.senderProfileId
					? input.senderProfileId
					: null;
			if (clear === (senderProfileId !== null)) {
				invalid('Provide either senderProfileId or clear: true.');
			}
			if (
				!(await assignPropertySenderProfile(
					context.db,
					actor(context),
					propertyId,
					clear ? null : senderProfileId
				))
			) {
				throw new ApiError(404, 'not_found', 'Property or sender profile not found.');
			}
			const effective = await landlordAddress(
				context.db,
				context.caller.user.accountId,
				propertyId
			);
			return {
				propertyId,
				senderProfileId: clear ? null : senderProfileId,
				effective
			};
		}
	}
];
