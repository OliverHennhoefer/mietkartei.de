import { redirect } from '@sveltejs/kit';
import { today } from '#lib/dates.ts';
import { coOwnerOverview, getCoOwner } from '#lib/server/ownership.ts';
import { requireOwner } from '#lib/server/session.ts';
import { deleteProfile, saveProfile, yearOf } from '../ownership.server';
import type { Actions, PageServerLoad, RequestEvent } from './$types';

export const load: PageServerLoad = async ({ locals, url }) => {
	const { accountId } = requireOwner(locals);
	const current = today().slice(0, 4);
	const year = yearOf(url.searchParams.get('jahr') ?? current);
	const id = url.searchParams.get('bearbeiten');
	const [profiles, editing] = await Promise.all([
		coOwnerOverview(locals.db, accountId, year),
		id ? getCoOwner(locals.db, accountId, id) : null
	]);
	return { year, current: Number(current), profiles, editing };
};

async function change(event: RequestEvent, mode: 'create' | 'update' | 'delete') {
	const year = yearOf(event.url.searchParams.get('jahr') ?? today().slice(0, 4));
	if (mode === 'delete') {
		await deleteProfile(event);
	} else {
		const result = await saveProfile(event, mode);
		if (!('savedProfile' in result)) return result;
	}
	redirect(303, `/objekte/eigentuemer?jahr=${year}`);
}

export const actions: Actions = {
	create: (event) => change(event, 'create'),
	update: (event) => change(event, 'update'),
	delete: (event) => change(event, 'delete')
};
