import { addresseeLines, contactOrder } from './addressee';
import { normalizePostalCode, singleLine, streetKey } from './address';
import { personName } from '../format';
import type { LeaseStatement, StatementTenant } from './statement';
import { toWinAnsi } from './win-ansi';

type Address = Pick<
	LeaseStatement,
	'leaseId' | 'tenants' | 'namesOneTenant' | 'property' | 'endedOn' | 'approvedOn'
>;

/** Only a draft for an ended lease needs this check. Occupancy can end at the period boundary
 * even if the lease runs on for years. */
function reviewReason(
	lease: Address,
	tenant: StatementTenant | undefined
): 'property' | 'incomplete' | 'same' | null {
	if (!lease.endedOn || lease.approvedOn) return null;
	if (!tenant) return 'property';
	if (!tenant.street?.trim() || !tenant.postalCode?.trim() || !tenant.city?.trim()) {
		return 'incomplete';
	}
	const { property } = lease;
	return streetKey(tenant.street) === streetKey(property.street) &&
		normalizePostalCode(tenant.postalCode) === normalizePostalCode(property.postalCode) &&
		singleLine(tenant.city).toLowerCase() === singleLine(property.city).toLowerCase()
		? 'same'
		: null;
}

function present(part: string | null): part is string {
	return Boolean(part?.trim());
}

/** One recipient block per PDF, even when it names several tenants. Preserve the address
 * selection and spelling of old frozen letters, including partial postal addresses. */
export function statementRecipient(lease: Address) {
	const { tenants, property } = lease;
	const contacts = contactOrder(tenants);
	const postal = contacts.find((tenant) => tenant.street || tenant.city);
	const edit = postal ?? contacts[0];
	const lines = [
		...(lease.namesOneTenant
			? addresseeLines(tenants)
			: tenants.flatMap((tenant) => addresseeLines([tenant]))),
		postal?.street ?? property.street,
		postal
			? [postal.postalCode, postal.city].filter(present).join(' ')
			: `${property.postalCode} ${property.city}`
	].filter(present);
	return {
		leaseId: lease.leaseId,
		lines,
		printed: printedRecipient(lines),
		tenantId: edit?.id,
		tenantName: edit && personName(edit),
		endedOn: lease.endedOn,
		reviewReason: reviewReason(lease, postal)
	};
}

export type StatementRecipient = ReturnType<typeof statementRecipient>;

/** Match the PDF letterhead, keeping the original lines for editing and frozen letters. */
export function printedRecipient(lines: readonly string[]) {
	const missing = new Set<string>();
	const printed = lines.map((line) => toWinAnsi(line, (char) => missing.add(char)));
	return {
		lines: printed,
		originals: lines.filter((line, i) => line !== printed[i]),
		missing: [...missing]
	};
}
