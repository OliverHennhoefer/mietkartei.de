import type { UnitAmount } from '../operating-costs/cost-items';
import { id, integer, MAX_CENTS } from './fields';
import { InputError, parseInput, schema, type Field, type InputObject } from './input';

export const unitAmountsField: Field = {
	type: 'array',
	description:
		'Only for a direct allocation key (Beträge je Einheit). For each unit in the billing circle give either one amount for the unit or, after a tenant change or partial vacancy, amounts per lease of the same sign. A list replaces all amounts, [] clears them.',
	items: schema(
		{
			unitId: id('unit'),
			leaseId: id('lease of this unit during the billing period, if split by lease'),
			amount: integer(
				'Amount in euro cents. Negative for a credit note. Zero is not stored.',
				-MAX_CENTS,
				MAX_CENTS
			)
		},
		['unitId', 'amount']
	)
};

/** The API omits an optional id. A whole-unit amount in storage has a null lease id. */
export function unitAmountsOf(input: InputObject): UnitAmount[] | undefined {
	return (input.unitAmounts as InputObject[] | undefined)?.map((row) => ({
		unitId: String(row.unitId),
		leaseId: (row.leaseId as string | undefined) ?? null,
		amount: Number(row.amount)
	}));
}

/**
 * The update operation passes the array through the form as JSON. Validate it here too:
 * the action can be posted directly. Missing keeps the amounts, null means malformed.
 */
export function readUnitAmounts(form: FormData): UnitAmount[] | undefined | null {
	const entries = form.getAll('unitAmounts');
	if (entries.length === 0) return undefined;
	if (entries.length !== 1 || typeof entries[0] !== 'string') return null;
	try {
		const input = parseInput(
			{ unitAmounts: JSON.parse(entries[0]) },
			schema({ unitAmounts: unitAmountsField }, ['unitAmounts'])
		);
		return unitAmountsOf(input);
	} catch (error) {
		if (error instanceof SyntaxError || error instanceof InputError) return null;
		throw error;
	}
}
