import type { PartyRoles } from '../domain/addressee';
import { leaseTenants, tenants } from './db/schema';

// Read the roles from the link for this specific lease, alongside its participation dates.
export const partyColumns = {
	tenant: tenants,
	joinedOn: leaseTenants.joinedOn,
	leftOn: leaseTenants.leftOn,
	isMainTenant: leaseTenants.isMainTenant,
	isContact: leaseTenants.isContact
};

type PartyRow = Omit<typeof leaseTenants.$inferSelect, 'tenantId' | 'leaseId'> & {
	tenant: typeof tenants.$inferSelect;
};

export function leaseParty({ tenant, joinedOn, leftOn, isMainTenant, isContact }: PartyRow) {
	const roles: PartyRoles = {};
	if (isMainTenant !== null) roles.isMainTenant = isMainTenant;
	if (isContact) roles.isContact = true;
	return { tenant: { ...tenant, ...roles }, joinedOn, leftOn };
}
