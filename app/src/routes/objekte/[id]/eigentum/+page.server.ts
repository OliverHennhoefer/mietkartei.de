import { error, fail, redirect } from '@sveltejs/kit';
import { today } from '#lib/dates.ts';
import { sharesInYear } from '#lib/domain/ownership.ts';
import { formId } from '#lib/forms/fields.ts';
import { parseCoOwner, parseShares } from '#lib/forms/ownership.ts';
import {
	deleteCoOwner,
	listCoOwners,
	ownershipHistory,
	removeShares,
	saveShares,
	updateCoOwner
} from '#lib/server/ownership.ts';
import { auditContext, requireOwner } from '#lib/server/session.ts';
import type { Actions, PageServerLoad } from './$types';

function yearOf(input: string | null) {
	const year = Number(input);
	if (!input || !/^\d{4}$/.test(input) || year < 1900)
		error(400, 'Bitte gib ein vierstelliges Jahr ab 1900 ein.');
	return year;
}

export const load: PageServerLoad = async ({ locals, params, url }) => {
	const { accountId } = requireOwner(locals);
	const year = yearOf(url.searchParams.get('jahr') ?? today().slice(0, 4));
	const [history, profiles] = await Promise.all([
		ownershipHistory(locals.db, accountId, params.id),
		listCoOwners(locals.db, accountId)
	]);
	const years = [...new Set(history.map((row) => row.fromYear))];
	const shares = sharesInYear(history, year);
	const active = new Set(shares.map((row) => row.coOwnerId));
	return {
		year,
		current: Number(today().slice(0, 4)),
		// Only disclose personal bank and tax details for profiles shown here.
		profiles: profiles.map(({ id, name, used }) => ({ id, name, used })),
		active: profiles.filter((profile) => active.has(profile.id)),
		shares,
		changes: years.map((start) => ({
			start,
			shares: history.filter((row) => row.fromYear === start)
		}))
	};
};

export const actions: Actions = {
	save: async ({ request, locals, params, url }) => {
		requireOwner(locals);
		const year = yearOf(url.searchParams.get('jahr'));
		const input = await request.formData();
		const result = parseShares(input);
		if (!result.ok) return fail(400, { problem: result.error });
		const outcome = await saveShares(
			locals.db,
			auditContext(locals),
			params.id,
			year,
			result.shares
		);
		if (outcome === 'missing') error(404, 'Dieses Objekt gibt es nicht.');
		if (outcome === 'duplicate')
			return fail(400, {
				problem:
					'Diesen Namen gibt es schon. Wähle das vorhandene Profil oder ergänze einen unterscheidbaren Zusatz.'
			});
		if (outcome !== 'saved') return fail(400, { problem: 'Bitte prüfe die ausgewählten Profile.' });
		redirect(303, `/objekte/${params.id}/eigentum?jahr=${year}&gespeichert`);
	},
	remove: async ({ locals, params, url }) => {
		requireOwner(locals);
		const year = yearOf(url.searchParams.get('jahr'));
		if (!(await removeShares(locals.db, auditContext(locals), params.id, year)))
			error(404, 'Diese Verteilung gibt es nicht.');
		redirect(303, `/objekte/${params.id}/eigentum?jahr=${year}`);
	},
	profile: async ({ request, locals }) => {
		requireOwner(locals);
		const form = await request.formData();
		const id = formId(form);
		if (!id) error(400, 'Bitte wähle ein Profil.');
		const result = parseCoOwner(form);
		if (!result.ok) return fail(400, { id, errors: result.errors, values: result.values });
		const outcome = await updateCoOwner(locals.db, auditContext(locals), id, result.data);
		if (outcome === 'missing') error(404, 'Dieses Profil gibt es nicht.');
		if (outcome === 'duplicate')
			return fail(400, {
				id,
				errors: { name: 'Diesen Namen gibt es schon.' },
				values: result.values
			});
		return { savedProfile: id };
	},
	deleteProfile: async ({ request, locals }) => {
		requireOwner(locals);
		const id = formId(await request.formData());
		if (!id || !(await deleteCoOwner(locals.db, auditContext(locals), id)))
			error(409, 'Nur ungenutzte Profile können gelöscht werden.');
		return { deleted: true };
	}
};
