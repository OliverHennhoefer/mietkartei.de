import { today } from '#lib/dates.ts';
import { leaseTenantName } from '#lib/domain/addressee.ts';
import { leaseLabel, listLeases, listUnitsWithProperty } from '#lib/server/leases.ts';
import { requireAccount } from '#lib/server/session.ts';
import type { PageServerLoad } from './$types';

export type LeaseStatus = 'active' | 'upcoming' | 'ended';

/** Active today, not started yet, or ended. */
function leaseStatus(lease: { active: boolean; startDate: string }, date: string): LeaseStatus {
	if (lease.active) return 'active';
	return lease.startDate > date ? 'upcoming' : 'ended';
}

// The current leases, active first, then the ones that have not started yet, and the ended ones
// apart, below the list, so years of past tenancies do not crowd the current ones. The current
// ones newest start first, the ended ones (which always have an end) latest end first. The empty state needs to know whether units exist, so it can name what
// is missing.
export const load: PageServerLoad = async ({ locals }) => {
	const accountId = requireAccount(locals);
	const leases = await listLeases(locals.db, accountId);
	const date = today();
	const order: Record<LeaseStatus, number> = { active: 0, upcoming: 1, ended: 2 };
	const rows = leases
		.map((lease) => ({
			id: lease.id,
			label: leaseLabel(lease),
			extraUnits: lease.extraUnits.map((unit) => unit.name),
			tenants: leaseTenantName(lease.tenants),
			startDate: lease.startDate,
			endDate: lease.endDate,
			total:
				lease.currentRent.baseRent +
				lease.currentRent.operatingCostPrepayment +
				lease.currentRent.heatingCostPrepayment,
			status: leaseStatus(lease, date)
		}))
		.sort((a, b) => order[a.status] - order[b.status] || b.startDate.localeCompare(a.startDate));

	// A lease needs a unit; its tenants can be typed into the lease form and are created with it.
	let prerequisites = { units: true };
	if (leases.length === 0) {
		prerequisites = { units: (await listUnitsWithProperty(locals.db, accountId)).length > 0 };
	}
	return {
		leases: rows.filter((lease) => lease.status !== 'ended'),
		ended: rows
			.filter((lease) => lease.status === 'ended')
			.sort((a, b) => b.endDate!.localeCompare(a.endDate!)),
		prerequisites
	};
};
