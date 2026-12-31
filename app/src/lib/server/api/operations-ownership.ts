import { today } from '../../dates';
import { FULL_SHARE, MAX_OWNERS, sharesInYear, type OwnershipShare } from '../../domain/ownership';
import { parseCoOwner, parseShares } from '../../forms/ownership';
import {
	coOwnerOverview,
	deleteCoOwner,
	getCoOwner,
	ownershipHistory,
	removeShares,
	saveCoOwner,
	saveShares
} from '../ownership';
import { getProperty } from '../properties';
import { ApiError } from './errors';
import { flag, id, integer, text } from './fields';
import { schema, type InputObject } from './input';
import type { ApiContext, Operation } from './operations';

const year = integer('Calendar year. Defaults to the current year.', 1900, 9999);
const fromYear = integer('First calendar year of this distribution.', 1900, 9999);
const page = {
	limit: integer('Items per page, default 50.', 1, 200),
	offset: integer('Number to skip. Advance by limit while more is true.', 0)
};
const profile = {
	name: text('Distinct profile name, e.g. Anna Müller.', 120),
	iban: text('Optional IBAN. Does not change the bank account for rent.'),
	taxNumber: text('German Steuernummer of this co-owner.', 30),
	datevAdvisorNumber: text(
		'DATEV Beraternummer, 1001 to 9999999. Set both numbers on first use.',
		7
	),
	datevClientNumber: text('DATEV Mandantennummer, 1 to 99999. Set both numbers on first use.', 5)
};
const confirm = flag('Set true only after the account owner has confirmed this change.');

function actor({ caller: { user } }: ApiContext) {
	return { accountId: user.accountId, userId: user.id };
}

function confirmed(input: InputObject) {
	if (input.confirm !== true)
		throw new ApiError(400, 'confirmation_required', 'Ask the account owner to confirm first.');
}

function invalid(message: string): never {
	throw new ApiError(400, 'invalid_input', message);
}

function duplicate(): never {
	throw new ApiError(
		409,
		'duplicate',
		'A profile with this name exists. Use its coOwnerId or a distinct name.'
	);
}

async function findProfile({ db, caller }: ApiContext, id: string) {
	const profile = await getCoOwner(db, caller.user.accountId, id);
	if (!profile) throw new ApiError(404, 'not_found', 'Co-owner profile not found.');
	return profile;
}

/** Reuse the profile editor. A partial update retains omitted fields. Only explicit
 * clear flags remove stored details, as the API drops blank strings. */
async function storeProfile(context: ApiContext, input: InputObject) {
	const id = input.id ? String(input.id) : null;
	const current = id ? await findProfile(context, id) : null;
	if (
		current &&
		!Object.keys(profile).some((key) => input[key]) &&
		!input.clearIban &&
		!input.clearTaxNumber &&
		!input.clearDatevNumbers
	)
		invalid('Pass at least one profile field to update.');
	if (
		(input.clearIban && input.iban) ||
		(input.clearTaxNumber && input.taxNumber) ||
		(input.clearDatevNumbers && (input.datevAdvisorNumber || input.datevClientNumber))
	)
		invalid('Choose between setting and clearing each field.');
	const form = new FormData();
	const values = { ...current, ...input };
	form.set('name', String(values.name));
	if (values.iban && !input.clearIban) form.set('iban', String(values.iban));
	if (values.taxNumber && !input.clearTaxNumber) form.set('taxNumber', String(values.taxNumber));
	if (!input.clearDatevNumbers) {
		if (values.datevAdvisorNumber) form.set('advisorNumber', String(values.datevAdvisorNumber));
		if (values.datevClientNumber) form.set('clientNumber', String(values.datevClientNumber));
	}
	const parsed = parseCoOwner(form);
	if (!parsed.ok) invalid(Object.values(parsed.errors).join(' '));
	const result = await saveCoOwner(context.db, actor(context), id, parsed.data);
	if (result === 'duplicate') duplicate();
	if (result === 'missing') throw new ApiError(404, 'not_found', 'Co-owner profile not found.');
	return result;
}

function parseDistribution(rows: InputObject[]) {
	const form = new FormData();
	for (const row of rows) {
		form.append('coOwnerId', String(row.coOwnerId ?? ''));
		form.append('name', String(row.name ?? ''));
		form.append('percent', String(Number(row.basisPoints) / 100));
	}
	const parsed = parseShares(form);
	if (!parsed.ok) invalid(parsed.error);
	return parsed.shares;
}

function share({ coOwnerId, name, basisPoints }: OwnershipShare) {
	return { coOwnerId, name, basisPoints };
}

const selectedYear = (input: InputObject) => Number(input.year ?? today().slice(0, 4));

export const ownershipOperations: Operation[] = [
	{
		name: 'list_co_owners',
		description:
			'Lists co-owner profiles (Eigentümerprofile) and their property shares for one year, including archived properties. A share of 10000 basis points means 100%. used includes earlier and future years. No bank or tax details.',
		method: 'GET',
		path: '/co-owners',
		ownerOnly: true,
		scope: 'read',
		readOnly: true,
		input: schema({ year, unusedOnly: flag('Show only profiles unused in every year.'), ...page }),
		async run({ db, caller }, input) {
			const year = selectedYear(input);
			const overview = await coOwnerOverview(db, caller.user.accountId, year);
			const rows = input.unusedOnly ? overview.filter((profile) => !profile.used) : overview;
			const offset = Number(input.offset ?? 0);
			const end = offset + Number(input.limit ?? 50);
			return { year, profiles: rows.slice(offset, end), more: rows.length > end };
		}
	},
	{
		name: 'get_co_owner',
		description:
			'Returns a single private co-owner profile including IBAN, tax number and DATEV numbers. Requires owner management access.',
		method: 'GET',
		path: '/co-owners/{id}',
		ownerOnly: true,
		scope: 'manage',
		readOnly: true,
		input: schema({ id: id('co-owner') }, ['id']),
		run: (context, input) => findProfile(context, String(input.id))
	},
	{
		name: 'create_co_owner',
		description:
			'Creates a co-owner profile without property shares or account access. Use set_property_ownership to assign shares.',
		method: 'POST',
		path: '/co-owners',
		ownerOnly: true,
		scope: 'manage',
		readOnly: false,
		input: schema(profile, ['name']),
		run: storeProfile
	},
	{
		name: 'update_co_owner',
		description:
			'Changes a co-owner profile across all properties and years. Omitted fields keep their values.',
		method: 'POST',
		path: '/co-owners/{id}',
		ownerOnly: true,
		scope: 'manage',
		readOnly: false,
		input: schema(
			{
				id: id('co-owner'),
				...profile,
				clearIban: flag('Remove the saved IBAN.'),
				clearTaxNumber: flag('Remove the saved tax number.'),
				clearDatevNumbers: flag('Remove both DATEV numbers.')
			},
			['id']
		),
		run: storeProfile
	},
	{
		name: 'delete_co_owner',
		description:
			'Deletes an unused profile including personal data. Even past, future or archived property shares prevent deletion.',
		method: 'POST',
		path: '/co-owners/{id}/delete',
		ownerOnly: true,
		scope: 'manage',
		readOnly: false,
		destructive: true,
		input: schema({ id: id('co-owner'), confirm }, ['id', 'confirm']),
		async run(context, input) {
			confirmed(input);
			const id = String(input.id);
			if (!(await deleteCoOwner(context.db, actor(context), id)))
				throw new ApiError(
					409,
					'refused',
					'Only an existing unused co-owner profile can be deleted.'
				);
			return { id, deleted: true };
		}
	},
	{
		name: 'get_property_ownership',
		description:
			'Returns the effective co-owner shares (Eigentumsanteile) for a property and year, plus its changes newest first. 10000 basis points means 100%. These are distinct from the unit’s WEG shares. limit and offset apply to changes.',
		method: 'GET',
		path: '/properties/{id}/ownership',
		ownerOnly: true,
		scope: 'read',
		readOnly: true,
		input: schema({ id: id('property'), year, ...page }, ['id']),
		async run({ db, caller }, input) {
			const { accountId } = caller.user;
			const propertyId = String(input.id);
			if (!(await getProperty(db, accountId, propertyId)))
				throw new ApiError(404, 'not_found', 'Property not found.');
			const year = selectedYear(input);
			const history = await ownershipHistory(db, accountId, propertyId);
			const active = sharesInYear(history, year);
			const changes = [...Map.groupBy(history, (row) => row.fromYear)];
			const offset = Number(input.offset ?? 0);
			const end = offset + Number(input.limit ?? 50);
			return {
				propertyId,
				year,
				activeFromYear: active[0]?.fromYear ?? null,
				shares: active.map(share),
				changes: changes
					.slice(offset, end)
					.map(([fromYear, rows]) => ({ fromYear, shares: rows.map(share) })),
				more: changes.length > end
			};
		}
	},
	{
		name: 'set_property_ownership',
		description:
			'Sets the complete co-owner distribution starting with a calendar year until the next change. Replaces all shares starting in that year. Review get_property_ownership first. Earlier years and later changes remain intact.',
		method: 'POST',
		path: '/properties/{id}/ownership',
		ownerOnly: true,
		scope: 'manage',
		readOnly: false,
		destructive: true,
		input: schema(
			{
				id: id('property'),
				fromYear,
				confirm,
				shares: {
					type: 'array',
					minItems: 1,
					maxItems: MAX_OWNERS,
					description:
						'All shares in rounding order, totaling 10000 basis points. Use either an existing coOwnerId or a new name in each row.',
					items: schema(
						{
							coOwnerId: id('existing profile from list_co_owners'),
							name: profile.name,
							basisPoints: integer(
								'Hundredths of one percent, e.g. 3334 for 33.34%.',
								1,
								FULL_SHARE
							)
						},
						['basisPoints']
					)
				}
			},
			['id', 'fromYear', 'shares', 'confirm']
		),
		async run(context, input) {
			confirmed(input);
			const propertyId = String(input.id);
			const year = Number(input.fromYear);
			const distribution = parseDistribution(input.shares as InputObject[]);
			const outcome = await saveShares(context.db, actor(context), propertyId, year, distribution);
			if (outcome === 'missing') throw new ApiError(404, 'not_found', 'Property not found.');
			if (outcome === 'duplicate') duplicate();
			if (outcome !== 'saved') invalid('Check the selected co-owner profiles.');
			const history = await ownershipHistory(context.db, context.caller.user.accountId, propertyId);
			return { propertyId, fromYear: year, shares: sharesInYear(history, year).map(share) };
		}
	},
	{
		name: 'remove_property_ownership',
		description:
			'Removes just the distribution starting in fromYear. The previous shares, if any, apply until the next change. Profiles are kept.',
		method: 'POST',
		path: '/properties/{id}/ownership/remove',
		ownerOnly: true,
		scope: 'manage',
		readOnly: false,
		destructive: true,
		input: schema({ id: id('property'), fromYear, confirm }, ['id', 'fromYear', 'confirm']),
		async run(context, input) {
			confirmed(input);
			const propertyId = String(input.id);
			const year = Number(input.fromYear);
			if (!(await removeShares(context.db, actor(context), propertyId, year)))
				throw new ApiError(404, 'not_found', 'Ownership change not found.');
			return { propertyId, fromYear: year, removed: true };
		}
	}
];
