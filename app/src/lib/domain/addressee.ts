import { contactName, personName } from '../format';

// Roles belong to a party on a particular lease, never to the tenant's master record.
// Older leases and frozen statements have no explicit roles.
export type PartyRoles = { isMainTenant?: boolean; isContact?: boolean };

export type AddressedTenant = PartyRoles & {
	salutation: string | null;
	firstName: string;
	lastName: string;
	companyName?: string | null;
};

const isCompany = (tenant: AddressedTenant) => Boolean(tenant.companyName?.trim());

export type Addressee<T> = {
	family: string | null;
	tenants: T[];
};

/** Callers supply the parties current on the letter date, in name order for explicit roles. */
export function addressee<T extends AddressedTenant>(
	tenants: readonly T[]
): Addressee<T> | undefined {
	const [tenant] = tenants;
	if (!tenant) return undefined;
	const named = tenants.filter((party) => party.isMainTenant);
	if (named.length) return { family: null, tenants: named };

	// Legacy leases put the original main tenant first and may address a family.
	const lastName = tenant.lastName.trim();
	const family =
		tenants.length > 1 &&
		lastName !== '' &&
		!tenants.some(isCompany) &&
		tenants.every(
			(other) => other.lastName.trim().toLocaleLowerCase('de') === lastName.toLocaleLowerCase('de')
		);
	return { family: family ? lastName : null, tenants: [tenant] };
}

/** Try the contact's address first without changing the order or names on the letter. */
export function contactOrder<T extends AddressedTenant>(tenants: readonly T[]): T[] {
	// Do not use an unselected party's address just because a main tenant has none.
	return tenants
		.filter((tenant) => tenant.isContact || tenant.isMainTenant !== false)
		.sort((a, b) => Number(!!b.isContact) - Number(!!a.isContact));
}

export function leaseTenantName(tenants: readonly AddressedTenant[]): string {
	const named = addressee(tenants);
	if (!named) return '';
	return named.family ? `Familie ${named.family}` : named.tenants.map(personName).join(', ');
}

function nameLine(tenant: AddressedTenant): string {
	if (isCompany(tenant)) return personName(tenant);
	return [tenant.salutation, personName(tenant)].filter(Boolean).join(' ');
}

/** One name line per recipient, followed by a company's contact person where applicable. */
export function addresseeLines(tenants: readonly AddressedTenant[]): string[] {
	const named = addressee(tenants);
	if (!named) return [];
	if (named.family) return [`Familie ${named.family}`];
	return named.tenants.flatMap((tenant) => {
		const line = nameLine(tenant);
		if (!isCompany(tenant)) return [line];
		const contact = [tenant.salutation, contactName(tenant)].filter(Boolean).join(' ');
		return contact ? [line, `z. Hd. ${contact}`] : [line];
	});
}

/** Include first names when greeting several people, even when surnames match. */
export function greeting(tenants: readonly AddressedTenant[]): string {
	const named = addressee(tenants);
	if (!named) return 'Guten Tag,';
	if (named.family) return `Guten Tag Familie ${named.family},`;
	const names = named.tenants.map((tenant) => {
		if (named.tenants.length > 1 && !isCompany(tenant)) return nameLine(tenant);
		const salutation = (tenant.salutation ?? '').trim();
		if (salutation === 'Frau' || salutation === 'Herr') {
			return `${salutation} ${tenant.lastName}`;
		}
		return contactName(tenant);
	});
	return `Guten Tag ${names.join(', ')},`;
}

/** The tenants (or their rows) with the main tenant first, the others in their order. */
export function mainFirst<T>(
	items: readonly T[],
	mainTenantId: string | null,
	tenantIdOf: (item: T) => string
): T[] {
	const main = items.find((item) => tenantIdOf(item) === mainTenantId);
	return main ? [main, ...items.filter((item) => item !== main)] : [...items];
}
