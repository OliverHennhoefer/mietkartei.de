import { json } from '@sveltejs/kit';
import { cappingOrdinanceForProperty } from '#lib/server/municipalities.ts';
import { requireAccount } from '#lib/server/session.ts';
import { germanStates, type GermanState } from '#lib/working-days.ts';
import type { RequestHandler } from './$types';

/** Lightweight authenticated lookup so property forms can hint at 15 % ordinances without bundling municipality data. */
export const GET: RequestHandler = async ({ locals, url }) => {
	requireAccount(locals);
	const postalCode = (url.searchParams.get('plz') ?? '').trim();
	const city = (url.searchParams.get('ort') ?? '').trim();
	const rawState = (url.searchParams.get('land') ?? '').trim().toUpperCase();
	const state = germanStates.find((item): item is GermanState => item === rawState) ?? null;
	if (!/^\d{5}$/.test(postalCode) || !city) {
		return json({ capping: null });
	}
	const { capping } = cappingOrdinanceForProperty({ postalCode, city, state });
	return json({ capping });
};
