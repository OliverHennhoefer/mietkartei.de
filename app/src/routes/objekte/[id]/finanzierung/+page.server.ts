import { error, fail, redirect } from '@sveltejs/kit';
import { today } from '#lib/dates.ts';
import { balanceAt, loanChains, loanStatus, loanTotals } from '#lib/domain/loans.ts';
import { parseLoan } from '#lib/forms/loans.ts';
import { formId } from '#lib/forms/fields.ts';
import { listLoans, createLoan, changeLoan } from '#lib/server/loans.ts';
import { auditContext, requireAccount } from '#lib/server/session.ts';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ locals, params }) => {
	const date = today();
	const rows = await listLoans(locals.db, requireAccount(locals), params.id);
	const chains = loanChains(rows);
	const totals = rows.length > 0 ? loanTotals(rows, date) : null;
	return {
		today: date,
		totals,
		loans: chains.flatMap((chain, chainIndex) =>
			chain.map((loan, periodIndex) => {
				const successor = chain[periodIndex + 1];
				const status = loanStatus(loan, successor, date);
				return {
					...loan,
					chainIndex,
					periodIndex,
					chainLength: chain.length,
					status,
					balance: status === 'refinanced' ? null : balanceAt(loan, date),
					atEnd: balanceAt(loan, loan.fixedUntilDate),
					successorId: successor?.id ?? null,
					successorDate: successor?.disbursementDate ?? null,
					successorBank: successor?.bank ?? null
				};
			})
		)
	};
};

export const actions: Actions = {
	save: async ({ locals, params, request }) => {
		const form = await request.formData();
		const result = parseLoan(form);
		if (!result.ok) return fail(400, { errors: result.errors, values: result.values });
		const context = auditContext(locals);
		const outcome = form.has('id')
			? await changeLoan(locals.db, context, params.id, formId(form) ?? '', result.data)
			: await createLoan(locals.db, context, params.id, result.data);
		if (!outcome.ok) {
			if (outcome.reason === 'missing') error(404, 'Objekt oder Darlehen nicht gefunden.');
			return fail(400, {
				errors: { [outcome.field]: outcome.message },
				values: result.values
			});
		}
		redirect(303, `/objekte/${params.id}/finanzierung`);
	},
	delete: async ({ locals, params, request }) => {
		const id = formId(await request.formData());
		const outcome = id
			? await changeLoan(locals.db, auditContext(locals), params.id, id, null)
			: ({ ok: false, reason: 'missing' } as const);
		if (!outcome.ok) error(404, 'Darlehen nicht gefunden.');
		redirect(303, `/objekte/${params.id}/finanzierung`);
	}
};
