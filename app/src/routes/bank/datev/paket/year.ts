import { error } from '@sveltejs/kit';
import { MIN_YEAR, today } from '#lib/dates.ts';

/** Reject an invalid explicit year instead of silently downloading another year's records. */
export function packageYear(url: URL) {
	const currentYear = Number(today().slice(0, 4));
	const value = url.searchParams.get('jahr') ?? String(currentYear - 1);
	const year = Number(value);
	if (!/^\d{4}$/.test(value) || year < MIN_YEAR || year > currentYear) {
		error(400, `Wähle ein Jahr zwischen ${MIN_YEAR} und ${currentYear}.`);
	}
	return { year, currentYear };
}
