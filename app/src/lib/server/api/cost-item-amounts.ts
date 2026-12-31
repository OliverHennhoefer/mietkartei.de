import type { UnitAmount } from '../operating-costs/cost-items';
import { fuels } from '../db/schema';
import { ApiError } from './errors';
import { flag, id, integer, MAX_CENTS, number, oneOf } from './fields';
import { InputError, parseInput, schema, type Field, type InputObject } from './input';

/** Matches FormParser.number so create_cost_item never saves values update_cost_item rejects. */
const MAX_MEASURE = 1_000_000_000;

/** The same units and limits on create and update. The update form converts co2Cost to euros. */
export const heatingFields = {
	fuel: oneOf(fuels, 'Heating costs only: the fuel, for the CO₂ split.'),
	fuelKwh: number('Heating costs only: fuel used in kWh.', 0, MAX_MEASURE),
	co2Kg: number(
		'Heating costs only: CO₂ emissions in kg. Estimated from kWh for gas, oil and LPG if omitted.',
		0,
		MAX_MEASURE
	),
	co2Cost: integer('Heating costs only: CO₂ cost on the bill in euro cents.', 0, MAX_CENTS),
	co2AlreadyDeducted: flag(
		'Direct bills only. The amount and all assigned shares already exclude the landlord CO₂ amount. Requires fuel, co2Kg and co2Cost.'
	)
};

// The browser form clears consumption figures when fuel is absent. API callers
// need a refusal instead of success for figures that would never be saved.
export function validateHeatingFigures(input: InputObject) {
	if (!input.fuel && (input.fuelKwh != null || input.co2Kg != null || input.co2Cost != null))
		throw new ApiError(
			400,
			'invalid_input',
			'Provide "fuel" with fuel consumption or CO₂ figures.'
		);
	if (input.co2AlreadyDeducted && (!input.fuel || input.co2Kg == null || input.co2Cost == null))
		throw new ApiError(
			400,
			'invalid_input',
			'Provide "fuel", "co2Kg" and "co2Cost" when the landlord share has already been deducted.'
		);
}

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
