import { listRules } from '../bank/rules';
import { listPolicies } from '../insurance';
import { getLetting, listApplicants, listLettings } from '../lettings';
import { listCircles } from '../operating-costs';
import { getProperty } from '../properties';
import { listViewingSlots } from '../viewings';
import { ApiError } from './errors';
import { schema } from './input';
import type { Operation } from './operations';

// Reading what the writes of operations-records.ts and operations-workflows.ts need ids of and
// the other reads do not show: insurance, billing circles, bank rules and the Neuvermietung.

const id = (what: string) => ({ type: 'string' as const, description: `The id of the ${what}.` });

function notFound(what: string): never {
	throw new ApiError(404, 'not_found', `${what} not found.`);
}

/** A record without the hashes of its secret links, which say nothing to a reader. */
function withoutTokens<T extends object>(record: T): Partial<T> {
	return Object.fromEntries(
		Object.entries(record).filter(([key]) => !key.endsWith('TokenHash'))
	) as Partial<T>;
}

export const readOperations: Operation[] = [
	{
		name: 'list_insurance_policies',
		description:
			'Lists the insurance policies of a property with kind, insurer, premium and renewal. Amounts are integer euro cents.',
		method: 'GET',
		path: '/properties/{id}/insurance',
		scope: 'read',
		readOnly: true,
		input: schema({ id: id('property') }, ['id']),
		async run({ db, caller }, input) {
			const { accountId } = caller.user;
			if (!(await getProperty(db, accountId, String(input.id)))) notFound('Property');
			return listPolicies(db, accountId, String(input.id));
		}
	},
	{
		name: 'list_billing_circles',
		description:
			'Lists the billing circles (Abrechnungskreise) with their units, of one property or of all.',
		method: 'GET',
		path: '/billing-circles',
		scope: 'read',
		readOnly: true,
		input: schema({ propertyId: { type: 'string', description: 'Only of this property.' } }),
		run: ({ db, caller }, input) =>
			listCircles(db, caller.user.accountId, input.propertyId as string | undefined)
	},
	{
		name: 'list_bank_rules',
		description:
			'Lists the rules that assign bank transactions to a lease or a contra account by a pattern.',
		method: 'GET',
		path: '/bank-rules',
		scope: 'read',
		readOnly: true,
		input: schema(),
		run: ({ db, caller }) => listRules(db, caller.user.accountId)
	},
	{
		name: 'list_lettings',
		description:
			'Lists the Neuvermietungen: the unit, the terms offered and how many applicants are at which status. closedAt is set once it ended.',
		method: 'GET',
		path: '/lettings',
		scope: 'read',
		readOnly: true,
		input: schema(),
		run: async ({ db, caller }) =>
			(await listLettings(db, caller.user.accountId)).map(withoutTokens)
	},
	{
		name: 'get_letting',
		description:
			'Returns a Neuvermietung with its applicants (with their self-disclosure, status and proofs) and its viewing slots with the bookings. Amounts are integer euro cents.',
		method: 'GET',
		path: '/lettings/{id}',
		scope: 'read',
		readOnly: true,
		input: schema({ id: id('letting') }, ['id']),
		async run({ db, caller }, input) {
			const { accountId } = caller.user;
			const letting = await getLetting(db, accountId, String(input.id));
			if (!letting) notFound('Letting');
			const [applicants, slots] = await Promise.all([
				listApplicants(db, accountId, letting.id),
				listViewingSlots(db, accountId, letting.id)
			]);
			return {
				...withoutTokens(letting),
				applicants: applicants.map(withoutTokens),
				slots
			};
		}
	}
];
