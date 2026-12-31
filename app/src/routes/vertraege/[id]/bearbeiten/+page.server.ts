import { error, fail, redirect } from '@sveltejs/kit';
import { stringValues } from '#lib/forms/fields.ts';
import { formatDate } from '#lib/dates.ts';
import {
	depositWarning,
	formRentOf,
	parseLeaseEdit,
	typedDepositWarning
} from '#lib/forms/leases.ts';
import { formatCentsPlain } from '#lib/money.ts';
import { getLease, leaseInputOf, updateLease } from '#lib/server/leases.ts';
import { auditContext, requireAccount } from '#lib/server/session.ts';
import { listTenants } from '#lib/server/tenants.ts';
import type { Actions, PageServerLoad } from './$types';

// Edits everything but the units (end the lease and start a new one), including the amounts,
// deposit and persons at the start of the lease (later changes: the Miethöhe tab and the persons
// history). The lease itself comes from the layout.
export const load: PageServerLoad = async ({ locals, parent }) => {
	const accountId = requireAccount(locals);
	const { lease } = await parent();
	// Archived tenants are offered only when they are on the lease already.
	const onLease = new Set(lease.parties.map((party) => party.tenant.id));
	const tenants = (await listTenants(locals.db, accountId, { archived: true })).filter(
		(tenant) => !tenant.archivedAt || onLease.has(tenant.id)
	);
	const input = leaseInputOf(lease);
	const defaults: Record<string, string> = {
		tenantIds: input.tenantIds.join(','),
		...(input.mainTenantIds ? { named: 'on', mainTenantIds: input.mainTenantIds.join(',') } : {}),
		contactTenantId: input.contactTenantId ?? '',
		startDate: input.startDate,
		endDate: input.endDate ?? '',
		kind: input.kind,
		rentModel: input.rentModel,
		operatingCostModel: input.operatingCostModel,
		heatingCostModel: input.heatingCostModel,
		rentDueDay: String(input.rentDueDay),
		baseRent: formatCentsPlain(formRentOf(input)),
		parkingRent: formatCentsPlain(input.parkingRent),
		operatingCostPrepayment: formatCentsPlain(input.operatingCostPrepayment),
		heatingCostPrepayment: formatCentsPlain(input.heatingCostPrepayment),
		securityDeposit: formatCentsPlain(input.securityDeposit),
		persons: String(input.persons),
		ledgerStart: input.ledgerStart ?? '',
		indexBaseMonth: input.indexBaseMonth ?? '',
		indexBaseValue: input.indexBaseValue === null ? '' : String(input.indexBaseValue),
		indexBaseYear: input.indexBaseYear,
		indexThresholdPercent: input.indexThresholdPercent?.toString().replace('.', ',') ?? '',
		terminatedAt: input.terminatedAt ?? '',
		terminatedBy: input.terminatedBy ?? '',
		letterLanguage: input.letterLanguage ?? 'de',
		notes: input.notes ?? ''
	};
	return { tenants, defaults, depositWarning: depositWarning(input) };
};

function kindOf(value: string | undefined, fallback: 'residential' | 'commercial' | 'parking') {
	return value === 'residential' || value === 'commercial' || value === 'parking'
		? value
		: fallback;
}

export const actions: Actions = {
	update: async ({ request, locals, params }) => {
		const context = auditContext(locals);
		const lease = await getLease(locals.db, context.accountId, params.id);
		if (!lease) error(404, 'Diesen Mietvertrag gibt es nicht.');
		const form = await request.formData();
		const result = parseLeaseEdit(form, leaseInputOf(lease));
		if (!result.ok) {
			const values = result.values;
			return fail(400, {
				errors: result.errors,
				values,
				depositWarning: typedDepositWarning(values, kindOf(values.kind, lease.kind))
			});
		}
		const outcome = await updateLease(locals.db, context, lease.id, result.data);
		if (!outcome.ok) {
			if (outcome.reason === 'missing') error(404, 'Diesen Mietvertrag gibt es nicht.');
			const values = stringValues(form);
			for (const key of ['tenantIds', 'mainTenantIds']) {
				values[key] = form.getAll(key).join(',');
			}
			if (outcome.reason === 'no-main-tenant') {
				const errors = {
					mainTenantIds:
						'Für jeden Tag der Laufzeit muss mindestens ein Hauptmieter ausgewählt sein. Prüfe auch die Ein- und Austritte.'
				};
				return fail(400, { errors, values, depositWarning: depositWarning(result.data) });
			}
			if (outcome.reason === 'parking-above-rent') {
				const errors = { parkingRent: outcome.message };
				return fail(400, { errors, values, depositWarning: depositWarning(result.data) });
			}
			const errors: Partial<Record<string, string>> =
				outcome.reason === 'start-after-changes'
					? {
							startDate: `Am ${formatDate(outcome.date)} beginnt schon eine spätere Mietänderung oder ein Eintrag im Personenstand. Der Beginn muss davor liegen; lösche oder verschiebe die späteren Einträge zuerst.`
						}
					: outcome.reason === 'overlap'
						? {
								startDate: lease.roomId
									? 'Das Zimmer, die Wohnung oder eine mitvermietete Einheit ist im Zeitraum bereits belegt.'
									: `Die Einheit ist in diesem Zeitraum schon an einen anderen Vertrag vermietet (ab ${formatDate(outcome.date)}). Zwei Verträge einer Einheit zur selben Zeit würden sich ihre Betriebskosten teilen; beende den anderen Vertrag vorher oder ändere die Daten.`
							}
						: outcome.reason === 'settled-property'
							? {
									unitId:
										'Für dieses Objekt gibt es schon eine Betriebskostenabrechnung mit diesem Vertrag. Der Vertrag muss dort eine Einheit behalten; lege für die neue Einheit einen neuen Vertrag an.'
								}
							: outcome.reason === 'party-dates'
								? {
										tenantIds:
											'So hätte der Vertrag an einem Tag keinen Mieter, oder ein Ein- oder Austritt läge außerhalb der Laufzeit. Passe zuerst die Daten unter „Vertragsparteien“ in der Übersicht an.'
									}
								: outcome.reason === 'archived'
									? {
											tenantIds: 'Einer der Mieter ist archiviert. Hol ihn zuerst aus dem Archiv.'
										}
									: outcome.reason === 'unknown-unit'
										? {
												unitId: lease.roomId
													? 'Das Zimmer gehört nicht zur Wohnung oder ist im Zeitraum nicht vermietbar.'
													: 'Eine der Einheiten gibt es nicht.'
											}
										: { tenantIds: 'Einen der Mieter gibt es nicht.' };
			return fail(400, { errors, values, depositWarning: depositWarning(result.data) });
		}
		redirect(303, `/vertraege/${lease.id}`);
	}
};
