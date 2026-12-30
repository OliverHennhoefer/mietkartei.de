import { error, fail, redirect } from '@sveltejs/kit';
import { today } from '#lib/dates.ts';
import { sharesInYear } from '#lib/domain/ownership.ts';
import { parseShares } from '#lib/forms/ownership.ts';
import { listCoOwners, ownershipHistory, removeShares, saveShares } from '#lib/server/ownership.ts';
import { auditContext, requireOwner } from '#lib/server/session.ts';
import { saveProfile, yearOf } from '../../ownership.server';
import type { Actions, PageServerLoad } from './$types';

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
		profiles: profiles.map(({ id, name }) => ({ id, name })),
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
	profile: (event) => saveProfile(event, 'update')
};
