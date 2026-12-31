import { fail, redirect } from '@sveltejs/kit';
import { isIsoDate, today } from '#lib/dates.ts';
import { periodLabel, validatePeriod } from '#lib/domain/statement.ts';
import type { FieldErrors } from '#lib/forms/fields.ts';
import { parseNewStatement, type NewStatementInput } from '#lib/forms/statements.ts';
import { listDeadlines } from '#lib/server/deadlines.ts';
import { auditContext, requireAccount } from '#lib/server/session.ts';
import {
	createStatement,
	listPropertiesForStatements,
	listStatements
} from '#lib/server/statements.ts';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ locals, url }) => {
	const accountId = requireAccount(locals);
	const date = today();
	const [groups, properties, deadlines] = await Promise.all([
		listStatements(locals.db, accountId),
		listPropertiesForStatements(locals.db, accountId),
		listDeadlines(locals.db, accountId, { today: date })
	]);
	// The statements still to be made: a property's period without an approved statement. The
	// deliveries still open belong to a lease and show on the statement itself.
	const byId = new Map(properties.map((property) => [property.id, property]));
	const due = deadlines.flatMap((deadline) => {
		const { kind, leaseId, statementPeriod, propertyId, title, date, overdue, href } = deadline;
		if (kind !== 'statement' || leaseId || !statementPeriod) return [];
		const property = byId.get(propertyId);
		if (!property) return [];
		const [start, end] = statementPeriod.split('/');
		const draft = href.startsWith('/betriebskosten/abrechnungen/');
		const needsReceipt = !draft && !property.hasCostItems;
		return [
			{
				title,
				date,
				overdue,
				propertyId,
				name: property.name,
				label: periodLabel(start, end),
				opensDialog: !draft && !needsReceipt,
				href: needsReceipt
					? `/betriebskosten/belege/neu?property=${propertyId}&from=${start}&to=${end}`
					: href,
				action: draft ? 'Entwurf öffnen' : needsReceipt ? 'Beleg erfassen' : 'Entwurf erstellen'
			}
		];
	});
	// A statement usually covers the last calendar year.
	const lastYear = Number(date.slice(0, 4)) - 1;
	// A Hausgeldabrechnung may cover a different period from the usual calendar year.
	const start = url.searchParams.get('von') ?? '';
	const end = url.searchParams.get('bis') ?? '';
	const linkedPeriod = isIsoDate(start) && isIsoDate(end) && !validatePeriod(start, end);
	return {
		groups,
		properties,
		due,
		recentFrom: `${lastYear - 2}-01-01`,
		defaults: {
			// A link from a due statement opens the form on its property.
			propertyId: url.searchParams.get('objekt') ?? undefined,
			periodStart: linkedPeriod ? start : `${lastYear}-01-01`,
			periodEnd: linkedPeriod ? end : `${lastYear}-12-31`
		}
	};
};

export const actions: Actions = {
	create: async ({ request, locals }) => {
		const result = parseNewStatement(await request.formData());
		if (!result.ok) return fail(400, { errors: result.errors, values: result.values });
		const created = await createStatement(locals.db, auditContext(locals), result.data);
		if (!created.ok) {
			// The same shape as a parser failure, so the page reads one `form` type.
			const errors: FieldErrors<NewStatementInput> = { propertyId: created.message };
			return fail(400, {
				errors,
				values: {
					propertyId: result.data.propertyId,
					periodStart: result.data.periodStart,
					periodEnd: result.data.periodEnd
				}
			});
		}
		redirect(303, `/betriebskosten/abrechnungen/${created.id}`);
	}
};
