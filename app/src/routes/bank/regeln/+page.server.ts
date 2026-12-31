import { error } from '@sveltejs/kit';
import { contraAccountLabel, listContraAccounts } from '#lib/server/bank/contra-accounts.ts';
import { listRules } from '#lib/server/bank/rules.ts';
import { leaseOptions } from '#lib/server/bank/transactions.ts';
import { listLeases } from '#lib/server/leases.ts';
import { auditContext, requireAccount } from '#lib/server/session.ts';
import { rules } from '#lib/server/commands/records.ts';
import { recordActions } from '#lib/server/commands/web.ts';
import type { Actions, PageServerLoad } from './$types';

// Zuordnungsregeln: three queries per page (the rules, the leases with their units and tenants,
// the Gegenkonten). ?bearbeiten=<id> opens the rule in the edit dialog.
export const load: PageServerLoad = async ({ locals, url }) => {
	const accountId = requireAccount(locals);
	const [rules, leases, contraAccounts] = await Promise.all([
		listRules(locals.db, accountId),
		listLeases(locals.db, accountId),
		listContraAccounts(locals.db, accountId)
	]);
	const editing = rules.find((rule) => rule.id === url.searchParams.get('bearbeiten')) ?? null;
	return {
		rules,
		editing,
		leases: leaseOptions(leases),
		// Rent and deposits go to a lease; a rule books only expenses and other bookings to a Gegenkonto.
		contraAccounts: contraAccounts
			.filter((account) => !leaseKinds.has(account.kind))
			.map((account) => ({ id: account.id, label: contraAccountLabel(account) })),
		contraLabels: Object.fromEntries(
			contraAccounts.map((account) => [account.id, contraAccountLabel(account)])
		)
	};
};

const leaseKinds = new Set<string>(['rent', 'operating_costs', 'statement_balance', 'deposit']);

export const actions: Actions = {
	...recordActions(rules, '/bank/regeln'),
	confirm: async ({ request, locals }) => {
		const result = await rules.confirm(locals.db, auditContext(locals), await request.formData());
		if (!result.ok) error(404, result.missing);
		return { confirmed: true };
	}
};
