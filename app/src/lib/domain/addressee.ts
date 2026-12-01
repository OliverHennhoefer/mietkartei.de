import { contactName, personName } from '../format';

// A lease names one tenant: in its letters (window, greeting) and wherever a list names the lease
// by its tenants. When every tenant of the lease has the same last name, that is the family
// ("Familie Muster"); else the main tenant, who comes first (mainFirst). The other tenants stay
// parties to the lease and show on its page. A company is never a family: the letters name the
// company and greet its contact person.

export type AddressedTenant = {
	salutation: string | null;
	firstName: string;
	lastName: string;
	companyName?: string | null;
};

const isCompany = (tenant: AddressedTenant) => Boolean(tenant.companyName?.trim());

export type Addressee<T> = {
	/** The last name all tenants share, null for the main tenant alone. */
	family: string | null;
	/** The main tenant, whose address the letters use. */
	tenant: T;
};

/** Who the letters and lists of a lease with these tenants (main tenant first) name. */
export function addressee<T extends AddressedTenant>(
	tenants: readonly T[]
): Addressee<T> | undefined {
	const [tenant] = tenants;
	if (!tenant) return undefined;
	const lastName = tenant.lastName.trim();
	const family =
		tenants.length > 1 &&
		lastName !== '' &&
		!tenants.some(isCompany) &&
		tenants.every(
			(other) => other.lastName.trim().toLocaleLowerCase('de') === lastName.toLocaleLowerCase('de')
		);
	return { family: family ? lastName : null, tenant };
}

/** The tenants as a list names the lease: "Familie Muster" or "Erika Muster"; empty for none. */
export function leaseTenantName(tenants: readonly AddressedTenant[]): string {
	const named = addressee(tenants);
	if (!named) return '';
	return named.family ? `Familie ${named.family}` : personName(named.tenant);
}

/**
 * The first line of the window: "Familie Muster", "Frau Erika Muster" or the company,
 * "Muster GmbH".
 */
export function addresseeLine(tenants: readonly AddressedTenant[]): string | undefined {
	const named = addressee(tenants);
	if (!named) return undefined;
	if (named.family) return `Familie ${named.family}`;
	if (isCompany(named.tenant)) return personName(named.tenant);
	return [named.tenant.salutation, personName(named.tenant)].filter(Boolean).join(' ');
}

/**
 * The name lines of the window: the addressee line, and for a company its contact person,
 * "z. Hd. Frau Erika Muster". Empty for no tenants.
 */
export function addresseeLines(tenants: readonly AddressedTenant[]): string[] {
	const named = addressee(tenants);
	const line = addresseeLine(tenants);
	if (!named || !line) return [];
	if (named.family || !isCompany(named.tenant)) return [line];
	const contact = [named.tenant.salutation, contactName(named.tenant)].filter(Boolean).join(' ');
	return contact ? [line, `z. Hd. ${contact}`] : [line];
}

/**
 * "Guten Tag Familie Muster,", "Guten Tag Frau Muster," or "Guten Tag Erika Muster,": the letters
 * to tenants address them formally ("Sie"); "Guten Tag" keeps the greeting plain rather than the
 * stiff "Sehr geehrte".
 */
export function greeting(tenants: readonly AddressedTenant[]): string {
	const named = addressee(tenants);
	if (!named) return 'Guten Tag,';
	if (named.family) return `Guten Tag Familie ${named.family},`;
	const salutation = (named.tenant.salutation ?? '').trim();
	if (salutation === 'Frau' || salutation === 'Herr') {
		return `Guten Tag ${salutation} ${named.tenant.lastName},`;
	}
	// A company is greeted by its contact person.
	return `Guten Tag ${contactName(named.tenant)},`;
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
