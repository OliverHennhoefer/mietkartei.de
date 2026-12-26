import { error } from '@sveltejs/kit';
import { getLease, leaseLabel } from '#lib/server/leases.ts';
import { requireAccount } from '#lib/server/session.ts';
import { leaseContext } from '#lib/server/tab-context.ts';
import type { LayoutServerLoad } from './$types';

// Loads the lease once for every page under /vertraege/[id]; child pages read it from the layout
// data (data.lease). The label is computed here because leases.ts is a server module.
export const load: LayoutServerLoad = async ({ locals, params }) => {
	const accountId = requireAccount(locals);
	const [lease, context] = await Promise.all([
		getLease(locals.db, accountId, params.id),
		leaseContext(locals.db, accountId, params.id)
	]);
	if (!lease || !context) error(404, 'Diesen Mietvertrag gibt es nicht.');
	return {
		lease,
		leaseLabel: leaseLabel(lease),
		showDeposit: lease.securityDeposit > 0 || context.hasMovements || context.hasSettlement,
		showCo2: lease.heatingCostModel === 'tenant_contract' || context.hasSplits
	};
};
