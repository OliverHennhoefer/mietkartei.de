import { MAX_YEAR, MIN_YEAR } from '../dates';
import type { AssociationKeyVersion } from '../domain/association-keys';
import { FormParser } from './fields';

export function parseAssociationKey(form: FormData) {
	const parser = new FormParser<AssociationKeyVersion>(form);
	const name = parser.text('name', { max: 50 });
	const fromYear = parser.number('fromYear', { min: MIN_YEAR, max: MAX_YEAR, integer: true });
	const share = parser.number('share');
	const total = parser.number('total');
	if (total === 0) parser.fail('total', 'Die Summe muss über 0 liegen.');
	else if (share !== null && total !== null && share > total) {
		parser.fail('share', 'Der Anteil der Wohnung kann nicht größer sein als die Summe.');
	}
	return parser.resultWithValues(() => ({
		name,
		fromYear: fromYear!,
		share: share!,
		total: total!
	}));
}
