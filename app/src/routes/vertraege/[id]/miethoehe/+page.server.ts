import { error, fail, redirect } from '@sveltejs/kit';
import { formId, stringValues, type ParseResult } from '#lib/forms/fields.ts';
import { addMonthsToMonth, firstOfMonth, monthOf, today } from '#lib/dates.ts';
import { comparativeSituation } from '#lib/domain/comparative-rent.ts';
import { effectiveFrom, indexSituation, nextGraduatedStepAllowed } from '#lib/domain/index-rent.ts';
import { rentOn } from '#lib/domain/rents.ts';
import {
	parseApproval,
	parseComparativeDemand,
	parseConsent,
	parseDelivery,
	parseGraduatedStep,
	parseManualChange
} from '#lib/forms/rent.ts';
import { landlordAddress } from '#lib/server/accounts.ts';
import { currentIndexValues } from '#lib/server/consumer-price-index.ts';
import { getLease, type LeaseSummary } from '#lib/server/leases.ts';
import {
	addGraduatedStep,
	approveChange,
	correctDelivery,
	demandComparativeIncrease,
	manualChange,
	proposeIndexChange,
	recordConsent,
	removeChange
} from '#lib/server/rent-adjustments.ts';
import { listRentChanges } from '#lib/server/rents.ts';
import { auditContext, requireAccount } from '#lib/server/session.ts';
import type { Actions, PageServerLoad } from './$types';

// The "Miethöhe" tab: the rent history with manual changes, Staffel steps, index proposals and
// § 558 demands.
// The lease comes from the layout; every action loads it again, so an id of another account
// answers 404 before anything is written.

export const load: PageServerLoad = async ({ locals, params, parent, url }) => {
	const accountId = requireAccount(locals);
	const { lease } = await parent();
	const [changes, values, landlord] = await Promise.all([
		listRentChanges(locals.db, accountId, params.id),
		currentIndexValues(locals.db),
		landlordAddress(locals.db, accountId, lease.property.id)
	]);
	const day = today();
	// ?prepayment=<cents>&heating=<cents> come from an approved statement ("Vorauszahlung
	// anpassen"): the suggested operating and heating cost prepayments, each optional.
	const cents = (name: string) => {
		const value = url.searchParams.get(name);
		return value && /^\d{1,12}$/.test(value) ? Number(value) : null;
	};
	const prepaymentCents = cents('prepayment');
	const heatingCents = cents('heating');
	const fromStatement = prepaymentCents !== null || heatingCents !== null;
	// The change form starts from the rent valid on its default date, so a Staffel step or index
	// change between today and that date is not undone by today's amounts.
	const changeFrom = fromStatement
		? effectiveFrom(day)
		: firstOfMonth(addMonthsToMonth(monthOf(day), 1));
	const rentThen = rentOn(changes, changeFrom) ?? lease.currentRent;
	return {
		changes,
		today: day,
		situation: indexSituation(lease, changes, values, day),
		// A § 558 demand that reaches the tenant today; the form recomputes for another day.
		comparative: comparativeSituation({ ...lease, floorArea: lease.unit.floorArea }, changes, day),
		nextStepAllowed:
			lease.rentModel === 'graduated' ? nextGraduatedStepAllowed(changes) : undefined,
		prepayment: prepaymentCents,
		heatingPrepayment: heatingCents,
		/**
		 * The default first day of the change: the first of next month, the month after next for
		 * a § 560 adjustment.
		 */
		changeFrom,
		/** The amounts valid on changeFrom, to prefill the change form. */
		changeDefaults: {
			baseRent: rentThen.baseRent,
			parkingRent: rentThen.parkingRent,
			operatingCostPrepayment: prepaymentCents ?? rentThen.operatingCostPrepayment,
			heatingCostPrepayment: heatingCents ?? rentThen.heatingCostPrepayment
		},
		landlordComplete: landlord.complete
	};
};

async function requireLease(locals: App.Locals, leaseId: string): Promise<LeaseSummary> {
	const lease = await getLease(locals.db, requireAccount(locals), leaseId);
	if (!lease) error(404, 'Diesen Mietvertrag gibt es nicht.');
	return lease;
}

function changeIdOf(form: FormData): string {
	const id = formId(form, 'changeId');
	if (!id) error(404, 'Diese Mietänderung gibt es nicht.');
	return id;
}

type AdjustmentOutcome = { ok: true } | { ok: false; message: string } | undefined;

async function handleOutcome(
	source: string,
	outcome: AdjustmentOutcome,
	options: { missing: string; form?: FormData; redirectTo?: string }
) {
	if (!outcome) error(404, options.missing);
	if (!outcome.ok) {
		return fail(
			400,
			options.form
				? { source, refusal: outcome.message, values: stringValues(options.form) }
				: { source, refusal: outcome.message }
		);
	}
	if (options.redirectTo) redirect(303, options.redirectTo);
	return { source, saved: true };
}

async function runParsedAction<T>(
	source: string,
	form: FormData,
	result: ParseResult<T>,
	run: (data: T) => Promise<AdjustmentOutcome>,
	options: { missing: string; redirectTo?: string }
) {
	if (!result.ok) return fail(400, { source, errors: result.errors, values: result.values });
	return handleOutcome(source, await run(result.data), { ...options, form });
}

const MISSING_LEASE = 'Diesen Mietvertrag gibt es nicht.';
const MISSING_CHANGE = 'Diese Mietänderung gibt es nicht.';

export const actions: Actions = {
	change: async ({ request, locals, params }) => {
		const lease = await requireLease(locals, params.id);
		const form = await request.formData();
		const changes = await listRentChanges(locals.db, requireAccount(locals), lease.id);
		const result = parseManualChange(form, {
			baseRentOn: (validFrom) => rentOn(changes, validFrom)?.baseRent,
			// § 557a Abs. 2 / § 557b Abs. 2 BGB exclude § 558 increases on residential leases.
			noteRequiredOnBaseRentChange: lease.kind === 'residential' && lease.rentModel !== 'fixed'
		});
		return runParsedAction(
			'change',
			form,
			result,
			(data) => manualChange(locals.db, auditContext(locals), lease.id, data),
			{ missing: MISSING_LEASE }
		);
	},

	step: async ({ request, locals, params }) => {
		const lease = await requireLease(locals, params.id);
		const form = await request.formData();
		return runParsedAction(
			'step',
			form,
			parseGraduatedStep(form),
			(data) => addGraduatedStep(locals.db, auditContext(locals), lease.id, data),
			{ missing: MISSING_LEASE }
		);
	},

	propose: async ({ locals, params }) => {
		const lease = await requireLease(locals, params.id);
		const outcome = await proposeIndexChange(locals.db, auditContext(locals), lease.id);
		return handleOutcome('propose', outcome, { missing: MISSING_LEASE });
	},

	approve: async ({ request, locals, params }) => {
		const lease = await requireLease(locals, params.id);
		const form = await request.formData();
		const changeId = changeIdOf(form);
		return runParsedAction(
			'approve',
			form,
			parseApproval(form, { editableValidFrom: lease.kind !== 'residential' }),
			(data) => approveChange(locals.db, auditContext(locals), lease.id, changeId, data),
			{ missing: MISSING_CHANGE }
		);
	},

	delivery: async ({ request, locals, params }) => {
		const lease = await requireLease(locals, params.id);
		const form = await request.formData();
		const changeId = changeIdOf(form);
		return runParsedAction(
			'delivery',
			form,
			parseDelivery(form),
			(data) =>
				correctDelivery(locals.db, auditContext(locals), lease.id, changeId, data.deliveredOn),
			{ missing: MISSING_CHANGE, redirectTo: `/vertraege/${params.id}/miethoehe` }
		);
	},

	demand: async ({ request, locals, params }) => {
		const lease = await requireLease(locals, params.id);
		const form = await request.formData();
		return runParsedAction(
			'demand',
			form,
			parseComparativeDemand(form),
			(data) => demandComparativeIncrease(locals.db, auditContext(locals), lease.id, data),
			{ missing: MISSING_LEASE }
		);
	},

	consent: async ({ request, locals, params }) => {
		const lease = await requireLease(locals, params.id);
		const form = await request.formData();
		const changeId = changeIdOf(form);
		return runParsedAction(
			'consent',
			form,
			parseConsent(form),
			(data) => recordConsent(locals.db, auditContext(locals), lease.id, changeId, data),
			{ missing: MISSING_CHANGE }
		);
	},

	delete: async ({ request, locals, params }) => {
		const lease = await requireLease(locals, params.id);
		const changeId = changeIdOf(await request.formData());
		const outcome = await removeChange(locals.db, auditContext(locals), lease.id, changeId);
		return handleOutcome('delete', outcome, {
			missing: MISSING_CHANGE,
			redirectTo: `/vertraege/${params.id}/miethoehe`
		});
	}
};
