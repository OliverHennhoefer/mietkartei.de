import { and, eq, desc, getTableColumns } from 'drizzle-orm';
import { isIsoDate } from '../dates';
import { roomKeys, type RoomLayout, type RoomKey } from '../domain/room-allocation';
import { auditEntry, type AuditContext } from './audit';
import type { Database } from './db';
import { runBatch } from './db/batch';
import { units, unitRooms, roomPlans, roomAgreements, leases, costCategories } from './db/schema';
import { assertQuota } from './quotas';
import { listRooms } from './rooms';

export async function roomLayouts(db: Database, accountId: string, propertyId: string) {
	const where = and(eq(units.propertyId, propertyId), eq(units.accountId, accountId));
	const layouts = new Map<string, RoomLayout>();
	const rooms = await db
		.select(getTableColumns(unitRooms))
		.from(unitRooms)
		.innerJoin(units, eq(units.id, unitRooms.unitId))
		.where(and(where, eq(unitRooms.accountId, accountId)))
		.orderBy(unitRooms.name);
	if (!rooms.length) return layouts;
	for (const room of rooms) {
		const layout: RoomLayout = layouts.get(room.unitId) ?? { rooms: [], plans: [], agreements: [] };
		layout.rooms.push(room);
		layouts.set(room.unitId, layout);
	}
	const [plans, agreements] = await Promise.all([
		db
			.select(getTableColumns(roomPlans))
			.from(roomPlans)
			.innerJoin(units, eq(units.id, roomPlans.unitId))
			.where(and(where, eq(roomPlans.accountId, accountId)))
			.orderBy(desc(roomPlans.validFrom)),
		db
			.select({ unitId: leases.unitId, ...getTableColumns(roomAgreements) })
			.from(roomAgreements)
			.innerJoin(leases, eq(leases.id, roomAgreements.leaseId))
			.innerJoin(units, eq(units.id, leases.unitId))
			.where(and(where, eq(leases.accountId, accountId), eq(roomAgreements.accountId, accountId)))
			.orderBy(desc(roomAgreements.validFrom))
	]);
	for (const plan of plans) layouts.get(plan.unitId)?.plans.push(plan);
	for (const rule of agreements) layouts.get(rule.unitId)?.agreements.push(rule);
	return layouts;
}

function percentage(text: string) {
	if (!/^\d{1,3}([.,]\d{1,2})?$/.test(text)) return null;
	const n = Math.round(Number(text.replace(',', '.')) * 100);
	return n <= 10000 ? n : null;
}
function isKey(key: string): key is RoomKey {
	return roomKeys.some((k) => k === key);
}

export async function saveRoomRule(
	db: Database,
	context: AuditContext,
	unitId: string,
	form: FormData
) {
	const { accountId } = context;
	const read = (k: string) => String(form.get(k) ?? '').trim();
	const validFrom = read('validFrom');
	const costKey = read('costKey');
	if (!isIsoDate(validFrom)) return 'Bitte gib den Beginn der Vereinbarung an.';
	const rooms = await listRooms(db, accountId, unitId);
	if (!rooms.length) return 'Für diese Wohnung fehlen die Zimmer.';
	const entry = auditEntry(
		db,
		context,
		'unit',
		unitId,
		'update',
		'WG-Umlage ab ' + validFrom + ' gespeichert'
	);
	if (read('rule') === 'plan') {
		const sharedKey = read('sharedKey');
		const vacancyPersons = Number(read('vacancyPersons'));
		if (!isKey(sharedKey) || !isKey(costKey)) return 'Wähle die beiden vereinbarten Schlüssel.';
		if (!Number.isInteger(vacancyPersons) || vacancyPersons < 1 || vacancyPersons > 100)
			return 'Gib eine Personenzahl zwischen 1 und 100 für ein leeres Zimmer an.';
		const shares: Record<string, number> = {};
		if (sharedKey === 'fixed' || costKey === 'fixed') {
			for (const room of rooms.filter(
				(r) => r.startDate <= validFrom && (!r.endDate || r.endDate >= validFrom)
			)) {
				const share = percentage(read('share-' + room.id));
				if (share === null) return 'Prüfe den Prozentanteil für ' + room.name + '.';
				shares[room.id] = share;
			}
			if (Object.values(shares).reduce((a, b) => a + b, 0) !== 10000)
				return 'Die Anteile der Zimmer müssen zusammen 100 % ergeben.';
		}
		await assertQuota(db, accountId, 'roomPlans');
		const values = { sharedKey, costKey, vacancyPersons, shares };
		await runBatch(db, [
			db
				.insert(roomPlans)
				.values({ ...values, accountId, unitId, validFrom })
				.onConflictDoUpdate({ target: [roomPlans.unitId, roomPlans.validFrom], set: values }),
			entry
		]);
	} else if (read('rule') === 'agreement') {
		const leaseId = read('leaseId'),
			categoryId = read('categoryId'),
			billing = read('billing');
		if (!isKey(costKey) && costKey !== 'plan') return 'Wähle einen Umlageschlüssel.';
		if (billing !== 'contract' && billing !== 'flat' && billing !== 'prepayment')
			return 'Wähle eine Abrechnungsart.';
		const [lease] = await db
			.select()
			.from(leases)
			.where(
				and(eq(leases.id, leaseId), eq(leases.unitId, unitId), eq(leases.accountId, accountId))
			);
		if (
			!lease?.roomId ||
			lease.startDate > validFrom ||
			(lease.endDate && validFrom > lease.endDate)
		)
			return 'Das Datum muss in der Laufzeit des Zimmervertrags liegen.';
		const [category] = await db
			.select()
			.from(costCategories)
			.where(and(eq(costCategories.accountId, accountId), eq(costCategories.id, categoryId)));
		if (!category?.allocable) return 'Wähle eine umlagefähige Kostenart.';
		const share = costKey === 'fixed' ? percentage(read('share')) : null;
		if (costKey === 'fixed' && share === null) return 'Gib einen Anteil zwischen 0 und 100 % an.';
		await assertQuota(db, accountId, 'roomAgreements');
		const values = { costKey, share, billing } as const;
		await runBatch(db, [
			db
				.insert(roomAgreements)
				.values({ ...values, accountId, leaseId, categoryId, validFrom })
				.onConflictDoUpdate({
					target: [roomAgreements.leaseId, roomAgreements.categoryId, roomAgreements.validFrom],
					set: values
				}),
			entry
		]);
	} else return 'Wähle die Art der Vereinbarung.';
	return null;
}

/** Deletes a saved room plan or contract agreement belonging to the unit and account. */
export async function deleteRoomRule(
	db: Database,
	context: AuditContext,
	unitId: string,
	form: FormData
): Promise<string | null> {
	const { accountId } = context;
	const rule = String(form.get('rule') ?? '').trim();
	const id = String(form.get('id') ?? '').trim();
	if (!id) return 'Dieser Eintrag existiert nicht.';
	if (rule === 'plan') {
		const [plan] = await db
			.select({ id: roomPlans.id, validFrom: roomPlans.validFrom })
			.from(roomPlans)
			.where(
				and(eq(roomPlans.id, id), eq(roomPlans.unitId, unitId), eq(roomPlans.accountId, accountId))
			);
		if (!plan) return 'Diese Verteilung gibt es nicht.';
		await runBatch(db, [
			db
				.delete(roomPlans)
				.where(
					and(
						eq(roomPlans.id, id),
						eq(roomPlans.unitId, unitId),
						eq(roomPlans.accountId, accountId)
					)
				),
			auditEntry(
				db,
				context,
				'unit',
				unitId,
				'update',
				'WG-Umlage ab ' + plan.validFrom + ' gelöscht'
			)
		]);
		return null;
	}
	if (rule === 'agreement') {
		const [agreement] = await db
			.select({ id: roomAgreements.id, validFrom: roomAgreements.validFrom })
			.from(roomAgreements)
			.innerJoin(leases, eq(leases.id, roomAgreements.leaseId))
			.where(
				and(
					eq(roomAgreements.id, id),
					eq(roomAgreements.accountId, accountId),
					eq(leases.unitId, unitId),
					eq(leases.accountId, accountId)
				)
			);
		if (!agreement) return 'Diese Vereinbarung gibt es nicht.';
		await runBatch(db, [
			db
				.delete(roomAgreements)
				.where(and(eq(roomAgreements.id, id), eq(roomAgreements.accountId, accountId))),
			auditEntry(
				db,
				context,
				'unit',
				unitId,
				'update',
				'WG-Vereinbarung ab ' + agreement.validFrom + ' gelöscht'
			)
		]);
		return null;
	}
	return 'Wähle die Art der Vereinbarung.';
}
