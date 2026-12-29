import { and, asc, eq, or, sql } from 'drizzle-orm';
import { isIsoDate } from '../dates';
import { auditEntry, type AuditContext } from './audit';
import type { Database } from './db';
import { runBatch } from './db/batch';
import { leases, unitRooms, units } from './db/schema';
import { invalidRoomLease } from './integrity';
import { assertQuota } from './quotas';

export type Room = typeof unitRooms.$inferSelect;
export type RoomInput = Pick<Room, 'name' | 'floorArea' | 'startDate' | 'endDate'>;

export function listRooms(db: Database, accountId: string, unitId?: string) {
	return db
		.select()
		.from(unitRooms)
		.where(
			and(eq(unitRooms.accountId, accountId), unitId ? eq(unitRooms.unitId, unitId) : undefined)
		)
		.orderBy(asc(unitRooms.name), asc(unitRooms.id));
}

// The maximum occupied area can change only when a room comes into use.
export function validRoomAreas(area: number | null, rooms: RoomInput[]) {
	return (
		!rooms.length ||
		(area !== null &&
			rooms.every(
				({ startDate }) =>
					rooms.reduce(
						(sum, r) =>
							sum +
							(r.startDate <= startDate && (!r.endDate || r.endDate >= startDate)
								? r.floorArea
								: 0),
						0
					) <=
					area + 1e-8
			))
	);
}

export async function saveRoom(
	db: Database,
	context: AuditContext,
	unitId: string,
	input: RoomInput,
	roomId?: string
) {
	const { accountId } = context;
	const [unit] = await db
		.select()
		.from(units)
		.where(and(eq(units.id, unitId), eq(units.accountId, accountId)));
	const fail = (message: string) => ({ ok: false as const, message });
	if (!unit || unit.kind !== 'apartment' || !unit.floorArea)
		return fail('Bitte trage zuerst die Wohnfläche der Wohnung ein.');
	const name = input.name.trim();
	if (!name || name.length > 80 || !Number.isFinite(input.floorArea) || input.floorArea <= 0)
		return fail('Bitte gib einen Zimmernamen mit bis zu 80 Zeichen und eine positive Fläche ein.');
	if (
		!isIsoDate(input.startDate) ||
		(input.endDate !== null && (!isIsoDate(input.endDate) || input.endDate < input.startDate))
	)
		return fail('Prüfe den Zeitraum des Zimmers.');
	const rooms = await listRooms(db, accountId, unitId);
	const old = rooms.find((r) => r.id === roomId);
	if (roomId && !old) return fail('Dieses Zimmer gibt es nicht.');
	const others = rooms.filter((r) => r.id !== roomId);
	if (
		others.some(
			(r) =>
				r.name.toLowerCase() === name.toLowerCase() &&
				(!r.endDate || r.endDate >= input.startDate) &&
				(!input.endDate || input.endDate >= r.startDate)
		)
	)
		return fail('Der Zimmername ist in diesem Zeitraum schon vergeben.');
	if (!validRoomAreas(unit.floorArea, [...others, input]))
		return fail('Die Zimmer sind zusammen größer als die Wohnung.');
	if (!old) await assertQuota(db, accountId, 'unitRooms');
	const id = old?.id ?? crypto.randomUUID();
	const values = { ...input, name };
	// A room cannot be retired under an open-ended lease, even if a concurrent
	// request created that lease between validation and the batch.
	const invalid = and(eq(leases.accountId, accountId), eq(leases.roomId, id), invalidRoomLease());
	const invalidPlan = and(
		eq(unitRooms.unitId, unitId),
		or(
			sql`(select sum(r.floor_area) from unit_rooms r where r.unit_id=${unitRooms.unitId} and r.start_date<=${unitRooms.startDate} and (r.end_date is null or r.end_date>=${unitRooms.startDate})) > (select floor_area from units where id=${unitRooms.unitId}) + 0.00000001`,
			sql`exists(select 1 from unit_rooms other where other.unit_id=${unitRooms.unitId} and other.id<>${unitRooms.id} and lower(other.name)=lower(${unitRooms.name}) and other.start_date<=coalesce(${unitRooms.endDate},'9999-12-31') and coalesce(other.end_date,'9999-12-31')>=${unitRooms.startDate})`
		)
	);
	try {
		await runBatch(db, [
			old
				? db
						.update(unitRooms)
						.set(values)
						.where(
							and(
								eq(unitRooms.id, id),
								eq(unitRooms.accountId, accountId),
								eq(unitRooms.unitId, unitId)
							)
						)
				: db.insert(unitRooms).values({ ...values, id, accountId, unitId }),
			db.insert(leases).select(db.select().from(leases).where(invalid)),
			db.insert(unitRooms).select(db.select().from(unitRooms).where(invalidPlan)),
			auditEntry(
				db,
				context,
				'unit',
				unitId,
				'update',
				unit.name + ' · ' + name + (old ? ' geändert' : ' angelegt')
			)
		]);
	} catch (cause) {
		if (
			/unique constraint failed: (leases|unit_rooms)\.id/i.test(
				String(cause) + ' ' + String((cause as Error)?.cause)
			)
		)
			return fail('Prüfe die Zimmerflächen und die Laufzeiten der bestehenden Mietverträge.');
		throw cause;
	}
	return { ok: true as const, id };
}

/** Deletes a room that no lease references; refuses otherwise so contract history stays intact. */
export async function deleteRoom(
	db: Database,
	context: AuditContext,
	unitId: string,
	roomId: string
): Promise<{ ok: true } | { ok: false; message: string }> {
	const { accountId } = context;
	const [[unit], [room], [used]] = await Promise.all([
		db
			.select()
			.from(units)
			.where(and(eq(units.id, unitId), eq(units.accountId, accountId))),
		db
			.select()
			.from(unitRooms)
			.where(
				and(
					eq(unitRooms.id, roomId),
					eq(unitRooms.unitId, unitId),
					eq(unitRooms.accountId, accountId)
				)
			),
		db
			.select({ id: leases.id })
			.from(leases)
			.where(and(eq(leases.accountId, accountId), eq(leases.roomId, roomId)))
			.limit(1)
	]);
	if (!unit || !room) return { ok: false, message: 'Dieses Zimmer gibt es nicht.' };
	if (used)
		return {
			ok: false,
			message: 'Das Zimmer ist einem Mietvertrag zugeordnet und kann nicht gelöscht werden.'
		};
	await runBatch(db, [
		db
			.delete(unitRooms)
			.where(
				and(
					eq(unitRooms.id, roomId),
					eq(unitRooms.unitId, unitId),
					eq(unitRooms.accountId, accountId)
				)
			),
		auditEntry(db, context, 'unit', unitId, 'update', unit.name + ' · ' + room.name + ' gelöscht')
	]);
	return { ok: true };
}
