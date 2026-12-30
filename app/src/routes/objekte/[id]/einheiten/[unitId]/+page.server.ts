import { error, fail, redirect } from '@sveltejs/kit';
import { deleteRoom, listRooms, saveRoom } from '#lib/server/rooms.ts';
import { today } from '#lib/dates.ts';
import { isActive, listLeases } from '#lib/server/leases.ts';
import { availableAfterLease, openLettingOfUnit } from '#lib/server/lettings.ts';
import { deleteUnit, unitDeletion } from '#lib/server/deletion.ts';
import { getUnit, listSelfUse } from '#lib/server/properties.ts';
import { auditContext, requireAccount } from '#lib/server/session.ts';
import type { Actions, PageServerLoad } from './$types';

// The property comes from +layout.server.ts; the unit must belong to it, else 404.
export const load: PageServerLoad = async ({ locals, params }) => {
	const accountId = requireAccount(locals);
	const unit = await getUnit(locals.db, accountId, params.unitId);
	if (!unit || unit.propertyId !== params.id) error(404, 'Diese Einheit gibt es nicht.');
	const date = today();
	const [rooms, leases, deletion, openLettingId, selfUse] = await Promise.all([
		listRooms(locals.db, accountId, unit.id),
		listLeases(locals.db, accountId, { unitId: unit.id }),
		unitDeletion(locals.db, accountId, unit.id),
		openLettingOfUnit(locals.db, accountId, unit.id),
		listSelfUse(locals.db, accountId, { unitId: unit.id, from: date })
	]);
	const active = leases.filter((lease) => lease.active);
	const selfUsed = !active.length && selfUse.some((period) => isActive(period, date));
	const vacant = !active.length && !selfUsed;
	// With several room leases, check the day after the last one ends.
	const lastEnd = active
		.flatMap((lease) => (lease.unitId === unit.id && lease.endDate ? [lease.endDate] : []))
		.sort()
		.at(-1);
	const ending =
		lastEnd &&
		!leases.some((lease) => lease.upcoming && lease.unitId === unit.id) &&
		availableAfterLease(lastEnd, selfUse);
	return {
		rooms,
		today: date,
		unit,
		selfUsed,
		vacant,
		suggestLetting: vacant || !!ending,
		deletion,
		openLettingId: openLettingId ?? null,
		leases: leases.map((lease) => ({
			id: lease.id,
			roomId: lease.roomId,
			startDate: lease.startDate,
			endDate: lease.endDate,
			active: lease.active,
			upcoming: lease.upcoming,
			main: lease.unitId === unit.id,
			tenants: lease.tenants
		}))
	};
};

export const actions: Actions = {
	room: async ({ request, locals, params }) => {
		const accountId = requireAccount(locals);
		const unit = await getUnit(locals.db, accountId, params.unitId);
		if (!unit || unit.propertyId !== params.id) error(404, 'Diese Einheit gibt es nicht.');
		const form = await request.formData();
		const field = (key: string) => String(form.get(key) ?? '').trim();
		const roomValues = {
			roomId: field('roomId'),
			name: field('name'),
			floorArea: field('floorArea'),
			startDate: field('startDate'),
			endDate: field('endDate')
		};
		const result = await saveRoom(
			locals.db,
			auditContext(locals),
			unit.id,
			{
				name: roomValues.name,
				floorArea: Number(roomValues.floorArea.replace(',', '.')),
				startDate: roomValues.startDate,
				endDate: roomValues.endDate || null
			},
			roomValues.roomId || undefined
		);
		if (!result.ok) return fail(400, { roomError: result.message, roomValues });
		redirect(303, `/objekte/${params.id}/einheiten/${unit.id}#zimmer`);
	},
	deleteRoom: async ({ request, locals, params }) => {
		const accountId = requireAccount(locals);
		const unit = await getUnit(locals.db, accountId, params.unitId);
		if (!unit || unit.propertyId !== params.id) error(404, 'Diese Einheit gibt es nicht.');
		const form = await request.formData();
		const roomId = String(form.get('roomId') ?? '').trim();
		const result = await deleteRoom(locals.db, auditContext(locals), unit.id, roomId);
		if (!result.ok) return fail(400, { roomError: result.message });
		redirect(303, `/objekte/${params.id}/einheiten/${unit.id}#zimmer`);
	},
	delete: async ({ locals, params }) => {
		const accountId = requireAccount(locals);
		const unit = await getUnit(locals.db, accountId, params.unitId);
		if (!unit || unit.propertyId !== params.id) error(404, 'Diese Einheit gibt es nicht.');
		const outcome = await deleteUnit(locals.db, auditContext(locals), unit.id);
		if (outcome === 'missing') error(404, 'Diese Einheit gibt es nicht.');
		if (outcome === 'in-use') {
			return fail(400, {
				deleteError:
					'Das Löschen geht nicht mehr, weil sich inzwischen etwas geändert hat; die Gründe stehen unten.'
			});
		}
		redirect(303, `/objekte/${params.id}`);
	}
};
