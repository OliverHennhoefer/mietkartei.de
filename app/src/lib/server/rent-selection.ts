import { fail } from '@sveltejs/kit';
import { sha256Hex } from '../encoding';

// SvelteKit keeps selected keys in the tab's history. Keep names, amounts and
// other booking details out of that storage while detecting changed offers.
export function withRentKeys<T extends { snapshot: unknown[] }>(offers: T[]) {
	return Promise.all(
		offers.map(async ({ snapshot, ...offer }) => ({
			...offer,
			key: await sha256Hex(JSON.stringify(snapshot))
		}))
	);
}

// Each checkbox carries a snapshot of the proposed booking. Only accept an exact subset
// of the fresh, account-scoped offers, never amounts or lease ids parsed from the POST.
export function selectedRent<T extends { key: string; amount: number }>(
	form: FormData,
	offers: readonly T[]
) {
	const values = form.getAll('selection');
	const keys = new Set(values);
	const selected = offers.filter((offer) => keys.has(offer.key));
	if (!selected.length || selected.length !== values.length || keys.size !== values.length)
		return null;
	return {
		selected,
		count: selected.length,
		amount: selected.reduce((sum, offer) => sum + offer.amount, 0)
	};
}

export function selectionChanged() {
	return fail(409, {
		message: 'Die Auswahl ist nicht mehr aktuell. Es wurde nichts gebucht. Prüfe die Liste erneut.'
	});
}
