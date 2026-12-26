import { fail, redirect } from '@sveltejs/kit';
import { firstOfMonth, monthOf, today } from '#lib/dates.ts';
import { personName } from '#lib/format.ts';
import { importPortfolio, portfolioOptions } from '#lib/server/portfolio-import.ts';
import { auditContext, requireAccount } from '#lib/server/session.ts';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ locals }) => {
	const { houses, flats, people } = await portfolioOptions(locals.db, requireAccount(locals));
	const properties = houses.filter((row) => !row.archivedAt);
	const active = new Set(properties.map((house) => house.id));
	return {
		properties,
		units: flats.filter((row) => row.kind === 'apartment' && active.has(row.propertyId)),
		tenants: people
			.filter((row) => !row.archivedAt)
			.map((person) => ({
				value: person.id,
				label: personName(person),
				hint: person.email ?? undefined
			})),
		monthStart: firstOfMonth(monthOf(today()))
	};
};

export const actions = {
	default: async ({ request, locals }) => {
		const result = await importPortfolio(locals.db, auditContext(locals), await request.formData());
		if ('errors' in result) return fail(400, { errors: result.errors });
		redirect(303, result.href);
	}
} satisfies Actions;
