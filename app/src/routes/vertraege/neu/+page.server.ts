import { listRooms } from '#lib/server/rooms.ts';
import { fail, redirect } from '@sveltejs/kit';
import {
	addMonthsToMonth,
	firstOfMonth,
	formatDate,
	isIsoDate,
	monthOf,
	today
} from '#lib/dates.ts';
import {
	parseLease,
	parseNewTenants,
	parseOpeningBalance,
	typedDepositWarning
} from '#lib/forms/leases.ts';
import { personName } from '#lib/format.ts';
import { createLease, getLease, leaseLabel, listUnitsWithProperty } from '#lib/server/leases.ts';
import { auditContext, requireAccount } from '#lib/server/session.ts';
import { lettingLeaseDefaults } from '#lib/server/lettings.ts';
import { listTenants } from '#lib/server/tenants.ts';
import type { Actions, PageServerLoad } from './$types';

// ?unitId= and ?tenantId= preselect the unit and the tenants (unit rows and tenant pages link
// here); a tenant created through /mieter/neu?return=/vertraege/neu comes back the same way, and
// /mieter/neu without a return sends the new tenant here with ?created=1, which names them in a
// notice above the form. "Speichern und nächsten Mietvertrag" comes back here with
// ?angelegt=<lease id>, which names the lease just saved; the form starts empty again. After the
// Zusage of a Neuvermietung, ?vermietung=<letting id> fills in its terms and the persons moving in.
export const load: PageServerLoad = async ({ locals, url }) => {
	const accountId = requireAccount(locals);
	const [units, tenants, rooms] = await Promise.all([
		listUnitsWithProperty(locals.db, accountId),
		listTenants(locals.db, accountId),
		listRooms(locals.db, accountId)
	]);
	// A turnover proposes the first vacant day, otherwise the first of next month.
	const start = url.searchParams.get('beginn') ?? '';
	const tenantIds = url.searchParams.getAll('tenantId');
	const defaults: Record<string, string> = {
		roomId: url.searchParams.get('roomId') ?? '',
		unitId: url.searchParams.get('unitId') ?? '',
		tenantIds: tenantIds.join(','),
		startDate: isIsoDate(start) ? start : firstOfMonth(addMonthsToMonth(monthOf(today()), 1))
	};
	const lettingId = url.searchParams.get('vermietung');
	if (lettingId)
		Object.assign(defaults, await lettingLeaseDefaults(locals.db, accountId, lettingId));
	const created = url.searchParams.has('created')
		? tenants.filter((tenant) => tenantIds.includes(tenant.id))
		: [];
	const savedId = url.searchParams.get('angelegt');
	const saved = savedId ? await getLease(locals.db, accountId, savedId) : undefined;
	return {
		rooms,
		units,
		tenants,
		defaults,
		created,
		saved: saved
			? { id: saved.id, label: leaseLabel(saved), tenants: saved.tenants.map(personName) }
			: null
	};
};

/** The form as typed, for re-rendering after a refusal that is not a field error. */
function valuesOf(form: FormData): Record<string, string> {
	const values: Record<string, string> = {};
	for (const [name, value] of form) {
		if (typeof value !== 'string') continue;
		values[name] = name in values ? `${values[name]},${value}` : value;
	}
	return values;
}

/** The § 551 hint for the values as typed, also when other fields failed. */
function warningFor(values: Record<string, string>): string | undefined {
	const kind =
		values.kind === 'commercial' || values.kind === 'parking' ? values.kind : 'residential';
	return typedDepositWarning(values, kind);
}

export const actions: Actions = {
	create: async ({ request, locals }) => {
		const context = auditContext(locals);
		const form = await request.formData();
		// A name typed into the tenant select that matches nobody becomes a new tenant with the lease.
		const lease = parseLease(form, { newTenants: true });
		const created = parseNewTenants(form);
		const opening = parseOpeningBalance(form);
		if (!lease.ok || !created.ok || !opening.ok) {
			const errors = {
				...(lease.ok ? {} : lease.errors),
				...(created.ok ? {} : created.errors),
				...(opening.ok ? {} : opening.errors)
			};
			// The whole form, so a refused opening balance alone does not empty the other fields.
			const values = valuesOf(form);
			return fail(400, { errors, values, depositWarning: warningFor(values) });
		}

		// A lease entered after it began keeps its old months out of the ledger: the account starts
		// with the current month unless the form says otherwise. A lease that began within the current
		// month keeps its start date; a ledger start before the lease began would be refused.
		const input = { ...lease.data };
		const start = firstOfMonth(monthOf(today()));
		if (input.ledgerStart === null && input.startDate < start) {
			if (input.endDate === null || start <= input.endDate) input.ledgerStart = start;
		}

		const result = await createLease(
			locals.db,
			context,
			input,
			opening.data.openingBalance,
			created.data.newTenants,
			created.data.newTenantFirst
		);
		if (!result.ok) {
			const values = valuesOf(form);
			const errors =
				result.reason === 'unknown-unit'
					? {
							unitId: input.roomId
								? 'Das Zimmer gehört nicht zur Wohnung oder ist im Zeitraum nicht vermietbar.'
								: 'Diese Einheit gibt es nicht.'
						}
					: result.reason === 'overlap'
						? {
								startDate: input.roomId
									? 'Das Zimmer, die Wohnung oder eine mitvermietete Einheit ist im Zeitraum bereits belegt.'
									: `Die Einheit ist in diesem Zeitraum schon an einen anderen Vertrag vermietet (ab ${formatDate(result.date)}). Zwei Verträge einer Einheit zur selben Zeit würden sich ihre Betriebskosten teilen; beende den anderen Vertrag vorher oder ändere die Daten.`
							}
						: result.reason === 'archived'
							? {
									tenantIds:
										'Das Objekt oder einer der Mieter ist archiviert. Hol es zuerst aus dem Archiv.'
								}
							: { tenantIds: 'Einen der Mieter gibt es nicht.' };
			return fail(400, { errors, values, depositWarning: warningFor(values) });
		}

		if (form.get('next') === '1') redirect(303, `/vertraege/neu?angelegt=${result.id}`);
		redirect(303, `/vertraege/${result.id}`);
	}
};
