import { error, fail, redirect } from '@sveltejs/kit';
import { today } from '#lib/dates.ts';
import { formId } from '#lib/forms/fields.ts';
import {
	parseDepreciation,
	parseLoanInterest,
	parseRentalShare,
	parseSelfUse,
	parseTreatment
} from '#lib/forms/tax.ts';
import { withDismissals } from '#lib/server/hints.ts';
import { auditContext, requireAccount, requireUser } from '#lib/server/session.ts';
import {
	loadTaxOverview,
	saveDepreciation,
	saveLoanInterest,
	saveTaxYear
} from '#lib/server/tax.ts';
import { deleteSelfUse, saveSelfUse, saveTreatment } from '#lib/server/tax-allocation.ts';
import { reviewJanuaryRent, setJanuaryTaxYear } from '#lib/server/tax-rent.ts';
import { taxYearOf } from './year';
import type { Actions, PageServerLoad } from './$types';

// The Steuerübersicht of the property for one year: ?jahr=2025, by default last year, the one a
// tax return is usually made for.

export const load: PageServerLoad = async ({ locals, parent, url }) => {
	const accountId = requireAccount(locals);
	const { property } = await parent();
	const year = taxYearOf(url.searchParams.get('jahr'), today());
	const tax = await loadTaxOverview(
		locals.db,
		accountId,
		property,
		year,
		locals.user?.role === 'owner'
	);
	const hints = await withDismissals(
		locals.db,
		requireUser(locals).id,
		`steuer:${property.id}:${year}`,
		tax.findings
	);
	const januaryRents = await reviewJanuaryRent(locals.db, accountId, property.id, year);
	return { year, tax, hints, januaryRents };
};

export const actions: Actions = {
	rentYear: async ({ request, locals, params }) => {
		const fields = await request.formData();
		const id = formId(fields);
		const january = Number(fields.get('january'));
		const mode = fields.get('mode');
		if (
			!id ||
			!Number.isInteger(january) ||
			january < 1901 ||
			january > Number(today().slice(0, 4)) + 1 ||
			(mode !== 'confirm' && mode !== 'undo') ||
			!(await setJanuaryTaxYear(
				locals.db,
				auditContext(locals),
				params.id,
				id,
				january,
				mode === 'confirm'
			))
		) {
			return fail(400, {
				form: 'rentYear' as const,
				message: 'Bitte lade die Steuerübersicht neu und prüfe die Zahlung.'
			});
		}
		const year = taxYearOf(String(fields.get('year') ?? ''), today());
		redirect(303, `/objekte/${params.id}/steuer?jahr=${year}#januarmiete`);
	},

	selfUse: async ({ request, locals, params }) => {
		const formData = await request.formData();
		const result = parseSelfUse(formData);
		if (!result.ok)
			return fail(400, { form: 'selfUse', errors: result.errors, values: result.values });
		const saved = await saveSelfUse(locals.db, auditContext(locals), params.id, result.data);
		if (saved === 'missing') error(404, 'Diese Einheit oder diesen Zeitraum gibt es hier nicht.');
		if (saved !== 'saved') {
			const startDate =
				saved === 'leased'
					? 'In diesem Zeitraum besteht bereits ein Mietvertrag für die Einheit.'
					: 'Der Zeitraum überschneidet sich mit einer anderen Eigennutzung.';
			return fail(400, { form: 'selfUse', errors: { startDate }, values: result.values });
		}
		const year = taxYearOf(String(formData.get('year') ?? ''), today());
		redirect(303, `/objekte/${params.id}/steuer?jahr=${year}#eigennutzung`);
	},
	removeSelfUse: async ({ request, locals, params }) => {
		const formData = await request.formData();
		const id = formId(formData);
		if (!id || !(await deleteSelfUse(locals.db, auditContext(locals), params.id, id))) {
			error(404, 'Diesen Zeitraum gibt es hier nicht.');
		}
		const year = taxYearOf(String(formData.get('year') ?? ''), today());
		redirect(303, `/objekte/${params.id}/steuer?jahr=${year}#eigennutzung`);
	},
	rentalShare: async ({ request, locals, params }) => {
		const result = parseRentalShare(await request.formData());
		if (!result.ok)
			return fail(400, { form: 'rentalShare', errors: result.errors, values: result.values });
		const { year, rentalShare } = result.data;
		if (!(await saveTaxYear(locals.db, auditContext(locals), params.id, year, { rentalShare })))
			error(404, 'Dieses Objekt gibt es nicht.');
		redirect(303, `/objekte/${params.id}/steuer?jahr=${year}#eigennutzung`);
	},
	treatment: async ({ request, locals, params }) => {
		const result = parseTreatment(await request.formData());
		if (!result.ok)
			return fail(400, { form: 'treatment', errors: result.errors, values: result.values });
		const saved = await saveTreatment(locals.db, auditContext(locals), params.id, result.data);
		if (saved === 'missing') error(404, 'Diese Position gibt es in diesem Steuerjahr nicht.');
		if (saved === 'ineligible')
			return fail(400, {
				form: 'treatment',
				errors: { maintenanceYears: 'Nur positive Erhaltungsaufwendungen lassen sich verteilen.' },
				values: result.values
			});
		redirect(303, `/objekte/${params.id}/steuer?jahr=${result.data.year}#aufteilung`);
	},
	depreciation: async ({ request, locals, params }) => {
		const formData = await request.formData();
		const result = parseDepreciation(formData);
		if (!result.ok) {
			return fail(400, { form: 'depreciation', errors: result.errors, values: result.values });
		}
		const saved = await saveDepreciation(locals.db, auditContext(locals), params.id, result.data);
		if (!saved) error(404, 'Dieses Objekt gibt es nicht.');
		// Back to the year the form was sent from.
		const year = taxYearOf(String(formData.get('year') ?? ''), today());
		redirect(303, `/objekte/${params.id}/steuer?jahr=${year}`);
	},
	interest: async ({ request, locals, params }) => {
		const result = parseLoanInterest(await request.formData());
		if (!result.ok) {
			return fail(400, { form: 'interest', errors: result.errors, values: result.values });
		}
		const { year, loanInterest } = result.data;
		const saved = await saveLoanInterest(
			locals.db,
			auditContext(locals),
			params.id,
			year,
			loanInterest
		);
		if (!saved) error(404, 'Dieses Objekt gibt es nicht.');
		redirect(303, `/objekte/${params.id}/steuer?jahr=${year}`);
	}
};
