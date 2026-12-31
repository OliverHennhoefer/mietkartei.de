import { today } from '#lib/dates.ts';
import { contraAccountTotals, listContraAccounts } from '#lib/server/bank/contra-accounts.ts';
import { listProperties } from '#lib/server/properties.ts';
import { requireAccount } from '#lib/server/session.ts';
import { accounts } from '#lib/server/commands/records.ts';
import { recordActions } from '#lib/server/commands/web.ts';
import type { Actions, PageServerLoad } from './$types';

// Gegenkonten: the landlord's own accounts of their bookkeeping, with what was booked to each
// in the year ?jahr= (default: this year). Six queries per page (the accounts, the properties,
// four sums). ?bearbeiten=<id> opens one in the edit dialog.
export const load: PageServerLoad = async ({ locals, url }) => {
	const accountId = requireAccount(locals);
	const thisYear = Number(today().slice(0, 4));
	const asked = Number(url.searchParams.get('jahr'));
	const year = Number.isInteger(asked) && asked >= 2000 && asked <= thisYear ? asked : thisYear;
	// A bookmarked year can have dropped out of the six shortcuts since New Year.
	const years = Array.from({ length: 6 }, (_, index) => thisYear - index);
	if (!years.includes(year)) years.push(year);
	const [contraAccounts, properties, totals] = await Promise.all([
		listContraAccounts(locals.db, accountId),
		listProperties(locals.db, accountId, { archived: true }),
		contraAccountTotals(locals.db, accountId, year)
	]);
	const editing =
		contraAccounts.find((account) => account.id === url.searchParams.get('bearbeiten')) ?? null;
	return {
		contraAccounts,
		year,
		years,
		totals: Object.fromEntries(
			[...totals].map(([id, total]) => [id ?? 'none', total] as const)
		) as Record<string, { amount: number; count: number }>,
		editing,
		properties: properties.map((property) => ({
			id: property.id,
			name: property.archivedAt ? `${property.name} (archiviert)` : property.name
		}))
	};
};

export const actions: Actions = recordActions(accounts, '/bank/gegenkonten', 'gegenkonto');
