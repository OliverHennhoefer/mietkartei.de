import { ApiError } from './errors';
import type { InputObject } from './input';

/** Blank strings count as omitted in the API. Only an explicit switch clears a saved value. */
export function optionalText(
	input: InputObject,
	field: string,
	clear: string,
	current: string | null
) {
	if (input[clear] && input[field] !== undefined) {
		throw new ApiError(400, 'invalid_input', `Pass either "${field}" or "${clear}".`);
	}
	return input[clear] ? null : ((input[field] as string | undefined) ?? current);
}
