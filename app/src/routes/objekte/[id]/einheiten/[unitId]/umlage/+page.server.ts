import { error, fail, redirect } from '@sveltejs/kit';
import { today } from '#lib/dates.ts';
import { leaseTenantName } from '#lib/domain/addressee.ts';
import { listLeases } from '#lib/server/leases.ts';
import { listCategories } from '#lib/server/operating-costs/categories.ts';
import { getUnit } from '#lib/server/properties.ts';
import { deleteRoomRule, roomLayouts, saveRoomRule } from '#lib/server/room-plans.ts';
import { auditContext, requireAccount } from '#lib/server/session.ts';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ locals, params }) => {
	const accountId = requireAccount(locals);
	const unit = await getUnit(locals.db, accountId, params.unitId);
	if (!unit || unit.propertyId !== params.id) error(404, 'Diese Einheit gibt es nicht.');
	const layout = (await roomLayouts(locals.db, accountId, params.id)).get(unit.id);
	if (!layout) error(404, 'Für diese Wohnung fehlen die WG-Zimmer.');
	const [leases, categories] = await Promise.all([
		listLeases(locals.db, accountId, { unitId: unit.id }),
		listCategories(locals.db, accountId)
	]);
	return {
		unit,
		layout,
		today: today(),
		categories: categories.filter((c) => c.allocable).map((c) => ({ id: c.id, name: c.name })),
		contracts: leases
			.filter((l) => l.unitId === unit.id && l.roomId)
			.map((l) => ({
				id: l.id,
				name: l.unit.name + ' · ' + leaseTenantName(l.tenants),
				startDate: l.startDate
			}))
	};
};
export const actions: Actions = {
	save: async ({ locals, params, request }) => {
		const accountId = requireAccount(locals);
		const unit = await getUnit(locals.db, accountId, params.unitId);
		if (!unit || unit.propertyId !== params.id) error(404, 'Diese Einheit gibt es nicht.');
		const form = await request.formData();
		const message = await saveRoomRule(locals.db, auditContext(locals), unit.id, form);
		if (message)
			return fail(400, {
				message,
				values: Object.fromEntries([...form].map(([key, value]) => [key, String(value)]))
			});
		redirect(303, '/objekte/' + params.id + '/einheiten/' + unit.id + '/umlage#vereinbarungen');
	},
	delete: async ({ locals, params, request }) => {
		const accountId = requireAccount(locals);
		const unit = await getUnit(locals.db, accountId, params.unitId);
		if (!unit || unit.propertyId !== params.id) error(404, 'Diese Einheit gibt es nicht.');
		const message = await deleteRoomRule(
			locals.db,
			auditContext(locals),
			unit.id,
			await request.formData()
		);
		if (message) return fail(400, { message });
		redirect(303, '/objekte/' + params.id + '/einheiten/' + unit.id + '/umlage#vereinbarungen');
	}
};
