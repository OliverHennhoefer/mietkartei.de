import { FULL_SHARE, MAX_OWNERS, parseShare, percentOf } from '../domain/ownership';
import { singleLine } from '../domain/address';
import { parseDatevNumbers } from './bank';
import { FormParser } from './fields';

export type ShareInput = { coOwnerId: string; name: string; basisPoints: number };
export const nameKey = (name: string) => name.normalize().toLocaleLowerCase('de');

export function parseShares(form: FormData) {
	const ids = form.getAll('coOwnerId');
	const names = form.getAll('name');
	const percentages = form.getAll('percent');
	if (
		!ids.length ||
		ids.length > MAX_OWNERS ||
		ids.length !== names.length ||
		ids.length !== percentages.length
	) {
		return { ok: false as const, error: 'Bitte prüfe die Anzahl der Eigentümer.' };
	}
	const seen = new Set<string>();
	const shares: ShareInput[] = [];
	let total = 0;
	for (const [i, id] of ids.entries()) {
		const input = names[i];
		const percent = percentages[i];
		if (typeof id !== 'string' || typeof input !== 'string' || typeof percent !== 'string') {
			return { ok: false as const, error: 'Bitte prüfe die Eingaben.' };
		}
		const name = singleLine(input);
		if (!id && !name && !percent.trim()) continue;
		if (id.length > 64 || name.length > 120 || Boolean(id) === Boolean(name)) {
			return {
				ok: false as const,
				error: `Zeile ${i + 1}: Wähle ein Profil oder gib einen neuen Namen mit höchstens 120 Zeichen ein.`
			};
		}
		const key = id ? 'id:' + id : 'name:' + nameKey(name);
		if (seen.has(key))
			return { ok: false as const, error: 'Jedes Profil darf nur einmal vorkommen.' };
		seen.add(key);
		const basisPoints = parseShare(percent);
		if (!basisPoints)
			return {
				ok: false as const,
				error: `Zeile ${i + 1}: Bitte gib einen Anteil zwischen 0,01 und 100 % mit höchstens zwei Nachkommastellen ein.`
			};
		total += basisPoints;
		shares.push({ coOwnerId: id, name, basisPoints });
	}
	if (total !== FULL_SHARE) {
		return {
			ok: false as const,
			error: `Die Anteile ergeben ${percentOf(total)} %. Zusammen müssen es 100 % sein.`
		};
	}
	return { ok: true as const, shares };
}

export type CoOwnerInput = {
	name: string;
	iban: string | null;
	taxNumber: string | null;
	advisorNumber: string | null;
	clientNumber: string | null;
};

export function parseCoOwner(form: FormData) {
	const parser = new FormParser<CoOwnerInput>(form);
	const name = singleLine(parser.text('name', { max: 120 }));
	if (!name) parser.fail('name', 'Bitte gib einen Namen ein.');
	const iban = parser.iban('iban', { required: false });
	const taxNumber = parser.optionalText('taxNumber', 30);
	if (taxNumber && !/^\d[\d /-]*\d$/.test(taxNumber))
		parser.fail('taxNumber', 'Bitte prüfe die Steuernummer.');
	const advisor = parser.optionalText('advisorNumber', 7);
	const client = parser.optionalText('clientNumber', 5);
	const datev = advisor || client ? parseDatevNumbers(form) : null;
	if (datev && !datev.ok) Object.assign(parser.errors, datev.errors);
	return parser.resultWithValues(() => ({
		name,
		iban,
		taxNumber,
		advisorNumber: datev?.ok ? datev.data.advisorNumber : null,
		clientNumber: datev?.ok ? datev.data.clientNumber : null
	}));
}
